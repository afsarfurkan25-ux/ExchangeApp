import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '../../supabaseClient';

const BANNER_RELOAD_GUARD_KEY = 'kurmatik_banner_ota_ver';

function compareSemver(a: string, b: string): number {
    const pa = a.replace(/^[^0-9]+/, '').split('.');
    const pb = b.replace(/^[^0-9]+/, '').split('.');
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const na = parseInt((pa[i] || '0').replace(/[^0-9].*$/, ''), 10) || 0;
        const nb = parseInt((pb[i] || '0').replace(/[^0-9].*$/, ''), 10) || 0;
        if (na !== nb) return na < nb ? -1 : 1;
    }
    return 0;
}

/**
 * Yalnızca yönetim/üye panellerinde (/admin ve /panel) gösterilen hafif sürüm bildirimi.
 * 7/24 #/ TV vitrinine ASLA monte edilmez ve ekranı kendi kendine zorla yenilemez.
 */
const PublicReleaseBanner: React.FC = () => {
    const [publicVersion, setPublicVersion] = useState<string | null>(null);
    const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
    const [isApplying, setIsApplying] = useState(false);
    const [hintMsg, setHintMsg] = useState<string | null>(null);
    const clickLockRef = useRef(false);
    const activeRef = useRef(true);
    const androidResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const isAndroid = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);
    const hasAndroidWebOta = isAndroid && typeof window.KurmatikAndroidUpdater?.checkAndApplyWebBundleNow === 'function';
    const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI);
    const hasElectronWebOta = isElectron && typeof window.electronAPI?.applyPendingWebUpdate === 'function';

    useEffect(() => {
        activeRef.current = true;
        const fetchPublicVersion = async () => {
            try {
                const { data, error } = await supabase
                    .from('app_releases')
                    .select('version_name')
                    .eq('channel', 'public')
                    .limit(1)
                    .maybeSingle();
                if (!activeRef.current || error || !data?.version_name) return;
                setPublicVersion(String(data.version_name).trim());
            } catch {
                // Ağ geçici kesilirse sessizce bekle
            }
        };
        void fetchPublicVersion();

        const channel = supabase
            .channel('public-release-watch')
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'app_releases', filter: 'channel=eq.public' },
                (payload) => {
                    const next = (payload.new as { version_name?: string } | null)?.version_name;
                    if (activeRef.current && next) {
                        setPublicVersion(String(next).trim());
                    }
                }
            )
            .subscribe();

        return () => {
            activeRef.current = false;
            if (androidResetTimerRef.current) {
                clearTimeout(androidResetTimerRef.current);
                androidResetTimerRef.current = null;
            }
            void supabase.removeChannel(channel);
        };
    }, []);

    // Android TV'de "Yeni sürüm yayında / İndir" uyarısı gösterilmez;
    // paket arka odada sessizce iner ve uygulamadan çıkıp girince eski görüntüyü bozmadan devreye girer.
    if (isAndroid) {
        return null;
    }

    // Yalnızca uzak public sürüm mevcut sürümden daha yeniyse bildirim göster (Web/PC-özel sürümde geri dön uyarısı çıkmasın)
    if (!publicVersion || compareSemver(publicVersion, __APP_VERSION__) <= 0 || publicVersion === dismissedVersion) {
        return null;
    }

    const handleRefreshClick = async () => {
        if (clickLockRef.current) return;
        clickLockRef.current = true;

        try {
            if (hasAndroidWebOta && window.KurmatikAndroidUpdater?.checkAndApplyWebBundleNow) {
                setIsApplying(true);
                setHintMsg('Yeni sürüm indiriliyor ve doğrulanıyor…');
                window.KurmatikAndroidUpdater.checkAndApplyWebBundleNow();
                if (androidResetTimerRef.current) clearTimeout(androidResetTimerRef.current);
                androidResetTimerRef.current = setTimeout(() => {
                    androidResetTimerRef.current = null;
                    clickLockRef.current = false;
                    if (activeRef.current) {
                        setIsApplying(false);
                    }
                }, 8000);
                return;
            }
            if (hasElectronWebOta && window.electronAPI?.checkWebBundleNow && window.electronAPI?.applyPendingWebUpdate) {
                setIsApplying(true);
                setHintMsg('Yeni sürüm indiriliyor ve uygulanıyor…');
                try {
                    const status = await window.electronAPI.checkWebBundleNow();
                    if (!activeRef.current) return;
                    if (status?.hasPendingUpdate) {
                        const applied = await window.electronAPI.applyPendingWebUpdate();
                        if (!applied?.applied && activeRef.current) {
                            setHintMsg('Paket uygulanamadı; lütfen daha sonra tekrar deneyin.');
                        }
                        return;
                    }
                    if (status?.activeVersion === publicVersion) {
                        return;
                    }
                    setHintMsg('Güncelleme arka planda hazırlanıyor; birkaç saniye içinde otomatik yenilenir.');
                } catch {
                    if (activeRef.current) {
                        setHintMsg('Güncelleme indirilemedi; internet bağlantısını kontrol edin.');
                    }
                } finally {
                    clickLockRef.current = false;
                    if (activeRef.current) {
                        setIsApplying(false);
                    }
                }
                return;
            }
            if (isElectron && !hasElectronWebOta) {
                setHintMsg('Bu eski PC kurulumu web paketini otomatik almıyor; bir kez güncel .EXE kurun.');
                clickLockRef.current = false;
                return;
            }
            // Web tarayıcısında Caddy slotu çevrilmeden erken/sonsuz refresh atmayı kesin engelle
            try {
                if (sessionStorage.getItem(BANNER_RELOAD_GUARD_KEY) === publicVersion) {
                    setHintMsg('Yeni sürüm önbellekte hazırlanıyor; lütfen birkaç saniye sonra sayfayı yenileyin.');
                    clickLockRef.current = false;
                    return;
                }
            } catch {
                // sessionStorage kapalıysa devam et
            }
            setIsApplying(true);
            setHintMsg(null);
            try {
                for (let attempt = 0; attempt < 6; attempt++) {
                    if (!activeRef.current) return;
                    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                    const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
                    try {
                        const res = await fetch(`/bg-slot.json?t=${Date.now()}`, {
                            cache: 'no-store',
                            ...(controller ? { signal: controller.signal } : {}),
                        });
                        if (res.ok) {
                            const info = (await res.json()) as { version?: string };
                            if (info?.version === publicVersion && activeRef.current) {
                                try { sessionStorage.setItem(BANNER_RELOAD_GUARD_KEY, publicVersion); } catch { /* ignore */ }
                                window.location.reload();
                                return;
                            }
                        }
                    } catch {
                        // geçici ağ gecikmesi
                    } finally {
                        if (timer) clearTimeout(timer);
                    }
                    if (attempt < 5 && activeRef.current) {
                        setHintMsg('Yeni sürüm sunucuda devreye alınıyor, birkaç saniye içinde yenilenecek…');
                        await new Promise((r) => setTimeout(r, 2000));
                    }
                }
                if (activeRef.current) {
                    setHintMsg('Sunucu slotu henüz güncellenmedi; birkaç saniye sonra tekrar deneyin.');
                }
            } finally {
                clickLockRef.current = false;
                if (activeRef.current) {
                    setIsApplying(false);
                }
            }
        } catch {
            clickLockRef.current = false;
            if (activeRef.current) {
                setIsApplying(false);
            }
        }
    };

    return (
        <div
            role="status"
            style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
                padding: '10px 16px',
                marginBottom: '16px',
                borderRadius: '12px',
                background: 'linear-gradient(135deg, rgba(212, 167, 49, 0.16), rgba(212, 167, 49, 0.06))',
                border: '1px solid rgba(212, 167, 49, 0.42)',
                color: '#F5D56E',
                fontSize: '13px',
                fontWeight: 600,
            }}
        >
            <span>
                ✨ Yeni sürüm yayında: <strong>v{publicVersion}</strong> (mevcut: v{__APP_VERSION__})
                {hintMsg && (
                    <span style={{ display: 'block', fontSize: '11.5px', color: '#FDE68A', marginTop: '2px' }}>
                        {hintMsg}
                    </span>
                )}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                    type="button"
                    disabled={isApplying}
                    onClick={() => void handleRefreshClick()}
                    style={{
                        background: 'linear-gradient(135deg, #D4A731, #B8860B)',
                        border: 'none',
                        color: '#0A0E1A',
                        borderRadius: '8px',
                        padding: '5px 12px',
                        fontSize: '12px',
                        fontWeight: 800,
                        cursor: isApplying ? 'wait' : 'pointer',
                        opacity: isApplying ? 0.7 : 1,
                    }}
                >
                    {isApplying ? 'Güncelleniyor…' : 'Şimdi Yenile'}
                </button>
                <button
                    type="button"
                    onClick={() => setDismissedVersion(publicVersion)}
                    aria-label="Bildirimi kapat"
                    style={{
                        background: 'transparent',
                        border: '1px solid rgba(212, 167, 49, 0.35)',
                        color: '#F5D56E',
                        borderRadius: '8px',
                        padding: '5px 9px',
                        fontSize: '12px',
                        cursor: 'pointer',
                    }}
                >
                    Daha Sonra
                </button>
            </div>
        </div>
    );
};

export default PublicReleaseBanner;
