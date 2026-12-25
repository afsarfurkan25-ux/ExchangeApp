export interface NativeUpdaterStatus {
    state: 'idle' | 'checking' | 'downloading' | 'downloaded' | 'up-to-date' | 'permission_required' | 'installing' | 'error';
    version?: string;
    currentVersion?: string;
    percent?: number;
    message?: string;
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
        };
        __kurmatikHandleBack?: () => 'handled' | 'at_root';
    }
}
