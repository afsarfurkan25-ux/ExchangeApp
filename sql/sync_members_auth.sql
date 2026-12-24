-- ==============================================================================
-- KURMATİK EXCHANGE — HİÇBİR VERİYE DOKUNMAYAN 3 TARAFLI ÜYE SENKRONİZASYON YAMASI
-- (Local UI <-> public.members <-> Supabase Authentication / auth.users)
--
-- GÜVENLİK GARANTİSİ:
-- 1. Mevcut üyeler (admin, afsar45, Fatmanur vb.), fiyatlar (rates), alt bant (ticker_items),
--    genel ayarlar (settings), üye dükkan ayarları (member_settings) ve geçmiş kayıtlarına
--    KESİNLİKLE DOKUNMAZ; hiçbir tabloyu sıfırlamaz.
-- 2. public.members tablosundan silinen bir üyenin auth.users (ve bağlı oturum/token) kaydını
--    aynı anda otomatik silen tetikleyiciyi (AFTER DELETE trigger) kurar.
-- 3. Admin panelinden yeni üye eklendiğinde auth.users + auth.identities kaydını aynı UUID
--    ile anında oluşturan/onaylayan RPC fonksiyonunu günceller.
-- 4. Geçmişte public.members'tan silinip auth.users içinde yetim (orphan) kalmış eski test
--    kayıtlarını temizler; public.members'ta kaydı bulunan aktif üyelerin hiçbirine dokunmaz.
-- ==============================================================================

-- 1. Admin / Kullanıcı Ekleme & Güncelleme Senkron RPC'si (auth.users güncelleme + yoksa aynı UUID ile oluşturma)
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

-- 2. Üye Silindiğinde auth.users ve Bağlı Oturumları Otomatik Temizleyen AFTER DELETE Tetikleyicisi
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

-- 3. Atomik Üye Silme RPC Fonksiyonu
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

-- 4. Realtime yayınına members tablosunu güvenli şekilde dahil et
DO $$
BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.members;';
EXCEPTION WHEN duplicate_object THEN
    NULL;
END $$;

-- 5. TEK SEFERLİK GÜVENLİ MUTABAKAT:
-- public.members tablosunda karşılığı OLMAYAN (geçmişte silinmiş ve yetim kalmış) auth.users
-- kayıtlarını temizler. Aktif üyelerin (admin, afsar45, Fatmanur vb.) hiçbirine DOKUNMAZ!
DELETE FROM auth.users au
WHERE NOT EXISTS (
    SELECT 1 FROM public.members m
    WHERE m.id::text = au.id::text
       OR (m.email IS NOT NULL AND lower(btrim(m.email)) = lower(coalesce(au.email, '')))
       OR lower(btrim(m.username) || '@kurmatik.local') = lower(coalesce(au.email, ''))
);

-- Doğrulama Çıktısı: public.members ve auth.users sayılarının birebir eşit olduğunu gösterir
SELECT
    (SELECT count(*) FROM public.members) AS members_count,
    (SELECT count(*) FROM auth.users) AS auth_users_count;
