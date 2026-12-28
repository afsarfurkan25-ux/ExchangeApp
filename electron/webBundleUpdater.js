'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const https = require('https');
const { pathToFileURL } = require('url');

const SLOT_BLUE = 'blue';
const SLOT_GREEN = 'green';
const SLOT_BUNDLED = 'bundled';

const SUPABASE_RELEASES_URL =
    'https://sptmzqontngwkdqyhvdg.supabase.co/rest/v1/app_releases' +
    '?channel=eq.public&select=version_name,version_code,min_native_version_code,bundle_url,sha256,size_bytes,slot&limit=1';
const SUPABASE_HOST = 'sptmzqontngwkdqyhvdg.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl';
const MANIFEST_URL = 'https://kurmatik.net/indir/web-latest.json';
const TRUSTED_HOSTS = new Set(['kurmatik.net', 'www.kurmatik.net']);
const TRUSTED_BUNDLE_PREFIX = '/indir/web-releases/';

const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 40 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 500;
const MAX_UNCONFIRMED_BOOTS = 2;
const MAX_REDIRECTS = 3;
const INITIAL_CHECK_DELAY_MS = 30_000;
const PERIODIC_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;

const SHA256_RE = /^[a-f0-9]{64}$/;

// CRC-32 IEEE 802.3 (scripts/generate-web-manifest.mjs ile birebir uyumlu)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function compareSemver(a, b) {
    const pa = String(a || '').replace(/^[^0-9]+/, '').split('.');
    const pb = String(b || '').replace(/^[^0-9]+/, '').split('.');
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const na = parseInt(String(pa[i] || '0').replace(/[^0-9].*$/, ''), 10) || 0;
        const nb = parseInt(String(pb[i] || '0').replace(/[^0-9].*$/, ''), 10) || 0;
        if (na !== nb) return na < nb ? -1 : 1;
    }
    return 0;
}

function isTrustedBundleUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || ''));
        if (u.protocol !== 'https:') return false;
        if (!TRUSTED_HOSTS.has(u.hostname.toLowerCase())) return false;
        const lowerPath = u.pathname.toLowerCase();
        if (!u.pathname.startsWith(TRUSTED_BUNDLE_PREFIX)) return false;
        if (!lowerPath.endsWith('.zip')) return false;
        if (u.pathname.includes('..') || lowerPath.includes('%2e%2e') || u.pathname.includes('\\')) return false;
        return true;
    } catch {
        return false;
    }
}

function parseManifestJson(rawText) {
    const parsed = JSON.parse(String(rawText || ''));
    const row = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!row || typeof row !== 'object') return null;

    const versionName = String(row.version_name ?? row.versionName ?? '').trim();
    const versionCode = Number(row.version_code ?? row.versionCode ?? 0);
    const minNativeVersionCode = Number(row.min_native_version_code ?? row.minNativeVersionCode ?? versionCode);
    const bundleUrl = String(row.bundle_url ?? row.bundleUrl ?? '').trim();
    const sha256 = String(row.sha256 ?? '').trim().toLowerCase();
    const size = Number(row.size_bytes ?? row.size ?? 0);

    if (!/^\d+\.\d+\.\d+$/.test(versionName)) return null;
    if (!Number.isInteger(versionCode) || versionCode <= 0) return null;
    if (!Number.isInteger(minNativeVersionCode) || minNativeVersionCode <= 0) return null;
    if (!isTrustedBundleUrl(bundleUrl)) return null;
    if (!SHA256_RE.test(sha256)) return null;
    if (!Number.isFinite(size) || size <= 0 || size > MAX_BUNDLE_BYTES) return null;

    return { versionName, versionCode, minNativeVersionCode, bundleUrl, sha256, size };
}

function createEmptyState() {
    return {
        activeSlot: SLOT_BUNDLED,
        activeVersion: '',
        activeSha256: '',
        activeConfirmed: true,
        activeBootAttempts: 0,
        prevSlot: SLOT_BUNDLED,
        prevVersion: '',
        prevSha256: '',
        pendingSlot: '',
        pendingVersion: '',
        pendingSha256: '',
        rejectedSha256: '',
        lastBinaryVersion: '',
        lastBinaryNativeCode: 0,
    };
}

