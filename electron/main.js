const { app, BrowserWindow, ipcMain, Tray, Menu, powerSaveBlocker, shell, screen } = require('electron');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const log = require('electron-log');

// Kiosk ve vitrin ekranlarında kur güncelleme zil sesinin kullanıcı tıklaması beklemeden çalabilmesini sağla
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ─── TEK ÖRNEK KİLİDİ (İkinci örnek açılırsa log/IPC başlatmadan anında çık) ───
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
} else {
    startMainProcess();
}

function startMainProcess() {
// ─── ERKEN LOGLAMA (Program Files salt-okunur hatasını önler) ────────────────
log.transports.file.resolvePathFn = () => path.join(app.getPath('userData'), 'logs/main.log');
log.transports.file.level = 'info';
log.transports.file.maxSize = 5 * 1024 * 1024; // 5 MB otomatik log rotasyonu (7/24 kiosk disk şişmesini önler)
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

const isDev = !app.isPackaged && !process.argv.includes('--preview');
const pkgJson = require('../package.json');
const {
    setupAutoUpdater,
    stopAutoUpdater,
    checkForUpdatesManual,
    installUpdateNow,
    getUpdaterStatus,
} = require('./updater');
const { createPcWebBundleUpdater } = require('./webBundleUpdater');

const bundledIndexPath = path.join(__dirname, '../dist/index.html');
const nativeVersionCode = Number(pkgJson.kurmatikNativeVersionCode || 0) || 0;
const webBundleUpdater = app.isPackaged
    ? createPcWebBundleUpdater({
        userDataPath: app.getPath('userData'),
        bundledIndexPath,
        appVersion: app.getVersion(),
        nativeVersionCode,
        log,
        onUpdateReady: () => {
            if (app.isQuitting || !mainWindow || mainWindow.isDestroyed() || !webBundleUpdater) return;
            const res = webBundleUpdater.applyPendingNow();
            if (res.applied && res.startUrl) {
                currentStartUrl = res.startUrl;
                armWebOtaConfirmWatchdog();
                log.info('[PC-WebOTA] Option A auto-applying verified bundle:', res.status.activeVersion);
                setImmediate(() => {
                    if (!app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.loadURL(currentStartUrl);
                    }
                });
            }
        },
    })
    : null;

let Store = null;
let storeInitPromise = null;
let mainWindow = null;
let tray = null;
let currentStartUrl = '';
let webOtaConfirmTimer = null;
let webOtaDomCheckTimer = null;
let blockerId;
let powerWatchdogTimer = null;
let unresponsiveTimer = null;
let unresponsiveHardTimer = null;
let showSafelyTimer = null;
let didFailLoadTimer = null;
let rendererCrashTimer = null;
let gpuReloadTimer = null;
let didFailLoadCount = 0;
let lastDidFailLoadMs = 0;
let gpuCrashCount = 0;
let lastGpuCrashMs = 0;
let rendererCrashCount = 0;
let lastRendererCrashMs = 0;
const CRASH_BACKOFF_MS = [1000, 3000, 8000, 15000, 30000];
const ALLOWED_STORE_KEY_RE = /^(rates|tickerItems|settings|liveMarketRates|lastSyncedAt|autoStartEnabled|member_prefs_[A-Za-z0-9_-]{1,80})$/;
const MAX_STORE_VALUE_BYTES = 512 * 1024;
const pendingStoreWrites = new Map();
let storeFlushTimer = null;

function clearUnresponsiveTimers() {
    if (unresponsiveTimer) {
        clearTimeout(unresponsiveTimer);
        unresponsiveTimer = null;
    }
    if (unresponsiveHardTimer) {
        clearTimeout(unresponsiveHardTimer);
        unresponsiveHardTimer = null;
    }
}

function flushPendingStoreWrites() {
    if (storeFlushTimer) {
        clearTimeout(storeFlushTimer);
        storeFlushTimer = null;
    }
    if (!Store || pendingStoreWrites.size === 0) return;
    for (const [k, v] of pendingStoreWrites.entries()) {
        try {
            Store.set(k, v);
        } catch (err) {
            log.warn('Deferred store-set flush error:', err?.message || err);
        }
    }
    pendingStoreWrites.clear();
}

async function initStore() {
    if (Store) return Store;
    if (storeInitPromise) return storeInitPromise;
    storeInitPromise = (async () => {
        try {
            const { default: ElectronStore } = await import('electron-store');
            // Elektrik kesintisinde config.json yarım yazılıp bozulursa kendi kendini sıfırlar (çökmez)
            Store = new ElectronStore({
                clearInvalidConfig: true,
                accessPropertiesByDotNotation: false,
            });
            log.info('Store initialized successfully');
            return Store;
        } catch (e) {
            log.error('Store initialization failed:', e.message);
            storeInitPromise = null;
            return null;
        }
    })();
    return storeInitPromise;
}

function ensurePowerSaveBlocker() {
    if (blockerId === undefined || !powerSaveBlocker.isStarted(blockerId)) {
        blockerId = powerSaveBlocker.start('prevent-display-sleep');
        log.info('Power save blocker active:', blockerId);
    }
}

function isAllowedAppNavigation(targetUrl, appStartUrl) {
    try {
        const parsedTarget = new URL(targetUrl);
        const parsedApp = new URL(appStartUrl);
        if (parsedApp.protocol === 'file:') {
            if (parsedTarget.protocol !== 'file:') return false;
            const targetPath = path.resolve(fileURLToPath(parsedTarget));
            const appPath = path.resolve(fileURLToPath(parsedApp));
            return process.platform === 'win32'
                ? targetPath.toLowerCase() === appPath.toLowerCase()
                : targetPath === appPath;
        }
        return parsedTarget.origin === parsedApp.origin;
    } catch {
        return false;
    }
}

function isTrustedIpcSender(event) {
    try {
        const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
        if (!senderUrl || !currentStartUrl) return false;
        return isAllowedAppNavigation(senderUrl, currentStartUrl);
    } catch {
        return false;
    }
}

function isPortableOrUnpackedExe() {
    const exePath = (app.getPath('exe') || '').toLowerCase();
    return exePath.includes('win-unpacked') || exePath.includes('build-release');
}

function applyAutoStartSetting(enabled) {
    if (!app.isPackaged || isPortableOrUnpackedExe()) return;
    try {
        app.setLoginItemSettings({
            openAtLogin: Boolean(enabled),
            path: app.getPath('exe'),
        });
    } catch (err) {
        log.warn('Failed to update login item settings:', err.message);
    }
}

function openSafeExternal(targetUrl) {
    // Kiosk vitrin modunda dış tarayıcı (Edge/Chrome) penceresinin vitrinin üstüne açılmasını engelle
    if (!isDev && mainWindow && !mainWindow.isDestroyed() && mainWindow.isKiosk()) {
        log.info('Suppressed external browser popup in Kiosk mode:', targetUrl);
        return;
    }
    try {
        const parsed = new URL(targetUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            shell.openExternal(targetUrl);
        } else {
            log.warn('Blocked unsafe external protocol:', parsed.protocol);
        }
    } catch {
        log.warn('Blocked malformed external URL');
    }
}

function clearWebOtaTimers() {
    if (webOtaConfirmTimer) {
        clearTimeout(webOtaConfirmTimer);
        webOtaConfirmTimer = null;
    }
    if (webOtaDomCheckTimer) {
        clearTimeout(webOtaDomCheckTimer);
        webOtaDomCheckTimer = null;
    }
}

function rollbackWebOtaAndReload(reason) {
    if (!webBundleUpdater) return false;
    const res = webBundleUpdater.rollbackActiveSlot(reason);
    if (!res.rolledBack) return false;
    clearWebOtaTimers();
    currentStartUrl = res.startUrl;
    if (!app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
        log.warn(`Reloading window onto safe fallback URL after Web OTA rollback (${res.action})`);
        mainWindow.loadURL(currentStartUrl);
    }
    return true;
}

function armWebOtaConfirmWatchdog() {
    if (!webBundleUpdater) return;
    clearWebOtaTimers();
    const status = webBundleUpdater.getStatus();
    if (status.activeSlot === 'bundled' || status.activeConfirmed) return;

    // 22 sn içinde doğrulanmayan yeni OTA odasını otomatik geri al (yangın kalkanı)
    webOtaConfirmTimer = setTimeout(() => {
        webOtaConfirmTimer = null;
        rollbackWebOtaAndReload('LOAD_CONFIRM_TIMEOUT_22S');
    }, 22_000);
}

function createWindow() {
    const iconFile = process.platform === 'win32' ? '../public/Kurmatiklogo.ico' : '../public/Kurmatiklogo_256.png';
    mainWindow = new BrowserWindow({
        width: 1920,
        height: 1080,
        minWidth: 1024,
        minHeight: 600,
        show: false,
        fullscreen: true,
        fullscreenable: true,
        kiosk: !isDev,
        alwaysOnTop: !isDev,
        autoHideMenuBar: true,
        frame: false,
        backgroundColor: '#0a0e1a',
        icon: path.join(__dirname, iconFile),
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            backgroundThrottling: false,
            devTools: isDev,
            preload: path.join(__dirname, 'preload.js'),
        },
    });

    const showSafely = () => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
            mainWindow.show();
            mainWindow.focus();
        }
    };
    mainWindow.once('ready-to-show', showSafely);
    if (showSafelyTimer) clearTimeout(showSafelyTimer);
    showSafelyTimer = setTimeout(() => {
        showSafelyTimer = null;
        showSafely();
    }, 3000);

    if (!isDev) {
        Menu.setApplicationMenu(null);
    }

    // Boşluk, Türkçe karakter ve '#' içeren Windows kurulum yolları için RFC uyumlu file:// URL
    const startUrl = isDev
        ? 'http://localhost:5173'
        : (webBundleUpdater ? webBundleUpdater.resolveStartUrl() : pathToFileURL(bundledIndexPath).href);
    currentStartUrl = startUrl;

    armWebOtaConfirmWatchdog();
    mainWindow.loadURL(startUrl);

    if (isDev) {
        mainWindow.webContents.openDevTools();
    }

    mainWindow.webContents.on('did-finish-load', () => {
        clearUnresponsiveTimers();
        log.info('Main window loaded successfully:', currentStartUrl);
        if (webBundleUpdater && !webBundleUpdater.getStatus().activeConfirmed) {
            if (webOtaDomCheckTimer) clearTimeout(webOtaDomCheckTimer);
            // Eski bir web-bundle confirmWebBundle() çağırmıyorsa bile #root doluysa 1.5 sn sonra güvenle onayla
            webOtaDomCheckTimer = setTimeout(async () => {
                webOtaDomCheckTimer = null;
                if (!mainWindow || mainWindow.isDestroyed()) return;
                try {
                    const count = await mainWindow.webContents.executeJavaScript(
                        'document.getElementById("root")?.childElementCount || 0',
                        true
                    );
                    if (Number(count) > 0) {
                        clearWebOtaTimers();
                        webBundleUpdater.confirmActiveSlot();
                    }
                } catch {
                    // 22 sn watchdog devrede kalır
                }
            }, 1500);
        }
    });

    // Kiosk penceresinin dış sitelere yönlendirilip preload electronAPI'nin ele geçirilmesini kesin engelle
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (isAllowedAppNavigation(url, currentStartUrl)) {
            mainWindow.loadURL(url);
            return { action: 'deny' };
        }
        openSafeExternal(url);
        return { action: 'deny' };
    });

    mainWindow.webContents.on('will-navigate', (event, url) => {
        if (!isAllowedAppNavigation(url, currentStartUrl)) {
            event.preventDefault();
            openSafeExternal(url);
        }
    });

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        // ERR_ABORTED (-3) veya alt çerçeve hatalarında ana vitrini sıfırlama
        if (!isMainFrame || errorCode === -3) return;
        log.error(`Main window failed to load: ${errorCode} - ${errorDescription} at ${validatedURL}`);
        if (rollbackWebOtaAndReload(`DID_FAIL_LOAD_${errorCode}`)) return;
        if (!isDev && mainWindow && !mainWindow.isDestroyed()) {
            const now = Date.now();
            if (now - lastDidFailLoadMs > 60_000) didFailLoadCount = 0;
            lastDidFailLoadMs = now;
            const delay = CRASH_BACKOFF_MS[Math.min(didFailLoadCount, CRASH_BACKOFF_MS.length - 1)];
            didFailLoadCount += 1;
            if (didFailLoadTimer) clearTimeout(didFailLoadTimer);
            didFailLoadTimer = setTimeout(() => {
                didFailLoadTimer = null;
                if (mainWindow && !mainWindow.isDestroyed() && !app.isQuitting) {
                    mainWindow.loadURL(currentStartUrl);
                }
            }, Math.max(3000, delay));
        }
    });

    // ─── 7/24 KIOSK ÇÖKME VE DONMA OTOMATİK KURTARMA (Üstel Geri Çekilmeli) ────
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
        clearUnresponsiveTimers();
        if (app.isQuitting || details.reason === 'clean-exit') return;
        log.error('Renderer process gone:', details.reason, details.exitCode);
        if (rollbackWebOtaAndReload(`RENDER_PROCESS_GONE_${details.reason}`)) return;

        const now = Date.now();
        if (now - lastRendererCrashMs > 60_000) {
            rendererCrashCount = 0;
        }
        lastRendererCrashMs = now;
        const delay = CRASH_BACKOFF_MS[Math.min(rendererCrashCount, CRASH_BACKOFF_MS.length - 1)];
        rendererCrashCount += 1;

        if (rendererCrashTimer) clearTimeout(rendererCrashTimer);
        rendererCrashTimer = setTimeout(() => {
            rendererCrashTimer = null;
            if (app.isQuitting) return;
            if (mainWindow && !mainWindow.isDestroyed()) {
                log.info(`Auto-reloading window after renderer crash (delay=${delay}ms)...`);
                mainWindow.reload();
            } else {
                createWindow();
            }
        }, delay);
    });

    mainWindow.on('unresponsive', () => {
        log.warn('Main window became unresponsive; scheduling recovery reload...');
        if (unresponsiveTimer) clearTimeout(unresponsiveTimer);
        if (unresponsiveHardTimer) clearTimeout(unresponsiveHardTimer);
        unresponsiveTimer = setTimeout(() => {
            unresponsiveTimer = null;
            if (!app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.reload();
            }
        }, 5000);
        // 2. Kademe: Sonsuz döngü nedeniyle reload() 15 sn içinde yanıt vermezse renderer sürecini zorla yenile
        unresponsiveHardTimer = setTimeout(() => {
            unresponsiveHardTimer = null;
            if (!app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
                log.error('Renderer still unresponsive after 15s; forcing renderer process restart...');
                try {
                    mainWindow.webContents.forcefullyCrashRenderer();
                } catch {
                    mainWindow.destroy();
                    createWindow();
                }
            }
        }, 15000);
    });

    mainWindow.on('responsive', () => {
        if (unresponsiveTimer || unresponsiveHardTimer) {
            log.info('Main window became responsive again; cancelled reload.');
        }
        clearUnresponsiveTimers();
    });

    // Windows üzerinde Alt+Space basıldığında işletim sistemi pencere menüsünün açılmasını engelle (React panel kısayolu çalışsın)
    mainWindow.on('system-context-menu', (event) => {
        event.preventDefault();
    });

    // ─── YEREL KLAVYE KISAYOLLARI ────────────────────────────────────────────
    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (!mainWindow) return;

        // Kiosk modunda F11 ile yetkisiz masaüstüne çıkışı engelle (yalnızca geliştirme modunda veya Sistem Tepsisinden değiştirilir)
        if (input.type === 'keyDown' && input.key === 'F11') {
            if (isDev || !mainWindow.isKiosk()) {
                const nextState = !mainWindow.isFullScreen();
                mainWindow.setKiosk(nextState);
                mainWindow.setAlwaysOnTop(nextState);
                mainWindow.setFullScreen(nextState);
            }
            event.preventDefault();
        }

        // Yalnızca geliştirme modunda Escape ile tam ekrandan çıkış
        if (isDev && input.type === 'keyDown' && input.key === 'Escape') {
            if (mainWindow.isFullScreen() || mainWindow.isKiosk()) {
                mainWindow.setKiosk(false);
                mainWindow.setAlwaysOnTop(false);
                mainWindow.setFullScreen(false);
                event.preventDefault();
            }
        }

        // Ctrl+R → Yenile
        if (input.type === 'keyDown' && (input.control || input.meta) && !input.shift && input.key.toLowerCase() === 'r') {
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
        if (isDev && input.type === 'keyDown' && (input.control || input.meta) && input.shift && input.key.toUpperCase() === 'I') {
            mainWindow.webContents.toggleDevTools();
            event.preventDefault();
        }
    });

    mainWindow.on('closed', () => {
        clearUnresponsiveTimers();
        mainWindow = null;
        if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
            powerSaveBlocker.stop(blockerId);
            log.info('Power save blocker stopped on window close.');
        }
    });

    ensurePowerSaveBlocker();
}

