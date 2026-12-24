-- ==============================================================================
-- KURMATİK EXCHANGE v1.4.0 — YEREL WINDOWS VDS İZOLE POSTGRESQL 16 ŞEMASI
-- Veritabanı: kurmatik_db (Diğer projelerden %100 izole; Supabase bağımsız)
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. MERKEZ GENEL AYARLAR (settings)
CREATE TABLE IF NOT EXISTS public.settings (
    id SERIAL PRIMARY KEY,
    shop_name TEXT NOT NULL DEFAULT 'COŞKUN SARRAFİYE',
    scrolling_text TEXT DEFAULT 'Soma Sarraf ve Kuyumcular Derneği Tavsiye edilen perakende satış fiyatlarıdır.',
    info_panel_text TEXT DEFAULT 'Soma Sarraf ve Kuyumcular Derneği',
    is_api_mode BOOLEAN NOT NULL DEFAULT false,
    margin NUMERIC NOT NULL DEFAULT 0,
    margin_sell NUMERIC NOT NULL DEFAULT 0,
    margin_type TEXT NOT NULL DEFAULT 'percent' CHECK (margin_type IN ('percent', 'amount')),
    display_font_size INTEGER NOT NULL DEFAULT 100,
    qr_url TEXT DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. MERKEZ KURLAR VE FİYAT TABLOSU (rates)
CREATE TABLE IF NOT EXISTS public.rates (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    buy TEXT NOT NULL,
    sell TEXT,
    type TEXT NOT NULL CHECK (type IN ('gold', 'currency')),
    change TEXT DEFAULT '0.00',
    is_visible BOOLEAN NOT NULL DEFAULT true,
    is_stale BOOLEAN NOT NULL DEFAULT false,
    live_symbol TEXT,
    is_manual BOOLEAN NOT NULL DEFAULT false,
    margin_type TEXT CHECK (margin_type IS NULL OR margin_type IN ('percent', 'amount')),
    margin_buy NUMERIC,
    margin_sell NUMERIC,
    source TEXT,
    auto_updated_at TIMESTAMPTZ,
    order_index INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. ALT BANT KAYAN VERİLER (ticker_items)
CREATE TABLE IF NOT EXISTS public.ticker_items (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    change TEXT NOT NULL DEFAULT '0.00%',
    is_up BOOLEAN NOT NULL DEFAULT true,
    is_visible BOOLEAN NOT NULL DEFAULT true,
    live_symbol TEXT,
    order_index INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. ÜYELER VE KULLANICILAR (members — UUID ve eski TEXT kimliklerle %100 uyumlu)
CREATE TABLE IF NOT EXISTS public.members (
    id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::text),
    name TEXT NOT NULL,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'Üye' CHECK (role IN ('Admin', 'Yönetici', 'Üye')),
    status TEXT NOT NULL DEFAULT 'Aktif' CHECK (status IN ('Aktif', 'Pasif')),
    shop_name TEXT,
    email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS members_lower_username_uniq_idx
    ON public.members (lower(username));

CREATE UNIQUE INDEX IF NOT EXISTS members_lower_email_uniq_idx
    ON public.members (lower(email))
    WHERE email IS NOT NULL AND btrim(email) <> '';

-- 5. KİRACI / ÜYE İZOLE DÜKKAN VE MARJ AYARLARI (member_settings)
CREATE TABLE IF NOT EXISTS public.member_settings (
    member_id TEXT PRIMARY KEY REFERENCES public.members(id) ON DELETE CASCADE,
    shop_name TEXT,
    scrolling_text TEXT,
    qr_url TEXT,
    display_font_size INTEGER NOT NULL DEFAULT 100 CHECK (display_font_size BETWEEN 70 AND 160),
    margin_type TEXT NOT NULL DEFAULT 'percent' CHECK (margin_type IN ('percent', 'amount')),
    margin_buy NUMERIC NOT NULL DEFAULT 0,
    margin_sell NUMERIC NOT NULL DEFAULT 0,
    rate_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. CANLI PİYASA VERİLERİ (live_rates)
CREATE TABLE IF NOT EXISTS public.live_rates (
    symbol TEXT PRIMARY KEY,
    bid NUMERIC NOT NULL CHECK (bid > 0 AND bid < 'Infinity'::numeric),
    ask NUMERIC NOT NULL CHECK (ask >= bid AND ask < 'Infinity'::numeric),
    prev_close NUMERIC,
    change_pct NUMERIC,
    category TEXT,
    source TEXT NOT NULL,
    upstream_symbol TEXT,
    is_stale BOOLEAN NOT NULL DEFAULT false,
    fetched_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS live_rates_updated_at_idx ON public.live_rates (updated_at DESC);

-- 7. FİYAT DEĞİŞİM GEÇMİŞİ (history_logs)
CREATE TABLE IF NOT EXISTS public.history_logs (
    id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::text),
    item_name TEXT NOT NULL,
    item_type TEXT NOT NULL,
    old_buy TEXT,
    old_sell TEXT,
    new_buy TEXT,
    new_sell TEXT,
    user_name TEXT DEFAULT 'Sistem',
    user_role TEXT DEFAULT 'sistem',
    item_group TEXT,
    source TEXT DEFAULT 'manuel',
    batch_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS history_logs_created_at_idx ON public.history_logs (created_at DESC);

-- 8. OTURUM GEÇMİŞİ (user_sessions)
CREATE TABLE IF NOT EXISTS public.user_sessions (
    id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::text),
    member_id TEXT REFERENCES public.members(id) ON DELETE CASCADE,
    login_time TIMESTAMPTZ NOT NULL DEFAULT now(),
    logout_time TIMESTAMPTZ,
    ip_address TEXT,
    device_info TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS user_sessions_member_idx ON public.user_sessions (member_id, login_time DESC);

-- 9. ÇEVRİMİÇİ VARLIK / KALP ATIŞI (user_presence)
CREATE TABLE IF NOT EXISTS public.user_presence (
    member_id TEXT PRIMARY KEY REFERENCES public.members(id) ON DELETE CASCADE,
    member_name TEXT,
    member_role TEXT,
    is_online BOOLEAN NOT NULL DEFAULT true,
    last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
    login_time TIMESTAMPTZ NOT NULL DEFAULT now(),
    device_info TEXT
);

-- 10. KULLANICI AKTİVİTE GÜNLÜĞÜ (activities)
CREATE TABLE IF NOT EXISTS public.activities (
    id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::text),
    member_id TEXT REFERENCES public.members(id) ON DELETE SET NULL,
    user_name TEXT NOT NULL,
    type TEXT NOT NULL,
    icon TEXT,
    text_content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS activities_created_at_idx ON public.activities (created_at DESC);

-- 11. DUYURULAR (announcements)
CREATE TABLE IF NOT EXISTS public.announcements (
    id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::text),
    title VARCHAR(255) NOT NULL,
    message TEXT,
    type VARCHAR(50) NOT NULL DEFAULT 'onemli',
    target_group VARCHAR(100) NOT NULL DEFAULT 'Tüm Üyeler',
    options JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS announcements_created_at_idx ON public.announcements (created_at DESC);

-- 12. OKUNMUŞ DUYURU BİLDİRİMLERİ (user_notifications)
CREATE TABLE IF NOT EXISTS public.user_notifications (
    id TEXT PRIMARY KEY DEFAULT (gen_random_uuid()::text),
    user_id TEXT REFERENCES public.members(id) ON DELETE CASCADE,
    announcement_id TEXT REFERENCES public.announcements(id) ON DELETE CASCADE,
    is_read BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(user_id, announcement_id)
);

-- 13. KABA KUVVET (BRUTE-FORCE) HIZ SINIRI TABLOSU (auth_rate_limits)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
    identifier_key TEXT PRIMARY KEY,
    fail_count INT NOT NULL DEFAULT 0,
    first_fail_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ==============================================================================
-- VERİTABANI SEVİYESİ GÜVENLİK VE MATEMATİK TETİKLEYİCİLERİ
-- ==============================================================================

-- A. Zorunlu Bcrypt ($2a$) Şifre Koruması (Düz metin şifre kesinlikle saklanamaz)
CREATE OR REPLACE FUNCTION public.protect_members_password()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (NEW.password IS NULL OR NEW.password = '') THEN
        NEW.password := OLD.password;
    END IF;

    IF NEW.password IS NOT NULL AND NEW.password <> '' THEN
        IF NEW.password ~ '^\$2[by]\$' THEN
            NEW.password := regexp_replace(NEW.password, '^\$2[by]\$', '$2a$');
        ELSIF NEW.password !~ '^\$2a\$' THEN
            NEW.password := crypt(NEW.password, gen_salt('bf', 10));
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_members_password ON public.members;
CREATE TRIGGER trg_protect_members_password
    BEFORE INSERT OR UPDATE ON public.members
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_members_password();

-- B. Matematiksel Fiyat Güvenlik Duvarı (NaN, Infinity, <= 0 ve Alış > Satış Engeli; Satış NULL/boş destekli)
CREATE OR REPLACE FUNCTION public.validate_rate_math()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_buy NUMERIC;
    v_sell NUMERIC;
BEGIN
    BEGIN
        v_buy := replace(btrim(NEW.buy), ',', '.')::numeric;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Alış fiyatı sayısal olmalıdır (Ürün: %, Alış: %)', NEW.name, NEW.buy;
    END;

    IF v_buy IS NULL
       OR v_buy IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
       OR v_buy <= 0 THEN
        RAISE EXCEPTION 'Alış fiyatı sonlu ve sıfırdan büyük olmalıdır (Ürün: %)', NEW.name;
    END IF;

    IF NEW.sell IS NULL OR btrim(NEW.sell) = '' OR btrim(NEW.sell) IN ('-', '—') THEN
        NEW.sell := NULL;
    ELSE
        BEGIN
            v_sell := replace(btrim(NEW.sell), ',', '.')::numeric;
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'Satış fiyatı sayısal veya boş olmalıdır (Ürün: %, Satış: %)', NEW.name, NEW.sell;
        END;

        IF v_sell IS NULL
           OR v_sell IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
           OR v_sell <= 0 THEN
            RAISE EXCEPTION 'Satış fiyatı girildiğinde sıfırdan büyük olmalıdır (Ürün: %)', NEW.name;
        END IF;

        IF v_buy > v_sell THEN
            RAISE EXCEPTION 'Alış fiyatı (%) satış fiyatından (%) büyük olamaz! (Ürün: %)', v_buy, v_sell, NEW.name;
        END IF;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_rate_math ON public.rates;
CREATE TRIGGER trg_validate_rate_math
    BEFORE INSERT OR UPDATE ON public.rates
    FOR EACH ROW
    EXECUTE FUNCTION public.validate_rate_math();

-- C. Sunucu Saati Damgası (İstemci TV/PC saat kaymasına karşı)
CREATE OR REPLACE FUNCTION public.stamp_user_presence_server_time()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.last_seen := now();
    IF TG_OP = 'INSERT' THEN
        NEW.login_time := coalesce(NEW.login_time, now());
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stamp_user_presence_server_time ON public.user_presence;
CREATE TRIGGER trg_stamp_user_presence_server_time
    BEFORE INSERT OR UPDATE ON public.user_presence
    FOR EACH ROW
    EXECUTE FUNCTION public.stamp_user_presence_server_time();

-- D. Kaba Kuvvet Kayıt ve Sabit Zamanlı Kimlik Doğrulama Fonksiyonları
CREATE OR REPLACE FUNCTION public.record_auth_rate_limit_failure(p_key TEXT)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    v_rec public.auth_rate_limits%ROWTYPE;
    v_next_count INT;
BEGIN
    SELECT * INTO v_rec
    FROM public.auth_rate_limits
    WHERE identifier_key = p_key
    FOR UPDATE;

    IF NOT FOUND OR v_rec.first_fail_at < now() - interval '15 minutes' THEN
        INSERT INTO public.auth_rate_limits (identifier_key, fail_count, first_fail_at, locked_until, updated_at)
        VALUES (p_key, 1, now(), NULL, now())
        ON CONFLICT (identifier_key) DO UPDATE
        SET fail_count = 1,
            first_fail_at = now(),
            locked_until = NULL,
            updated_at = now();
    ELSE
        v_next_count := v_rec.fail_count + 1;
        UPDATE public.auth_rate_limits
        SET fail_count = v_next_count,
            locked_until = CASE WHEN v_next_count >= 5 THEN now() + interval '15 minutes' ELSE locked_until END,
            updated_at = now()
        WHERE identifier_key = p_key;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_member_credentials_local(
    p_identifier TEXT,
    p_password TEXT,
    p_client_ip TEXT DEFAULT 'unknown'
)
RETURNS TABLE (
    id TEXT,
    name TEXT,
    username TEXT,
    role TEXT,
    status TEXT,
    shop_name TEXT,
    email TEXT
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_member public.members%ROWTYPE;
    v_clean TEXT := trim(coalesce(p_identifier, ''));
    v_rate_key TEXT;
    v_limit_rec public.auth_rate_limits%ROWTYPE;
    v_wait_secs INT;
    v_dummy_hash CONSTANT TEXT := '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
BEGIN
    IF v_clean = '' OR coalesce(p_password, '') = '' THEN
        RETURN;
    END IF;

    v_rate_key := lower(v_clean) || '|' || coalesce(nullif(btrim(p_client_ip), ''), 'unknown');

    SELECT * INTO v_limit_rec
    FROM public.auth_rate_limits
    WHERE identifier_key = v_rate_key;

    IF FOUND AND v_limit_rec.locked_until IS NOT NULL AND v_limit_rec.locked_until > now() THEN
        v_wait_secs := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_limit_rec.locked_until - now())))::int);
        RAISE EXCEPTION 'TOO_MANY_ATTEMPTS:%', v_wait_secs;
    END IF;

    SELECT * INTO v_member
    FROM public.members m
    WHERE lower(m.username) = lower(v_clean)
       OR (m.email IS NOT NULL AND lower(m.email) = lower(v_clean))
    ORDER BY (lower(m.username) = lower(v_clean)) DESC
    LIMIT 1;

    IF NOT FOUND OR v_member.password IS NULL OR v_member.password = '' THEN
        PERFORM crypt(p_password, v_dummy_hash);
        PERFORM public.record_auth_rate_limit_failure(v_rate_key);
        RETURN;
    END IF;

    IF v_member.password ~ '^\$2[aby]\$' THEN
        v_member.password := regexp_replace(v_member.password, '^\$2[by]\$', '$2a$');
        IF crypt(p_password, v_member.password) <> v_member.password THEN
            PERFORM public.record_auth_rate_limit_failure(v_rate_key);
            RETURN;
        END IF;
    ELSE
        PERFORM crypt(p_password, v_dummy_hash);
        IF v_member.password <> p_password THEN
            PERFORM public.record_auth_rate_limit_failure(v_rate_key);
            RETURN;
        END IF;
        UPDATE public.members
        SET password = crypt(p_password, gen_salt('bf', 10))
        WHERE public.members.id = v_member.id;
    END IF;

    DELETE FROM public.auth_rate_limits WHERE identifier_key = v_rate_key;

    RETURN QUERY
    SELECT
        v_member.id::text,
        v_member.name::text,
        v_member.username::text,
        v_member.role::text,
        v_member.status::text,
        v_member.shop_name::text,
        v_member.email::text;
END;
$$;

-- E. Yetim Oturum ve 90 Günlük Log Temizleme Fonksiyonu
CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions_and_logs()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE public.user_presence
    SET is_online = false
    WHERE is_online = true AND last_seen < now() - interval '5 minutes';

    UPDATE public.user_sessions s
    SET is_active = false,
        logout_time = coalesce(s.logout_time, now())
    WHERE s.is_active = true
      AND EXISTS (
          SELECT 1 FROM public.user_presence p
          WHERE p.member_id = s.member_id
            AND p.last_seen < now() - interval '5 minutes'
      );

    DELETE FROM public.history_logs WHERE created_at < now() - interval '90 days';
    DELETE FROM public.activities WHERE created_at < now() - interval '90 days';
    DELETE FROM public.user_sessions WHERE is_active = false AND login_time < now() - interval '30 days';
    DELETE FROM public.auth_rate_limits WHERE updated_at < now() - interval '1 day';
END;
$$;

-- ==============================================================================
-- VARSAYILAN BAŞLANGIÇ VERİLERİ (Yalnızca Tablo Boşsa Çalışır)
-- ==============================================================================

INSERT INTO public.settings (id, shop_name, scrolling_text, info_panel_text, is_api_mode, margin, margin_sell, margin_type, display_font_size, qr_url)
VALUES (
    1,
    'COŞKUN SARRAFİYE',
    'Soma Sarraf ve Kuyumcular Derneği Tavsiye edilen perakende satış fiyatlarıdır.',
    'Soma Sarraf ve Kuyumcular Derneği',
    false,
    0,
    0,
    'percent',
    100,
    ''
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.rates (name, buy, sell, type, change, is_visible, live_symbol, order_index)
SELECT * FROM (VALUES
    ('24 Ayar (Has) Gram', '3076.00', '3082.00', 'gold',     '0.00', true, 'HAS',    1),
    ('22 Ayar Bilezik',    '2820.00', '2950.00', 'gold',     '0.00', true, 'AYAR22', 2),
    ('18 Ayar',            '2250.00', '2550.00', 'gold',     '0.00', true, NULL,     3),
    ('14 Ayar',            '1750.00', '2050.00', 'gold',     '0.00', true, 'AYAR14', 4),
    ('Gram Altın',         '3076.00', '3082.00', 'gold',     '0.00', true, 'HAS',    5),
    ('Çeyrek Altın',       '5050.00', '5150.00', 'gold',     '0.00', true, 'CEYREK', 6),
    ('Yarım Altın',        '10100.00','10300.00','gold',     '0.00', true, 'YARIM',  7),
    ('Tam Altın',          '20200.00','20600.00','gold',     '0.00', true, 'TAM',    8),
    ('Cumhuriyet Altını',  '20700.00','21100.00','gold',     '0.00', true, 'ATA',    9),
    ('Ata Altın',          '20800.00','21200.00','gold',     '0.00', true, 'ATA',    10),
    ('Gremse (2.5)',       '50500.00','51500.00','gold',     '0.00', true, 'GREMSE', 11),
    ('Gümüş (Gram)',       '35.00',   '38.50',   'gold',     '0.00', true, 'GUMUS',  12),
    ('Amerikan Doları',    '34.25',   '34.35',   'currency', '0.00', true, 'USD',    13),
    ('Euro',               '36.80',   '36.95',   'currency', '0.00', true, 'EUR',    14),
    ('İngiliz Sterlini',   '42.50',   '43.10',   'currency', '0.00', true, 'GBP',    15)
) AS seed(name, buy, sell, type, change, is_visible, live_symbol, order_index)
WHERE NOT EXISTS (SELECT 1 FROM public.rates LIMIT 1);

INSERT INTO public.ticker_items (name, value, change, is_up, is_visible, live_symbol, order_index)
SELECT * FROM (VALUES
    ('Gram Altın', '7076.00', '+0.00%', true, true, 'HAS',    1),
    ('Çeyrek',     '11955.00','+0.00%', true, true, 'CEYREK', 2),
    ('Tam Altın',  '47675.00','+0.00%', true, true, 'TAM',    3),
    ('USD/TRY',    '43.73',   '+0.00%', true, true, 'USD',    4),
    ('EUR/TRY',    '51.83',   '+0.00%', true, true, 'EUR',    5)
) AS seed(name, value, change, is_up, is_visible, live_symbol, order_index)
WHERE NOT EXISTS (SELECT 1 FROM public.ticker_items LIMIT 1);
