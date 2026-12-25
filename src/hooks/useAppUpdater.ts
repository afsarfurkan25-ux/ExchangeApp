import { useState, useEffect, useCallback, useRef } from 'react';
import type { NativeUpdaterStatus } from '../types/electron';

export type AppPlatform = 'electron' | 'android' | 'web';

function detectPlatform(): AppPlatform {
    if (typeof window === 'undefined') return 'web';
    if (window.KurmatikAndroidUpdater) return 'android';
    if (window.electronAPI && typeof window.electronAPI.checkForUpdates === 'function') return 'electron';
    return 'web';
}

export interface UseAppUpdaterResult {
    platform: AppPlatform;
    isBusy: boolean;
    buttonLabel: string;
    buttonTone: 'default' | 'success' | 'ready' | 'warning';
    updaterStatus: NativeUpdaterStatus;
    showInstallModal: boolean;
    needsAutoStartPermission: boolean;
    requestAutoStartPermission: () => void;
    closeInstallModal: () => void;
    triggerGetUpdates: (refreshAllData: () => Promise<void>, onAfterDataSync?: () => void) => Promise<void>;
    confirmInstallUpdate: () => Promise<void>;
}

function readInitialAutoStartNeeded(): boolean {
    if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater) {
        try {
            if (typeof window.KurmatikAndroidUpdater.canAutoStartOnBoot === 'function') {
                return !window.KurmatikAndroidUpdater.canAutoStartOnBoot();
            }
            const raw = window.KurmatikAndroidUpdater.getAppInfoJson();
            if (raw) {
                const parsed = JSON.parse(raw) as { canAutoStartOnBoot?: boolean };
                if (typeof parsed.canAutoStartOnBoot === 'boolean') {
                    return !parsed.canAutoStartOnBoot;
                }
            }
        } catch {
            // ignore
        }
    }
    return false;
}

function readInitialUpdaterStatus(): NativeUpdaterStatus {
    if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater) {
        try {
            const raw = window.KurmatikAndroidUpdater.getUpdaterStatusJson();
            if (raw) {
                const parsed = JSON.parse(raw) as NativeUpdaterStatus;
                if (parsed && parsed.state) {
                    return parsed;
                }
            }
        } catch {
            // ignore malformed initial status
        }
    }
    return { state: 'idle' };
}

