-- ==============================================================================
-- KURMATİK EXCHANGE — ÜYE / YÖNETİCİ UZAKTAN EKRAN KARARTMA (screen_locked)
-- ==============================================================================
-- Kurallar:
--   1. Admin     -> 'Yönetici' ve 'Üye' ekranlarını karartabilir / açabilir.
--   2. Yönetici  -> YALNIZCA 'Üye' ekranlarını karartabilir / açabilir.
--   3. Üye       -> Yetkisiz.
--   4. Hiç kimse 'Admin' hesabını veya kendi hesabını kilitleyemez.
--   5. 'status' (Aktif/Pasif) alanından bağımsız çalışır.
-- İdempotenttir; UUID ve TEXT members.id şemalarının ikisiyle de uyumludur.
-- ==============================================================================

ALTER TABLE public.members
    ADD COLUMN IF NOT EXISTS screen_locked BOOLEAN NOT NULL DEFAULT false;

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

    UPDATE public.members
    SET screen_locked = COALESCE(p_locked, false)
    WHERE id::text = v_target_id;

    RETURN COALESCE(p_locked, false);
END;
$$;

REVOKE ALL ON FUNCTION public.set_member_screen_locked(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_screen_locked(TEXT, BOOLEAN) TO authenticated;

DO $$
BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.members;';
EXCEPTION WHEN duplicate_object THEN
    NULL;
END $$;
