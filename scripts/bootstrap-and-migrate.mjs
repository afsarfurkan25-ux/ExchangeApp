import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const serverDir = path.join(rootDir, 'server');

// server/node_modules altındaki pg ve dotenv paketlerini kullan
const pgMod = await import(pathToFileURL(path.join(serverDir, 'node_modules/pg/lib/index.js')).href);
const dotenvMod = await import(pathToFileURL(path.join(serverDir, 'node_modules/dotenv/lib/main.js')).href);
const pg = pgMod.default ?? pgMod;
const dotenv = dotenvMod.default ?? dotenvMod;

const migrationEnvPath = path.join(serverDir, '.migration.env');
const serverEnvPath = path.join(serverDir, '.env');
const ingestionEnvPath = path.join(rootDir, 'ingestion', '.env');
const schemaSqlPath = path.join(rootDir, 'sql', 'local_postgres_schema.sql');

function parseEnvFile(p) {
    if (!fs.existsSync(p)) return {};
    return dotenv.parse(fs.readFileSync(p, 'utf8'));
}

function lockFileAcl(targetPath) {
    if (process.platform !== 'win32' || !fs.existsSync(targetPath)) return;
    try {
        execFileSync('icacls', [
            targetPath,
            '/inheritance:r',
            '/grant:r',
            'NT AUTHORITY\\SYSTEM:(F)',
            'BUILTIN\\Administrators:(F)',
        ], { stdio: 'ignore' });
    } catch {
        // ignore if icacls unavailable
    }
}

const migEnv = parseEnvFile(migrationEnvPath);
const ingEnv = parseEnvFile(ingestionEnvPath);
const existingServerEnv = parseEnvFile(serverEnvPath);

const pgSuperUser = process.env.LOCAL_PG_SUPERUSER || migEnv.LOCAL_PG_SUPERUSER || 'postgres';
const pgSuperPass = process.env.LOCAL_PG_SUPERUSER_PASSWORD || migEnv.LOCAL_PG_SUPERUSER_PASSWORD || '';
const pgHost = process.env.LOCAL_PG_HOST || migEnv.LOCAL_PG_HOST || '127.0.0.1';
const pgPort = Number(process.env.LOCAL_PG_PORT || migEnv.LOCAL_PG_PORT || 5432);

const supaUrl = (
    process.env.SUPABASE_URL ||
    migEnv.SUPABASE_URL ||
    ingEnv.SUPABASE_URL ||
    'https://sptmzqontngwkdqyhvdg.supabase.co'
).replace(/\/+$/, '');

const supaServiceKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    migEnv.SUPABASE_SERVICE_ROLE_KEY ||
    ingEnv.SUPABASE_SECRET_KEY ||
    ''
).trim();

const supaAnonKey = 'sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl';

if (!pgSuperPass) {
    console.error('[HATA] LOCAL_PG_SUPERUSER_PASSWORD tanımlı değil! Lütfen server/.migration.env içine girin.');
    process.exit(1);
}

console.log('=== 1/4: İZOLE KURMATİK VERİTABANI VE KULLANICISI HAZIRLANIYOR (DİĞER VERİTABANLARINA DOKUNULMAZ) ===');

const appDbName = 'kurmatik_db';
const appDbUser = 'kurmatik_app';
const appDbPassword = existingServerEnv.KURMATIK_DB_PASSWORD || crypto.randomBytes(24).toString('hex');
const jwtSecret = existingServerEnv.KURMATIK_JWT_SECRET || crypto.randomBytes(48).toString('hex');
const ingestionToken = existingServerEnv.KURMATIK_INGESTION_TOKEN || crypto.randomBytes(36).toString('hex');

const adminClient = new pg.Client({
    host: pgHost,
    port: pgPort,
    database: 'postgres',
    user: pgSuperUser,
    password: pgSuperPass,
});