function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== 'object') return base;
    return {
        activeSlot: (raw.activeSlot === SLOT_BLUE || raw.activeSlot === SLOT_GREEN) ? raw.activeSlot : SLOT_BUNDLED,
        activeVersion: String(raw.activeVersion || ''),
        activeSha256: String(raw.activeSha256 || '').toLowerCase(),
        activeConfirmed: raw.activeConfirmed !== false,
        activeBootAttempts: Number.isInteger(raw.activeBootAttempts) && raw.activeBootAttempts >= 0 ? raw.activeBootAttempts : 0,
        prevSlot: (raw.prevSlot === SLOT_BLUE || raw.prevSlot === SLOT_GREEN) ? raw.prevSlot : SLOT_BUNDLED,
        prevVersion: String(raw.prevVersion || ''),
        prevSha256: String(raw.prevSha256 || '').toLowerCase(),
        pendingSlot: (raw.pendingSlot === SLOT_BLUE || raw.pendingSlot === SLOT_GREEN) ? raw.pendingSlot : '',
        pendingVersion: String(raw.pendingVersion || ''),
        pendingSha256: String(raw.pendingSha256 || '').toLowerCase(),
        rejectedSha256: String(raw.rejectedSha256 || '').toLowerCase(),
        lastBinaryVersion: String(raw.lastBinaryVersion || ''),
        lastBinaryNativeCode: Number.isInteger(raw.lastBinaryNativeCode) ? raw.lastBinaryNativeCode : 0,
    };
}

function isUsingOtaSlot(state) {
    return state.activeSlot === SLOT_BLUE || state.activeSlot === SLOT_GREEN;
}

function pickInactiveSlot(state) {
    return state.activeSlot === SLOT_BLUE ? SLOT_GREEN : SLOT_BLUE;
}

function applyNewBinaryReset(state, currentBinaryVersion, currentNativeCode) {
    const ver = String(currentBinaryVersion || '').trim();
    const code = Number.isInteger(currentNativeCode) ? currentNativeCode : 0;
    if (!ver) return false;
    if (state.lastBinaryVersion === ver && state.lastBinaryNativeCode === code) return false;
    const isFreshInstall = !state.lastBinaryVersion && state.lastBinaryNativeCode === 0;
    state.lastBinaryVersion = ver;
    state.lastBinaryNativeCode = code;
    if (isFreshInstall) return true;
    // Yeni EXE kurulduğunda eski OTA odası yeni EXE'yi gölgelememeli
    state.activeSlot = SLOT_BUNDLED;
    state.activeVersion = '';
    state.activeSha256 = '';
    state.activeConfirmed = true;
    state.activeBootAttempts = 0;
    state.prevSlot = SLOT_BUNDLED;
    state.prevVersion = '';
    state.prevSha256 = '';
    state.pendingSlot = '';
    state.pendingVersion = '';
    state.pendingSha256 = '';
    state.rejectedSha256 = '';
    return true;
}

function rollbackOnFailure(state, reason, hasPrevDir) {
    if (!isUsingOtaSlot(state) || state.activeConfirmed) {
        return { rolledBack: false, action: 'NO_ROLLBACK' };
    }
    const badSlot = state.activeSlot;
    const badSha = state.activeSha256;
    if (badSha) {
        state.rejectedSha256 = badSha;
    }
    if ((state.prevSlot === SLOT_BLUE || state.prevSlot === SLOT_GREEN)
        && state.prevSlot !== badSlot
        && hasPrevDir
        && state.prevSha256) {
        state.activeSlot = state.prevSlot;
        state.activeVersion = state.prevVersion;
        state.activeSha256 = state.prevSha256;
        state.activeConfirmed = true;
        state.activeBootAttempts = 0;
        state.prevSlot = SLOT_BUNDLED;
        state.prevVersion = '';
        state.prevSha256 = '';
        return { rolledBack: true, action: `ROLLBACK_PREV:${state.activeSlot}:${reason}` };
    }
    state.activeSlot = SLOT_BUNDLED;
    state.activeVersion = '';
    state.activeSha256 = '';
    state.activeConfirmed = true;
    state.activeBootAttempts = 0;
    state.prevSlot = SLOT_BUNDLED;
    state.prevVersion = '';
    state.prevSha256 = '';
    return { rolledBack: true, action: `ROLLBACK_BUNDLED:${reason}` };
}

