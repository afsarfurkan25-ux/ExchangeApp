-- ==============================================================================
-- KURMATIK EXCHANGE v1.2 — TİCARİ ÜRETİM ANA VERİTABANI ŞEMASI (MASTER SCHEMA)
-- ==============================================================================
-- Özellikler:
--   1. Sıfırdan tek tuşla tüm 12 tabloyu, indeksleri ve kısıtları kurar (Idempotent).
--   2. PostgreSQL seviyesinde matematiksel fiyat koruması (Alış <= Satış, > 0, NaN engeli).
--   3. PostgreSQL seviyesinde zorunlu Bcrypt şifre koruma trigger'ı (düz metin şifre imkânsız).
--   4. Yetki yükseltme (Privilege Escalation) engeli ve sıkılaştırılmış RLS kuralları.
--   5. Kiracı (Multi-Tenant) üye izolasyonu tablosu (member_settings).
--   6. Realtime yayınları ve canlı sembol (live_symbol) ön bağlantıları.
-- ==============================================================================

-- 1. GEREKLİ EKLENTİLER VE ARAMA YOLU (Supabase 'extensions' ve standart 'public' tam uyumu)
SET search_path TO public, extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 2. TABLOLAR VE ŞEMA GÜNCELLEMELERİ
-- ==============================================================================

-- 2.1. MERKEZ GENEL AYARLAR (settings)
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

ALTER TABLE public.settings
    ADD COLUMN IF NOT EXISTS margin_sell NUMERIC NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS margin_type TEXT NOT NULL DEFAULT 'percent',
    ADD COLUMN IF NOT EXISTS display_font_size INTEGER NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS qr_url TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 2.2. MERKEZ KURLAR VE FİYAT TABLOSU (rates)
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

ALTER TABLE public.rates
    ADD COLUMN IF NOT EXISTS change TEXT DEFAULT '0.00',
    ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS is_stale BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS live_symbol TEXT,
    ADD COLUMN IF NOT EXISTS is_manual BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS margin_type TEXT,
    ADD COLUMN IF NOT EXISTS margin_buy NUMERIC,
    ADD COLUMN IF NOT EXISTS margin_sell NUMERIC,
    ADD COLUMN IF NOT EXISTS source TEXT,
    ADD COLUMN IF NOT EXISTS auto_updated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS order_index INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 2.3. ALT BANT KAYAN VERİLER (ticker_items)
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

ALTER TABLE public.ticker_items
    ADD COLUMN IF NOT EXISTS change TEXT NOT NULL DEFAULT '0.00%',
    ADD COLUMN IF NOT EXISTS is_up BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS live_symbol TEXT,
    ADD COLUMN IF NOT EXISTS order_index INTEGER NOT NULL DEFAULT 0;

-- 2.4. ÜYELER VE KULLANICILAR (members — UUID birincil anahtar; mevcut UUID veya TEXT şemalarla %100 uyumlu)
CREATE TABLE IF NOT EXISTS public.members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'Üye' CHECK (role IN ('Admin', 'Yönetici', 'Üye')),
    status TEXT NOT NULL DEFAULT 'Aktif' CHECK (status IN ('Aktif', 'Pasif')),
    shop_name TEXT,
    email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.members
    ADD COLUMN IF NOT EXISTS shop_name TEXT,
    ADD COLUMN IF NOT EXISTS email TEXT,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'Aktif',
    ADD COLUMN IF NOT EXISTS screen_locked BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS members_lower_email_uniq_idx
    ON public.members (lower(email))
    WHERE email IS NOT NULL AND email <> '';

-- 2.5. KİRACI / ÜYE İZOLE DÜKKAN VE MARJ AYARLARI (member_settings)
-- Mevcut veritabanında public.members.id sütunu UUID veya TEXT olmasına göre yabancı anahtar tipini dinamik eşleştirir!
DO $$
DECLARE
    v_id_type TEXT;
