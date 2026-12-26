import React, { useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';

/**
 * Yalnızca yönetim/üye panellerinde (/admin ve /panel) gösterilen hafif sürüm bildirimi.
 * 7/24 #/ TV vitrinine ASLA monte edilmez ve ekranı kendi kendine zorla yenilemez.
 */
const PublicReleaseBanner: React.FC = () => {
    const [publicVersion, setPublicVersion] = useState<string | null>(null);
    const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
    const [isApplying, setIsApplying] = useState(false);
    const [hintMsg, setHintMsg] = useState<string | null>(null);

    const isAndroid = typeof window !== 'undefined' && Boolean(window.KurmatikAndroidUpdater);
    const hasAndroidWebOta = isAndroid && typeof window.KurmatikAndroidUpdater?.checkAndApplyWebBundleNow === 'function';
    const isElectron = typeof window !== 'undefined' && Boolean(window.electronAPI);
    const hasElectronWebOta = isElectron && typeof window.electronAPI?.applyPendingWebUpdate === 'function';

    useEffect(() => {
        let active = true;
        const fetchPublicVersion = async () => {
            try {
                const { data, error } = await supabase
                    .from('app_releases')
                    .select('version_name')
                    .eq('channel', 'public')
                    .limit(1)
                    .maybeSingle();
                if (!active || error || !data?.version_name) return;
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
                    if (active && next) {
                        setPublicVersion(String(next).trim());
                    }
                }
            )
            .subscribe();

        return () => {
            active = false;
            void supabase.removeChannel(channel);
        };
    }, []);

    if (!publicVersion || publicVersion === __APP_VERSION__ || publicVersion === dismissedVersion) {
        return null;
    }

    const handleRefreshClick = async () => {
        if (hasAndroidWebOta && window.KurmatikAndroidUpdater?.checkAndApplyWebBundleNow) {
            setIsApplying(true);
            setHintMsg('Yeni sürüm indiriliyor ve doğrulanıyor…');
            window.KurmatikAndroidUpdater.checkAndApplyWebBundleNow();
            setTimeout(() => {
                setIsApplying(false);
            }, 8000);
            return;
        }
        if (hasElectronWebOta && window.electronAPI?.checkWebBundleNow && window.electronAPI?.applyPendingWebUpdate) {
            setIsApplying(true);
            setHintMsg('Yeni sürüm indiriliyor ve uygulanıyor…');
            try {
                const status = await window.electronAPI.checkWebBundleNow();
                if (status?.hasPendingUpdate) {
                    const applied = await window.electronAPI.applyPendingWebUpdate();
                    if (!applied?.applied) {
                        setHintMsg('Paket uygulanamadı; lütfen daha sonra tekrar deneyin.');
                    }
                    return;
                }
                if (status?.activeVersion === publicVersion) {
                    return;
                }
                setHintMsg('Güncelleme arka planda hazırlanıyor; birkaç saniye içinde otomatik yenilenir.');
            } catch {
                setHintMsg('Güncelleme indirilemedi; internet bağlantısını kontrol edin.');
            } finally {
                setIsApplying(false);
            }
            return;
        }
        if (isElectron && !hasElectronWebOta) {
            setHintMsg('Bu eski PC kurulumu web paketini otomatik almıyor; bir kez güncel .EXE kurun.');
            return;
        }
        // Web tarayıcısında Caddy slotu 1-5 sn içinde çevrilirken erken refresh atıp eski sürümde kalmayı önle
        setIsApplying(true);
        setHintMsg(null);
        try {
            for (let attempt = 0; attempt < 4; attempt++) {
                const res = await fetch(`/bg-slot.json?t=${Date.now()}`, { cache: 'no-store' });
                if (res.ok) {
                    const info = (await res.json()) as { version?: string };
                    if (info?.version === publicVersion) {
                        window.location.reload();
                        return;
                    }
                }
                if (attempt < 3) {
                    setHintMsg('Yeni sürüm sunucuda devreye alınıyor, birkaç saniye içinde yenilenecek…');
                    await new Promise((r) => setTimeout(r, 2000));
                }
            }
            window.location.reload();
        } catch {
            window.location.reload();
        } finally {
            setIsApplying(false);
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
