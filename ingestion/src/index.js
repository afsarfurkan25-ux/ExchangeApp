import { config } from './config.js';
import { log } from './logger.js';
import { Registry } from './registry.js';
import { createWriter } from './writer.js';
import { createRateSync } from './rateSync.js';
import { createSocketSource } from './sources/altinapiSocket.js';
import { createRestSource } from './sources/altinapiRest.js';

const registry = new Registry();
const writer = createWriter(registry);       // live_rates: ham piyasa kotaları
const rateSync = createRateSync(registry);   // rates: marj uygulanmış, panoda görünen fiyatlar

let lastSocketPayloadAt = Date.now();

const ingest = (quotes) => {
    let accepted = 0;
    for (const q of quotes) {
        if (registry.accept(q)) accepted += 1;
    }
    return accepted;
};

// ─── Birincil: Socket.IO ─────────────────────────────────────────────────────
const socketSource = createSocketSource({
    onQuotes: (quotes) => {
        lastSocketPayloadAt = Date.now();
        return ingest(quotes);
    },
    onSuccess: () => registry.reportSuccess('altinapi-socket'),
    onFailure: (err) => registry.reportFailure('altinapi-socket', err),
});

// ─── Yedek: REST ─────────────────────────────────────────────────────────────
// Socket bağlıysa, taze veri akıyorsa ve devresi kapalıysa yoklama yapma — boşuna istek.
const restSource = createRestSource({
    onQuotes: ingest,
    onSuccess: () => registry.reportSuccess('altinapi-rest'),
    onFailure: (err) => registry.reportFailure('altinapi-rest', err),
    shouldPoll: () =>
        !socketSource.isConnected() ||
        registry.isCircuitOpen('altinapi-socket') ||
        Date.now() - lastSocketPayloadAt > config.staleMs,
});

const sources = [socketSource, restSource];
for (const s of sources) registry.register(s.name, s.priority);

log.info('Ingestion servisi başlıyor...');
log.info(`Kaynaklar: ${sources.map((s) => `${s.name}(öncelik ${s.priority})`).join(', ')}`);
log.info(`Eşikler: bayat ${config.staleMs}ms, makas %${config.maxSpreadPct}, sıçrama %${config.maxJumpPct}`);

const sure = (ms) => (ms >= 3600000 ? `${ms / 3600000} sa` : ms >= 60000 ? `${ms / 60000} dk` : `${ms / 1000} sn`);
log.info(
    `Aralıklar: REST yoklama ${sure(config.restPollMs)} | live_rates yazma ${sure(config.writeIntervalMs)} | ` +
    `rates yazma ${sure(config.rateSyncMs)} | ayar tazeleme ${sure(config.configRefreshMs)}`
);

for (const s of sources) s.start();
writer.start();
await rateSync.start();

// ─── Self-Healing İç Gözetmen & Watchdog Kalp Atışı ──────────────────────────
const heartbeatTimer = setInterval(() => {
    // 1. Bayatlayan kotaları otomatik işaretle (piyasa kapandığında panolarda sarı rozet yansın)
    const newlyStale = registry.markAgedQuotesStale();
    if (newlyStale > 0) {
        log.warn(`${newlyStale} sembol bayatlık eşiğini (${config.staleMs}ms) aştığı için is_stale=true işaretlendi.`);
    }

    // 2. Zombi TCP soket tespiti: bağlı görünüyor ama 2*staleMs süredir tek paket gelmediyse yeniden bağlan
    if (socketSource.isConnected() && Date.now() - lastSocketPayloadAt > config.staleMs * 2) {
        log.warn('Socket zombi durumda (veri akışı kesildi); otomatik yeniden bağlanılıyor...');
        lastSocketPayloadAt = Date.now();
        socketSource.stop();
        socketSource.start();
    }

    // 3. Üst Watchdog sürecine kalp atışı ve bellek raporu gönder
    if (typeof process.send === 'function') {
        const rssMb = process.memoryUsage().rss / (1024 * 1024);
        process.send({ type: 'heartbeat', ts: Date.now(), rssMb, summary: registry.summary() });
    }
}, 15_000);

// Periyodik durum özeti
const statusTimer = setInterval(() => {
    log.info('Durum:', JSON.stringify(registry.summary()));
}, config.statusLogMs);

const shutdown = async (signal) => {
    log.info(`${signal} alındı, kapatılıyor...`);
    clearInterval(heartbeatTimer);
    clearInterval(statusTimer);
    for (const s of sources) s.stop();
    rateSync.stop();
    await writer.stop();
    process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => log.error('Yakalanmamış promise hatası:', err));
process.on('uncaughtException', (err) => {
    log.error('Kritik beklenmeyen hata (Watchdog yeniden başlatacak):', err);
    process.exit(1);
});