BEGIN
    SELECT CASE WHEN udt_name = 'uuid' THEN 'UUID' ELSE 'TEXT' END
    INTO v_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'members' AND column_name = 'id';

    v_id_type := coalesce(v_id_type, 'UUID');

    EXECUTE format($sql$
        CREATE TABLE IF NOT EXISTS public.member_settings (
            member_id %s PRIMARY KEY REFERENCES public.members(id) ON DELETE CASCADE,
            shop_name TEXT,
            scrolling_text TEXT,
            qr_url TEXT,
            display_font_size INTEGER NOT NULL DEFAULT 100 CHECK (display_font_size BETWEEN 70 AND 220),
            margin_type TEXT NOT NULL DEFAULT 'percent' CHECK (margin_type IN ('percent', 'amount')),
            margin_buy NUMERIC NOT NULL DEFAULT 0,
            margin_sell NUMERIC NOT NULL DEFAULT 0,
            rate_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
    $sql$, v_id_type);
END $$;

-- 2.6. CANLI PİYASA VERİLERİ (live_rates — Yalnızca Ingestion Servisi Yazar)
-- PostgreSQL NUMERIC tipinde 'NaN'::numeric > 'Infinity'::numeric olduğu için < 'Infinity'::numeric ikisini de reddeder!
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

ALTER TABLE public.live_rates
    ADD COLUMN IF NOT EXISTS prev_close NUMERIC,
    ADD COLUMN IF NOT EXISTS upstream_symbol TEXT,
    ADD COLUMN IF NOT EXISTS is_stale BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS live_rates_updated_at_idx ON public.live_rates (updated_at DESC);

-- 2.7. FİYAT DEĞİŞİM GEÇMİŞİ (history_logs)
CREATE TABLE IF NOT EXISTS public.history_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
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
    batch_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS history_logs_created_at_idx ON public.history_logs (created_at DESC);

-- 2.8..2.12. members(id) YABANCI ANAHTARLI TABLOLAR (UUID ve TEXT tam uyumlu dinamik kurulum)
DO $$
DECLARE
    v_id_type TEXT;
BEGIN
    SELECT CASE WHEN udt_name = 'uuid' THEN 'UUID' ELSE 'TEXT' END
    INTO v_id_type
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'members' AND column_name = 'id';

    v_id_type := coalesce(v_id_type, 'UUID');

    EXECUTE format($sql$
        CREATE TABLE IF NOT EXISTS public.user_sessions (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            member_id %s REFERENCES public.members(id) ON DELETE CASCADE,
            login_time TIMESTAMPTZ NOT NULL DEFAULT now(),
            logout_time TIMESTAMPTZ,
            ip_address TEXT,
            device_info TEXT,
            is_active BOOLEAN NOT NULL DEFAULT true
        );
    $sql$, v_id_type);

    EXECUTE format($sql$
        CREATE TABLE IF NOT EXISTS public.user_presence (
            member_id %s PRIMARY KEY REFERENCES public.members(id) ON DELETE CASCADE,
            member_name TEXT,
            member_role TEXT,
            is_online BOOLEAN NOT NULL DEFAULT true,
            last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
            login_time TIMESTAMPTZ NOT NULL DEFAULT now(),
            device_info TEXT
        );
    $sql$, v_id_type);

    EXECUTE format($sql$
        CREATE TABLE IF NOT EXISTS public.activities (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            member_id %s REFERENCES public.members(id) ON DELETE SET NULL,
            user_name TEXT NOT NULL,
            type TEXT NOT NULL,
            icon TEXT,
            text_content TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
    $sql$, v_id_type);

    EXECUTE format($sql$
        CREATE TABLE IF NOT EXISTS public.announcements (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            title VARCHAR(255) NOT NULL,
            message TEXT,
            type VARCHAR(50) NOT NULL DEFAULT 'onemli',
            target_group VARCHAR(100) NOT NULL DEFAULT 'Tüm Üyeler',
            options JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
    $sql$);

    EXECUTE format($sql$
        CREATE TABLE IF NOT EXISTS public.user_notifications (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id %s REFERENCES public.members(id) ON DELETE CASCADE,
            announcement_id UUID REFERENCES public.announcements(id) ON DELETE CASCADE,
            is_read BOOLEAN NOT NULL DEFAULT false,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            UNIQUE(user_id, announcement_id)
        );
    $sql$, v_id_type);
END $$;

ALTER TABLE public.user_presence
    ADD COLUMN IF NOT EXISTS member_name TEXT,
    ADD COLUMN IF NOT EXISTS member_role TEXT,
    ADD COLUMN IF NOT EXISTS login_time TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS device_info TEXT;

CREATE INDEX IF NOT EXISTS user_sessions_member_idx ON public.user_sessions (member_id, login_time DESC);
CREATE INDEX IF NOT EXISTS activities_created_at_idx ON public.activities (created_at DESC);

-- ==============================================================================
-- 3. GÜVENLİK VE MATEMATİKSEL KORUMA TRIGGER'LARI
-- ==============================================================================

-- 3.1. Zorunlu Bcrypt Şifre Hashleme ve Yetki Yükseltme Koruması
CREATE OR REPLACE FUNCTION public.protect_members_security()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    -- Güncelleme sırasında şifre boş bırakılmışsa mevcut şifreyi koru; yeni kayıtta boş şifreyi reddet
    IF TG_OP = 'UPDATE' AND (NEW.password IS NULL OR btrim(NEW.password) = '') THEN
        NEW.password := OLD.password;
    ELSIF TG_OP = 'INSERT' AND (NEW.password IS NULL OR btrim(NEW.password) = '') THEN
        RAISE EXCEPTION 'Güvenlik Koruması: Yeni üye şifresi boş bırakılamaz.';
    END IF;

    -- Düz metin şifre girildiyse otomatik Bcrypt ($2a$) ile hashle; bcryptjs v3 $2b$/$2y$ öneklerini pgcrypto uyumlu $2a$ yap!
    IF NEW.password IS NOT NULL AND NEW.password <> '' THEN
        IF NEW.password ~ '^\$2[by]\$' THEN
            NEW.password := regexp_replace(NEW.password, '^\$2[by]\$', '$2a$');
        ELSIF NEW.password !~ '^\$2a\$' THEN
            NEW.password := crypt(NEW.password, gen_salt('bf', 10));
        END IF;
    END IF;

    -- Yetki yükseltme koruması (SQL Editor 'postgres' ve 'service_role' hariç tüm istemciler için zorunlu)
    IF coalesce(auth.role(), '') <> 'service_role'
       AND current_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
        IF TG_OP = 'INSERT' THEN
            IF NEW.role = 'Admin' AND NOT public.is_strict_admin() THEN
                RAISE EXCEPTION 'Yetkisiz işlem: Admin rolünde yeni kullanıcı yalnızca tam yetkili Admin tarafından oluşturulabilir.';
            END IF;
            IF coalesce(NEW.screen_locked, false) = true AND NOT public.is_strict_admin() THEN
                NEW.screen_locked := false;
            END IF;
        END IF;

        IF TG_OP = 'UPDATE' THEN
            IF lower(coalesce(OLD.username, '')) = 'admin'
               AND (NEW.role <> 'Admin' OR NEW.status <> 'Aktif' OR lower(coalesce(NEW.username, '')) <> 'admin') THEN
                RAISE EXCEPTION 'Güvenlik Koruması: Kök admin hesabı pasife alınamaz veya yetkisi düşürülemez.';
            END IF;

            IF OLD.role = 'Admin' OR NEW.role = 'Admin' THEN
                IF NOT public.is_strict_admin() THEN
                    RAISE EXCEPTION 'Yetkisiz işlem: Admin rolü üzerinde yalnızca tam yetkili Admin işlem yapabilir.';
                END IF;
            END IF;

            IF OLD.id::text <> NEW.id::text OR OLD.role <> NEW.role OR OLD.status <> NEW.status
               OR OLD.username <> NEW.username THEN
                IF NOT public.is_admin_or_manager() THEN
                    RAISE EXCEPTION 'Yetkisiz işlem: Kullanıcı kimliği, kullanıcı adı, rolü veya durumu yalnızca yönetici tarafından değiştirilebilir.';
                END IF;
            END IF;

            IF OLD.screen_locked IS DISTINCT FROM NEW.screen_locked
               AND coalesce(current_setting('kurmatik.allow_screen_lock_rpc', true), '') <> '1' THEN
                RAISE EXCEPTION 'Yetkisiz işlem: Ekran kilidi yalnızca set_member_screen_locked RPC üzerinden değiştirilebilir.';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_members_security ON public.members;
CREATE TRIGGER trg_protect_members_security
    BEFORE INSERT OR UPDATE ON public.members
    FOR EACH ROW
    EXECUTE FUNCTION public.protect_members_security();

-- Mevcut tabloda düz metin veya $2b$/$2y$ önekli şifre varsa pgcrypto uyumlu $2a$ Bcrypt'e dönüştür
UPDATE public.members
SET password = regexp_replace(password, '^\$2[by]\$', '$2a$')
WHERE password ~ '^\$2[by]\$';

UPDATE public.members
SET password = crypt(password, gen_salt('bf', 10))
WHERE password IS NOT NULL AND password <> '' AND password !~ '^\$2[aby]\$';

-- 3.2. Matematiksel Fiyat Güvenlik Duvarı (Alış > Satış, <= 0 ve NaN Engeli; Satış NULL/boş destekli)
CREATE OR REPLACE FUNCTION public.validate_rate_math()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_buy NUMERIC;
    v_sell NUMERIC;
BEGIN
    IF NEW.buy IS NULL OR btrim(NEW.buy) !~ '^[0-9]+([.,][0-9]+)?$' THEN
        RAISE EXCEPTION 'Alış fiyatı geçerli kanonik sayı formatında olmalıdır (Ürün: %, Alış: %)', NEW.name, NEW.buy;
    END IF;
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
        IF btrim(NEW.sell) !~ '^[0-9]+([.,][0-9]+)?$' THEN
            RAISE EXCEPTION 'Satış fiyatı geçerli kanonik sayı formatında veya boş olmalıdır (Ürün: %, Satış: %)', NEW.name, NEW.sell;
        END IF;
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

-- 3.3. STRESS-10: İstemci PC/TV saat kaymasından (clock skew) etkilenmemek için user_presence.last_seen alanını her zaman sunucu saatiyle (now()) damgala
CREATE OR REPLACE FUNCTION public.stamp_user_presence_server_time()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

-- ==============================================================================
-- 4. RLS YARDIMCI FONKSİYONLARI VE SIKILAŞTIRILMIŞ POLİTİKALAR
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.current_member_id()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
    SELECT m.id::text
    FROM public.members m
    WHERE m.status = 'Aktif'
      AND (
          m.id::text = auth.uid()::text
          OR (
              auth.role() = 'authenticated'
              AND (
                  lower(coalesce(nullif(btrim(m.email), ''), m.username || '@kurmatik.local')) = lower(coalesce(auth.jwt()->>'email', ''))
                  OR lower(m.username || '@kurmatik.local') = lower(coalesce(auth.jwt()->>'email', ''))
              )
          )
      )
    ORDER BY (m.id::text = auth.uid()::text) DESC, m.created_at ASC
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_strict_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.members m
        WHERE m.id::text = public.current_member_id()
          AND m.role = 'Admin'
          AND m.status = 'Aktif'
    );
$$;

CREATE OR REPLACE FUNCTION public.is_admin_or_manager()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.members m
        WHERE m.id::text = public.current_member_id()
          AND m.role IN ('Admin', 'Yönetici')
          AND m.status = 'Aktif'
    );
$$;

-- STRESS-04: Sunucu Taraflı Kaba Kuvvet (Brute-Force) Hız Sınırı Tablosu (5 hatada 15 dk kilit)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
    identifier_key TEXT PRIMARY KEY,
    fail_count INT NOT NULL DEFAULT 0,
    first_fail_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    locked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_rate_limits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.record_auth_rate_limit_failure(p_key TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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

REVOKE EXECUTE ON FUNCTION public.record_auth_rate_limit_failure(TEXT) FROM PUBLIC, anon, authenticated;

-- Sunucu Taraflı Güvenli Giriş Doğrulama RPC'si (Parola hash'ini tarayıcıya ASLA döndürmez, sabit zamanlama ve hız sınırı uygular!)
DROP FUNCTION IF EXISTS public.verify_member_credentials(TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.verify_member_credentials(p_identifier TEXT, p_password TEXT)
RETURNS TABLE (
    id TEXT,
    name TEXT,
    username TEXT,
    role TEXT,
    status TEXT,
    shop_name TEXT,
    email TEXT,
    screen_locked BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_member public.members%ROWTYPE;
    v_clean TEXT := trim(coalesce(p_identifier, ''));
    v_headers JSONB;
    v_client_ip TEXT := 'unknown';
    v_rate_key TEXT;
    v_limit_rec public.auth_rate_limits%ROWTYPE;
    v_wait_secs INT;
    -- Olmayan kullanıcıda +83.8 ms zamanlama farkını (user enumeration) kapatan sabit Bcrypt cost-10 sahte hash
    v_dummy_hash CONSTANT TEXT := '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
BEGIN
    IF v_clean = '' OR coalesce(p_password, '') = '' THEN
        RETURN;
    END IF;

    BEGIN
        v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
        -- Güvenlik: İstemci tarafından taklit edilebilen x-forwarded-for ilk elemanından önce
        -- Cloudflare/proxy tarafından yazılan cf-connecting-ip başlığını tercih et.
        v_client_ip := coalesce(
            nullif(btrim(coalesce(v_headers ->> 'cf-connecting-ip', '')), ''),
            nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
            'unknown'
        );
    EXCEPTION WHEN OTHERS THEN
        v_client_ip := 'unknown';
    END;

    v_rate_key := lower(v_clean) || '|' || v_client_ip;

    -- Kilitli istemcide CPU tüketen crypt() fonksiyonunu HİÇ çağırmadan anında reddet (DoS koruması)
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
        -- Düz metin kalıntısı varsa anında Bcrypt'e yükselt
        UPDATE public.members
        SET password = crypt(p_password, gen_salt('bf', 10))
        WHERE public.members.id::text = v_member.id::text;
    END IF;

    -- Başarılı giriş: hız sınırı sayacını temizle
    DELETE FROM public.auth_rate_limits WHERE identifier_key = v_rate_key;

    -- STRESS-02 Öz-Onarım: Doğrulanmış aktif üyenin auth.users şifre/e-posta kaydı kaymışsa giriş anında senkronize et (Hayalet Oturum önleyici)
    IF coalesce(v_member.status, 'Aktif') = 'Aktif' THEN
        BEGIN
            UPDATE auth.users au
            SET encrypted_password = CASE
                    WHEN au.encrypted_password IS NULL OR au.encrypted_password <> crypt(p_password, au.encrypted_password)
                        THEN crypt(p_password, gen_salt('bf', 10))
                    ELSE au.encrypted_password
                END,
                email_confirmed_at = coalesce(au.email_confirmed_at, now()),
                updated_at = now()
            WHERE au.id::text = v_member.id::text
               OR lower(au.email) = lower(coalesce(nullif(btrim(v_member.email), ''), v_member.username || '@kurmatik.local'));
        EXCEPTION WHEN OTHERS THEN
            -- Yetki kısıtlı ortamlarda giriş doğrulamasını kesme
            NULL;
        END;
    END IF;

    RETURN QUERY
    SELECT
        v_member.id::text,
        v_member.name::text,
        v_member.username::text,
        v_member.role::text,
        v_member.status::text,
        v_member.shop_name::text,
        v_member.email::text,
        coalesce(v_member.screen_locked, false)::boolean;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_member_credentials(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_member_credentials(TEXT, TEXT) TO anon, authenticated;

-- STRESS-02: Admin / Yönetici veya Kullanıcının Kendi Şifre & E-Posta Değişikliğinde public.members <-> auth.users Atomik Senkronizasyonu
CREATE OR REPLACE FUNCTION public.sync_auth_user_credentials(
    p_member_id TEXT,
    p_plain_password TEXT DEFAULT NULL,
    p_old_email TEXT DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_caller_id TEXT := public.current_member_id();
    v_is_manager BOOLEAN := public.is_admin_or_manager();
    v_is_admin BOOLEAN := public.is_strict_admin();
    v_member public.members%ROWTYPE;
    v_target_email TEXT;
    v_auth_id UUID;
BEGIN
    IF v_caller_id IS NULL
       AND coalesce(auth.role(), '') = 'authenticated'
       AND p_old_email IS NOT NULL
       AND btrim(p_old_email) <> ''
       AND lower(btrim(p_old_email)) = lower(coalesce(auth.jwt()->>'email', '')) THEN
        SELECT m.id::text INTO v_caller_id
        FROM public.members m
        WHERE m.status = 'Aktif'
          AND m.id::text = coalesce(p_member_id, '')
        LIMIT 1;
    END IF;

    IF coalesce(auth.role(), '') <> 'authenticated' OR v_caller_id IS NULL THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Oturum doğrulanamadı.';
    END IF;

    IF NOT v_is_manager AND v_caller_id <> coalesce(p_member_id, '') THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Yalnızca kendi hesabınızı veya yönetici olarak üyeleri güncelleyebilirsiniz.';
    END IF;

    SELECT * INTO v_member
    FROM public.members m
    WHERE m.id::text = coalesce(p_member_id, '')
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF v_member.role = 'Admin' AND v_caller_id <> v_member.id::text AND NOT v_is_admin THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Admin hesabı yalnızca tam yetkili Admin tarafından güncellenebilir.';
    END IF;

    v_target_email := lower(coalesce(nullif(btrim(v_member.email), ''), v_member.username || '@kurmatik.local'));

    IF p_plain_password IS NOT NULL AND btrim(p_plain_password) <> '' THEN
        UPDATE public.members
        SET password = crypt(p_plain_password, gen_salt('bf', 10))
        WHERE id::text = v_member.id::text;
    END IF;

    BEGIN
        SELECT au.id INTO v_auth_id
        FROM auth.users au
        WHERE au.id::text = v_member.id::text
           OR lower(au.email) = v_target_email
           OR (p_old_email IS NOT NULL AND btrim(p_old_email) <> '' AND lower(au.email) = lower(btrim(p_old_email)))
        ORDER BY (au.id::text = v_member.id::text) DESC, (lower(au.email) = v_target_email) DESC
        LIMIT 1;

        IF v_auth_id IS NOT NULL THEN
            IF p_plain_password IS NOT NULL AND btrim(p_plain_password) <> '' THEN
                UPDATE auth.users
                SET encrypted_password = crypt(p_plain_password, gen_salt('bf', 10)),
                    email = CASE
                        WHEN NOT EXISTS (SELECT 1 FROM auth.users x WHERE lower(x.email) = v_target_email AND x.id <> v_auth_id)
                            THEN v_target_email
                        ELSE email
                    END,
                    raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object(
                        'name', v_member.name,
                        'username', v_member.username,
                        'shop_name', coalesce(v_member.shop_name, ''),
                        'email', v_target_email
                    ),
                    email_confirmed_at = coalesce(email_confirmed_at, now()),
                    updated_at = now()
                WHERE id = v_auth_id;
            ELSE
                UPDATE auth.users
                SET email = CASE
                        WHEN NOT EXISTS (SELECT 1 FROM auth.users x WHERE lower(x.email) = v_target_email AND x.id <> v_auth_id)
                            THEN v_target_email
                        ELSE email
                    END,
                    raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object(
                        'name', v_member.name,
                        'username', v_member.username,
                        'shop_name', coalesce(v_member.shop_name, ''),
                        'email', v_target_email
                    ),
                    email_confirmed_at = coalesce(email_confirmed_at, now()),
                    updated_at = now()
                WHERE id = v_auth_id;
            END IF;

            UPDATE auth.identities
            SET identity_data = coalesce(identity_data, '{}'::jsonb) || jsonb_build_object(
                    'email', v_target_email,
                    'email_verified', true
                ),
                updated_at = now()
            WHERE user_id = v_auth_id AND provider = 'email';
        ELSIF p_plain_password IS NOT NULL AND btrim(p_plain_password) <> '' THEN
            -- Admin panelinden yeni üye eklendiğinde auth.users + auth.identities kaydı henüz yoksa aynı UUID ile anında oluştur
            INSERT INTO auth.users (
                instance_id, id, aud, role, email, encrypted_password,
                email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                created_at, updated_at,
                confirmation_token, email_change, email_change_token_new, recovery_token
            )
            VALUES (
                coalesce((SELECT instance_id FROM auth.users LIMIT 1), '00000000-0000-0000-0000-000000000000'::uuid),
                v_member.id::uuid,
                'authenticated',
                'authenticated',
                v_target_email,
                crypt(p_plain_password, gen_salt('bf', 10)),
                now(),
                '{"provider":"email","providers":["email"]}'::jsonb,
                jsonb_build_object(
                    'sub', v_member.id::text,
                    'email', v_target_email,
                    'email_verified', true,
                    'name', v_member.name,
                    'username', v_member.username,
                    'shop_name', coalesce(v_member.shop_name, '')
                ),
                now(),
                now(),
                '', '', '', ''
            )
            ON CONFLICT (id) DO NOTHING;

            INSERT INTO auth.identities (
                id, user_id, identity_data, provider, provider_id,
                last_sign_in_at, created_at, updated_at
            )
            SELECT
                gen_random_uuid(),
                v_member.id::uuid,
                jsonb_build_object(
                    'sub', v_member.id::text,
                    'email', v_target_email,
                    'email_verified', true,
                    'phone_verified', false
                ),
                'email',
                v_member.id::text,
                now(),
                now(),
                now()
            WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_member.id::uuid)
              AND NOT EXISTS (
                  SELECT 1 FROM auth.identities i
                  WHERE i.user_id = v_member.id::uuid AND i.provider = 'email'
              );
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'auth.users senkron uyarısı: %', SQLERRM;
    END;

    -- Yönetici başka bir üyenin şifresini sıfırladıysa o üyenin eski açık oturumlarını düşür
    IF p_plain_password IS NOT NULL AND btrim(p_plain_password) <> '' AND v_caller_id <> v_member.id::text THEN
        UPDATE public.user_sessions
        SET is_active = false,
            logout_time = coalesce(logout_time, now())
        WHERE member_id::text = v_member.id::text
          AND is_active = true;
    END IF;

    RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_auth_user_credentials(TEXT, TEXT, TEXT) TO authenticated;

-- 3 TARAFLI ATOMİK SİLME SENKRONU:
-- public.members tablosundan bir üye silindiği saniyede (tekli, toplu veya SQL üzerinden),
-- Supabase Authentication (auth.users + CASCADE ile auth.identities, auth.sessions, auth.refresh_tokens),
-- bildirimler ve giriş hız sınırı kayıtları da aynı transaction içinde otomatik temizlenir!
CREATE OR REPLACE FUNCTION public.handle_member_deleted_cleanup_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_old_email TEXT;
    v_fallback_email TEXT;
BEGIN
    v_old_email := lower(nullif(btrim(coalesce(OLD.email, '')), ''));
    v_fallback_email := lower(btrim(coalesce(OLD.username, '')) || '@kurmatik.local');

    DELETE FROM public.user_notifications
    WHERE user_id::text = OLD.id::text;

    DELETE FROM public.auth_rate_limits
    WHERE split_part(identifier_key, '|', 1) IN (
        lower(btrim(coalesce(OLD.username, ''))),
        coalesce(v_old_email, ''),
        v_fallback_email
    );

    -- Yalnızca silinen üyeye ait olan (başka aktif bir public.members satırıyla eşleşmeyen) auth.users kaydını sil
    BEGIN
        DELETE FROM auth.users au
        WHERE (
            au.id::text = OLD.id::text
            OR (v_old_email IS NOT NULL AND lower(au.email) = v_old_email)
            OR lower(au.email) = v_fallback_email
        )
        AND NOT EXISTS (
            SELECT 1 FROM public.members m
            WHERE m.id::text = au.id::text
               OR (m.email IS NOT NULL AND lower(btrim(m.email)) = lower(au.email))
               OR lower(btrim(m.username) || '@kurmatik.local') = lower(au.email)
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'auth.users silme senkron uyarısı: %', SQLERRM;
    END;

    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_cleanup_auth_user_on_member_delete ON public.members;
CREATE TRIGGER trg_cleanup_auth_user_on_member_delete
    AFTER DELETE ON public.members
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_member_deleted_cleanup_auth();

-- Admin / Yönetici için Atomik Üye Silme RPC Fonksiyonu (public.members + Trigger ile auth.users)
CREATE OR REPLACE FUNCTION public.delete_members_sync(p_member_ids TEXT[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_caller_id TEXT := public.current_member_id();
    v_is_manager BOOLEAN := public.is_admin_or_manager();
    v_is_admin BOOLEAN := public.is_strict_admin();
    v_deleted_count INTEGER := 0;
BEGIN
    IF coalesce(auth.role(), '') <> 'authenticated' OR v_caller_id IS NULL OR NOT v_is_manager THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Üye silmek için Admin veya Yönetici oturumu gereklidir.';
    END IF;

    IF p_member_ids IS NULL OR array_length(p_member_ids, 1) IS NULL THEN
        RETURN 0;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.members m
        WHERE m.id::text = ANY(p_member_ids)
          AND (lower(m.username) = 'admin' OR (m.role = 'Admin' AND NOT v_is_admin) OR m.id::text = v_caller_id)
    ) THEN
        RAISE EXCEPTION 'Güvenlik Koruması: Kök Admin hesabı veya kendi aktif oturumunuz silinemez.';
    END IF;

    DELETE FROM public.members m
    WHERE m.id::text = ANY(p_member_ids)
      AND lower(m.username) <> 'admin'
      AND m.id::text <> v_caller_id
      AND (v_is_admin OR m.role <> 'Admin');

    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
    RETURN v_deleted_count;
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_members_sync(TEXT[]) TO authenticated;

-- Yetim Oturum ve 90 Günlük Log Temizleme Fonksiyonu
CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions_and_logs()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    -- Elektrik kesintisi sonrası kalp atışı 5 dakikayı aşmış yetim oturumları kapat
    UPDATE public.user_presence
    SET is_online = false
    WHERE is_online = true AND last_seen < now() - interval '5 minutes';

    UPDATE public.user_sessions s
    SET is_active = false,
        logout_time = coalesce(s.logout_time, now())
    WHERE s.is_active = true
      AND EXISTS (
          SELECT 1 FROM public.user_presence p
          WHERE p.member_id::text = s.member_id::text
            AND p.last_seen < now() - interval '5 minutes'
      );

    DELETE FROM public.history_logs WHERE created_at < now() - interval '90 days';
    DELETE FROM public.activities WHERE created_at < now() - interval '90 days';
    DELETE FROM public.user_sessions WHERE is_active = false AND login_time < now() - interval '30 days';
    DELETE FROM public.auth_rate_limits WHERE updated_at < now() - interval '1 day';
END;
$$;

-- Temizlik fonksiyonunu dış istemcilere (anon/authenticated) kapat; yalnızca sunucu (service_role / pg_cron) çağırabilir
REVOKE EXECUTE ON FUNCTION public.cleanup_stale_sessions_and_logs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_stale_sessions_and_logs() TO service_role;

-- Tüm tablolarda RLS'i etkinleştir
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ticker_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.members ENABLE ROW LEVEL SECURITY;
-- Mevcut veritabanlarında eski 70..160 CHECK kısıtını 70..220 olarak güncelle (idempotent)
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.member_settings'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%display_font_size%'
    LOOP
        EXECUTE format('ALTER TABLE public.member_settings DROP CONSTRAINT %I', r.conname);
    END LOOP;
    ALTER TABLE public.member_settings
        ADD CONSTRAINT member_settings_display_font_size_check
        CHECK (display_font_size BETWEEN 70 AND 220);
END $$;

ALTER TABLE public.member_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.history_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;

-- Eski gevşek / çelişkili politikaları temizle
DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN
        SELECT policyname, tablename
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN (
              'settings', 'rates', 'ticker_items', 'live_rates', 'members',
              'member_settings', 'history_logs', 'user_sessions', 'user_presence',
              'activities', 'announcements', 'user_notifications'
          )
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', pol.policyname, pol.tablename);
    END LOOP;
END $$;

-- 4.1. live_rates: Vitrin ve panolar okuyabilir; YALNIZCA service_role (Ingestion) yazabilir!
CREATE POLICY "live_rates_select_public" ON public.live_rates
    FOR SELECT USING (true);

-- 4.2. settings, rates, ticker_items: Kiosk/TV ekranları 7/24 okuyabilir; YALNIZCA Admin/Yönetici yazabilir/silebilir!
CREATE POLICY "settings_select_public" ON public.settings
    FOR SELECT USING (true);
CREATE POLICY "settings_write_admin" ON public.settings
    FOR ALL USING (public.is_admin_or_manager()) WITH CHECK (public.is_admin_or_manager());

CREATE POLICY "rates_select_public" ON public.rates
    FOR SELECT USING (true);
CREATE POLICY "rates_write_admin" ON public.rates
    FOR ALL USING (public.is_admin_or_manager()) WITH CHECK (public.is_admin_or_manager());

CREATE POLICY "ticker_select_public" ON public.ticker_items
    FOR SELECT USING (true);
CREATE POLICY "ticker_write_admin" ON public.ticker_items
    FOR ALL USING (public.is_admin_or_manager()) WITH CHECK (public.is_admin_or_manager());

-- 4.3. members: Hem anon hem authenticated rollerine parola hash sütunu okuması kapatıldı; Admin harici hiç kimse Admin silemez
REVOKE SELECT (password) ON public.members FROM anon, authenticated;
CREATE POLICY "members_select_auth_lookup" ON public.members
    FOR SELECT USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND (id::text = auth.uid()::text OR id::text = public.current_member_id()))
    );
CREATE POLICY "members_insert_policy" ON public.members
    FOR INSERT WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND id::text = auth.uid()::text AND role = 'Üye')
    );
CREATE POLICY "members_update_policy" ON public.members
    FOR UPDATE USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND id::text = public.current_member_id())
    )
    WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND id::text = public.current_member_id())
    );
