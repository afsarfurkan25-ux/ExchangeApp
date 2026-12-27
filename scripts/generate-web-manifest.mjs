import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseArgs(argv) {
    const opts = {
        distDir: path.join(rootDir, 'dist'),
        zipOut: '',
        manifestOut: '',
        bundleUrl: '',
        slot: 'blue',
        channel: 'public',
        minNativeVersionCode: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--dist' && argv[i + 1]) opts.distDir = path.resolve(argv[++i]);
        else if (arg === '--zip-out' && argv[i + 1]) opts.zipOut = path.resolve(argv[++i]);
        else if (arg === '--manifest-out' && argv[i + 1]) opts.manifestOut = path.resolve(argv[++i]);
        else if (arg === '--bundle-url' && argv[i + 1]) opts.bundleUrl = argv[++i];
        else if (arg === '--slot' && argv[i + 1]) opts.slot = argv[++i].toLowerCase();
        else if (arg === '--channel' && argv[i + 1]) opts.channel = argv[++i].toLowerCase();
        else if (arg === '--min-native-code' && argv[i + 1]) opts.minNativeVersionCode = Number(argv[++i]);
    }
    return opts;
}

// CRC-32 IEEE 802.3 (Java ZipInputStream ve tüm standart ZIP okuyucularla %100 uyumlu)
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

function collectFiles(dir, base = dir, out = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectFiles(full, base, out);
        } else if (entry.isFile()) {
            const relPosix = path.relative(base, full).split(path.sep).join('/');
            if (relPosix.endsWith('.map')) continue;
            if (relPosix.startsWith('indir/')) continue;
            out.push({ full, relPosix });
        }
    }
    return out;
}

