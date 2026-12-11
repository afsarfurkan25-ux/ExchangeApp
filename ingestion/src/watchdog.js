import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';
import { log } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workerPath = path.join(__dirname, 'index.js');
const envPath = path.join(__dirname, '..', '.env');

const HEARTBEAT_TIMEOUT_MS = 60_000;
const CHECK_INTERVAL_MS = 10_000;
const MAX_RSS_MB = 512;
const HEALTHY_UPTIME_MS = 60_000;
const BACKOFF_STEPS_MS = [2000, 5000, 10_000, 20_000, 30_000];

let child = null;
let lastHeartbeat = 0;
let startedAt = 0;
let consecutiveCrashes = 0;
let shuttingDown = false;
let restartTimer = null;
let killingPid = null;

function hasRequiredEnv() {
    if (fs.existsSync(envPath)) {
        const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
        for (const [k, v] of Object.entries(parsed)) {
            if (v) process.env[k] = v;
        }
    }
    const url = process.env.SUPABASE_URL;
    const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
    const apiKey = process.env.ALTINAPI_KEY;
    return Boolean(url && secret && apiKey);
}

function isProcessRunning(proc) {
    return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

function scheduleRestart(reason) {
    if (shuttingDown || restartTimer) return;
    const delay = BACKOFF_STEPS_MS[Math.min(consecutiveCrashes, BACKOFF_STEPS_MS.length - 1)];
    log.warn(`[Watchdog] İşçi yeniden başlatılacak (${reason}) — ${delay / 1000} sn bekleniyor (deneme #${consecutiveCrashes + 1})...`);
    restartTimer = setTimeout(() => {
        restartTimer = null;
        spawnWorker();
    }, delay);
}

function killStuckWorker(reason) {
    if (!child || killingPid === child.pid) return;
    const target = child;
    killingPid = target.pid;
    log.error(`[Watchdog] ${reason} — işçi sonlandırılıyor (PID ${target.pid})...`);
    try {
        if (target.connected) {
            target.send({ type: 'shutdown' });
        } else {
            target.kill('SIGTERM');
        }
    } catch {
        try { target.kill('SIGTERM'); } catch { /* ignore */ }
    }
    setTimeout(() => {
        try {
            // Node.js'te target.killed sinyal gönderildiği an true olur; gerçek çıkış için exitCode/signalCode kontrol edilir
            if (isProcessRunning(target)) {
                target.kill('SIGKILL');
            }
        } catch { /* ignore */ }
    }, 5000);
}

function spawnWorker() {
    if (shuttingDown) return;

    if (!hasRequiredEnv()) {
        log.warn('[Watchdog] ingestion/.env içinde SUPABASE_SECRET_KEY veya ALTINAPI_KEY henüz tanımlı değil. 15 sn sonra tekrar kontrol edilecek...');
        restartTimer = setTimeout(() => {
            restartTimer = null;
            spawnWorker();
        }, 15_000);
        return;
    }

    startedAt = Date.now();
    lastHeartbeat = Date.now();
    killingPid = null;

    log.info('[Watchdog] Ingestion işçisi başlatılıyor...');
    child = fork(workerPath, [], {
        env: { ...process.env },
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    });

    child.on('message', (msg) => {
        if (msg && msg.type === 'heartbeat') {
            lastHeartbeat = Date.now();
            if (typeof msg.rssMb === 'number' && msg.rssMb > MAX_RSS_MB) {
                killStuckWorker(`Bellek sınırı aşıldı (${msg.rssMb.toFixed(0)} MB > ${MAX_RSS_MB} MB)`);
            }
        }
    });

    child.on('exit', (code, signal) => {
        const uptime = Date.now() - startedAt;
        child = null;
        killingPid = null;
        if (shuttingDown) {
            log.info('[Watchdog] İşçi temiz şekilde kapandı.');
            process.exit(0);
        }
        if (uptime >= HEALTHY_UPTIME_MS) {
            consecutiveCrashes = 0;
        } else {
            consecutiveCrashes += 1;
        }
        scheduleRestart(`çıkış kodu=${code ?? 'null'} sinyal=${signal ?? 'yok'}`);
    });
}

const monitorTimer = setInterval(() => {
    if (shuttingDown || !child) return;
    const silenceMs = Date.now() - lastHeartbeat;
    if (silenceMs > HEARTBEAT_TIMEOUT_MS) {
        killStuckWorker(`Kalp atışı ${Math.round(silenceMs / 1000)} sn boyunca alınamadı (donma algılandı)`);
    }
}, CHECK_INTERVAL_MS);

function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(monitorTimer);
    if (restartTimer) clearTimeout(restartTimer);
    log.info(`[Watchdog] ${signal} alındı, servis kapatılıyor...`);
    if (isProcessRunning(child)) {
        const target = child;
        try {
            if (target.connected) target.send({ type: 'shutdown' });
            else target.kill('SIGTERM');
        } catch {
            try { target.kill('SIGTERM'); } catch { /* ignore */ }
        }
        setTimeout(() => {
            try {
                if (isProcessRunning(target)) target.kill('SIGKILL');
            } catch { /* ignore */ }
            process.exit(0);
        }, 5000);
    } else {
        process.exit(0);
    }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

log.info('[Watchdog] 7/24 Self-Healing Kurmatik Ingestion Gözetmeni devrede.');
spawnWorker();