function resolveOnBoot(state, slotExistsFn) {
    const exists = typeof slotExistsFn === 'function' ? slotExistsFn : () => false;

    if (state.pendingSlot === SLOT_BLUE || state.pendingSlot === SLOT_GREEN) {
        if (exists(state.pendingSlot) && state.pendingSha256) {
            if (isUsingOtaSlot(state) && state.activeConfirmed && exists(state.activeSlot)) {
                state.prevSlot = state.activeSlot;
                state.prevVersion = state.activeVersion;
                state.prevSha256 = state.activeSha256;
            } else if (state.activeSlot === SLOT_BUNDLED) {
                state.prevSlot = SLOT_BUNDLED;
                state.prevVersion = '';
                state.prevSha256 = '';
            }
            state.activeSlot = state.pendingSlot;
            state.activeVersion = state.pendingVersion;
            state.activeSha256 = state.pendingSha256;
            state.activeConfirmed = false;
            state.activeBootAttempts = 1;
            state.pendingSlot = '';
            state.pendingVersion = '';
            state.pendingSha256 = '';
            return `PROMOTED_PENDING:${state.activeSlot}:${state.activeVersion}`;
        }
        state.pendingSlot = '';
        state.pendingVersion = '';
        state.pendingSha256 = '';
    }

    if (isUsingOtaSlot(state)) {
        if (!exists(state.activeSlot)) {
            return rollbackOnFailure(state, 'MISSING_ACTIVE_DIR', exists(state.prevSlot)).action;
        }
        if (!state.activeConfirmed) {
            if (state.activeBootAttempts >= MAX_UNCONFIRMED_BOOTS) {
                return rollbackOnFailure(state, 'UNCONFIRMED_BOOT_LIMIT', exists(state.prevSlot)).action;
            }
            state.activeBootAttempts += 1;
            return `RETRY_UNCONFIRMED:${state.activeSlot}:${state.activeBootAttempts}`;
        }
    }
    return `KEEP:${state.activeSlot}`;
}

function markConfirmed(state) {
    if (!isUsingOtaSlot(state) || state.activeConfirmed) return false;
    state.activeConfirmed = true;
    state.activeBootAttempts = 0;
    return true;
}

function resolveRemoteAction(state, remote, nativeVersionCode, bundledVersion, hasInactiveCachedDir) {
    if (!remote) return 'NONE';
    if (!Number.isInteger(nativeVersionCode) || nativeVersionCode <= 0 || remote.minNativeVersionCode > nativeVersionCode) {
        return 'BLOCKED_INCOMPATIBLE_NATIVE';
    }
    if (state.rejectedSha256 && state.rejectedSha256 === remote.sha256) {
        return 'SKIP_REJECTED';
    }
    if (isUsingOtaSlot(state) && state.activeSha256 === remote.sha256) {
        return 'NONE';
    }
    if (state.pendingSha256 === remote.sha256 && state.pendingSlot) {
        return 'NONE';
    }
    // Yeni EXE kuruluysa ve uzak sürüm gömülü EXE sürümüne eşit veya daha eskiyse gereksiz indirme/düşürme yapma
    // (Yalnızca aktif bir OTA slotu çalışırken Admin "Eskiye Dön" rollback işlemi uygulanır)
    if (!isUsingOtaSlot(state) && compareSemver(remote.versionName, bundledVersion) <= 0) {
        return 'NONE';
    }
    // İleri güncelleme VEYA Admin "Eskiye Dön" (rollback) — aktif SHA-256 farklıysa güvenle indir
    if (hasInactiveCachedDir && state.pendingSha256 === remote.sha256) {
        return 'ACTIVATE_CACHED_INACTIVE';
    }
    return 'DOWNLOAD_TO_INACTIVE';
}

function sanitizeZipEntryPath(rawName) {
    if (typeof rawName !== 'string' || rawName.length === 0) {
        throw new Error('ZIP entry name empty');
    }
    if (rawName.includes('\0') || rawName.includes('\\') || rawName.startsWith('/')) {
        throw new Error(`Unsafe ZIP entry path: ${rawName}`);
    }
    if (/^[a-zA-Z]:/.test(rawName)) {
        throw new Error(`Drive letter in ZIP entry: ${rawName}`);
    }
    const parts = rawName.split('/');
    for (const part of parts) {
        if (part === '..' || part === '.') {
            throw new Error(`Path traversal in ZIP entry: ${rawName}`);
        }
    }
    return rawName;
}

