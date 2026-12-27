import React, { useEffect, useRef } from 'react';
import { supabase } from '../../supabaseClient';
import { safeDisposeRealtimeChannel } from '../../utils/tvBlackbox';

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
    const pendingVersionRef = useRef<string | null>(null);

    useEffect(() => {
        const isTest = typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test';
        if (isTest) return;

        let active = true;
        let cooldownTimer: ReturnType<typeof setTimeout> | null = null;

        const triggerUpdateForVersion = async (nextVersion: string) => {
            if (!active || !nextVersion || nextVersion === __APP_VERSION__) return;
            if (busyRef.current) {
                // Hızlı rollback/ikinci yayın geldiyse sessizce yutma; kuyruğa al
                pendingVersionRef.current = nextVersion;
                return;
            }
            busyRef.current = true;
            pendingVersionRef.current = null;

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
                    let lastAttempt: string | null = null;
                    try {
                        lastAttempt = sessionStorage.getItem(AUTO_OTA_GUARD_KEY);
                    } catch {
                        lastAttempt = null;
                    }
                    if (lastAttempt === nextVersion) return;

                    for (let attempt = 0; attempt < 12; attempt++) {
                        if (!active) return;
                        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                        const reqTimer = controller ? setTimeout(() => controller.abort(), 3000) : null;
                        try {
                            const res = await fetch(`/bg-slot.json?t=${Date.now()}`, {
                                cache: 'no-store',
                                ...(controller ? { signal: controller.signal } : {}),
                            });
                            if (res.ok) {
                                const info = (await res.json()) as { version?: string };
                                if (info?.version === nextVersion && active) {
                                    try { sessionStorage.setItem(AUTO_OTA_GUARD_KEY, nextVersion); } catch { /* ignore */ }
                                    window.location.reload();
                                    return;
                                }
                            }
                        } catch {
                            // geçici ağ hatasında tekrar dene
                        } finally {
                            if (reqTimer) clearTimeout(reqTimer);
                        }
                        await new Promise((r) => setTimeout(r, 1500));
                    }
                }
            } finally {
                if (cooldownTimer) clearTimeout(cooldownTimer);
                cooldownTimer = setTimeout(() => {
                    cooldownTimer = null;
                    busyRef.current = false;
                    const queued = pendingVersionRef.current;
                    pendingVersionRef.current = null;
                    if (active && queued && queued !== nextVersion) {
                        void triggerUpdateForVersion(queued);
                    }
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
            pendingVersionRef.current = null;
            if (cooldownTimer) {
                clearTimeout(cooldownTimer);
                cooldownTimer = null;
            }
            void safeDisposeRealtimeChannel(supabase, channel, 'app-releases-auto-sync');
        };
    }, []);

    return null;
};

export default ShowcaseAutoUpdateWatcher;