CREATE POLICY "members_delete_admin_only" ON public.members
    FOR DELETE USING (
        public.is_strict_admin()
        OR (public.is_admin_or_manager() AND role <> 'Admin')
    );

-- 4.4. member_settings (Kiracı İzolasyonu): Her kuyumcu YALNIZCA kendi dükkan ayarını okuyup değiştirebilir!
CREATE POLICY "member_settings_isolated" ON public.member_settings
    FOR ALL
    USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    )
    WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );

-- 4.5. announcements & user_notifications: Dış kullanıcı duyuru silemez veya yayınlayamaz; girişsiz TV vitrinleri yalnızca 'Tüm Vitrinler (TV)' acil duyurularını alabilir (STRESS-12)
CREATE POLICY "announcements_select_authenticated" ON public.announcements
    FOR SELECT USING (
        public.is_admin_or_manager()
        OR target_group = 'Tüm Vitrinler (TV)'
        OR (auth.role() = 'authenticated' AND target_group IN ('Tüm Üyeler', 'Standart Üye'))
    );
CREATE POLICY "announcements_write_admin_only" ON public.announcements
    FOR ALL USING (public.is_admin_or_manager()) WITH CHECK (public.is_admin_or_manager());

CREATE POLICY "user_notifications_own_only" ON public.user_notifications
    FOR ALL
    USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND user_id::text = public.current_member_id())
    )
    WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND user_id::text = public.current_member_id())
    );