function extractZipSafely(zipBuffer, destDir, expectedSha256) {
    if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length === 0) {
        throw new Error('Empty ZIP buffer');
    }
    if (zipBuffer.length > MAX_BUNDLE_BYTES) {
        throw new Error(`ZIP exceeds max size (${zipBuffer.length} > ${MAX_BUNDLE_BYTES})`);
    }
    const actualSha = crypto.createHash('sha256').update(zipBuffer).digest('hex');
    if (!SHA256_RE.test(String(expectedSha256 || '').toLowerCase()) || actualSha !== expectedSha256.toLowerCase()) {
        throw new Error(`SHA-256 mismatch (expected=${expectedSha256}, actual=${actualSha})`);
    }

    // Find End of Central Directory (EOCD)
    const minEocdOffset = Math.max(0, zipBuffer.length - 65557);
    let eocdOffset = -1;
    for (let i = zipBuffer.length - 22; i >= minEocdOffset; i--) {
        if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) {
        throw new Error('Invalid ZIP: EOCD not found');
    }

    const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
    const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
    const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

    if (totalEntries <= 0 || totalEntries > MAX_ZIP_ENTRIES) {
        throw new Error(`ZIP entry count out of bounds: ${totalEntries}`);
    }
    if (cdOffset + cdSize > eocdOffset) {
        throw new Error('Invalid ZIP: central directory bounds exceeded');
    }

    const stageDir = `${destDir}.tmp`;
    const backupDir = `${destDir}.old`;
    fs.rmSync(stageDir, { recursive: true, force: true });
    fs.mkdirSync(stageDir, { recursive: true });
    const resolvedRoot = path.resolve(stageDir);
    const rootWithSep = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;

    let cursor = cdOffset;
    let totalExtracted = 0;
    let hasIndexHtml = false;
    let fileCount = 0;

    try {
        for (let i = 0; i < totalEntries; i++) {
            if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
                throw new Error(`Invalid ZIP central directory header at entry ${i}`);
            }
            const method = zipBuffer.readUInt16LE(cursor + 10);
            const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
            const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
            const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
            const nameLen = zipBuffer.readUInt16LE(cursor + 28);
            const extraLen = zipBuffer.readUInt16LE(cursor + 30);
            const commentLen = zipBuffer.readUInt16LE(cursor + 32);
            const externalAttrs = zipBuffer.readUInt32LE(cursor + 38);
            const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

            const rawName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
            cursor += 46 + nameLen + extraLen + commentLen;

            // Symlink engelle
            const unixMode = (externalAttrs >>> 16) & 0o170000;
            if (unixMode === 0o120000) {
                throw new Error(`ZIP symlink blocked: ${rawName}`);
            }
            if (rawName.endsWith('/')) continue;

            const safeRel = sanitizeZipEntryPath(rawName);
            if (uncompressedSize > MAX_EXTRACTED_BYTES || totalExtracted + uncompressedSize > MAX_EXTRACTED_BYTES) {
                throw new Error(`ZIP extracted size exceeds limit (${MAX_EXTRACTED_BYTES})`);
            }
            if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
                throw new Error(`Invalid ZIP local header for ${safeRel}`);
            }
            const lfhNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
            const lfhExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
            const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
            const dataEnd = dataStart + compressedSize;
            if (dataEnd > zipBuffer.length) {
                throw new Error(`ZIP entry data truncated: ${safeRel}`);
            }

            const payload = zipBuffer.subarray(dataStart, dataEnd);
            let content;
            if (method === 0) {
                content = Buffer.from(payload);
            } else if (method === 8) {
                const remaining = MAX_EXTRACTED_BYTES - totalExtracted;
                content = zlib.inflateRawSync(payload, { maxOutputLength: remaining });
            } else {
                throw new Error(`Unsupported ZIP compression method ${method} for ${safeRel}`);
            }

            totalExtracted += content.length;
            if (totalExtracted > MAX_EXTRACTED_BYTES) {
                throw new Error(`ZIP extracted bytes exceeded ${MAX_EXTRACTED_BYTES}`);
            }
            if (crc32(content) !== expectedCrc) {
                throw new Error(`ZIP CRC-32 mismatch for ${safeRel}`);
            }

            const targetPath = path.resolve(resolvedRoot, ...safeRel.split('/'));
            if (!targetPath.startsWith(rootWithSep)) {
                throw new Error(`ZIP path escape blocked: ${safeRel}`);
            }

            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, content);
            fileCount += 1;
            if (safeRel === 'index.html') hasIndexHtml = true;
        }

        if (!hasIndexHtml) {
            throw new Error('ZIP missing index.html');
        }

        // Atomik oda geçişi: yarıda çökme / disk dolmasında geri dönüş slotu bozulmaz!
        fs.rmSync(backupDir, { recursive: true, force: true });
        if (fs.existsSync(destDir)) {
            fs.renameSync(destDir, backupDir);
        }
        try {
            fs.renameSync(stageDir, destDir);
        } catch (renameErr) {
            if (fs.existsSync(backupDir) && !fs.existsSync(destDir)) {
                try { fs.renameSync(backupDir, destDir); } catch { /* ignore */ }
            }
            throw renameErr;
        }
        fs.rmSync(backupDir, { recursive: true, force: true });
        return { fileCount, totalExtracted, sha256: actualSha };
    } catch (err) {
        fs.rmSync(stageDir, { recursive: true, force: true });
        throw err;
    }
}

