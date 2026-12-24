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
        realtime: { params: { eventsPerSecond: 1 } },
        global: { fetch: fetchWithTimeout },
    })
    : null;

export function createWriter(registry) {
    let timer = null;
    let inFlightPromise = null;

    const flush = async () => {
        if (!supabase) return;
        if (inFlightPromise) return inFlightPromise;
        const rows = registry.drainDirty();
        if (rows.length === 0) return;

        inFlightPromise = (async () => {
            try {
                const { error } = await supabase
                    .from('live_rates')
                    .upsert(rows, { onConflict: 'symbol' });

                if (error) {
                    log.error('live_rates yazılamadı:', error.message);
                    for (const r of rows) registry.dirty.add(r.symbol);
                } else {
                    log.info(`live_rates güncellendi: ${rows.map((r) => r.symbol).join(', ')}`);
                }
            } catch (err) {
                log.error('live_rates yazma hatası:', err.message);
                for (const r of rows) registry.dirty.add(r.symbol);
            } finally {
                inFlightPromise = null;
            }
        })();
        return inFlightPromise;
    };

    const runMaintenanceCleanup = async () => {
        if (!supabase) return;
        try {
            const { error } = await supabase.rpc('cleanup_stale_sessions_and_logs');
            if (error && error.code !== 'PGRST202' && error.code !== '42883') {
                log.warn('Periyodik oturum/log temizlik uyarısı:', error.message);
            }
        } catch (err) {
            log.warn('Periyodik temizlik çağrısı hatası:', err.message);
        }
    };

    return {
        start: () => {
            if (supabase) {
                timer = setInterval(flush, config.writeIntervalMs);
            } else {
                log.info('Supabase service_role anahtarı tanımlı değil; HAS ve ONS doğrudan yerel /api/live-quotes uç noktasından servis ediliyor.');
            }
        },
        runMaintenanceCleanup,
        stop: async () => {
            if (timer) clearInterval(timer);
            timer = null;
            if (inFlightPromise) await inFlightPromise;
            if (supabase) await flush();
        },
    };
}
