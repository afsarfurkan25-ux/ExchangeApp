-- ==============================================================================
-- KURMATİK EXCHANGE — ÜYE / YÖNETİCİ UZAKTAN EKRAN KARARTMA (screen_locked)
-- GÜVENLİK SERTLEŞTİRMESİ (v1.3.57)
-- ==============================================================================
-- Kurallar:
--   1. Admin     -> 'Yönetici' ve 'Üye' ekranlarını karartabilir / açabilir.
--   2. Yönetici  -> YALNIZCA 'Üye' ekranlarını karartabilir / açabilir.
--   3. Üye       -> Yetkisiz.
--   4. Hiç kimse 'Admin' hesabını veya kendi hesabını kilitleyemez.
--   5. Doğrudan PostgREST UPDATE ile screen_locked alanı DEĞİŞTİRİLEMEZ
--      (yalnızca set_member_screen_locked RPC'sinin transaction-local izniyle).
--   6. verify_member_credentials dönüşüne screen_locked eklenir; kilitli
--      kullanıcı çıkış + tekrar giriş yapsa bile kilitsiz açılmaz.
--   7. 'status' (Aktif/Pasif) alanından bağımsız çalışır.
-- İdempotenttir; UUID ve TEXT members.id şemalarının ikisiyle de uyumludur.
-- ==============================================================================

ALTER TABLE public.members
    ADD COLUMN IF NOT EXISTS screen_locked BOOLEAN NOT NULL DEFAULT false;

-- 1. Trigger koruması: Doğrudan PostgREST UPDATE ile self-unlock,
--    Yönetici->Yönetici kilit değiştirme veya Admin self-lock kesin engellenir.
CREATE OR REPLACE FUNCTION public.protect_members_security()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (NEW.password IS NULL OR btrim(NEW.password) = '') THEN
        NEW.password := OLD.password;
    ELSIF TG_OP = 'INSERT' AND (NEW.password IS NULL OR btrim(NEW.password) = '') THEN
        RAISE EXCEPTION 'Güvenlik Koruması: Yeni üye şifresi boş bırakılamaz.';
    END IF;

    IF NEW.password IS NOT NULL AND NEW.password <> '' THEN
        IF NEW.password ~ '^\$2[by]\$' THEN
            NEW.password := regexp_replace(NEW.password, '^\$2[by]\$', '$2a$');
        ELSIF NEW.password !~ '^\$2a\$' THEN
            NEW.password := crypt(NEW.password, gen_salt('bf', 10));
        END IF;
    END IF;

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

-- 2. Güvenli ekran kilitleme RPC'si (p_locked NULL reddi + transaction-local trigger anahtarı)
CREATE OR REPLACE FUNCTION public.set_member_screen_locked(p_member_id TEXT, p_locked BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller_id TEXT := public.current_member_id();
    v_caller_role TEXT;
    v_target_id TEXT;
    v_target_role TEXT;
    v_target_username TEXT;
BEGIN
    IF p_locked IS NULL THEN
        RAISE EXCEPTION 'Geçersiz parametre: Kilit değeri boolean (true/false) olmalıdır.';
    END IF;

    IF v_caller_id IS NULL OR v_caller_id = '' THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Oturum doğrulanamadı.';
    END IF;

    SELECT role INTO v_caller_role
    FROM public.members
    WHERE id::text = v_caller_id
      AND status = 'Aktif';

    IF v_caller_role IS NULL OR v_caller_role NOT IN ('Admin', 'Yönetici') THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Ekran karartma yalnızca Admin veya Yönetici tarafından yapılabilir.';
    END IF;

    SELECT id::text, role, lower(username)
    INTO v_target_id, v_target_role, v_target_username
    FROM public.members
    WHERE id::text = p_member_id
    FOR UPDATE;

    IF v_target_id IS NULL THEN
        RAISE EXCEPTION 'Kullanıcı bulunamadı.';
    END IF;

    IF v_target_id = v_caller_id THEN
        RAISE EXCEPTION 'Kendi ekranınızı kilitleyemezsiniz.';
    END IF;

    IF v_target_role = 'Admin' OR v_target_username = 'admin' THEN
        RAISE EXCEPTION 'Admin hesabı kilitlenemez.';
    END IF;

    IF v_caller_role = 'Yönetici' AND v_target_role <> 'Üye' THEN
        RAISE EXCEPTION 'Yönetici yalnızca Üye hesaplarının ekranını karartabilir.';
    END IF;

    PERFORM set_config('kurmatik.allow_screen_lock_rpc', '1', true);
    UPDATE public.members
    SET screen_locked = p_locked
    WHERE id::text = v_target_id;
    PERFORM set_config('kurmatik.allow_screen_lock_rpc', '', true);

    RETURN p_locked;
END;
$$;

REVOKE ALL ON FUNCTION public.set_member_screen_locked(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_screen_locked(TEXT, BOOLEAN) TO authenticated;

-- 3. verify_member_credentials dönüşüne screen_locked ekle (çıkış + giriş kilit aşımını kapatır)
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
    v_dummy_hash CONSTANT TEXT := '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
BEGIN
    IF v_clean = '' OR coalesce(p_password, '') = '' THEN
        RETURN;
    END IF;

    BEGIN
        v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
        v_client_ip := coalesce(
            nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
            nullif(btrim(coalesce(v_headers ->> 'cf-connecting-ip', '')), ''),
            'unknown'
        );
    EXCEPTION WHEN OTHERS THEN
        v_client_ip := 'unknown';
    END;

    v_rate_key := lower(v_clean) || '|' || v_client_ip;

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
        WHERE public.members.id::text = v_member.id::text;
    END IF;

    DELETE FROM public.auth_rate_limits WHERE identifier_key = v_rate_key;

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

DO $$
BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.members;';
EXCEPTION WHEN duplicate_object THEN
    NULL;
END $$;
