import http from 'node:http';
import { config } from './config.js';
import { log } from './logger.js';
import { Registry } from './registry.js';
import { createWriter } from './writer.js';
import { createRateSync } from './rateSync.js';
import { createKapalicarsiHasOnsSource } from './sources/kapalicarsiHasOns.js';
import { createSocketSource } from './sources/altinapiSocket.js';
import { createRestSource } from './sources/altinapiRest.js';

const ALLOWED_SYMBOLS = new Set(config.onlySymbols || ['HAS', 'ONS']);
const ALLOWED_CORS_ORIGINS = new Set([
    'https://kurmatik.net',
    'https://www.kurmatik.net',
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:4173',
    'http://127.0.0.1:4173',
    'file://',
    'null',
]);

const registry = new Registry();
const writer = createWriter(registry);
const rateSync = createRateSync(registry);

const startedAt = Date.now();
let lastSocketPayloadAt = Date.now();
let lastAnyQuoteAt = 0;
let shuttingDown = false;

const sendHeartbeat = () => {
    if (typeof process.send === 'function') {
        const rssMb = process.memoryUsage().rss / (1024 * 1024);
        try {
            process.send({ type: 'heartbeat', ts: Date.now(), rssMb, summary: registry.summary() });
        } catch { /* ignore closed IPC */ }
    }
};

// YALNIZCA HAS ALTIN (HAS) ve ONS sembollerini kabul et (%0 marj)
const ingest = (quotes) => {
    let accepted = 0;
    let validSeen = 0;
    for (const q of quotes) {
        if (!ALLOWED_SYMBOLS.has(q.symbol)) continue;
        if (Number.isFinite(q.bid) && Number.isFinite(q.ask) && q.bid > 0 && q.ask >= q.bid) {
            validSeen += 1;
        }
        if (registry.accept(q)) accepted += 1;
    }
    // Piyasa fiyatı >120 sn sabit (flat) kaldığında bile canlı akış devam ettiği için /healthz yanlış 503 döndürmesin!
    if (accepted > 0 || validSeen > 0) {
        lastAnyQuoteAt = Date.now();
    }
    return accepted;
};

// ─── Yedek / Açık Canlı Kaynak: Kapalıçarşı HAS ALTIN + Bankalararası ONS (3 sn) ─
const kapalicarsiSource = createKapalicarsiHasOnsSource({
    onQuotes: ingest,
    onSuccess: () => registry.reportSuccess('kapalicarsi-live'),
    onFailure: (err) => registry.reportFailure('kapalicarsi-live', err),
    shouldPoll: () => !registry.isCircuitOpen('kapalicarsi-live'),
});
kapalicarsiSource.priority = 2;

const sources = [kapalicarsiSource];
let socketSource = null;

// ALTINAPI_KEY tanımlıysa altinapi.com birincil kaynak olur:
// Öncelik 0: altinapi-socket (Pro/Enterprise <1sn WebSocket)
// Öncelik 1: altinapi-rest   (Starter/Free REST API — MADEN: ALTIN & XAUUSD)
// Öncelik 2: kapalicarsi-live (Kesintisiz yedek)
if (config.altinapi.key) {
    if (config.altinapi.useSocket) {
        socketSource = createSocketSource({
            onQuotes: (quotes) => {
                lastSocketPayloadAt = Date.now();
                return ingest(quotes);
            },
            onSuccess: () => registry.reportSuccess('altinapi-socket'),
            onFailure: (err) => registry.reportFailure('altinapi-socket', err),
        });
    }
    const restSource = createRestSource({
        onQuotes: ingest,
        onSuccess: () => registry.reportSuccess('altinapi-rest'),
        onFailure: (err) => registry.reportFailure('altinapi-rest', err),
        shouldPoll: () =>
            !registry.isCircuitOpen('altinapi-rest') && (
                !socketSource ||
                !socketSource.isConnected() ||
                registry.isCircuitOpen('altinapi-socket') ||
                Date.now() - lastSocketPayloadAt > config.staleMs
            ),
    });
    if (socketSource) {
        socketSource.priority = 0;
        restSource.priority = 1;
        sources.unshift(socketSource, restSource);
    } else {
        restSource.priority = 0;
        sources.unshift(restSource);
    }
}

for (const s of sources) registry.register(s.name, s.priority);

log.info('Ingestion servisi başlıyor (Yalnızca HAS ALTIN & ONS — %0 Marj)...');
log.info(`Kaynaklar: ${sources.map((s) => `${s.name}(öncelik ${s.priority})`).join(', ')}`);

sendHeartbeat();
const heartbeatTimer = setInterval(() => {
    const newlyStale = registry.markAgedQuotesStale();
    if (newlyStale > 0) {
        log.warn(`${newlyStale} sembol bayatlık eşiğini (${config.staleMs}ms) aştığı için is_stale=true işaretlendi.`);
    }

    if (socketSource && socketSource.isConnected() && Date.now() - lastSocketPayloadAt > config.staleMs * 2) {
        log.warn('Socket zombi durumda; otomatik yeniden bağlanılıyor...');
        lastSocketPayloadAt = Date.now();
        socketSource.stop();
        socketSource.start();
    }

    sendHeartbeat();
}, 15_000);