function createTray() {
    try {
        const iconFile = process.platform === 'win32' ? '../public/Kurmatiklogo.ico' : '../public/Kurmatiklogo_256.png';
        const iconPath = path.join(__dirname, iconFile);
        tray = new Tray(iconPath);

        const autoStartEnabled = Store ? Store.get('autoStartEnabled', true) !== false : true;
        const contextMenu = Menu.buildFromTemplate([
            {
                label: 'Göster',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.show();
                        mainWindow.focus();
                    }
                },
            },
            {
                label: 'Tam Ekran / Kiosk Modu',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        const nextState = !mainWindow.isFullScreen();
                        mainWindow.setKiosk(nextState);
                        mainWindow.setAlwaysOnTop(nextState);
                        mainWindow.setFullScreen(nextState);
                    }
                },
            },
            {
                label: 'Windows Başlangıcında Çalıştır',
                type: 'checkbox',
                checked: autoStartEnabled,
                click: (menuItem) => {
                    const nextVal = Boolean(menuItem.checked);
                    if (Store) {
                        try { Store.set('autoStartEnabled', nextVal); } catch { /* ignore */ }
                    }
                    applyAutoStartSetting(nextVal);
                },
            },
            {
                label: 'Güncellemeleri Denetle',
                click: () => {
                    if (mainWindow && !mainWindow.isDestroyed()) {
                        mainWindow.show();
                        mainWindow.focus();
                    }
                    checkForUpdatesManual().catch((err) => {
                        log.warn('Tray update check warning:', err?.message || err);
                    });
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
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.show();
                mainWindow.focus();
            }
        });
    } catch (err) {
        // Explorer.exe olmayan özel Kiosk kabuklarında (Assigned Access) Tray yoksa başlatmayı durdurma
        log.warn('System tray unavailable in current shell (continuing without tray):', err.message);
        tray = null;
    }
}

