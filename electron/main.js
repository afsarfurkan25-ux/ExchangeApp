const { app, BrowserWindow, ipcMain, Tray, Menu, powerSaveBlocker, session, shell } = require('electron');
const path = require('path');
const log = require('electron-log');

// ─── TEK ÖRNEK KİLİDİ (Çift tıklamada iki Kiosk penceresi açılmasını önler) ───
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
}

// ─── ERKEN LOGLAMA (Program Files salt-okunur hatasını önler) ────────────────
log.transports.file.resolvePathFn = () => path.join(app.getPath('userData'), 'logs/main.log');
log.transports.file.level = 'info';
log.info('--- Application Startup ---');
log.info('App Path:', app.getAppPath());
log.info('User Data Path:', app.getPath('userData'));
log.info('Platform:', process.platform);

process.on('uncaughtException', (error) => {
    log.error('Uncaught Exception:', error);
});
process.on('unhandledRejection', (reason) => {
    log.error('Unhandled Rejection:', reason);
});

const isDev = !app.isPackaged;
const { setupAutoUpdater } = require('./updater');

let Store = null;
let mainWindow = null;
let tray = null;
let blockerId;
let powerWatchdogTimer = null;

async function initStore() {
    if (Store) return;
    try {
        const { default: ElectronStore } = await import('electron-store');
        Store = new ElectronStore();
        log.info('Store initialized successfully');
    } catch (e) {
        log.error('Store initialization failed:', e.message);
    }
}

function ensurePowerSaveBlocker() {
    if (blockerId === undefined || !powerSaveBlocker.isStarted(blockerId)) {
        blockerId = powerSaveBlocker.start('prevent-display-sleep');
        log.info('Power save blocker active:', blockerId);
    }
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1920,
        height: 1080,
        minWidth: 1024,
        minHeight: 600,
        fullscreen: true,
        fullscreenable: true,
        kiosk: !isDev,
        alwaysOnTop: !isDev,
        autoHideMenuBar: true,
        frame: false,
        backgroundColor: '#0a0e1a',
        icon: path.join(__dirname, '../public/Kurmatiklogo_256.png'),
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true,
            preload: path.join(__dirname, 'preload.js'),
        },
    });

    const startUrl = isDev
        ? 'http://localhost:5173'
        : `file://${path.join(__dirname, '../dist/index.html')}`;

    mainWindow.loadURL(startUrl);

    if (isDev) {
        mainWindow.webContents.openDevTools();
    }

    mainWindow.webContents.on('did-finish-load', () => {
        log.info('Main window loaded successfully');
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('file:') || url.startsWith('http://localhost') || url.includes('#')) {
            mainWindow.loadURL(url);
            return { action: 'deny' };
        }
        shell.openExternal(url);
        return { action: 'deny' };
    });

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
        log.error(`Main window failed to load: ${errorCode} - ${errorDescription} at ${validatedURL}`);
        // Geçici yükleme hatasında 3 sn sonra otomatik kurtarma
        if (!isDev && mainWindow && !mainWindow.isDestroyed()) {
            setTimeout(() => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.loadURL(startUrl);
                }
            }, 3000);
        }
    });

    // ─── 7/24 KIOSK ÇÖKME VE DONMA OTOMATİK KURTARMA ─────────────────────────
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
        log.error('Renderer process gone:', details.reason, details.exitCode);
        if (details.reason !== 'clean-exit') {
            setTimeout(() => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    log.info('Auto-reloading window after renderer crash...');
                    mainWindow.reload();
                } else {
                    createWindow();
                }
            }, 2000);
        }
    });

    mainWindow.on('unresponsive', () => {
        log.warn('Main window became unresponsive; attempting recovery reload...');
        setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.reload();
            }
        }, 3000);
    });

    // ─── YEREL KLAVYE KISAYOLLARI ────────────────────────────────────────────
    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (!mainWindow) return;

        // F11 → Tam Ekran / Kiosk Aç-Kapat
        if (input.type === 'keyDown' && input.key === 'F11') {
            const nextState = !mainWindow.isFullScreen();
            mainWindow.setKiosk(nextState);
            mainWindow.setAlwaysOnTop(nextState);
            mainWindow.setFullScreen(nextState);
            event.preventDefault();
        }

        // Escape → Tam Ekrandan Çık
        if (input.type === 'keyDown' && input.key === 'Escape') {
            if (mainWindow.isFullScreen() || mainWindow.isKiosk()) {
                mainWindow.setKiosk(false);
                mainWindow.setAlwaysOnTop(false);
                mainWindow.setFullScreen(false);
                event.preventDefault();
            }
        }

        // Ctrl+R → Yenile
        if (input.type === 'keyDown' && (input.control || input.meta) && input.key.toLowerCase() === 'r') {
            mainWindow.reload();
            event.preventDefault();
        }

        // Ctrl+Q → Çıkış
        if (input.type === 'keyDown' && (input.control || input.meta) && input.key.toLowerCase() === 'q') {
            app.isQuitting = true;
            app.quit();
            event.preventDefault();
        }

        // Ctrl+Shift+I → DevTools (yalnızca geliştirme modunda)
        if (isDev && input.type === 'keyDown' && (input.control || input.meta) && input.shift && input.key === 'I') {
            mainWindow.webContents.toggleDevTools();
            event.preventDefault();
        }
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
        if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
            powerSaveBlocker.stop(blockerId);
            log.info('Power save blocker stopped on window close.');
        }
    });

    ensurePowerSaveBlocker();
}