function httpsGetBuffer(rawUrl, allowedHosts, maxBytes, headers = {}, redirectsLeft = MAX_REDIRECTS, requiredPathPrefix = '') {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = new URL(rawUrl);
        } catch (err) {
            reject(err);
            return;
        }
        if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname.toLowerCase())) {
            reject(new Error(`Blocked untrusted OTA host: ${rawUrl}`));
            return;
        }
        if (requiredPathPrefix) {
            const lowerPath = parsed.pathname.toLowerCase();
            if (!parsed.pathname.startsWith(requiredPathPrefix) || lowerPath.includes('..') || lowerPath.includes('%2e%2e') || parsed.pathname.includes('\\')) {
                reject(new Error(`Blocked untrusted OTA path: ${rawUrl}`));
                return;
            }
        }
        let settled = false;
        const finishErr = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(wallTimer);
            reject(err);
        };
        const req = https.get(parsed, { headers, timeout: REQUEST_TIMEOUT_MS }, (res) => {
            const code = res.statusCode || 0;
            if (code >= 300 && code < 400 && res.headers.location) {
                res.resume();
                clearTimeout(wallTimer);
                if (redirectsLeft <= 0) {
                    finishErr(new Error('Too many OTA redirects'));
                    return;
                }
                const nextUrl = new URL(res.headers.location, parsed).toString();
                settled = true;
                resolve(httpsGetBuffer(nextUrl, allowedHosts, maxBytes, headers, redirectsLeft - 1, requiredPathPrefix));
                return;
            }
            if (code < 200 || code >= 300) {
                res.resume();
                finishErr(new Error(`HTTP ${code} from ${parsed.hostname}`));
                return;
            }
            const chunks = [];
            let received = 0;
            res.on('data', (chunk) => {
                received += chunk.length;
                if (received > maxBytes) {
                    req.destroy(new Error(`OTA response exceeded ${maxBytes} bytes`));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                if (settled) return;
                settled = true;
                clearTimeout(wallTimer);
                resolve(Buffer.concat(chunks));
            });
            res.on('error', finishErr);
        });
        // Gerçek toplam süre sınırı (yavaş damlayan / stall HTTP yanıtları için)
        const wallTimer = setTimeout(() => {
            req.destroy(new Error('OTA wall-clock request timeout'));
        }, REQUEST_TIMEOUT_MS);
        req.on('timeout', () => {
            req.destroy(new Error('OTA request timeout'));
        });
        req.on('error', finishErr);
    });
}

