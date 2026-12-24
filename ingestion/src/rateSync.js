import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';
import { log } from './logger.js';

function fetchWithTimeout(url, options = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    return fetch(url, { ...options, signal: options.signal ?? ctrl.signal }).finally(() => clearTimeout(timer));
}

const supabase = (config.supabaseUrl && config.supabaseKey)
    ? createClient(config.supabaseUrl, config.supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: fetchWithTimeout },
    })
    : null;

const ALLOWED_LIVE_SYMBOLS = new Set(['HAS', 'ONS']);

/**
 * Yalnızca HAS ve ONS sembollerini (ve yalnızca is_manual=false olan satırları)
 * HİÇBİR MARJ EKLEMEDEN (%0 marj) rates/ticker_items tablosuna yansıtır.
 */
export function createRateSync(registry) {
    let settings = null;
    let rows = [];
    let tickerRows = [];
    let configTimer = null;
    let syncTimer = null;
    let inFlight = false;

    const loadConfig = async () => {
        if (!supabase) return;
        try {
            const [s, r, t] = await Promise.all([
                supabase.from('settings').select('is_api_mode').limit(1).maybeSingle(),
                supabase.from('rates').select('id, name, buy, sell, is_stale, live_symbol, is_manual'),
                supabase.from('ticker_items').select('id, name, value, change, is_up, live_symbol'),
            ]);

            if (s.error || r.error) return;
            settings = s.data ?? null;
            rows = r.data ?? [];
            tickerRows = t.error ? [] : (t.data ?? []);
        } catch (err) {
            log.warn('rateSync yapılandırma okuma uyarısı:', err?.message ?? err);
        }
    };

    const sync = async () => {
        if (!supabase || inFlight || !settings || !settings.is_api_mode) return;

        const updates = [];
        for (const row of rows) {
            if (!row.live_symbol || !ALLOWED_LIVE_SYMBOLS.has(row.live_symbol)) continue;
            if (row.is_manual) continue;

            const quote = registry.latest.get(row.live_symbol);
            if (!quote) continue;

            // HAS ve ONS için marj eklemesi kesinlikle yapılmaz (%0 marj)
            const buyNum = Number(Number(quote.bid).toFixed(2));
            const sellNum = Number(Number(quote.ask).toFixed(2));
            if (!Number.isFinite(buyNum) || !Number.isFinite(sellNum) || buyNum <= 0 || sellNum <= 0 || buyNum > sellNum) continue;

            const buy = buyNum.toFixed(2);
            const sell = sellNum.toFixed(2);
            const changeStr = quote.change_pct === null || quote.change_pct === undefined ? '0.00' : Number(quote.change_pct).toFixed(2);

            if (row.buy === buy && row.sell === sell && Boolean(row.is_stale) === Boolean(quote.is_stale)) continue;

            updates.push({
                rowRef: row,
                id: row.id,
                buy,
                sell,
                change: changeStr,
                is_stale: quote.is_stale,
                source: quote.source,
                auto_updated_at: new Date().toISOString(),
            });
        }

        const tickerUpdates = [];
        for (const tRow of tickerRows) {
            if (!tRow.live_symbol || !ALLOWED_LIVE_SYMBOLS.has(tRow.live_symbol)) continue;
            const quote = registry.latest.get(tRow.live_symbol);
            if (!quote) continue;

            const sellNum = Number(Number(quote.ask).toFixed(2));
            if (!Number.isFinite(sellNum) || sellNum <= 0) continue;

            const valStr = sellNum.toFixed(2);
            const pctNum = quote.change_pct === null || quote.change_pct === undefined ? 0 : Number(quote.change_pct);
            const safePct = Number.isFinite(pctNum) ? pctNum : 0;
            const isUp = safePct >= 0;
            const changeFormatted = `${isUp ? '+' : ''}${safePct.toFixed(2)}%`;

            if (tRow.value === valStr && tRow.change === changeFormatted && Boolean(tRow.is_up) === isUp) continue;

            tickerUpdates.push({
                rowRef: tRow,
                id: tRow.id,
                value: valStr,
                change: changeFormatted,
                is_up: isUp,
            });
        }

        if (updates.length === 0 && tickerUpdates.length === 0) return;

        inFlight = true;
        try {
            if (updates.length > 0) {
                const results = await Promise.all(
                    updates.map((u) => {
                        const { id, rowRef: _rowRef, ...fields } = u;
                        return supabase.from('rates').update(fields).eq('id', id).eq('is_manual', false);
                    })
                );
                results.forEach((res, idx) => {
                    if (!res.error) {
                        const u = updates[idx];
                        u.rowRef.buy = u.buy;
                        u.rowRef.sell = u.sell;
                        u.rowRef.is_stale = u.is_stale;
                    }
                });
            }
            if (tickerUpdates.length > 0) {
                const tResults = await Promise.all(
                    tickerUpdates.map((tu) => {
                        const { id, rowRef: _rowRef, ...fields } = tu;
                        return supabase.from('ticker_items').update(fields).eq('id', id);
                    })
                );
                tResults.forEach((res, idx) => {
                    if (!res.error) {
                        const tu = tickerUpdates[idx];
                        tu.rowRef.value = tu.value;
                        tu.rowRef.change = tu.change;
                        tu.rowRef.is_up = tu.is_up;
                    }
                });
            }
        } catch (err) {
            log.error('HAS/ONS rates yazma hatası:', err.message);
        } finally {
            inFlight = false;
        }
    };

    return {
        start: async () => {
            if (!supabase) return;
            await loadConfig();
            configTimer = setInterval(loadConfig, config.configRefreshMs);
            syncTimer = setInterval(sync, config.rateSyncMs);
        },
        stop: () => {
            if (configTimer) clearInterval(configTimer);
            if (syncTimer) clearInterval(syncTimer);
            configTimer = syncTimer = null;
        },
    };
}
