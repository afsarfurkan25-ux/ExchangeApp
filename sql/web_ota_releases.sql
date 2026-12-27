-- ==============================================================================
-- KURMATİK EXCHANGE — ADIM 2: ONAYLI (BLUE-GREEN) HİBRİT WEB OTA SÜRÜM TABLOSU
-- ==============================================================================
-- Amaç:
--   1. Yeni Web OTA paketleri önce 'staged' (yalnızca Admin görür) kanalına düşer.
--   2. Admin panelinden "Kullanıcılara Gönder" (promote_app_release RPC) çağrılınca
--      tek atomik işlemle 'public' kanalına geçer ve Realtime ile panellere/TV'lere bildirilir.
--   3. Sorun olursa "Eskiye Dön" (rollback_app_release RPC) ile bir önceki sağlam
--      'archived' sürüme tek hareketle geri dönülür.
--   4. Host kilidi (yalnızca https://kurmatik.net/indir/web-releases/), SHA-256 hex
--      zorunluluğu ve strict Admin RLS ile korunur.
-- İdempotenttir: Birden fazla kez güvenle çalıştırılabilir.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.app_releases (
    id BIGSERIAL PRIMARY KEY,
    version_name TEXT NOT NULL CHECK (version_name ~ '^\d+\.\d+\.\d+$' AND char_length(version_name) <= 32),
    version_code INTEGER NOT NULL CHECK (version_code > 0),
    min_native_version_code INTEGER NOT NULL CHECK (min_native_version_code > 0),
    bundle_url TEXT NOT NULL CHECK (
        bundle_url ~ '^https://(www\.)?kurmatik\.net/indir/web-releases/.*\.zip$'
        AND position('..' in bundle_url) = 0
        AND position(E'\\' in bundle_url) = 0
    ),
    sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 20971520),
    file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
    slot TEXT NOT NULL CHECK (slot IN ('blue', 'green')),
    channel TEXT NOT NULL DEFAULT 'staged' CHECK (channel IN ('staged', 'public', 'archived')),
    release_notes TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    published_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ,
    UNIQUE (version_name, slot)
);

-- Aynı anda en fazla BİR (1) adet aktif 'public' sürüm olabilir
CREATE UNIQUE INDEX IF NOT EXISTS ux_app_releases_single_public
    ON public.app_releases ((channel))
    WHERE channel = 'public';

CREATE INDEX IF NOT EXISTS ix_app_releases_channel_created
    ON public.app_releases (channel, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_app_releases_channel_published
    ON public.app_releases (channel, published_at DESC);

-- ==============================================================================
-- RLS (ROW LEVEL SECURITY) — STAGED / YAZMA / YAYIN YALNIZCA STRICT ADMIN
-- ==============================================================================
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "app_releases_select_public_or_admin" ON public.app_releases;
CREATE POLICY "app_releases_select_public_or_admin" ON public.app_releases
    FOR SELECT
    USING (channel = 'public' OR public.is_strict_admin());

DROP POLICY IF EXISTS "app_releases_write_admin_only" ON public.app_releases;
CREATE POLICY "app_releases_write_admin_only" ON public.app_releases
    FOR ALL
    USING (public.is_strict_admin())
    WITH CHECK (public.is_strict_admin());

-- ==============================================================================
-- ATOMİK BLUE-GREEN YAYIN RPC'LERİ (SECURITY DEFINER + STRICT ADMIN KİLİDİ)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.promote_app_release(p_release_id BIGINT)
RETURNS public.app_releases
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_target public.app_releases;
    v_caller TEXT := public.current_member_id();
BEGIN
    IF NOT public.is_strict_admin() THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Sürüm yayınlama yalnızca tam yetkili Admin tarafından yapılabilir.';
    END IF;

    -- Eşzamanlı promote/rollback çağrılarında tekil 'public' indeks çakışmasını (23505) engelle
    PERFORM pg_advisory_xact_lock(72409152);

    SELECT * INTO v_target
    FROM public.app_releases
    WHERE id = p_release_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Yayınlanacak sürüm bulunamadı (id=%).', p_release_id;
    END IF;

    IF v_target.channel = 'public' THEN
        RETURN v_target;
    END IF;

    -- Tekil 'public' indeksi ihlal etmemek için önce eski public satırı arşivle
    UPDATE public.app_releases
    SET channel = 'archived'
    WHERE channel = 'public'
      AND id <> p_release_id;

    UPDATE public.app_releases
    SET channel = 'public',
        published_by = v_caller,
        published_at = now()
    WHERE id = p_release_id
    RETURNING * INTO v_target;

    RETURN v_target;
END;
$$;

REVOKE ALL ON FUNCTION public.promote_app_release(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_app_release(BIGINT) TO authenticated;

CREATE OR REPLACE FUNCTION public.rollback_app_release(p_target_release_id BIGINT DEFAULT NULL)
RETURNS public.app_releases
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_target public.app_releases;
    v_caller TEXT := public.current_member_id();
BEGIN
    IF NOT public.is_strict_admin() THEN
        RAISE EXCEPTION 'Yetkisiz işlem: Geri dönüş (rollback) yalnızca tam yetkili Admin tarafından yapılabilir.';
    END IF;

    PERFORM pg_advisory_xact_lock(72409152);

    IF p_target_release_id IS NOT NULL THEN
        SELECT * INTO v_target
        FROM public.app_releases
        WHERE id = p_target_release_id
          AND channel = 'archived'
          AND published_at IS NOT NULL
        FOR UPDATE;
    ELSE
        SELECT * INTO v_target
        FROM public.app_releases
        WHERE channel = 'archived'
          AND published_at IS NOT NULL
        ORDER BY published_at DESC, id DESC
        LIMIT 1
        FOR UPDATE;
    END IF;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Geri dönülecek önceki sağlam sürüm bulunamadı.';
    END IF;

    UPDATE public.app_releases
    SET channel = 'archived'
    WHERE channel = 'public'
      AND id <> v_target.id;

    UPDATE public.app_releases
    SET channel = 'public',
        published_by = v_caller,
        published_at = now()
    WHERE id = v_target.id
    RETURNING * INTO v_target;

    RETURN v_target;
END;
$$;

REVOKE ALL ON FUNCTION public.rollback_app_release(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollback_app_release(BIGINT) TO authenticated;

-- ==============================================================================
-- REALTIME YAYINI (RLS aktif olduğu için non-admin yalnız 'public' değişimini görür)
-- ==============================================================================
DO $$
BEGIN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.app_releases;';
EXCEPTION WHEN duplicate_object THEN
    NULL;
END $$;

-- ==============================================================================
-- BAŞLANGIÇ KAYDI (v1.3.46 — BLUE SLOT, DOĞRULANMIŞ MEVCUT CANLI PAKET)
-- ==============================================================================
INSERT INTO public.app_releases (
    version_name,
    version_code,
    min_native_version_code,
    bundle_url,
    sha256,
    size_bytes,
    file_count,
    slot,
    channel,
    release_notes,
    published_at
)
VALUES (
    '1.3.46',
    50,
    50,
    'https://kurmatik.net/indir/web-releases/v1.3.46/web-bundle.zip',
    'c34815b3e20088bdac84a43e3c656433cd2e9c78d5752bd864da37c425bcf303',
    383166,
    10,
    'blue',
    'public',
    'SAĞLAM HALİ — Blue-Green başlangıç taban sürümü (v1.3.46)',
    now()
)
ON CONFLICT (version_name, slot) DO NOTHING;
