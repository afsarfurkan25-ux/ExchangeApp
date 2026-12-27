import { config, SYMBOL_MAP } from '../config.js';
import { log } from '../logger.js';
import { normalizeBatch } from '../normalize.js';

export const SOURCE_NAME = 'altinapi-rest';

const TARGET_UPSTREAM_SYMBOLS = new Set(
    (config.onlySymbols || ['HAS', 'ONS'])
        .map((sym) => SYMBOL_MAP[sym]?.upstream)
        .filter(Boolean)
);

/**
 * Yedek kaynak: aynı sağlayıcının REST ucu.
 * Starter (REST-only) modda öncelik 0 olarak doğrudan çalışır; Socket modunda
 * socket kopuk veya devresi açıkken devreye girer.
 * Header adı deneyerek doğrulandı: X-API-Key (Bearer/apikey 401 veriyor).
 */
export function createRestSource({ onQuotes, onFailure, onSuccess, shouldPoll }) {
    let timer = null;
    let nextAllowedAt = 0;
    let inFlight = false;
    let stopped = false;

    const poll = async () => {
        if (stopped || inFlight || !shouldPoll()) return;
        if (Date.now() < nextAllowedAt) return;

        inFlight = true;
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 10_000);
        try {
            // Canlı doğrulama: ALTIN (HAS) 'GRAM ALTIN' kategorisinde, XAUUSD (ONS) 'MADEN' kategorisindedir.
            // Starter (30 istek/dk) kotasını korumak için ikisini TEK istekte /api/v1/prices ile çekeriz.
            const res = await fetch(`${config.altinapi.url}/api/v1/prices`, {
                headers: { 'X-API-Key': config.altinapi.key },
                signal: controller.signal,
            });

            // Rate-limit koruması (Ücretsiz Deneme 1000/ay veya Starter 30/dk sınırına yaklaşıldığında 429'u önle)
            const remainingHdr = res.headers.get('x-ratelimit-remaining');
            const resetHdr = res.headers.get('x-ratelimit-reset');
            if (res.status === 429) {
                const resetSec = Number(resetHdr);
                const waitMs = Number.isFinite(resetSec) && resetSec > 1e9
                    ? Math.max(5_000, resetSec * 1000 - Date.now())
                    : 60_000;
                nextAllowedAt = Date.now() + Math.min(waitMs, 300_000);
                throw new Error('HTTP 429 Rate Limit');
            }
            if (remainingHdr !== null && Number(remainingHdr) <= 2) {
                nextAllowedAt = Date.now() + 15_000;
            }

            if (!res.ok) throw new Error(`HTTP ${res.status}`);

            const body = await res.json();
            const rows = Array.isArray(body?.data) ? body.data : (Array.isArray(body) ? body : []);
            const filteredRows = TARGET_UPSTREAM_SYMBOLS.size > 0
                ? rows.filter((r) => r && TARGET_UPSTREAM_SYMBOLS.has(r.symbol))
                : rows;
            // Resmi REST yanıtında timestamp_utc / timestamp (epoch ms veya ISO) döner
            const enrichedRows = filteredRows.map((r) => ({
                ...r,
                timestamp: r.timestamp || body?.updatedAt || Date.now(),
            }));
            const { accepted, rejected } = normalizeBatch(enrichedRows, SOURCE_NAME);

            if (accepted.length === 0) throw new Error('kabul edilebilir satır yok');

            if (!stopped) {
                onQuotes(accepted);
                onSuccess();
            }
            if (rejected.length > 0) {
                log.warn(`${SOURCE_NAME}: ${rejected.length} satır reddedildi ->`,
                    rejected.map((r) => `${r.symbol}(${r.reason})`).join(', '));
            }
        } catch (err) {
            if (!stopped) {
                onFailure(err);
            }
        } finally {
            clearTimeout(t);
            inFlight = false;
        }
    };

    return {
        name: SOURCE_NAME,
        priority: 2,
        start: () => {
            stopped = false;
            if (timer) clearInterval(timer);
            poll();
            timer = setInterval(poll, config.restPollMs);
        },
        stop: () => {
            stopped = true;
            if (timer) clearInterval(timer);
            timer = null;
        },
    };
}
