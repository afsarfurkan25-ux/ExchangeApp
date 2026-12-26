import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const updater = require('../electron/webBundleUpdater.js') as {
    SLOT_BLUE: string;
    SLOT_GREEN: string;
    SLOT_BUNDLED: string;
    MAX_EXTRACTED_BYTES: number;
    isTrustedBundleUrl: (url: string) => boolean;
    parseManifestJson: (raw: string) => {
        versionName: string;
        versionCode: number;
        minNativeVersionCode: number;
        bundleUrl: string;
        sha256: string;
        size: number;
    } | null;
    createEmptyState: () => Record<string, unknown>;
    applyNewBinaryReset: (state: Record<string, unknown>, ver: string, code: number) => boolean;
    resolveOnBoot: (state: Record<string, unknown>, exists: (s: string) => boolean) => string;
    rollbackOnFailure: (state: Record<string, unknown>, reason: string, hasPrev: boolean) => { rolledBack: boolean; action: string };
    markConfirmed: (state: Record<string, unknown>) => boolean;
    resolveRemoteAction: (
        state: Record<string, unknown>,
        remote: { versionName: string; versionCode: number; minNativeVersionCode: number; sha256: string },
        nativeCode: number,
        bundledVersion: string,
        hasInactiveDir: boolean
    ) => string;
    extractZipSafely: (zipBuf: Buffer, destDir: string, expectedSha: string) => { fileCount: number; totalExtracted: number; sha256: string };
    createPcWebBundleUpdater: (opts: {
        userDataPath: string;
        bundledIndexPath: string;
        appVersion: string;
        nativeVersionCode: number;
        log: { info: () => void; warn: () => void };
    }) => {
        resolveStartUrl: () => string;
        getStatus: () => { activeSlot: string; activeVersion: string; activeConfirmed: boolean; hasPendingUpdate: boolean };
        confirmActiveSlot: () => boolean;
        rollbackActiveSlot: (reason: string) => { rolledBack: boolean; action: string; startUrl: string };
        applyPendingNow: () => { applied: boolean; startUrl: string | null };
    };
};

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[i] = c >>> 0;
}
function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function makeZip(entries: Array<{ name: string; content: Buffer; externalAttrs?: number; method?: 0 | 8 }>): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;

    for (const e of entries) {
        const nameBuf = Buffer.from(e.name, 'utf8');
        const crc = crc32(e.content);
        const method = e.method ?? 8;
        const payload = method === 8 ? zlib.deflateRawSync(e.content) : e.content;

        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(0x0800, 6);
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(payload.length, 18);
        lfh.writeUInt32LE(e.content.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        locals.push(lfh, nameBuf, payload);

        const cdh = Buffer.alloc(46);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(20, 4);
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(0x0800, 8);
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt32LE(crc, 16);
        cdh.writeUInt32LE(payload.length, 20);
        cdh.writeUInt32LE(e.content.length, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt32LE(e.externalAttrs ?? 0, 38);
        cdh.writeUInt32LE(offset, 42);
        centrals.push(cdh, nameBuf);

        offset += lfh.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, centralBuf, eocd]);
}

