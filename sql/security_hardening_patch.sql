-- ==============================================================================
-- KURMATİK EXCHANGE — CANLI SUPABASE SÜTUN GÜVENLİK YAMASI (SEC-12)
-- Amaç: Giriş yapmış (authenticated) kullanıcıların veya Yönetici rolünün dahi
-- PostgREST API üzerinden public.members.password (Bcrypt hash) sütununu
-- doğrudan SELECT ile okumasını veritabanı motoru düzeyinde kesin olarak kapatır.
-- (verify_member_credentials ve sync_auth_user_credentials SECURITY DEFINER
-- olduğu için giriş ve şifre güncelleme akışları kesintisiz çalışmaya devam eder.)
-- ==============================================================================

REVOKE SELECT (password) ON public.members FROM PUBLIC, anon, authenticated;