app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    }
});

app.on('child-process-gone', (_event, details) => {
    if (app.isQuitting || details.reason === 'clean-exit') return;
    log.error(`Child process gone (${details.type}):`, details.reason, details.exitCode);
    if (details.type === 'GPU') {
        const now = Date.now();
        if (now - lastGpuCrashMs > 60_000) gpuCrashCount = 0;
        lastGpuCrashMs = now;
        const delay = CRASH_BACKOFF_MS[Math.min(gpuCrashCount, CRASH_BACKOFF_MS.length - 1)];
        gpuCrashCount += 1;
        if (gpuReloadTimer) clearTimeout(gpuReloadTimer);
        gpuReloadTimer = setTimeout(() => {
            gpuReloadTimer = null;
            if (Date.now() - lastRendererCrashMs < 4000) return;
            if (!app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
                log.info(`Recovering window display after GPU process crash (delay=${delay}ms)...`);
                mainWindow.reload();
            }
        }, Math.max(1500, delay));
    }
});

app.whenReady().then(async () => {
    const store = await initStore();

    createWindow();
    createTray();

    // HDMI / TV kablosu tak-çıkar veya çözünürlük değişiminde tam ekran kiosk sınırlarını otomatik onar
    const restoreKioskDisplayBounds = () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        try {
            const primary = screen.getPrimaryDisplay();
            if (primary?.bounds && (mainWindow.isKiosk() || mainWindow.isFullScreen())) {
                mainWindow.setBounds(primary.bounds);
            }
        } catch {
            // ignore display transition race
        }
    };
    screen.on('display-metrics-changed', restoreKioskDisplayBounds);
    screen.on('display-added', restoreKioskDisplayBounds);

    // 5 dakikada bir ekran uyku engelleyicisinin aktif olduğunu doğrula
    powerWatchdogTimer = setInterval(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            ensurePowerSaveBlocker();
        }
    }, 300_000);

    const sendUpdaterStatusToRenderer = (status) => {
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
            mainWindow.webContents.send('updater-status', status);
        }
    };

    const prepareWindowForUpdateInstall = () => {
        app.isQuitting = true;
        if (powerWatchdogTimer) {
            clearInterval(powerWatchdogTimer);
            powerWatchdogTimer = null;
        }
        if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
            powerSaveBlocker.stop(blockerId);
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
            try {
                mainWindow.setAlwaysOnTop(false);
                mainWindow.setKiosk(false);
                mainWindow.setFullScreen(false);
            } catch {
                // ignore window state unlock errors during shutdown
            }
        }
    };

    if (app.isPackaged) {
        const autoStartEnabled = store ? store.get('autoStartEnabled', true) !== false : true;
        applyAutoStartSetting(autoStartEnabled);
        setupAutoUpdater({
            onStatus: sendUpdaterStatusToRenderer,
            onPrepareInstall: prepareWindowForUpdateInstall,
        });
        if (webBundleUpdater) {
            webBundleUpdater.startBackgroundPolling();
        }
    }

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on('before-quit', () => {
    app.isQuitting = true;
    flushPendingStoreWrites();
});