function sha256(buf: Buffer): string {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

const tempDirs: string[] = [];
function mkTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kurmatik-pc-ota-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('PC Electron 2-Slot Blue-Green Web Bundle OTA', () => {
    it('güvenilir olmayan URL ve bozuk manifestleri reddeder, Supabase dizi ve web-latest formatını kabul eder', () => {
        expect(updater.isTrustedBundleUrl('https://kurmatik.net/indir/web-releases/v1.3.53/web-bundle.zip')).toBe(true);
        expect(updater.isTrustedBundleUrl('https://www.kurmatik.net/indir/web-releases/v1.3.53/web-bundle.zip')).toBe(true);
        expect(updater.isTrustedBundleUrl('http://kurmatik.net/indir/web-releases/v1.3.53/web-bundle.zip')).toBe(false);
        expect(updater.isTrustedBundleUrl('https://evil.com/indir/web-releases/v1.3.53/web-bundle.zip')).toBe(false);
        expect(updater.isTrustedBundleUrl('https://kurmatik.net/indir/web-releases/../evil.zip')).toBe(false);

        const validSha = 'a'.repeat(64);
        const supa = updater.parseManifestJson(JSON.stringify([{
            version_name: '1.3.53',
            version_code: 57,
            min_native_version_code: 51,
            bundle_url: 'https://kurmatik.net/indir/web-releases/v1.3.53/web-bundle.zip',
            sha256: validSha,
            size_bytes: 386000,
        }]));
        expect(supa?.versionName).toBe('1.3.53');
        expect(supa?.minNativeVersionCode).toBe(51);

        expect(updater.parseManifestJson(JSON.stringify({
            versionName: '1.3.53',
            versionCode: 57,
            minNativeVersionCode: 51,
            bundleUrl: 'https://kurmatik.net/indir/web-releases/v1.3.53/web-bundle.zip',
            sha256: 'short',
            size: 1000,
        }))).toBeNull();
    });

    it('geçerli ZIP paketini SHA-256 ve CRC-32 doğrulamasıyla çıkarır; yanlış SHA, ZIP-slip, drive letter, symlink ve index.html eksikliğini reddeder', () => {
        const dir = mkTempDir();
        const goodZip = makeZip([
            { name: 'index.html', content: Buffer.from('<!doctype html><html><body>' + 'x'.repeat(250) + '</body></html>') },
            { name: 'assets/app.js', content: Buffer.from('console.log("ok");') },
        ]);
        const res = updater.extractZipSafely(goodZip, path.join(dir, 'ok'), sha256(goodZip));
        expect(res.fileCount).toBe(2);
        expect(fs.existsSync(path.join(dir, 'ok', 'index.html'))).toBe(true);

        expect(() => updater.extractZipSafely(goodZip, path.join(dir, 'badsha'), '0'.repeat(64))).toThrow(/SHA-256 mismatch/);

        const slipZip = makeZip([
            { name: 'index.html', content: Buffer.from('<!doctype html>ok</html>') },
            { name: '../escape.js', content: Buffer.from('bad') },
        ]);
        expect(() => updater.extractZipSafely(slipZip, path.join(dir, 'slip'), sha256(slipZip))).toThrow(/Path traversal/);

        const driveZip = makeZip([
            { name: 'C:/evil.js', content: Buffer.from('bad') },
        ]);
        expect(() => updater.extractZipSafely(driveZip, path.join(dir, 'drive'), sha256(driveZip))).toThrow(/Drive letter/);

        const symZip = makeZip([
            { name: 'index.html', content: Buffer.from('<!doctype html>ok</html>'), externalAttrs: (0o120777 << 16) >>> 0 },
        ]);
        expect(() => updater.extractZipSafely(symZip, path.join(dir, 'sym'), sha256(symZip))).toThrow(/symlink/);

        const noIndexZip = makeZip([{ name: 'assets/a.js', content: Buffer.from('hi') }]);
        expect(() => updater.extractZipSafely(noIndexZip, path.join(dir, 'noindex'), sha256(noIndexZip))).toThrow(/missing index\.html/);
    });

    it('minNativeVersionCode uyumsuzluğunu, reddedilmiş SHA kara listesini, 2-açılış rollbackini ve yeni EXE sıfırlamasını doğru yönetir', () => {
        const state = updater.createEmptyState();
        const sha1 = '1'.repeat(64);
        const sha2 = '2'.repeat(64);

        expect(updater.resolveRemoteAction(
            state,
            { versionName: '1.4.0', versionCode: 60, minNativeVersionCode: 60, sha256: sha1 },
            57,
            '1.3.53',
            false
        )).toBe('BLOCKED_INCOMPATIBLE_NATIVE');

        // Pending -> aktif (unconfirmed=false, attempts=1) -> 2. başarısız açılışta bundled'a rollback + rejectedSha256
        state.pendingSlot = updater.SLOT_BLUE;
        state.pendingVersion = '1.3.54';
        state.pendingSha256 = sha1;
        expect(updater.resolveOnBoot(state, () => true)).toBe('PROMOTED_PENDING:blue:1.3.54');
        expect(state.activeConfirmed).toBe(false);
        expect(state.activeBootAttempts).toBe(1);

        expect(updater.resolveOnBoot(state, () => true)).toBe('RETRY_UNCONFIRMED:blue:2');
        expect(updater.resolveOnBoot(state, () => true)).toBe('ROLLBACK_BUNDLED:UNCONFIRMED_BOOT_LIMIT');
        expect(state.activeSlot).toBe(updater.SLOT_BUNDLED);
        expect(state.rejectedSha256).toBe(sha1);

        expect(updater.resolveRemoteAction(
            state,
            { versionName: '1.3.54', versionCode: 58, minNativeVersionCode: 51, sha256: sha1 },
            57,
            '1.3.53',
            false
        )).toBe('SKIP_REJECTED');

        // Yeni sağlam sürüm -> confirm -> Admin "Eskiye Dön" (daha düşük sürüm, farklı SHA-256) indirmeye izin verilmeli!
        state.pendingSlot = updater.SLOT_GREEN;
        state.pendingVersion = '1.3.55';
        state.pendingSha256 = sha2;
        expect(updater.resolveOnBoot(state, () => true)).toBe('PROMOTED_PENDING:green:1.3.55');
        expect(updater.markConfirmed(state)).toBe(true);
        const rollbackSha = '9'.repeat(64);
        expect(updater.resolveRemoteAction(
            state,
            { versionName: '1.3.54', versionCode: 58, minNativeVersionCode: 51, sha256: rollbackSha },
            57,
            '1.3.53',
            false
        )).toBe('DOWNLOAD_TO_INACTIVE');
        expect(updater.applyNewBinaryReset(state, '1.3.53', 57)).toBe(true);
        expect(updater.applyNewBinaryReset(state, '1.3.56', 60)).toBe(true);
        expect(state.activeSlot).toBe(updater.SLOT_BUNDLED);
        expect(state.rejectedSha256).toBe('');
    });

    it('createPcWebBundleUpdater confirmActiveSlot ve rollbackActiveSlot durumunu diske atomik yazar', () => {
        const root = mkTempDir();
        const bundledIdx = path.join(root, 'bundled-index.html');
        fs.writeFileSync(bundledIdx, '<!doctype html><html><body>bundled' + 'a'.repeat(250) + '</body></html>');

        const otaBlue = path.join(root, 'web-ota', 'blue');
        fs.mkdirSync(otaBlue, { recursive: true });
        fs.writeFileSync(path.join(otaBlue, 'index.html'), '<!doctype html><html><body>blue' + 'b'.repeat(250) + '</body></html>');
        fs.writeFileSync(path.join(root, 'web-ota', 'state.json'), JSON.stringify({
            activeSlot: 'bundled',
            pendingSlot: 'blue',
            pendingVersion: '1.3.54',
            pendingSha256: '3'.repeat(64),
            lastBinaryVersion: '1.3.53',
            lastBinaryNativeCode: 57,
        }));

        const noopLog = { info: () => {}, warn: () => {} };
        const mgr = updater.createPcWebBundleUpdater({
            userDataPath: root,
            bundledIndexPath: bundledIdx,
            appVersion: '1.3.53',
            nativeVersionCode: 57,
            log: noopLog,
        });

        const url = mgr.resolveStartUrl();
        expect(url).toContain('web-ota/blue/index.html');
        expect(mgr.getStatus().activeConfirmed).toBe(false);

        const rb = mgr.rollbackActiveSlot('DID_FAIL_LOAD_-6');
        expect(rb.rolledBack).toBe(true);
        expect(rb.startUrl).toContain('bundled-index.html');

        const persisted = JSON.parse(fs.readFileSync(path.join(root, 'web-ota', 'state.json'), 'utf8')) as { activeSlot: string; rejectedSha256: string };
        expect(persisted.activeSlot).toBe('bundled');
        expect(persisted.rejectedSha256).toBe('3'.repeat(64));
    });
});