-- 4.6. user_sessions: Hiçbir dış kullanıcı başkasının oturumunu kapatamaz veya silemez!
CREATE POLICY "sessions_select_own_or_admin" ON public.user_sessions
    FOR SELECT USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "sessions_insert_own" ON public.user_sessions
    FOR INSERT WITH CHECK (
        auth.role() = 'authenticated' AND member_id::text = public.current_member_id()
    );
CREATE POLICY "sessions_update_own_or_admin" ON public.user_sessions
    FOR UPDATE USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    )
    WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "sessions_delete_admin_only" ON public.user_sessions
    FOR DELETE USING (public.is_admin_or_manager());

-- 4.7. user_presence: Üye yalnızca kendi kaydını görebilir/yazabilir; Admin tümünü izler
CREATE POLICY "presence_select_authenticated" ON public.user_presence
    FOR SELECT USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "presence_write_own_or_admin" ON public.user_presence
    FOR INSERT WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "presence_update_own_or_admin" ON public.user_presence
    FOR UPDATE USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "presence_delete_admin_only" ON public.user_presence
    FOR DELETE USING (public.is_admin_or_manager());

-- 4.8. history_logs & activities: Sahte denetim kaydı basılması ve yabancı aktivite okunması engellendi
CREATE POLICY "history_select_authenticated" ON public.history_logs
    FOR SELECT USING (auth.role() = 'authenticated');
