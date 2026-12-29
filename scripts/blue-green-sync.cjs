'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { execFile } = require('child_process');

const WEB_ROOT = process.env.KURMATIK_WEB_ROOT || 'C:\\KurmatikWeb';
const SWITCH_SCRIPT = path.resolve(__dirname, 'switch-web-slot.ps1');
const STATE_PATH = path.join(WEB_ROOT, 'blue-green-state.json');
const ROLLBACK_HOLD_PATH = path.join(WEB_ROOT, 'rollback-hold.json');
const SUPABASE_URL =
    'https://sptmzqontngwkdqyhvdg.supabase.co/rest/v1/app_releases' +
    '?channel=eq.public&select=version_name,version_code,slot,bundle_url,sha256&limit=1';
const SUPABASE_ANON_KEY = 'sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl';
const POLL_INTERVAL_MS = 15_000;
const ERROR_BACKOFF_MS = 60_000;
const FETCH_BACKOFF_STEPS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
const REQUEST_TIMEOUT_MS = 10_000;
const SWITCH_TIMEOUT_MS = 120_000;
const MAX_PROMOTED_ARCHIVE_KEEP = 3;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const BUNDLE_URL_RE = /^https:\/\/(www\.)?kurmatik\.net\/indir\/web-releases\/.*\.zip$/i;

let isSwitching = false;
let lastFailureKey = '';
let lastFailureAt = 0;
let fetchFailureCount = 0;
let nextFetchAllowedAt = 0;

function log(level, msg) {
    console.log(`[${new Date().toISOString()}] [${level}] [bg-sync] ${msg}`);
}

function readJsonSafe(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
        return null;
    }
}

function computeFileSha256(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex').toLowerCase();
}

function fetchPublicRelease() {
    return new Promise((resolve, reject) => {
        const req = https.get(
            SUPABASE_URL,
            {
                headers: { apikey: SUPABASE_ANON_KEY, Accept: 'application/json' },
                timeout: REQUEST_TIMEOUT_MS,
            },
            (res) => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    res.resume();
                    reject(new Error(`Supabase HTTP ${res.statusCode}`));
                    return;
                }
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => {
                    try {
                        const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                        resolve(Array.isArray(rows) ? (rows[0] || null) : null);
                    } catch (err) {
                        reject(err);
                    }
                });
                res.on('error', reject);
            }
        );
        req.on('timeout', () => req.destroy(new Error('Supabase request timeout')));
        req.on('error', reject);
    });
}

function validateTargetSlot(row) {
    if (!row || typeof row !== 'object') return { ok: false, reason: 'no_public_release' };
    const slot = String(row.slot || '').toLowerCase();
    const version = String(row.version_name || '').trim();
    const sha256 = String(row.sha256 || '').trim().toLowerCase();
    const bundleUrl = String(row.bundle_url || '').trim();

    if (slot !== 'blue' && slot !== 'green') return { ok: false, reason: `invalid_slot:${slot}` };
    if (!SEMVER_RE.test(version)) return { ok: false, reason: `invalid_version:${version}` };
    if (!SHA256_RE.test(sha256)) return { ok: false, reason: 'invalid_sha256' };
    if (!BUNDLE_URL_RE.test(bundleUrl) || bundleUrl.includes('..') || bundleUrl.includes('\\')) {
        return { ok: false, reason: `invalid_bundle_url:${bundleUrl}` };
    }

    const slotInfoPath = path.join(WEB_ROOT, slot, 'bg-slot.json');
    const slotInfo = readJsonSafe(slotInfoPath);
    if (!slotInfo || String(slotInfo.version || '').trim() !== version) {
        return {
            ok: false,
            reason: `slot_version_mismatch:${slot}:disk=${slotInfo?.version || 'missing'}:db=${version}`,
        };
    }

    const slotManifestPath = path.join(WEB_ROOT, 'indir', `web-manifest-${slot}.json`);
    const slotManifest = readJsonSafe(slotManifestPath);
    if (!slotManifest || String(slotManifest.sha256 || '').trim().toLowerCase() !== sha256) {
        return {
            ok: false,
            reason: `manifest_sha_mismatch:${slot}:db=${sha256.slice(0, 8)}`,
        };
    }

    // Disk üzerindeki gerçek ZIP paketinin SHA-256 bütünlüğünü doğrula
    const zipPath = path.join(WEB_ROOT, 'indir', 'web-releases', `v${version}`, 'web-bundle.zip');
    try {
        if (!fs.existsSync(zipPath)) {
            return { ok: false, reason: `bundle_zip_missing:${version}` };
        }
        const actualZipSha = computeFileSha256(zipPath);
        if (actualZipSha !== sha256) {
            return {
                ok: false,
                reason: `bundle_zip_sha_mismatch:${version}:disk=${actualZipSha.slice(0, 8)}:db=${sha256.slice(0, 8)}`,
            };
        }
    } catch (err) {
        return { ok: false, reason: `bundle_zip_check_error:${err?.message || err}` };
    }

    return { ok: true, slot, version, sha256 };
}