export function useAppUpdater(): UseAppUpdaterResult {
    const platform = detectPlatform();
    const [isBusy, setIsBusy] = useState(false);
    const [webRefreshed, setWebRefreshed] = useState(false);
    const [showInstallModal, setShowInstallModal] = useState(false);
    const [updaterStatus, setUpdaterStatus] = useState<NativeUpdaterStatus>(readInitialUpdaterStatus);
    const [needsAutoStartPermission, setNeedsAutoStartPermission] = useState<boolean>(readInitialAutoStartNeeded);
    const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
    const androidWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const manualTriggerActiveRef = useRef(false);

    const clearAndroidWatchdog = useCallback(() => {
        if (androidWatchdogRef.current !== null) {
            clearTimeout(androidWatchdogRef.current);
            timersRef.current.delete(androidWatchdogRef.current);
            androidWatchdogRef.current = null;
        }
    }, []);

    const armAndroidWatchdog = useCallback((timeoutMs = 45_000) => {
        clearAndroidWatchdog();
        const watchdog = setTimeout(() => {
            timersRef.current.delete(watchdog);
            androidWatchdogRef.current = null;
            manualTriggerActiveRef.current = false;
            setIsBusy(false);
            setUpdaterStatus((prev) =>
                prev.state === 'checking' || prev.state === 'downloading'
                    ? { ...prev, state: 'idle' }
                    : prev
            );
        }, timeoutMs);
        androidWatchdogRef.current = watchdog;
        timersRef.current.add(watchdog);
    }, [clearAndroidWatchdog]);

    const trackTimer = useCallback((fn: () => void, delayMs: number) => {
        const timer = setTimeout(() => {
            timersRef.current.delete(timer);
            fn();
        }, delayMs);
        timersRef.current.add(timer);
        return timer;
    }, []);

    const scheduleResetToIdle = useCallback((delayMs = 3500) => {
        trackTimer(() => {
            setWebRefreshed(false);
            setUpdaterStatus((prev) =>
                prev.state === 'up-to-date' || prev.state === 'error'
                    ? { ...prev, state: 'idle' }
                    : prev
            );
        }, delayMs);
    }, [trackTimer]);

    useEffect(() => {
        const timers = timersRef.current;
        let unsubElectron: (() => void) | undefined;

        if (typeof window !== 'undefined' && window.electronAPI) {
            window.electronAPI.getUpdaterStatus?.()
                .then((initial) => {
                    if (initial && initial.state && initial.state !== 'idle') {
                        setUpdaterStatus(initial);
                    }
                })
                .catch(() => {});

            if (typeof window.electronAPI.onUpdaterStatus === 'function') {
                unsubElectron = window.electronAPI.onUpdaterStatus((nextStatus) => {
                    if (!nextStatus) return;
                    setUpdaterStatus(nextStatus);

                    if (nextStatus.state === 'checking' || nextStatus.state === 'downloading') {
                        setIsBusy(true);
                    } else {
                        setIsBusy(false);
                    }

                    if (nextStatus.state === 'downloaded' && manualTriggerActiveRef.current) {
                        manualTriggerActiveRef.current = false;
                        setShowInstallModal(true);
                    } else if (nextStatus.state === 'up-to-date' || nextStatus.state === 'error') {
                        manualTriggerActiveRef.current = false;
                        scheduleResetToIdle(3500);
                    }
                });
            }
        }

        const handleAndroidEvent = (ev: Event) => {
            const detail = (ev as CustomEvent<NativeUpdaterStatus>).detail;
            if (!detail) return;
            setUpdaterStatus(detail);

            if (detail.state === 'checking' || detail.state === 'downloading') {
                setIsBusy(true);
                armAndroidWatchdog(45_000);
            } else {
                clearAndroidWatchdog();
                setIsBusy(false);
            }

            if (
                (detail.state === 'downloaded' || detail.state === 'permission_required') &&
                manualTriggerActiveRef.current
            ) {
                if (detail.state === 'downloaded') {
                    manualTriggerActiveRef.current = false;
                }
                setShowInstallModal(true);
            } else if (detail.state === 'up-to-date' || detail.state === 'error') {
                manualTriggerActiveRef.current = false;
                scheduleResetToIdle(4000);
            }
        };

        const handleAutoStartEvent = (ev: Event) => {
            const detail = (ev as CustomEvent<{ granted?: boolean }>).detail;
            if (detail && typeof detail.granted === 'boolean') {
                setNeedsAutoStartPermission(!detail.granted);
            }
        };

        if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater) {
            window.addEventListener('kurmatik-apk-updater', handleAndroidEvent);
            window.addEventListener('kurmatik-autostart-permission', handleAutoStartEvent);
        }

        return () => {
            clearAndroidWatchdog();
            timers.forEach(clearTimeout);
            timers.clear();
            unsubElectron?.();
            if (typeof window !== 'undefined') {
                window.removeEventListener('kurmatik-apk-updater', handleAndroidEvent);
                window.removeEventListener('kurmatik-autostart-permission', handleAutoStartEvent);
            }
        };
    }, [scheduleResetToIdle, armAndroidWatchdog, clearAndroidWatchdog]);

    const triggerGetUpdates = useCallback(async (
        refreshAllData: () => Promise<void>,
        onAfterDataSync?: () => void
    ) => {
        // Hazır indirilmiş güncelleme bekliyorsa veriyi yenileyip doğrudan kurulum onayını aç
        if (updaterStatus.state === 'downloaded' || updaterStatus.state === 'permission_required') {
            setShowInstallModal(true);
            refreshAllData().then(() => onAfterDataSync?.()).catch(() => {});
            return;
        }

        setIsBusy(true);
        try {
            await refreshAllData();
            onAfterDataSync?.();
        } catch (err) {
            console.error('Veri yenileme hatası:', err);
        }

        const currentPlatform = detectPlatform();

        if (currentPlatform === 'electron' && window.electronAPI?.checkForUpdates) {
            manualTriggerActiveRef.current = true;
            try {
                const result = await window.electronAPI.checkForUpdates();
                if (result) {
                    setUpdaterStatus(result);
                    if (result.state === 'downloaded') {
                        manualTriggerActiveRef.current = false;
                        setIsBusy(false);
                        setShowInstallModal(true);
                        return;
                    }
                    if (result.state === 'up-to-date' || result.state === 'error') {
                        manualTriggerActiveRef.current = false;
                        setIsBusy(false);
                        scheduleResetToIdle(3500);
                        return;
                    }
                }
            } catch (err) {
                console.error('Masaüstü güncelleme kontrolü hatası:', err);
                manualTriggerActiveRef.current = false;
            }
            setIsBusy(false);
            return;
        }

        if (currentPlatform === 'android' && window.KurmatikAndroidUpdater) {
            manualTriggerActiveRef.current = true;
            try {
                armAndroidWatchdog(45_000);
                window.KurmatikAndroidUpdater.checkForUpdates(false);
            } catch (err) {
                console.error('Android TV APK güncelleme kontrolü hatası:', err);
                clearAndroidWatchdog();
                manualTriggerActiveRef.current = false;
                setIsBusy(false);
            }
            return;
        }

        // Web tarayıcısı (https://kurmatik.net)
        setIsBusy(false);
        setWebRefreshed(true);
        if (
            typeof window !== 'undefined' &&
            (window.location.hostname.includes('vercel.app') || window.location.hostname.includes('kurmatik.net'))
        ) {
            trackTimer(() => {
                window.location.reload();
            }, 800);
            return;
        }
        scheduleResetToIdle(2500);
    }, [updaterStatus.state, scheduleResetToIdle, trackTimer, armAndroidWatchdog, clearAndroidWatchdog]);

    const confirmInstallUpdate = useCallback(async () => {
        const currentPlatform = detectPlatform();
        if (currentPlatform === 'electron' && window.electronAPI?.installUpdate) {
            setShowInstallModal(false);
            await window.electronAPI.installUpdate();
            return;
        }
        if (currentPlatform === 'android' && window.KurmatikAndroidUpdater) {
            window.KurmatikAndroidUpdater.installDownloadedUpdate();
        }
    }, []);

    const closeInstallModal = useCallback(() => {
        setShowInstallModal(false);
    }, []);

    const requestAutoStartPermission = useCallback(() => {
        if (typeof window !== 'undefined' && window.KurmatikAndroidUpdater?.requestAutoStartPermission) {
            const alreadyGranted = window.KurmatikAndroidUpdater.requestAutoStartPermission();
            if (alreadyGranted) {
                setNeedsAutoStartPermission(false);
            }
        }
    }, []);

    let buttonLabel = 'Güncellemeleri Al';
    let buttonTone: 'default' | 'success' | 'ready' | 'warning' = 'default';

    if (updaterStatus.state === 'downloading') {
        const pct = typeof updaterStatus.percent === 'number' ? updaterStatus.percent : 0;
        buttonLabel = `İndiriliyor %${pct}...`;
        buttonTone = 'default';
    } else if (updaterStatus.state === 'checking' || isBusy) {
        buttonLabel = 'Denetleniyor...';
        buttonTone = 'default';
    } else if (updaterStatus.state === 'downloaded' || updaterStatus.state === 'permission_required') {
        const ver = updaterStatus.version ? ` (v${updaterStatus.version})` : '';
        buttonLabel = `Güncellemeyi Kur${ver}`;
        buttonTone = 'ready';
    } else if (updaterStatus.state === 'installing') {
        buttonLabel = 'Kuruluyor...';
        buttonTone = 'ready';
    } else if (updaterStatus.state === 'up-to-date') {
        const ver = updaterStatus.currentVersion || updaterStatus.version;
        buttonLabel = ver ? `Güncel (v${ver})` : 'Güncel!';
        buttonTone = 'success';
    } else if (updaterStatus.state === 'error') {
        buttonLabel = 'Veriler Güncellendi';
        buttonTone = 'warning';
    } else if (webRefreshed) {
        buttonLabel = 'Güncellendi!';
        buttonTone = 'success';
    }

    return {
        platform,
        isBusy: isBusy || updaterStatus.state === 'checking' || updaterStatus.state === 'downloading',
        buttonLabel,
        buttonTone,
        updaterStatus,
        showInstallModal,
        needsAutoStartPermission,
        requestAutoStartPermission,
        closeInstallModal,
        triggerGetUpdates,
        confirmInstallUpdate,
    };
}