CREATE POLICY "history_insert_authenticated" ON public.history_logs
    FOR INSERT WITH CHECK (public.is_admin_or_manager());
CREATE POLICY "history_delete_admin_only" ON public.history_logs
    FOR DELETE USING (public.is_admin_or_manager());

CREATE POLICY "activities_select_authenticated" ON public.activities
    FOR SELECT USING (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "activities_insert_authenticated" ON public.activities
    FOR INSERT WITH CHECK (
        public.is_admin_or_manager()
        OR (auth.role() = 'authenticated' AND member_id::text = public.current_member_id())
    );
CREATE POLICY "activities_delete_admin_only" ON public.activities
    FOR DELETE USING (public.is_admin_or_manager());

-- ==============================================================================
-- 5. REALTIME YAYINLARININ AKTİFLEŞTİRİLMESİ
-- ==============================================================================
DO $$
DECLARE
    tbl TEXT;
    realtime_tables TEXT[] := ARRAY[
        'settings', 'rates', 'ticker_items', 'live_rates', 'members',
        'announcements', 'user_notifications', 'user_presence',
        'user_sessions', 'activities'
    ];
BEGIN
    FOREACH tbl IN ARRAY realtime_tables LOOP
        BEGIN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
        EXCEPTION WHEN duplicate_object THEN
            NULL;
        END;
    END LOOP;
END $$;

-- ==============================================================================
-- 6. VARSAYILAN BAŞLANGIÇ VERİLERİ (SEED DATA & CANLI SEMBOL BAĞLANTILARI)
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

-- Varsayılan Admin Kullanıcısı (Sabit bilinen test hash'i yerine her kurulumda benzersiz kriptografik Bcrypt üretilir)
INSERT INTO public.members (name, username, password, role, status, email)
VALUES (
    'Merkez Yönetici',
    'admin',
    crypt(gen_random_uuid()::text, gen_salt('bf', 10)),
    'Admin',
    'Aktif',
    'admin@kurmatik.local'
)
ON CONFLICT (username) DO NOTHING;

-- Eğer rates tablosu boşsa 15 temel kuyumcu/döviz kalemini canlı sembolleriyle ekle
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

-- Eğer ticker_items tablosu boşsa varsayılan alt bant kalemlerini canlı sembolleriyle ekle
INSERT INTO public.ticker_items (name, value, change, is_up, is_visible, live_symbol, order_index)
SELECT * FROM (VALUES
    ('Gram Altın', '7076.00', '+0.00%', true, true, 'HAS',    1),
    ('Çeyrek',     '11955.00','+0.00%', true, true, 'CEYREK', 2),
    ('Tam Altın',  '47675.00','+0.00%', true, true, 'TAM',    3),
    ('USD/TRY',    '43.73',   '+0.00%', true, true, 'USD',    4),
    ('EUR/TRY',    '51.83',   '+0.00%', true, true, 'EUR',    5)
) AS seed(name, value, change, is_up, is_visible, live_symbol, order_index)
WHERE NOT EXISTS (SELECT 1 FROM public.ticker_items LIMIT 1);

UPDATE public.ticker_items SET live_symbol = 'HAS'    WHERE live_symbol IS NULL AND lower(name) LIKE '%gram altın%';
UPDATE public.ticker_items SET live_symbol = 'CEYREK' WHERE live_symbol IS NULL AND lower(name) LIKE '%çeyrek%';
UPDATE public.ticker_items SET live_symbol = 'TAM'    WHERE live_symbol IS NULL AND lower(name) LIKE '%tam altın%';
UPDATE public.ticker_items SET live_symbol = 'USD'    WHERE live_symbol IS NULL AND (lower(name) LIKE '%usd%' OR lower(name) LIKE '%dolar%');
UPDATE public.ticker_items SET live_symbol = 'EUR'    WHERE live_symbol IS NULL AND (lower(name) LIKE '%eur%' OR lower(name) LIKE '%euro%');

-- Eksik performans indeksleri (idempotent)
CREATE INDEX IF NOT EXISTS user_sessions_active_idx
    ON public.user_sessions (login_time DESC) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS history_logs_item_created_idx
    ON public.history_logs (item_name, created_at DESC);
CREATE INDEX IF NOT EXISTS user_presence_online_seen_idx
    ON public.user_presence (is_online, last_seen DESC);

DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.settings'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%display_font_size%'
    LOOP
        EXECUTE format('ALTER TABLE public.settings DROP CONSTRAINT %I', r.conname);
    END LOOP;
    ALTER TABLE public.settings
        ADD CONSTRAINT settings_display_font_size_check
        CHECK (display_font_size BETWEEN 70 AND 220);
END $$;

-- pg_cron etkinse otomatik gece/5 dk yetim oturum ve log temizliğini zamanla (etkin değilse uyarı üret)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.schedule('kurmatik-session-log-cleanup', '*/15 * * * *', 'SELECT public.cleanup_stale_sessions_and_logs();');
    ELSE
        RAISE WARNING 'pg_cron kurulu degil; otomatik oturum/log temizligi icin etkinlestirin veya SUPABASE_SECRET_KEY tanimlayin.';
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'pg_cron schedule atlandi: %', SQLERRM;
END $$;
