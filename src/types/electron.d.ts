export interface NativeUpdaterStatus {
    state: 'idle' | 'checking' | 'downloading' | 'downloaded' | 'up-to-date' | 'permission_required' | 'installing' | 'error';
    version?: string;
    currentVersion?: string;
    percent?: number;
    message?: string;
}

export interface WebOtaStatus {
    activeSlot: 'blue' | 'green' | 'bundled';
    activeVersion: string;
    bundledVersion: string;
    nativeVersionCode: number;
    pendingSlot: string;
    pendingVersion: string;
    hasPendingUpdate: boolean;
    activeConfirmed: boolean;
}

declare global {
    interface Window {
        electronAPI?: {
            getAppVersion: () => Promise<string>;
            storeGet: (key: string) => Promise<unknown>;
            storeSet: (key: string, value: unknown) => Promise<boolean>;
            getUpdaterStatus?: () => Promise<NativeUpdaterStatus | null>;
            checkForUpdates?: () => Promise<NativeUpdaterStatus | null>;
            installUpdate?: () => Promise<boolean>;
            getWebOtaStatus?: () => Promise<WebOtaStatus | null>;
            checkWebBundleNow?: () => Promise<WebOtaStatus | null>;
            applyPendingWebUpdate?: () => Promise<{ applied: boolean; status: WebOtaStatus } | null>;
            confirmWebBundle?: () => Promise<boolean>;
            onUpdaterStatus?: (callback: (status: NativeUpdaterStatus) => void) => () => void;
        };
        KurmatikAndroidUpdater?: {
            getAppInfoJson: () => string;
            getUpdaterStatusJson: () => string;
            checkForUpdates: (silent: boolean) => void;
            installDownloadedUpdate: () => boolean;
            canAutoStartOnBoot?: () => boolean;
            requestAutoStartPermission?: () => boolean;
            notifyShowcaseReady?: () => void;
            syncNativeShowcaseSnapshot?: (snapshotJson: string) => void;
            getDiagnosticsJson?: () => string;
            getPresenceSummary?: () => string;
            recordJsDiagnostic?: (type: string, reason: string) => void;
            clearDiagnostics?: () => void;
            setForceSafeRasterMode?: (forceSoftware: boolean) => boolean;
            checkAndApplyWebBundleNow?: () => boolean;
        };
        __kurmatikHandleBack?: () => 'handled' | 'at_root';
    }
}
