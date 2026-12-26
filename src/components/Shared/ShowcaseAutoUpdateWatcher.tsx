import React, { useEffect, useRef } from 'react';
import { supabase } from '../../supabaseClient';

const AUTO_OTA_GUARD_KEY = 'kurmatik_auto_ota_ver';

/**
 * Seçenek A: Admin "Kullanıcılara Gönder" veya "Eskiye Dön" tuşuna bastığında
 * açık olan tüm ekranlarda (#/ TV vitrini, PC .exe ve Web) yeni doğrulanmış
 * sürümü otomatik olarak indirip tek seferlik güvenli geçiş yapar.
 *
 * 7/24 Stabilizasyon garantisi:
 * - Sıfır DOM, sıfır render (return null).
 * - Açılışta ekstra REST sorgusu (fetch) ATMAZ; yalnızca mevcut Supabase Realtime kanalını kullanır.
 * - Aynı sürüme sonsuz yenileme döngüsünü sessionStorage kilidiyle engeller.
 */
const ShowcaseAutoUpdateWatcher: React.FC = () => {
    const busyRef = useRef(false);

    useEffect(() => {
        const isTest = typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test';
        if (isTest) return;

        let active = true;
        const triggerUpdateForVersion = async (nextVersion: string) => {
            if (!active || busyRef.current || !nextVersion || nextVersion === __APP_VERSION__) return;
            busyRef.current = true;

            try {
                // 1) Android TV: Native Blue-Green + NativeShowcaseShieldView altında sıfır-kararma geçiş
                if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater?.checkAndApplyWebBundleNow) {
                    window.KurmatikAndroidUpdater.checkAndApplyWebBundleNow();
                    return;
                }

                // 2) Windows PC Electron (.exe): 2-slot SHA-256 doğrulamalı indirme + otomatik geçiş
                if (typeof window !== 'undefined' && window.electronAPI?.checkWebBundleNow) {
                    await window.electronAPI.checkWebBundleNow();
                    return;
                }

                // 3) Web Tarayıcısı: kurmatik-bg-sync Caddy slotunu çevirene kadar bekle, sonra TEK KEZ yenile
                if (typeof window !== 'undefined') {
                    const lastAttempt = sessionStorage.getItem(AUTO_OTA_GUARD_KEY);
                    if (lastAttempt === nextVersion) return;

                    for (let attempt = 0; attempt < 12; attempt++) {
                        if (!active) return;
                        try {
                            const res = await fetch(`/bg-slot.json?t=${Date.now()}`, { cache: 'no-store' });
                            if (res.ok) {
                                const info = (await res.json()) as { version?: string };
                                if (info?.version === nextVersion) {
                                    sessionStorage.setItem(AUTO_OTA_GUARD_KEY, nextVersion);
                                    window.location.reload();
                                    return;
                                }
                            }
                        } catch {
                            // geçici ağ hatasında tekrar dene
                        }
                        await new Promise((r) => setTimeout(r, 1500));
                    }
                }
            } finally {
                setTimeout(() => {
                    busyRef.current = false;
                }, 15_000);
            }
        };

        const channel = supabase
            .channel('app-releases-auto-sync')
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'app_releases', filter: 'channel=eq.public' },
                (payload) => {
                    const next = (payload.new as { version_name?: string; channel?: string } | null);
                    if (next?.channel === 'public' && next.version_name) {
                        void triggerUpdateForVersion(String(next.version_name).trim());
                    }
                }
            )
            .subscribe();

        return () => {
            active = false;
            void supabase.removeChannel(channel);
        };
    }, []);

    return null;
};

export default ShowcaseAutoUpdateWatcher;
