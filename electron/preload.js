const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    storeGet: (key) => ipcRenderer.invoke('store-get', key),
    storeSet: (key, value) => ipcRenderer.invoke('store-set', key, value),
    getUpdaterStatus: () => ipcRenderer.invoke('updater-get-status'),
    checkForUpdates: () => ipcRenderer.invoke('updater-check'),
    installUpdate: () => ipcRenderer.invoke('updater-install'),
    onUpdaterStatus: (callback) => {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, status) => callback(status);
        ipcRenderer.on('updater-status', listener);
        return () => {
            ipcRenderer.removeListener('updater-status', listener);
        };
    },
});