function prunePromotedNativeArchive(keepCount = MAX_PROMOTED_ARCHIVE_KEEP) {
    const archiveRoot = path.join(WEB_ROOT, 'staged-native-promoted');
    if (!fs.existsSync(archiveRoot)) return;
    try {
        const dirs = fs.readdirSync(archiveRoot, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => {
                const full = path.join(archiveRoot, d.name);
                return { name: d.name, full, mtimeMs: fs.statSync(full).mtimeMs };
            })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const old of dirs.slice(keepCount)) {
            fs.rmSync(old.full, { recursive: true, force: true });
            log('INFO', `Pruned old promoted archive dir: ${old.name}`);
        }
    } catch (err) {
        log('WARN', `Could not prune staged-native-promoted: ${err?.message || err}`);
    }
}

function archivePromotedNativeDir(version) {
    const stagedNativeDir = path.join(WEB_ROOT, 'staged-native', `v${version}`);
    if (!fs.existsSync(stagedNativeDir)) return;
    try {
        const archiveRoot = path.join(WEB_ROOT, 'staged-native-promoted');
        fs.mkdirSync(archiveRoot, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.renameSync(stagedNativeDir, path.join(archiveRoot, `v${version}-${stamp}`));
        log('INFO', `Archived promoted staged-native dir for v${version} to prevent stale rollback re-promotion.`);
        prunePromotedNativeArchive(MAX_PROMOTED_ARCHIVE_KEEP);
    } catch (err) {
        log('WARN', `Could not archive staged-native dir for v${version}: ${err?.message || err}`);
    }
}

function runSwitchScript(slot, version) {
    const stagedNativeDir = path.join(WEB_ROOT, 'staged-native', `v${version}`);
    const hasStagedNative = fs.existsSync(stagedNativeDir)
        && (fs.existsSync(path.join(stagedNativeDir, 'android-latest.json'))
            || fs.existsSync(path.join(stagedNativeDir, 'latest.yml')));

    const args = ['-ExecutionPolicy', 'Bypass', '-File', SWITCH_SCRIPT, '-TargetSlot', slot];
    if (hasStagedNative) {
        args.push('-PromoteNative');
    }

    return new Promise((resolve, reject) => {
        execFile('powershell.exe', args, { timeout: SWITCH_TIMEOUT_MS, windowsHide: true }, (err, stdout, stderr) => {
            if (err) {
                reject(new Error(`${err.message}\n${stderr || stdout}`));
                return;
            }
            resolve({ hasStagedNative, stdout: String(stdout || '').trim() });
        });
    });
}

async function tick() {
    if (isSwitching) return;
    if (Date.now() < nextFetchAllowedAt) return;
    let row;
    try {
        row = await fetchPublicRelease();
        fetchFailureCount = 0;
        nextFetchAllowedAt = 0;
    } catch (err) {
        const delay = FETCH_BACKOFF_STEPS_MS[Math.min(fetchFailureCount, FETCH_BACKOFF_STEPS_MS.length - 1)];
        fetchFailureCount += 1;
        nextFetchAllowedAt = Date.now() + delay;
        log('WARN', `Public release check failed (backoff ${delay / 1000}s): ${err?.message || err}`);
        return;
    }

    if (!row || typeof row !== 'object') return;
    const rawSlot = String(row.slot || '').toLowerCase();
    const rawVersion = String(row.version_name || '').trim();
    const rawSha = String(row.sha256 || '').trim().toLowerCase();

    const state = readJsonSafe(STATE_PATH);
    const activeSlot = String(state?.activeSlot || '').toLowerCase();
    const activeVersion = String(state?.slots?.[activeSlot]?.version || '').trim();
    const activeManifest = activeSlot ? readJsonSafe(path.join(WEB_ROOT, 'indir', `web-manifest-${activeSlot}.json`)) : null;
    const activeSha = String(activeManifest?.sha256 || '').trim().toLowerCase();
    // Hızlı yol: canlı zaten hedef slot/sürüm/SHA ise her döngüde ZIP okuyup SHA-256 hesaplama (disk I/O sıfır).
    // web-pc-live özel kanalı açıksa bile app_releases'te yeni sürüm/slot yayınlandığında devreye girer.
    if (activeSlot === rawSlot && activeVersion === rawVersion && (!activeSha || activeSha === rawSha)) {
        lastFailureKey = '';
        return;
    }

    // Manuel acil rollback koruması: geri alınan aynı bozuk sürümü otomatik geri yükleme.
    const hold = readJsonSafe(ROLLBACK_HOLD_PATH);
    if (hold && String(hold.blockedSlot || '').toLowerCase() === rawSlot
        && String(hold.blockedVersion || '').trim() === rawVersion
        && (!hold.blockedSha256 || String(hold.blockedSha256).trim().toLowerCase() === rawSha)) {
        const holdKey = `rollback_hold:${rawSlot}:${rawVersion}`;
        if (holdKey !== lastFailureKey || Date.now() - lastFailureAt > ERROR_BACKOFF_MS) {
            log('WARN', `Skipping switch due to rollback-hold.json (${rawSlot} v${rawVersion}).`);
            lastFailureKey = holdKey;
            lastFailureAt = Date.now();
        }
        return;
    }

    const check = validateTargetSlot(row);
    if (!check.ok) {
        if (check.reason !== 'no_public_release') {
            const now = Date.now();
            if (check.reason !== lastFailureKey || now - lastFailureAt > ERROR_BACKOFF_MS) {
                log('WARN', `Skipping switch: ${check.reason}`);
                lastFailureKey = check.reason;
                lastFailureAt = now;
            }
        }
        return;
    }

    const key = `${check.slot}:${check.version}:${check.sha256}`;
    if (key === lastFailureKey && Date.now() - lastFailureAt < ERROR_BACKOFF_MS) {
        return;
    }

    isSwitching = true;
    log('INFO', `Detected promoted public release v${check.version} (${check.slot}); active is v${activeVersion || '?'} (${activeSlot || '?'}). Switching...`);
    try {
        const res = await runSwitchScript(check.slot, check.version);
        if (res.hasStagedNative) {
            archivePromotedNativeDir(check.version);
        }
        lastFailureKey = '';
        log('INFO', `SUCCESS: Live switched to ${check.slot} v${check.version} (promoteNative=${res.hasStagedNative})`);
    } catch (err) {
        lastFailureKey = key;
        lastFailureAt = Date.now();
        log('ERROR', `Switch failed (backoff ${ERROR_BACKOFF_MS / 1000}s): ${err?.message || err}`);
    } finally {
        isSwitching = false;
    }
}

function pruneStagedNative(keepCount = 2, maxAgeDays = 7) {
    const stagedRoot = path.join(WEB_ROOT, 'staged-native');
    if (!fs.existsSync(stagedRoot)) return;
    try {
        const cutoffMs = Date.now() - maxAgeDays * 86_400_000;
        const dirs = fs.readdirSync(stagedRoot, { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => {
                const full = path.join(stagedRoot, d.name);
                return { name: d.name, full, mtimeMs: fs.statSync(full).mtimeMs };
            })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const old of dirs.slice(keepCount)) {
            if (old.mtimeMs < cutoffMs) {
                fs.rmSync(old.full, { recursive: true, force: true });
                log('INFO', `Pruned stale unpromoted staged-native dir: ${old.name}`);
            }
        }
    } catch (err) {
        log('WARN', `Could not prune staged-native: ${err?.message || err}`);
    }
}

log('INFO', `Started watching Supabase public.app_releases every ${POLL_INTERVAL_MS / 1000}s (WEB_ROOT=${WEB_ROOT})`);
prunePromotedNativeArchive(MAX_PROMOTED_ARCHIVE_KEEP);
pruneStagedNative();
void tick();
const timer = setInterval(() => {
    void tick();
}, POLL_INTERVAL_MS);

process.on('SIGINT', () => { clearInterval(timer); process.exit(0); });
process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