for (const s of sources) s.start();
writer.start();
await rateSync.start();

// ─── Yerel HTTP Sunucusu: /healthz ve /api/live-quotes (HAS + ONS, %0 Marj) ─
const healthPort = process.env.HEALTH_PORT !== undefined ? Number(process.env.HEALTH_PORT) : 9090;
const healthHost = process.env.HEALTH_HOST || '127.0.0.1';
let healthServer = null;

function applyCorsHeaders(req, res) {
    const origin = req.headers.origin;
    if (origin && ALLOWED_CORS_ORIGINS.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    } else if (!origin) {
        res.setHeader('Access-Control-Allow-Origin', 'https://kurmatik.net');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.setHeader('Access-Control-Expose-Headers', 'Date');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
}

if (Number.isFinite(healthPort) && healthPort > 0) {
    healthServer = http.createServer((req, res) => {
        applyCorsHeaders(req, res);

        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }

        const pathname = (req.url || '/').split('?')[0];

        if (pathname === '/api/live-quotes') {
            const quotes = [];
            for (const sym of ['HAS', 'ONS']) {
                const q = registry.latest.get(sym);
                if (q) {
                    const { received_at, ...cleanQuote } = q;
                    quotes.push({
                        ...cleanQuote,
                        updated_at: received_at || cleanQuote.fetched_at || new Date().toISOString(),
                    });
                }
            }
            const nowEpochMs = Date.now();
            const cal = config.calibration || {
                hasBidMarkupPct: 0,
                hasAskMarkupPct: 0,
                onsBidMarkupPct: 0,
                onsAskMarkupPct: 0,
            };
            const hasActiveCalibration = Boolean(
                cal.hasBidMarkupPct || cal.hasAskMarkupPct || cal.onsBidMarkupPct || cal.onsAskMarkupPct
            );
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                ok: true,
                serverEpochMs: nowEpochMs,
                marginApplied: hasActiveCalibration,
                calibration: cal,
                onlySymbols: ['HAS', 'ONS'],
                updatedAt: lastAnyQuoteAt > 0 ? new Date(lastAnyQuoteAt).toISOString() : new Date().toISOString(),
                quotes,
            }));
            return;
        }

        if (pathname !== '/healthz' && pathname !== '/health') {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: 'not_found' }));
            return;
        }

        const now = Date.now();
        const quotes = Array.from(registry.latest.values());
        const freshCount = quotes.filter((q) => !q.is_stale).length;
        const graceWarmup = now - startedAt < 45_000;
        const silenceMs = lastAnyQuoteAt > 0 ? now - lastAnyQuoteAt : now - startedAt;
        const healthy = !shuttingDown && (freshCount > 0 || (graceWarmup && quotes.length === 0)) && silenceMs <= 120_000;

        res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
            ok: healthy,
            uptimeSec: Math.round((now - startedAt) / 1000),
            symbolsTotal: quotes.length,
            symbolsFresh: freshCount,
            lastQuoteAgoMs: lastAnyQuoteAt > 0 ? now - lastAnyQuoteAt : null,
            rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
        }));
    });
    let bindAttempts = 0;
    const MAX_BIND_RETRIES = 5;
    const startListening = () => {
        if (shuttingDown || !healthServer) return;
        healthServer.listen(healthPort, healthHost, () => {
            log.info(`Canlı HAS/ONS API aktif: http://${healthHost}:${healthPort}/api/live-quotes`);
        });
    };
    healthServer.on('error', (err) => {
        if (err && err.code === 'EADDRINUSE' && bindAttempts < MAX_BIND_RETRIES) {
            bindAttempts += 1;
            log.warn(`Port ${healthHost}:${healthPort} meşgul (deneme ${bindAttempts}/${MAX_BIND_RETRIES}), 1.5 sn sonra tekrar denenecek...`);
            setTimeout(startListening, 1500);
            return;
        }
        log.error(`Healthz/LiveQuotes sunucusu (${healthHost}:${healthPort}) başlatılamadı:`, err.message);
        process.exit(1);
    });
    startListening();
}

const statusTimer = setInterval(() => {
    log.info('Durum:', JSON.stringify(registry.summary()));
}, config.statusLogMs);

writer.runMaintenanceCleanup();
const cleanupTimer = setInterval(() => {
    writer.runMaintenanceCleanup();
}, 15 * 60 * 1000);

const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} alındı, bekleyen kurlar yazılıp kapatılıyor...`);
    clearInterval(heartbeatTimer);
    clearInterval(statusTimer);
    clearInterval(cleanupTimer);
    if (healthServer) {
        healthServer.close();
        healthServer = null;
    }
    for (const s of sources) s.stop();
    rateSync.stop();
    await writer.stop();
    process.exit(0);
};

process.on('message', (msg) => {
    if (msg && msg.type === 'shutdown') {
        shutdown('IPC:shutdown');
    }
});
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => log.error('Yakalanmamış promise hatası:', err));
process.on('uncaughtException', (err) => {
    log.error('Kritik beklenmeyen hata (Watchdog yeniden başlatacak):', err);
    process.exit(1);
});