function createPcWebBundleUpdater({ userDataPath, bundledIndexPath, appVersion, nativeVersionCode, log, onUpdateReady }) {
    const logger = log || console;
    const baseDir = path.join(userDataPath, 'web-ota');
    const statePath = path.join(baseDir, 'state.json');
    const slotDir = (slot) => path.join(baseDir, slot);
    const slotIndexFile = (slot) => path.join(slotDir(slot), 'index.html');
    const hasValidSlotDir = (slot) => {
        if (slot !== SLOT_BLUE && slot !== SLOT_GREEN) return false;
        try {
            const stat = fs.statSync(slotIndexFile(slot));
            return stat.isFile() && stat.size > 200;
        } catch {
            return false;
        }
    };

    const readState = () => {
        try {
            const raw = fs.readFileSync(statePath, 'utf8');
            return normalizeState(JSON.parse(raw));
        } catch {
            return createEmptyState();
        }
    };

    const saveState = (nextState) => {
        fs.mkdirSync(baseDir, { recursive: true });
        const tmp = `${statePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(nextState, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, statePath);
    };

    let state = readState();
    let bootResolved = false;
    let checkInFlight = null;
    let initialTimer = null;
    let periodicTimer = null;
    let stopped = false;

    const getStatus = () => ({
        activeSlot: state.activeSlot,
        activeVersion: isUsingOtaSlot(state) && state.activeVersion ? state.activeVersion : appVersion,
        bundledVersion: appVersion,
        nativeVersionCode,
        pendingSlot: state.pendingSlot,
        pendingVersion: state.pendingVersion,
        hasPendingUpdate: Boolean(state.pendingSlot && hasValidSlotDir(state.pendingSlot)),
        activeConfirmed: state.activeConfirmed,
    });

    const resolveStartUrl = () => {
        if (!bootResolved) {
            bootResolved = true;
            let dirty = applyNewBinaryReset(state, appVersion, nativeVersionCode);
            const action = resolveOnBoot(state, hasValidSlotDir);
            dirty = true;
            if (dirty) saveState(state);
            logger.info(`[PC-WebOTA] Boot resolved -> ${action} (slot=${state.activeSlot}, version=${getStatus().activeVersion})`);
        }
        if (isUsingOtaSlot(state) && hasValidSlotDir(state.activeSlot)) {
            return pathToFileURL(slotIndexFile(state.activeSlot)).href;
        }
        return pathToFileURL(bundledIndexPath).href;
    };

    const confirmActiveSlot = () => {
        if (markConfirmed(state)) {
            saveState(state);
            logger.info(`[PC-WebOTA] Active OTA slot confirmed: ${state.activeSlot} (v${state.activeVersion})`);
            return true;
        }
        return false;
    };

    const rollbackActiveSlot = (reason) => {
        const res = rollbackOnFailure(state, reason, hasValidSlotDir(state.prevSlot));
        if (res.rolledBack) {
            saveState(state);
            logger.warn(`[PC-WebOTA] ${res.action}`);
        }
        return {
            rolledBack: res.rolledBack,
            action: res.action,
            startUrl: isUsingOtaSlot(state) && hasValidSlotDir(state.activeSlot)
                ? pathToFileURL(slotIndexFile(state.activeSlot)).href
                : pathToFileURL(bundledIndexPath).href,
        };
    };

    const fetchRemoteManifest = async () => {
        try {
            const buf = await httpsGetBuffer(
                SUPABASE_RELEASES_URL,
                new Set([SUPABASE_HOST]),
                64 * 1024,
                { apikey: SUPABASE_ANON_KEY, Accept: 'application/json' }
            );
            const parsed = parseManifestJson(buf.toString('utf8'));
            if (parsed) return parsed;
        } catch (err) {
            logger.warn(`[PC-WebOTA] Supabase manifest check failed, falling back: ${err?.message || err}`);
        }
        const fbBuf = await httpsGetBuffer(MANIFEST_URL, TRUSTED_HOSTS, 64 * 1024, { Accept: 'application/json' });
        return parseManifestJson(fbBuf.toString('utf8'));
    };

    const checkNow = async () => {
        if (stopped) return getStatus();
        // Aktif OTA odası henüz onaylanmadıysa geri dönüş (prevSlot) odasını ASLA üzerine yazma!
        if (isUsingOtaSlot(state) && !state.activeConfirmed) {
            logger.info('[PC-WebOTA] Active OTA slot still unconfirmed; deferring background check to protect rollback slot.');
            return getStatus();
        }
        if (checkInFlight) return checkInFlight;

        checkInFlight = (async () => {
            try {
                const remote = await fetchRemoteManifest();
                if (!remote) return getStatus();

                const targetSlot = pickInactiveSlot(state);
                const action = resolveRemoteAction(
                    state,
                    remote,
                    nativeVersionCode,
                    appVersion,
                    hasValidSlotDir(targetSlot)
                );

                if (action === 'BLOCKED_INCOMPATIBLE_NATIVE') {
                    logger.warn(`[PC-WebOTA] v${remote.versionName} requires nativeCode>=${remote.minNativeVersionCode} (current=${nativeVersionCode}); skipped.`);
                    return getStatus();
                }
                if (action === 'SKIP_REJECTED') {
                    logger.warn(`[PC-WebOTA] Skipping previously rejected SHA-256 for v${remote.versionName}`);
                    return getStatus();
                }
                if (action !== 'DOWNLOAD_TO_INACTIVE') {
                    return getStatus();
                }

                logger.info(`[PC-WebOTA] Downloading v${remote.versionName} (${remote.size} B) into inactive slot '${targetSlot}'...`);
                const zipBuf = await httpsGetBuffer(remote.bundleUrl, TRUSTED_HOSTS, MAX_BUNDLE_BYTES, {}, MAX_REDIRECTS, TRUSTED_BUNDLE_PREFIX);
                const extractResult = extractZipSafely(zipBuf, slotDir(targetSlot), remote.sha256);

                state.pendingSlot = targetSlot;
                state.pendingVersion = remote.versionName;
                state.pendingSha256 = remote.sha256;
                saveState(state);

                logger.info(`[PC-WebOTA] Ready in '${targetSlot}': v${remote.versionName} (${extractResult.fileCount} files, SHA-256 verified)`);
                if (typeof onUpdateReady === 'function') {
                    try { onUpdateReady(getStatus()); } catch { /* ignore */ }
                }
            } catch (err) {
                logger.warn(`[PC-WebOTA] Check/download warning: ${err?.message || err}`);
            } finally {
                checkInFlight = null;
            }
            return getStatus();
        })();

        return checkInFlight;
    };

    const applyPendingNow = () => {
        if (!state.pendingSlot || !hasValidSlotDir(state.pendingSlot)) {
            return { applied: false, startUrl: null, status: getStatus() };
        }
        const action = resolveOnBoot(state, hasValidSlotDir);
        saveState(state);
        logger.info(`[PC-WebOTA] Applied pending slot on user request -> ${action}`);
        return {
            applied: isUsingOtaSlot(state) && hasValidSlotDir(state.activeSlot),
            startUrl: isUsingOtaSlot(state) && hasValidSlotDir(state.activeSlot)
                ? pathToFileURL(slotIndexFile(state.activeSlot)).href
                : pathToFileURL(bundledIndexPath).href,
            status: getStatus(),
        };
    };

    const startBackgroundPolling = () => {
        stop();
        stopped = false;
        initialTimer = setTimeout(() => {
            initialTimer = null;
            void checkNow();
        }, INITIAL_CHECK_DELAY_MS);
        periodicTimer = setInterval(() => {
            void checkNow();
        }, PERIODIC_CHECK_INTERVAL_MS);
    };

    const stop = () => {
        stopped = true;
        if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
        if (periodicTimer) { clearInterval(periodicTimer); periodicTimer = null; }
    };

    return {
        resolveStartUrl,
        getStatus,
        checkNow,
        applyPendingNow,
        confirmActiveSlot,
        rollbackActiveSlot,
        startBackgroundPolling,
        stop,
    };
}

module.exports = {
    SLOT_BLUE,
    SLOT_GREEN,
    SLOT_BUNDLED,
    MAX_BUNDLE_BYTES,
    MAX_EXTRACTED_BYTES,
    MAX_ZIP_ENTRIES,
    MAX_UNCONFIRMED_BOOTS,
    compareSemver,
    isTrustedBundleUrl,
    parseManifestJson,
    createEmptyState,
    normalizeState,
    applyNewBinaryReset,
    resolveOnBoot,
    rollbackOnFailure,
    markConfirmed,
    resolveRemoteAction,
    sanitizeZipEntryPath,
    extractZipSafely,
    createPcWebBundleUpdater,
};
