import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';
import { log } from './logger.js';
import { applyMargin, resolveMargin } from './margin.js';

const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
});

/**
 * Canlı kotaları panonun gösterdiği `rates` tablosuna yansıtır.
 *
 * Bir satır ancak şu üç koşul birlikte sağlanırsa güncellenir:
 *   1. settings.is_api_mode açık
 *   2. satırda live_symbol atanmış
 *   3. satır is_manual ile kilitlenmemiş (sarraf elle girdiyse dokunulmaz)
 *
 * Böylece pano, UserPanel ve Dashboard'un tamamı tek yazmadan besleniyor —
 * hepsi zaten `rates` tablosunu realtime ile dinliyor.
 */
export function createRateSync(registry) {
    let settings = null;
    let rows = [];
    let tickerRows = [];
    let configTimer = null;
    let syncTimer = null;
    let inFlight = false;

    const loadConfig = async () => {
        const [s, r, t] = await Promise.all([
            supabase.from('settings').select('is_api_mode, margin, margin_sell, margin_type').limit(1).maybeSingle(),
            supabase.from('rates').select('id, name, buy, sell, is_stale, live_symbol, is_manual, margin_type, margin_buy, margin_sell'),
            supabase.from('ticker_items').select('id, name, value, change, is_up, live_symbol'),
        ]);

        if (s.error) { log.error('settings okunamadı:', s.error.message); return; }
        if (r.error) { log.error('rates okunamadı:', r.error.message); return; }
        if (t.error && t.error.code !== '42703') {
            log.warn('ticker_items okunamadı (live_symbol sütunu henüz eklenmemiş olabilir):', t.error.message);
        }

        settings = s.data ?? null;
        rows = r.data ?? [];
        tickerRows = t.error ? [] : (t.data ?? []);
    };

    const sync = async () => {
        if (inFlight || !settings) return;

        if (!settings.is_api_mode) {
            return; // otomasyon kapalı; sarraf elle yönetiyor
        }

        const updates = [];
        const skipped = { kilitli: 0, bagsiz: 0, kotaYok: 0, marjGecersiz: 0 };

        for (const row of rows) {
            if (!row.live_symbol) { skipped.bagsiz += 1; continue; }
            if (row.is_manual) { skipped.kilitli += 1; continue; }

            const quote = registry.latest.get(row.live_symbol);
            if (!quote) { skipped.kotaYok += 1; continue; }

            const priced = applyMargin(quote, resolveMargin(row, settings));
            if (!priced) {
                skipped.marjGecersiz += 1;
                log.warn(`${row.name}: marj geçersiz sonuç üretti, satır atlandı`);
                continue;
            }

            const buyNum = Number(priced.buy.toFixed(2));
            const sellNum = Number(priced.sell.toFixed(2));
            if (!Number.isFinite(buyNum) || !Number.isFinite(sellNum) || buyNum <= 0 || sellNum <= 0 || buyNum > sellNum) {
                skipped.marjGecersiz += 1;
                log.warn(`${row.name}: yuvarlama sonrası geçersiz fiyat (${buyNum}/${sellNum}), satır atlandı`);
                continue;
            }
            const buy = buyNum.toFixed(2);
            const sell = sellNum.toFixed(2);
            const changeStr = quote.change_pct === null || quote.change_pct === undefined ? '0.00' : Number(quote.change_pct).toFixed(2);

            // Değer ve bayatlık durumu aynıysa yazma — gereksiz realtime trafik üretme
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
            if (!tRow.live_symbol) continue;
            const quote = registry.latest.get(tRow.live_symbol);
            if (!quote) continue;

            const priced = applyMargin(quote, resolveMargin({}, settings));
            const rawSell = priced ? priced.sell : Number(quote.ask);
            const sellNum = Number(rawSell.toFixed(2));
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
                // .eq('is_manual', false): Admin 30 sn'lik ayar yenileme penceresi içinde bir satırı elle kilitlediyse asla ezme!
                const results = await Promise.all(
                    updates.map((u) => {
                        const { id, rowRef: _rowRef, ...fields } = u;
                        return supabase.from('rates').update(fields).eq('id', id).eq('is_manual', false);
                    })
                );
                let succeededCount = 0;
                results.forEach((res, idx) => {
                    if (!res.error) {
                        const u = updates[idx];
                        u.rowRef.buy = u.buy;
                        u.rowRef.sell = u.sell;
                        u.rowRef.is_stale = u.is_stale;
                        succeededCount += 1;
                    }
                });
                const failed = results.filter((r) => r.error);
                if (failed.length > 0) {
                    log.error(`rates güncellenemedi (${failed.length}/${updates.length}):`, failed[0].error.message);
                } else {
                    log.info(`rates güncellendi: ${succeededCount} satır`);
                }
                if (skipped.kilitli > 0) log.info(`  (${skipped.kilitli} satır elle kilitli, atlandı)`);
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
            log.error('rates/ticker_items yazma hatası:', err.message);
        } finally {
            inFlight = false;
        }
    };

    return {
        start: async () => {
            await loadConfig();
            if (!settings) {
                log.warn('settings okunamadı; otomatik kur beslemesi devre dışı.');
            } else if (!settings.is_api_mode) {
                log.warn('settings.is_api_mode kapalı — kurlar elle yönetiliyor, otomasyon yazmayacak.');
            } else {
                const bagli = rows.filter((r) => r.live_symbol).length;
                log.info(`Otomatik kur beslemesi açık: ${bagli}/${rows.length} satır canlı sembole bağlı.`);
            }
            // Ayarlar ve satır kilitleri panelden değişebilir; periyodik tazele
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
