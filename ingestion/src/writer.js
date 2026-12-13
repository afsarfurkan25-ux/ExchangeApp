import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';
import { log } from './logger.js';

const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { params: { eventsPerSecond: 1 } },
});

export function createWriter(registry) {
    let timer = null;
    let inFlightPromise = null;

    const flush = async () => {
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
        start: () => { timer = setInterval(flush, config.writeIntervalMs); },
        runMaintenanceCleanup,
        stop: async () => {
            if (timer) clearInterval(timer);
            timer = null;
            if (inFlightPromise) await inFlightPromise;
            await flush();
        },
    };
}