function createTray() {
    const iconPath = path.join(__dirname, '../public/Kurmatiklogo_256.png');
    tray = new Tray(iconPath);

    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Göster',
            click: () => {
                if (mainWindow) {
                    mainWindow.show();
                    mainWindow.focus();
                }
            },
        },
        {
            label: 'Tam Ekran (F11)',
            click: () => {
                if (mainWindow) {
                    const nextState = !mainWindow.isFullScreen();
                    mainWindow.setKiosk(nextState);
                    mainWindow.setAlwaysOnTop(nextState);
                    mainWindow.setFullScreen(nextState);
                }
            },
        },
        { type: 'separator' },
        {
            label: 'Çıkış',
            click: () => {
                app.isQuitting = true;
                app.quit();
            },
        },
    ]);

    tray.setToolTip('Kurmatik Exchange');
    tray.setContextMenu(contextMenu);

    tray.on('double-click', () => {
        if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
        }
    });
}

app.on('second-instance', () => {
    if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    }
});

if (gotTheLock) {
    app.whenReady().then(async () => {
        // Pencere açılmadan ÖNCE yerel önbelleği (electron-store) hazırla (race condition önlemi)
        await initStore();

        session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
            callback({
                responseHeaders: {
                    ...details.responseHeaders,
                    'Content-Security-Policy': [
                        "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: file: https://* http://localhost:* ws://* wss://*;"
                    ],
                },
            });
        });

        createWindow();
        createTray();

        // 5 dakikada bir ekran uyku engelleyicisinin aktif olduğunu doğrula
        powerWatchdogTimer = setInterval(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                ensurePowerSaveBlocker();
            }
        }, 300_000);

        if (!isDev) {
            app.setLoginItemSettings({
                openAtLogin: true,
                path: app.getPath('exe'),
            });
            setupAutoUpdater();
        }

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    });
}

app.on('window-all-closed', () => {
    if (powerWatchdogTimer) clearInterval(powerWatchdogTimer);
    if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
        powerSaveBlocker.stop(blockerId);
        log.info('Power save blocker stopped on all windows closed.');
    }
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('will-quit', () => {
    if (powerWatchdogTimer) clearInterval(powerWatchdogTimer);
    if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
        powerSaveBlocker.stop(blockerId);
    }
});

// IPC communication
ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.handle('store-get', async (_event, key) => {
    if (!Store) await initStore();
    return Store ? Store.get(key) : null;
});

ipcMain.handle('store-set', async (_event, key, value) => {
    if (!Store) await initStore();
    if (Store) {
        Store.set(key, value);
        return true;
    }
    return false;
});