app.on('window-all-closed', () => {
    if (powerWatchdogTimer) {
        clearInterval(powerWatchdogTimer);
        powerWatchdogTimer = null;
    }
    if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
        powerSaveBlocker.stop(blockerId);
        log.info('Power save blocker stopped on all windows closed.');
    }
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('will-quit', () => {
    app.isQuitting = true;
    clearWebOtaTimers();
    if (showSafelyTimer) { clearTimeout(showSafelyTimer); showSafelyTimer = null; }
    if (didFailLoadTimer) { clearTimeout(didFailLoadTimer); didFailLoadTimer = null; }
    if (rendererCrashTimer) { clearTimeout(rendererCrashTimer); rendererCrashTimer = null; }
    if (gpuReloadTimer) { clearTimeout(gpuReloadTimer); gpuReloadTimer = null; }
    flushPendingStoreWrites();
    stopAutoUpdater();
    if (webBundleUpdater) {
        webBundleUpdater.stop();
    }
    if (powerWatchdogTimer) {
        clearInterval(powerWatchdogTimer);
        powerWatchdogTimer = null;
    }
    if (tray) {
        try { tray.destroy(); } catch { /* ignore */ }
        tray = null;
    }
    if (blockerId !== undefined && powerSaveBlocker.isStarted(blockerId)) {
        powerSaveBlocker.stop(blockerId);
    }
});

// IPC communication (beyaz liste, gönderici çerçeve ve 512 KB boyut korumalı — STRESS-06)
ipcMain.handle('get-app-version', (event) => {
    if (!isTrustedIpcSender(event)) return '';
    return app.getVersion();
});

ipcMain.handle('updater-get-status', (event) => {
    if (!isTrustedIpcSender(event)) return null;
    return getUpdaterStatus();
});

ipcMain.handle('updater-check', async (event) => {
    if (!isTrustedIpcSender(event)) return null;
    return await checkForUpdatesManual();
});

ipcMain.handle('updater-install', (event) => {
    if (!isTrustedIpcSender(event)) return false;
    return installUpdateNow();
});

ipcMain.handle('web-ota-get-status', (event) => {
    if (!isTrustedIpcSender(event) || !webBundleUpdater) return null;
    return webBundleUpdater.getStatus();
});

ipcMain.handle('web-ota-check-now', async (event) => {
    if (!isTrustedIpcSender(event) || !webBundleUpdater) return null;
    return await webBundleUpdater.checkNow();
});

ipcMain.handle('web-ota-apply-pending', (event) => {
    if (!isTrustedIpcSender(event) || !webBundleUpdater) return null;
    const res = webBundleUpdater.applyPendingNow();
    if (res.applied && res.startUrl && mainWindow && !mainWindow.isDestroyed()) {
        currentStartUrl = res.startUrl;
        armWebOtaConfirmWatchdog();
        setImmediate(() => {
            if (!app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.loadURL(currentStartUrl);
            }
        });
    }
    return { applied: res.applied, status: res.status };
});

ipcMain.handle('web-ota-confirm', (event) => {
    if (!isTrustedIpcSender(event) || !webBundleUpdater) return false;
    clearWebOtaTimers();
    return webBundleUpdater.confirmActiveSlot();
});

ipcMain.handle('store-get', async (event, key) => {
    if (!isTrustedIpcSender(event)) return null;
    if (typeof key !== 'string' || !ALLOWED_STORE_KEY_RE.test(key)) return null;
    if (pendingStoreWrites.has(key)) {
        return pendingStoreWrites.get(key);
    }
    try {
        const store = await initStore();
        return store ? store.get(key, null) : null;
    } catch (e) {
        log.error('store-get error:', e.message);
        return null;
    }
});

ipcMain.handle('store-set', async (event, key, value) => {
    if (!isTrustedIpcSender(event)) return false;
    if (typeof key !== 'string' || !ALLOWED_STORE_KEY_RE.test(key) || value === undefined) return false;
    try {
        const serialized = JSON.stringify(value);
        if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_STORE_VALUE_BYTES) {
            log.warn('Blocked oversized store-set payload for key:', key);
            return false;
        }
        const store = await initStore();
        if (!store) return false;
        // 7/24 Kiosk SSD/eMMC ömrü koruması: bellekte anında güncelle, diske 10 sn birleştirerek (coalesced) yaz
        pendingStoreWrites.set(key, value);
        if (key === 'autoStartEnabled' || key === 'rates' || key === 'settings' || key === 'tickerItems') {
            flushPendingStoreWrites();
        } else if (!storeFlushTimer) {
            storeFlushTimer = setTimeout(flushPendingStoreWrites, 10_000);
        }
        return true;
    } catch (e) {
        log.error('store-set error:', e.message);
        return false;
    }
});
}
