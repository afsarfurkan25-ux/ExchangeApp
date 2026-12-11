export {};

declare global {
    interface Window {
        electronAPI?: {
            getAppVersion: () => Promise<string>;
            storeGet: (key: string) => Promise<unknown>;
            storeSet: (key: string, value: unknown) => Promise<boolean>;
        };
    }
}
