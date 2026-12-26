const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    storeGet: (key) => ipcRenderer.invoke('store-get', key),
    storeSet: (key, value) => ipcRenderer.invoke('store-set', key, value),
    getUpdaterStatus: () => ipcRenderer.invoke('updater-get-status'),
    checkForUpdates: () => ipcRenderer.invoke('updater-check'),
    installUpdate: () => ipcRenderer.invoke('updater-install'),
    getWebOtaStatus: () => ipcRenderer.invoke('web-ota-get-status'),
    checkWebBundleNow: () => ipcRenderer.invoke('web-ota-check-now'),
    applyPendingWebUpdate: () => ipcRenderer.invoke('web-ota-apply-pending'),
    confirmWebBundle: () => ipcRenderer.invoke('web-ota-confirm'),
    onUpdaterStatus: (callback) => {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('updater-status', listener);
        return () => {
            ipcRenderer.removeListener('updater-status', listener);
        };
    },
});
