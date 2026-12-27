import { config } from './config.js';
import { log, logThrottled } from './logger.js';

/**
 * Kaynak kaydı + son değerler.
 *
 * Kurallar:
 *  - Her kaynağın bir önceliği var (küçük sayı = tercihli).
 *  - Düşük öncelikli bir kaynağın değeri, ancak daha tercihli kaynağın o sembol
 *    için değeri bayatladıysa (veya devresi açıksa) kabul edilir.
 *  - Ardışık hata veren kaynağın devresi artan gecikmeyle açılır; her turda
 *    yeniden denenmez.
 *  - Önceki değere göre aşırı sıçrayan kota reddedilir.
 */
export class Registry {
    constructor() {
        /** @type {Map<string, {name: string, priority: number, failures: number, openUntil: number}>} */
        this.sources = new Map();
        /** @type {Map<string, object>} kanonik sembol -> son kabul edilen kota */
        this.latest = new Map();
        /** @type {Set<string>} son yazmadan beri değişen semboller */
        this.dirty = new Set();
        /** @type {Map<string, {ask: number, count: number}>} hafta sonu/tatil >%15 piyasa boşluğu doğrulama sayacı */
        this.gapConfirmations = new Map();
    }

    register(name, priority) {
        this.sources.set(name, { name, priority, failures: 0, openUntil: 0 });
    }

    isCircuitOpen(name) {
        const s = this.sources.get(name);
        return !!s && s.openUntil > Date.now();
    }

    reportSuccess(name) {
        const s = this.sources.get(name);
        if (!s) return;
        if (s.failures > 0) log.info(`Kaynak toparlandı: ${name} (${s.failures} hatadan sonra)`);
        s.failures = 0;
        s.openUntil = 0;
    }

    /** Ardışık hatada 30sn -> 1dk -> 2dk -> 5dk (üst sınır) bekletir. */
    reportFailure(name, err) {
        const s = this.sources.get(name);
        if (!s) return;
        s.failures += 1;
        const backoffs = [30_000, 60_000, 120_000, 300_000];
        const wait = backoffs[Math.min(s.failures - 1, backoffs.length - 1)];
        s.openUntil = Date.now() + wait;
        log.warn(`Kaynak hatası: ${name} (${s.failures}. kez) -> ${wait / 1000}sn bekletiliyor.`, err?.message ?? err);
    }

    /**
     * Bu kaynağın bu sembol için yazma hakkı var mı?
     * Daha tercihli bir kaynak taze veri veriyorsa hayır.
     */
    canWrite(symbol, sourceName) {
        const incoming = this.sources.get(sourceName);
        if (!incoming) return false;

        const current = this.latest.get(symbol);
        if (!current) return true;

        const holder = this.sources.get(current.source);
        if (!holder || holder.priority >= incoming.priority) return true;

        // Tercihli kaynak elinde tutuyor: yalnızca bayatladıysa veya devresi açıksa devral
        const age = Date.now() - new Date(current.received_at).getTime();
        return age > config.staleMs || this.isCircuitOpen(holder.name);
    }

    /** @returns {boolean} kota kabul edildiyse true */
    accept(quote) {
        if (!quote || typeof quote !== 'object') return false;
        if (!Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) || quote.bid <= 0 || quote.ask < quote.bid) {
            return false;
        }
        if (!this.canWrite(quote.symbol, quote.source)) return false;

        const nowIso = new Date().toISOString();
        const prev = this.latest.get(quote.symbol);
        if (prev) {
            const prevAgeMs = Date.now() - new Date(prev.received_at).getTime();
            const isBaselineExpired = prev.is_stale === true || prevAgeMs > config.staleMs * 5;
            const jumpPct = Math.abs((quote.ask - prev.ask) / prev.ask) * 100;

            if (jumpPct > config.maxJumpPct) {
                // Piyasa hafta sonu / Merkez Bankası kararı sonrası gerçekten >%15 boşlukla (gap) açıldıysa
                // eski bayat fiyata sonsuza dek kilitlenmemek için 3 ardışık tutarlı kotada yeni tabanı kabul et.
                if (isBaselineExpired) {
                    const pending = this.gapConfirmations.get(quote.symbol);
                    if (pending && Math.abs((quote.ask - pending.ask) / pending.ask) * 100 <= 2) {
                        pending.count += 1;
                        pending.ask = quote.ask;
                    } else {
                        this.gapConfirmations.set(quote.symbol, { ask: quote.ask, count: 1 });
                    }
                    if ((this.gapConfirmations.get(quote.symbol)?.count ?? 0) < 3) {
                        logThrottled(`jump:${quote.symbol}`, 30_000, () =>
                            log.warn(`Beklemede ${quote.symbol}: %${jumpPct.toFixed(1)} piyasa boşluğu doğrulanıyor`)
                        );
                        return false;
                    }
                    log.info(`Piyasa açılış boşluğu doğrulandı ${quote.symbol}: ${prev.ask} -> ${quote.ask}`);
                    this.gapConfirmations.delete(quote.symbol);
                } else {
                    logThrottled(`jump:${quote.symbol}`, 30_000, () =>
                        log.warn(`Reddedildi ${quote.symbol}: %${jumpPct.toFixed(1)} sıçrama (${prev.ask} -> ${quote.ask}, kaynak ${quote.source})`)
                    );
                    return false;
                }
            } else {
                this.gapConfirmations.delete(quote.symbol);
            }

            if (prev.source !== quote.source) {
                log.info(`Kaynak değişti ${quote.symbol}: ${prev.source} -> ${quote.source}`);
            }
            // Değer ve bayatlık aynıysa DB yazması tetikleme AMA received_at, source ve change_pct alanlarını tazele!
            // Aksi halde fiyatı 60 sn sabit kalan canlı sembol yanlışlıkla is_stale=true/false dalgalanmasına girer.
            if (prev.bid === quote.bid && prev.ask === quote.ask && prev.is_stale === quote.is_stale) {
                prev.received_at = nowIso;
                prev.source = quote.source;
                if (quote.fetched_at) prev.fetched_at = quote.fetched_at;
                if (quote.change_pct !== undefined && quote.change_pct !== null) {
                    prev.change_pct = quote.change_pct;
                }
                return false;
            }
        }

        this.latest.set(quote.symbol, { ...quote, received_at: nowIso });
        this.dirty.add(quote.symbol);
        return true;
    }

    /** Son yazmadan beri değişenleri verir ve işareti temizler. */
    drainDirty() {
        const out = [];
        for (const symbol of this.dirty) {
            const q = this.latest.get(symbol);
            if (q) {
                const { received_at, ...row } = q;
                out.push({ ...row, updated_at: new Date().toISOString() });
            }
        }
        this.dirty.clear();
        return out;
    }

    /** Belirlenen bayatlık süresini aşan kotaları otomatik bayat (is_stale=true) işaretler. */
    markAgedQuotesStale(now = Date.now()) {
        let marked = 0;
        for (const [symbol, q] of this.latest.entries()) {
            if (!q.is_stale) {
                const age = now - new Date(q.received_at).getTime();
                if (age > config.staleMs) {
                    this.latest.set(symbol, { ...q, is_stale: true });
                    this.dirty.add(symbol);
                    marked += 1;
                }
            }
        }
        return marked;
    }

    /** İzleme için özet. */
    summary() {
        const bySource = {};
        for (const q of this.latest.values()) bySource[q.source] = (bySource[q.source] ?? 0) + 1;
        const stale = [...this.latest.values()].filter((q) => q.is_stale).length;
        return { semboller: this.latest.size, bayat: stale, kaynaklar: bySource };
    }
}