// Saf Node.js ZIP oluşturucu: Windows backslash (\) hatasını önler, daima POSIX '/' yolu yazar
function buildZipBuffer(files) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const f of files) {
        const nameBuf = Buffer.from(f.relPosix, 'utf8');
        const raw = fs.readFileSync(f.full);
        const checksum = crc32(raw);
        const deflated = zlib.deflateRawSync(raw, { level: 9 });
        const useDeflate = deflated.length < raw.length;
        const payload = useDeflate ? deflated : raw;
        const method = useDeflate ? 8 : 0;

        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4); // version needed
        lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt16LE(0, 10); // mod time
        lfh.writeUInt16LE(0x5421, 12); // mod date (sabit -> deterministik SHA-256)
        lfh.writeUInt32LE(checksum, 14);
        lfh.writeUInt32LE(payload.length, 18);
        lfh.writeUInt32LE(raw.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        lfh.writeUInt16LE(0, 28);

        localParts.push(lfh, nameBuf, payload);

        const cdh = Buffer.alloc(46);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(20, 4); // version made by
        cdh.writeUInt16LE(20, 6); // version needed
        cdh.writeUInt16LE(0x0800, 8); // UTF-8
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt16LE(0, 12);
        cdh.writeUInt16LE(0x5421, 14);
        cdh.writeUInt32LE(checksum, 16);
        cdh.writeUInt32LE(payload.length, 20);
        cdh.writeUInt32LE(raw.length, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt16LE(0, 30);
        cdh.writeUInt16LE(0, 32);
        cdh.writeUInt16LE(0, 34);
        cdh.writeUInt16LE(0, 36);
        cdh.writeUInt32LE(0, 38);
        cdh.writeUInt32LE(offset, 42);

        centralParts.push(cdh, nameBuf);
        offset += lfh.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

const opts = parseArgs(process.argv.slice(2));
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const gradleText = fs.readFileSync(path.join(rootDir, 'android', 'app', 'build.gradle'), 'utf8');
const codeMatch = gradleText.match(/versionCode\s+(\d+)/);

const versionName = String(pkg.version || '1.0.0').trim();
const versionCode = codeMatch ? Number(codeMatch[1]) : 1;
if (!/^\d+\.\d+\.\d+$/.test(versionName)) {
    console.error(`[web-manifest] Geçersiz sürüm formatı: ${versionName}`);
    process.exit(1);
}
if (opts.slot !== 'blue' && opts.slot !== 'green') {
    console.error(`[web-manifest] Geçersiz --slot değeri: '${opts.slot}' (blue|green olmalı)`);
    process.exit(1);
}
if (opts.channel !== 'staged' && opts.channel !== 'public') {
    console.error(`[web-manifest] Geçersiz --channel değeri: '${opts.channel}' (staged|public olmalı)`);
    process.exit(1);
}
const defaultNativeCode = Number.isInteger(Number(pkg.kurmatikNativeVersionCode)) && Number(pkg.kurmatikNativeVersionCode) > 0
    ? Number(pkg.kurmatikNativeVersionCode)
    : versionCode;
if (opts.minNativeVersionCode !== null && (!Number.isInteger(opts.minNativeVersionCode) || opts.minNativeVersionCode <= 0)) {
    console.error(`[web-manifest] Geçersiz --min-native-code değeri: ${opts.minNativeVersionCode}`);
    process.exit(1);
}
const minNativeVersionCode = opts.minNativeVersionCode !== null ? opts.minNativeVersionCode : defaultNativeCode;

if (!fs.existsSync(path.join(opts.distDir, 'index.html'))) {
    console.error(`[web-manifest] index.html bulunamadı: ${opts.distDir}`);
    process.exit(1);
}

const zipOut = opts.zipOut || path.join('C:\\KurmatikWeb\\indir\\web-releases', `v${versionName}`, 'web-bundle.zip');
const manifestOut = opts.manifestOut || path.join('C:\\KurmatikWeb\\indir', 'web-latest.json');
const bundleUrl = opts.bundleUrl || `https://kurmatik.net/indir/web-releases/v${versionName}/web-bundle.zip`;
if (!/^https:\/\/(www\.)?kurmatik\.net\/indir\/web-releases\/.*\.zip$/i.test(bundleUrl) || bundleUrl.includes('..') || bundleUrl.includes('\\')) {
    console.error(`[web-manifest] Güvenilmeyen --bundle-url: ${bundleUrl}`);
    process.exit(1);
}

const files = collectFiles(opts.distDir);
if (!files.some((f) => f.relPosix === 'index.html')) {
    console.error('[web-manifest] Paket içinde index.html eksik.');
    process.exit(1);
}

const zipBuf = buildZipBuffer(files);
const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;
if (zipBuf.length <= 0 || zipBuf.length > MAX_BUNDLE_BYTES) {
    console.error(`[web-manifest] ZIP boyutu sınır dışı: ${zipBuf.length} B (max ${MAX_BUNDLE_BYTES} B)`);
    process.exit(1);
}
const sha256 = crypto.createHash('sha256').update(zipBuf).digest('hex');

fs.mkdirSync(path.dirname(zipOut), { recursive: true });
const zipTmp = `${zipOut}.tmp`;
fs.writeFileSync(zipTmp, zipBuf);
fs.renameSync(zipTmp, zipOut);

const manifest = {
    versionName,
    versionCode,
    minNativeVersionCode,
    slot: opts.slot,
    channel: opts.channel,
    bundleUrl,
    sha256,
    size: zipBuf.length,
    fileCount: files.length,
    releasedAt: new Date().toISOString(),
};

fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
const manifestTmp = `${manifestOut}.tmp`;
fs.writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
fs.renameSync(manifestTmp, manifestOut);

console.log(`[web-manifest] ZIP -> ${zipOut} (${zipBuf.length} B, ${files.length} dosya, SHA-256: ${sha256})`);
console.log(`[web-manifest] Manifest -> ${manifestOut} (v${versionName}, slot=${manifest.slot}, channel=${manifest.channel}, minNative=${minNativeVersionCode})`);
