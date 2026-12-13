import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const gradlePath = path.join(rootDir, 'android', 'app', 'build.gradle');
const apkPath = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(rootDir, 'Kurmatik-Exchange-TV.apk');
const outPath = process.argv[3]
    ? path.resolve(process.argv[3])
    : path.join('C:\\KurmatikWeb\\indir', 'android-latest.json');

if (!fs.existsSync(apkPath)) {
    console.error(`[android-manifest] APK bulunamadı: ${apkPath}`);
    process.exit(1);
}

const gradleText = fs.readFileSync(gradlePath, 'utf8');
const codeMatch = gradleText.match(/versionCode\s+(\d+)/);
const nameMatch = gradleText.match(/versionName\s+"([^"]+)"/);

const versionCode = codeMatch ? Number(codeMatch[1]) : 1;
const versionName = nameMatch ? nameMatch[1].trim() : '1.0.0';

const apkBuffer = fs.readFileSync(apkPath);
const sha256 = crypto.createHash('sha256').update(apkBuffer).digest('hex');

const manifest = {
    versionName,
    versionCode,
    apkUrl: 'https://kurmatik.net/indir/Kurmatik-Exchange-TV.apk',
    sha256,
    size: apkBuffer.length,
    releasedAt: new Date().toISOString(),
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`[android-manifest] Yazıldı -> ${outPath} (v${versionName}, code=${versionCode}, size=${apkBuffer.length})`);