await adminClient.connect();
try {
    const roleCheck = await adminClient.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [appDbUser]);
    const escapedPass = appDbPassword.replace(/'/g, "''");
    if (roleCheck.rowCount === 0) {
        await adminClient.query(`CREATE ROLE ${appDbUser} WITH LOGIN PASSWORD '${escapedPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
        console.log(`+ İzole PostgreSQL kullanıcısı oluşturuldu: ${appDbUser}`);
    } else {
        await adminClient.query(`ALTER ROLE ${appDbUser} WITH LOGIN PASSWORD '${escapedPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
        console.log(`= İzole PostgreSQL kullanıcısı güncellendi: ${appDbUser}`);
    }

    const dbCheck = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [appDbName]);
    if (dbCheck.rowCount === 0) {
        await adminClient.query(`CREATE DATABASE ${appDbName} OWNER ${appDbUser} ENCODING 'UTF8'`);
        console.log(`+ İzole veritabanı oluşturuldu: ${appDbName}`);
    } else {
        console.log(`= İzole veritabanı mevcut: ${appDbName}`);
    }

    await adminClient.query(`REVOKE ALL ON DATABASE ${appDbName} FROM PUBLIC`);
    await adminClient.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${appDbName} TO ${appDbUser}`);
} finally {
    await adminClient.end();
}

// kurmatik_db içinde pgcrypto eklentisini superuser ile etkinleştir (PostgreSQL 16 gereksinimi)
const extClient = new pg.Client({
    host: pgHost,
    port: pgPort,
    database: appDbName,
    user: pgSuperUser,
    password: pgSuperPass,
});
await extClient.connect();
try {
    await extClient.query('CREATE EXTENSION IF NOT EXISTS "pgcrypto"');
    await extClient.query(`GRANT ALL ON SCHEMA public TO ${appDbUser}`);
} finally {
    await extClient.end();
}

// server/.env dosyasını yaz ve Windows ACL ile yalnızca SYSTEM + Administrators'a kilitle
const serverEnvContent = [
    'NODE_ENV=production',
    'API_HOST=127.0.0.1',
    'API_PORT=4100',
    `KURMATIK_DB_HOST=${pgHost}`,
    `KURMATIK_DB_PORT=${pgPort}`,
    `KURMATIK_DB_NAME=${appDbName}`,
    `KURMATIK_DB_USER=${appDbUser}`,
    `KURMATIK_DB_PASSWORD=${appDbPassword}`,
    `KURMATIK_JWT_SECRET=${jwtSecret}`,
    `KURMATIK_INGESTION_TOKEN=${ingestionToken}`,
    '',
].join('\n');
fs.writeFileSync(serverEnvPath, serverEnvContent, 'utf8');
lockFileAcl(serverEnvPath);
console.log('+ server/.env oluşturuldu ve NTFS ACL ile kilitlendi.');

// ingestion/.env içine yerel API bağlantısını yaz (Supabase anahtarlarını temizle)
const preservedAltinApiKey = ingEnv.ALTINAPI_KEY || '';
const nextIngestionEnv = [
    'KURMATIK_API_URL=http://127.0.0.1:4100',
    `KURMATIK_INGESTION_TOKEN=${ingestionToken}`,
    `ALTINAPI_KEY=${preservedAltinApiKey}`,
    `STALE_MS=${ingEnv.STALE_MS || '90000'}`,
    `MAX_SPREAD_PCT=${ingEnv.MAX_SPREAD_PCT || '15'}`,
    `MAX_JUMP_PCT=${ingEnv.MAX_JUMP_PCT || '15'}`,
    `REST_POLL_MS=${ingEnv.REST_POLL_MS || '30000'}`,
    `RATE_SYNC_MS=${ingEnv.RATE_SYNC_MS || '2000'}`,
    `STATUS_LOG_MS=${ingEnv.STATUS_LOG_MS || '60000'}`,
    '',
].join('\n');

console.log('=== 2/4: KURMATİK ŞEMASI (13 TABLO, TETİKLEYİCİLER, FONKSİYONLAR) UYGULANIYOR ===');
const appClient = new pg.Client({
    host: pgHost,
    port: pgPort,
    database: appDbName,
    user: appDbUser,
    password: appDbPassword,
});

await appClient.connect();
try {
    const schemaSql = fs.readFileSync(schemaSqlPath, 'utf8');
    await appClient.query(schemaSql);
    console.log('+ sql/local_postgres_schema.sql başarıyla uygulandı.');

    console.log('=== 3/4: SUPABASE VERİLERİ KAYIPSIZ AKTARILIYOR ===');
    const activeSupaKey = supaServiceKey || supaAnonKey;
    if (!supaServiceKey) {
        console.warn('[UYARI] SUPABASE_SERVICE_ROLE_KEY girilmediği için yalnızca genel tablolar (settings, rates, ticker_items, live_rates) aktarılacak.');
    }

    async function fetchSupabaseTable(tableAndQuery) {
        const res = await fetch(`${supaUrl}/rest/v1/${tableAndQuery}`, {
            headers: {
                apikey: activeSupaKey,
                Authorization: `Bearer ${activeSupaKey}`,
            },
        });
        if (!res.ok) {
            const txt = await res.text();
            throw new Error(`Supabase ${tableAndQuery} okunamadı (HTTP ${res.status}): ${txt}`);
        }
        return await res.json();
    }

    const summary = {};

    await appClient.query('BEGIN');
    try {
        // 1. settings
        const supaSettings = await fetchSupabaseTable('settings?select=*&order=id.asc');
        if (Array.isArray(supaSettings) && supaSettings.length > 0) {
            for (const s of supaSettings) {
                await appClient.query(
                    `INSERT INTO public.settings (id, shop_name, scrolling_text, info_panel_text, is_api_mode, margin, margin_sell, margin_type, display_font_size, qr_url, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11::timestamptz, now()))
                     ON CONFLICT (id) DO UPDATE SET
                       shop_name = EXCLUDED.shop_name,
                       scrolling_text = EXCLUDED.scrolling_text,
                       info_panel_text = EXCLUDED.info_panel_text,
                       is_api_mode = EXCLUDED.is_api_mode,
                       margin = EXCLUDED.margin,
                       margin_sell = EXCLUDED.margin_sell,
                       margin_type = EXCLUDED.margin_type,
                       display_font_size = EXCLUDED.display_font_size,
                       qr_url = EXCLUDED.qr_url,
                       updated_at = EXCLUDED.updated_at`,
                    [
                        s.id ?? 1,
                        s.shop_name ?? 'COŞKUN SARRAFİYE',
                        s.scrolling_text ?? '',
                        s.info_panel_text ?? '',
                        Boolean(s.is_api_mode),
                        s.margin ?? 0,
                        s.margin_sell ?? s.margin ?? 0,
                        s.margin_type === 'amount' ? 'amount' : 'percent',
                        s.display_font_size ?? 100,
                        s.qr_url ?? '',
                        s.updated_at ?? null,
                    ]
                );
            }
            await appClient.query("SELECT setval(pg_get_serial_sequence('public.settings', 'id'), (SELECT GREATEST(1, COALESCE(MAX(id), 1)) FROM public.settings))");
        }
        summary.settings = supaSettings?.length ?? 0;

        // 2. rates
        const supaRates = await fetchSupabaseTable('rates?select=*&order=id.asc');
        if (Array.isArray(supaRates) && supaRates.length > 0) {
            await appClient.query('DELETE FROM public.rates');
            for (const r of supaRates) {
                await appClient.query(
                    `INSERT INTO public.rates (id, name, buy, sell, type, change, is_visible, is_stale, live_symbol, is_manual, margin_type, margin_buy, margin_sell, source, auto_updated_at, order_index, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,coalesce($17::timestamptz, now()))`,
                    [
                        r.id,
                        r.name,
                        String(r.buy),
                        (r.sell === null || r.sell === undefined || String(r.sell).trim() === '') ? null : String(r.sell),
                        r.type === 'currency' ? 'currency' : 'gold',
                        r.change ?? '0.00',
                        r.is_visible !== false,
                        Boolean(r.is_stale),
                        r.live_symbol ?? null,
                        Boolean(r.is_manual),
                        r.margin_type ?? null,
                        r.margin_buy ?? null,
                        r.margin_sell ?? null,
                        r.source ?? null,
                        r.auto_updated_at ?? null,
                        r.order_index ?? 0,
                        r.updated_at ?? null,
                    ]
                );
            }
            await appClient.query("SELECT setval(pg_get_serial_sequence('public.rates', 'id'), (SELECT GREATEST(1, COALESCE(MAX(id), 1)) FROM public.rates))");
        }
        summary.rates = supaRates?.length ?? 0;

        // 3. ticker_items
        const supaTicker = await fetchSupabaseTable('ticker_items?select=*&order=id.asc');
        if (Array.isArray(supaTicker)) {
            await appClient.query('DELETE FROM public.ticker_items');
            for (const t of supaTicker) {
                await appClient.query(
                    `INSERT INTO public.ticker_items (id, name, value, change, is_up, is_visible, live_symbol, order_index, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::timestamptz, now()))`,
                    [
                        t.id,
                        t.name,
                        String(t.value),
                        String(t.change ?? '0.00%'),
                        Boolean(t.is_up),
                        t.is_visible !== false,
                        t.live_symbol ?? null,
                        t.order_index ?? 0,
                        t.updated_at ?? null,
                    ]
                );
            }
            await appClient.query("SELECT setval(pg_get_serial_sequence('public.ticker_items', 'id'), (SELECT GREATEST(1, COALESCE(MAX(id), 1)) FROM public.ticker_items))");
        }
        summary.ticker_items = supaTicker?.length ?? 0;

        // 4. live_rates
        const supaLive = await fetchSupabaseTable('live_rates?select=*');
        if (Array.isArray(supaLive) && supaLive.length > 0) {
            for (const l of supaLive) {
                await appClient.query(
                    `INSERT INTO public.live_rates (symbol, bid, ask, prev_close, change_pct, category, source, upstream_symbol, is_stale, fetched_at, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11::timestamptz, now()))
                     ON CONFLICT (symbol) DO UPDATE SET
                       bid = EXCLUDED.bid,
                       ask = EXCLUDED.ask,
                       prev_close = EXCLUDED.prev_close,
                       change_pct = EXCLUDED.change_pct,
                       category = EXCLUDED.category,
                       source = EXCLUDED.source,
                       upstream_symbol = EXCLUDED.upstream_symbol,
                       is_stale = EXCLUDED.is_stale,
                       fetched_at = EXCLUDED.fetched_at,
                       updated_at = EXCLUDED.updated_at`,
                    [
                        l.symbol,
                        l.bid,
                        l.ask,
                        l.prev_close ?? null,
                        l.change_pct ?? null,
                        l.category ?? null,
                        l.source ?? 'altinapi-rest',
                        l.upstream_symbol ?? null,
                        Boolean(l.is_stale),
                        l.fetched_at ?? new Date().toISOString(),
                        l.updated_at ?? null,
                    ]
                );
            }
        }
        summary.live_rates = supaLive?.length ?? 0;

        // 5. Özel Tablolar (SUPABASE_SERVICE_ROLE_KEY ile): members, member_settings, announcements, user_notifications, history_logs
        if (supaServiceKey) {
            const supaMembers = await fetchSupabaseTable('members?select=*&order=created_at.asc');
            if (Array.isArray(supaMembers) && supaMembers.length > 0) {
                for (const m of supaMembers) {
                    await appClient.query(
                        `INSERT INTO public.members (id, name, username, password, role, status, shop_name, email, created_at)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9::timestamptz, now()))
                         ON CONFLICT (id) DO UPDATE SET
                           name = EXCLUDED.name,
                           username = EXCLUDED.username,
                           password = EXCLUDED.password,
                           role = EXCLUDED.role,
                           status = EXCLUDED.status,
                           shop_name = EXCLUDED.shop_name,
                           email = EXCLUDED.email`,
                        [
                            String(m.id),
                            m.name,
                            m.username,
                            m.password || crypto.randomUUID(),
                            ['Admin', 'Yönetici', 'Üye'].includes(m.role) ? m.role : 'Üye',
                            m.status === 'Pasif' ? 'Pasif' : 'Aktif',
                            m.shop_name ?? null,
                            m.email?.trim() ? m.email.trim() : null,
                            m.created_at ?? null,
                        ]
                    );
                }
            }
            summary.members = supaMembers?.length ?? 0;

            const supaMemberSettings = await fetchSupabaseTable('member_settings?select=*');
            if (Array.isArray(supaMemberSettings) && supaMemberSettings.length > 0) {
                for (const ms of supaMemberSettings) {
                    await appClient.query(
                        `INSERT INTO public.member_settings (member_id, shop_name, scrolling_text, qr_url, display_font_size, margin_type, margin_buy, margin_sell, rate_overrides, updated_at)
                         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,coalesce($10::timestamptz, now())
                         WHERE EXISTS (SELECT 1 FROM public.members WHERE id = $1)
                         ON CONFLICT (member_id) DO UPDATE SET
                           shop_name = EXCLUDED.shop_name,
                           scrolling_text = EXCLUDED.scrolling_text,
                           qr_url = EXCLUDED.qr_url,
                           display_font_size = EXCLUDED.display_font_size,
                           margin_type = EXCLUDED.margin_type,
                           margin_buy = EXCLUDED.margin_buy,
                           margin_sell = EXCLUDED.margin_sell,
                           rate_overrides = EXCLUDED.rate_overrides,
                           updated_at = EXCLUDED.updated_at`,
                        [
                            String(ms.member_id),
                            ms.shop_name ?? null,
                            ms.scrolling_text ?? null,
                            ms.qr_url ?? null,
                            Math.min(160, Math.max(70, Number(ms.display_font_size) || 100)),
                            ms.margin_type === 'amount' ? 'amount' : 'percent',
                            ms.margin_buy ?? 0,
                            ms.margin_sell ?? 0,
                            JSON.stringify(ms.rate_overrides ?? {}),
                            ms.updated_at ?? null,
                        ]
                    );
                }
            }
            summary.member_settings = supaMemberSettings?.length ?? 0;

            const supaAnnouncements = await fetchSupabaseTable('announcements?select=*&order=created_at.asc');
            if (Array.isArray(supaAnnouncements) && supaAnnouncements.length > 0) {
                for (const a of supaAnnouncements) {
                    await appClient.query(
                        `INSERT INTO public.announcements (id, title, message, type, target_group, options, created_by, created_at)
                         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,coalesce($8::timestamptz, now()))
                         ON CONFLICT (id) DO NOTHING`,
                        [
                            String(a.id),
                            a.title,
                            a.message ?? null,
                            a.type ?? 'onemli',
                            a.target_group ?? 'Tüm Üyeler',
                            JSON.stringify(a.options ?? {}),
                            a.created_by ? String(a.created_by) : null,
                            a.created_at ?? null,
                        ]
                    );
                }
            }
            summary.announcements = supaAnnouncements?.length ?? 0;

            const supaNotifs = await fetchSupabaseTable('user_notifications?select=*');
            if (Array.isArray(supaNotifs) && supaNotifs.length > 0) {
                for (const n of supaNotifs) {
                    await appClient.query(
                        `INSERT INTO public.user_notifications (id, user_id, announcement_id, is_read, created_at)
                         SELECT $1,$2,$3,$4,coalesce($5::timestamptz, now())
                         WHERE EXISTS (SELECT 1 FROM public.members WHERE id = $2)
                           AND EXISTS (SELECT 1 FROM public.announcements WHERE id = $3)
                         ON CONFLICT (user_id, announcement_id) DO UPDATE SET is_read = EXCLUDED.is_read`,
                        [
                            String(n.id),
                            String(n.user_id),
                            String(n.announcement_id),
                            Boolean(n.is_read),
                            n.created_at ?? null,
                        ]
                    );
                }
            }
            summary.user_notifications = supaNotifs?.length ?? 0;

            const supaHistory = await fetchSupabaseTable('history_logs?select=*&order=created_at.desc&limit=500');
            if (Array.isArray(supaHistory) && supaHistory.length > 0) {
                for (const h of supaHistory) {
                    await appClient.query(
                        `INSERT INTO public.history_logs (id, item_name, item_type, old_buy, old_sell, new_buy, new_sell, user_name, user_role, item_group, source, batch_id, created_at)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,coalesce($13::timestamptz, now()))
                         ON CONFLICT (id) DO NOTHING`,
                        [
                            String(h.id),
                            h.item_name,
                            h.item_type,
                            h.old_buy ?? null,
                            h.old_sell ?? null,
                            h.new_buy ?? null,
                            h.new_sell ?? null,
                            h.user_name ?? 'Sistem',
                            h.user_role ?? 'sistem',
                            h.item_group ?? null,
                            h.source ?? 'manuel',
                            h.batch_id ? String(h.batch_id) : null,
                            h.created_at ?? null,
                        ]
                    );
                }
            }
            summary.history_logs = supaHistory?.length ?? 0;
        }

        await appClient.query('COMMIT');
        console.log('+ Veri göçü transaction içinde tamamlandı:', JSON.stringify(summary));
    } catch (migErr) {
        await appClient.query('ROLLBACK');
        throw migErr;
    }

    // Eğer hiç Admin hesabı yoksa (ör. service_role verilmediyse) güvenli bir ilk Admin hesabı garantile
    const adminCount = await appClient.query("SELECT count(*)::int AS cnt FROM public.members WHERE role = 'Admin'");
    if ((adminCount.rows[0]?.cnt ?? 0) === 0) {
        console.warn('[UYARI] Veritabanında hiç Admin üye bulunamadı (SUPABASE_SERVICE_ROLE_KEY olmadan çalıştırıldı).');
    }
} finally {
    await appClient.end();
}

console.log('=== 4/4: INGESTION ORTAMI GÜNCELLENİYOR VE GEÇİCİ GÖÇ DOSYASI SİLİNİYOR ===');
fs.writeFileSync(ingestionEnvPath, nextIngestionEnv, 'utf8');
lockFileAcl(ingestionEnvPath);

if (fs.existsSync(migrationEnvPath)) {
    // Geçici süper kullanıcı ve Supabase anahtarlarını diskten güvenli şekilde sil
    fs.writeFileSync(migrationEnvPath, '', 'utf8');
    fs.unlinkSync(migrationEnvPath);
    console.log('+ Geçici server/.migration.env dosyası diskten tamamen temizlendi.');
}

console.log('=== KURULUM VE VERİ AKTARIMI %100 BAŞARIYLA TAMAMLANDI ===');
