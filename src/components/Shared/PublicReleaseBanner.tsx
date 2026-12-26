import React, { useEffect, useState } from 'react';
import { supabase } from '../../supabaseClient';

/**
 * Yalnızca yönetim/üye panellerinde (/admin ve /panel) gösterilen hafif sürüm bildirimi.
 * 7/24 #/ TV vitrinine ASLA monte edilmez ve ekranı kendi kendine zorla yenilemez.
 */
const PublicReleaseBanner: React.FC = () => {
    const [publicVersion, setPublicVersion] = useState<string | null>(null);
    const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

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
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                    type="button"
                    onClick={() => window.location.reload()}
                    style={{
                        background: 'linear-gradient(135deg, #D4A731, #B8860B)',
                        border: 'none',
                        color: '#0A0E1A',
                        borderRadius: '8px',
                        padding: '5px 12px',
                        fontSize: '12px',
                        fontWeight: 800,
                        cursor: 'pointer',
                    }}
                >
                    Şimdi Yenile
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
