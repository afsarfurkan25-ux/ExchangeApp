const { app } = require('electron');
const { autoUpdater } = require('electron-updater');
const log = require('electron-log');

const SELF_HOSTED_UPDATE_URL = 'https://kurmatik.net/indir';

let updateCheckTimer = null;
let maintenanceWindowTimer = null;
let pendingUpdateReady = false;
let listenersAttached = false;
let checkInFlightPromise = null;
let statusReporter = null;
let prepareForInstallCallback = null;

let currentStatus = {
    state: 'idle', // 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error'
    version: '',
    currentVersion: '',
    percent: 0,
    message: '',
};

function emitStatus(patch) {
    currentStatus = {
        ...currentStatus,
        currentVersion: app.getVersion(),
        ...patch,
    };
    if (typeof statusReporter === 'function') {
        try {
            statusReporter(currentStatus);
        } catch {
            // Pencere kapalıysa sessiz geç
        }
    }
    return currentStatus;
}

function getUpdaterStatus() {
    return {
        ...currentStatus,
        currentVersion: app.getVersion(),
    };
}

function getIstanbulHour() {
    try {
        return Number(new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/Istanbul',
            hour: '2-digit',
            hour12: false,
        }).format(new Date()));
    } catch {
        return new Date().getHours();
    }
}

function tryInstallInMaintenanceWindow() {
    if (!pendingUpdateReady) return;
    const hour = getIstanbulHour();
    // Müşteri satış saatlerinde (08:00-20:00 TSİ) ekranı kendiliğinden kapatma; yalnızca gece 03:00-05:00 TSİ arasında sessiz kur
    if (hour >= 3 && hour < 5) {
        pendingUpdateReady = false;
        log.info('Nightly maintenance window (03:00-05:00): installing queued update silently...');
        if (typeof prepareForInstallCallback === 'function') {
            try { prepareForInstallCallback(); } catch { /* ignore */ }
        }
        setImmediate(() => {
            autoUpdater.quitAndInstall(true, true);
        });
    }
}

function attachListenersOnce() {
    if (listenersAttached) return;
    listenersAttached = true;

    autoUpdater.on('checking-for-update', () => {
        log.info('Checking for update...');
        emitStatus({ state: 'checking', percent: 0, message: 'Yeni sürüm denetleniyor...' });
    });

    let lastEmittedPct = -1;

    autoUpdater.on('update-available', (info) => {
        lastEmittedPct = -1;
        const ver = info?.version || '';
        log.info('Update available:', ver);
        emitStatus({
            state: 'downloading',
            version: ver,
            percent: 0,
            message: `Yeni sürüm (v${ver}) indiriliyor...`,
        });
    });

    autoUpdater.on('update-not-available', (info) => {
        log.info('Update not available.');
        if (pendingUpdateReady) {
            emitStatus({
                state: 'downloaded',
                version: currentStatus.version || info?.version || app.getVersion(),
                percent: 100,
                message: `Yeni sürüm (v${currentStatus.version || ''}) kuruluma hazır.`,
            });
            return;
        }
        emitStatus({
            state: 'up-to-date',
            version: info?.version || app.getVersion(),
            percent: 100,
            message: `Uygulama güncel (v${app.getVersion()})`,
        });
    });

    autoUpdater.on('error', (err) => {
        const firstLine = String(err?.message || err || 'Unknown updater error').split('\n')[0];
        log.warn('Auto-updater warning (non-fatal): ' + firstLine);
        emitStatus({
            state: 'error',
            message: 'Güncelleme sunucusuna ulaşılamadı: ' + firstLine,
        });
    });

    autoUpdater.on('download-progress', (progressObj) => {
        const rawPct = typeof progressObj?.percent === 'number' ? progressObj.percent : 0;
        const clampedPct = Math.max(0, Math.min(100, Math.round(rawPct)));
        if (clampedPct === lastEmittedPct) return;
        lastEmittedPct = clampedPct;
        if (clampedPct % 5 === 0 || clampedPct === 100) {
            log.info(`Update download: ${clampedPct}% (${progressObj?.transferred ?? 0}/${progressObj?.total ?? 0})`);
        }
        emitStatus({
            state: 'downloading',
            percent: clampedPct,
            message: `Güncelleme indiriliyor (%${clampedPct})...`,
        });
    });

    autoUpdater.on('update-downloaded', (info) => {
        const ver = info?.version || currentStatus.version || '';
        log.info('Update downloaded:', ver);
        pendingUpdateReady = true;
        emitStatus({
            state: 'downloaded',
            version: ver,
            percent: 100,
            message: `Yeni sürüm (v${ver}) indirildi ve kuruluma hazır.`,
        });
        const hour = getIstanbulHour();
        if (hour >= 3 && hour < 5) {
            tryInstallInMaintenanceWindow();
        } else {
            log.info('Business hours: update queued for manual install, 03:00-05:00 maintenance window, or next restart.');
        }
    });
}

function configureFeed() {
    autoUpdater.logger = null;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.disableWebInstaller = true;

    try {
        autoUpdater.setFeedURL({
            provider: 'generic',
            url: SELF_HOSTED_UPDATE_URL,
        });
    } catch (err) {
        log.warn('Auto-updater feed configuration warning:', err?.message || err);
    }
    attachListenersOnce();
}

function setupAutoUpdater(options = {}) {
    if (typeof options.onStatus === 'function') {
        statusReporter = options.onStatus;
    }
    if (typeof options.onPrepareInstall === 'function') {
        prepareForInstallCallback = options.onPrepareInstall;
    }

    log.info('Setting up background auto-updater (feed:', SELF_HOSTED_UPDATE_URL + ')');
    configureFeed();

    const safeCheck = () => {
        if (checkInFlightPromise) return;
        try {
            checkInFlightPromise = autoUpdater.checkForUpdates()
                .catch((err) => {
                    const firstLine = String(err?.message || err || 'skipped').split('\n')[0];
                    log.warn('Background update check skipped:', firstLine);
                })
                .finally(() => {
                    checkInFlightPromise = null;
                });
        } catch (err) {
            checkInFlightPromise = null;
            const firstLine = String(err?.message || err || 'error').split('\n')[0];
            log.warn('Auto-updater invocation error:', firstLine);
        }
    };

    safeCheck();
    if (updateCheckTimer) clearInterval(updateCheckTimer);
    if (maintenanceWindowTimer) clearInterval(maintenanceWindowTimer);

    // Her 4 saatte bir yeni sürüm denetle
    updateCheckTimer = setInterval(safeCheck, 4 * 60 * 60 * 1000);
    // 4 saatlik faz kaymasının 03:00-05:00 penceresini ıskalamaması için her 15 dk'da hazır güncellemeyi denetle
    maintenanceWindowTimer = setInterval(tryInstallInMaintenanceWindow, 15 * 60 * 1000);
}

/**
 * Kullanıcı arayüzdeki "Güncellemeleri Al" butonuna veya Sistem Tepsisi menüsüne bastığında
 * anında çalışan manuel yazılım güncelleme denetimi.
 */
async function checkForUpdatesManual() {
    if (!app.isPackaged) {
        return emitStatus({
            state: 'up-to-date',
            version: app.getVersion(),
            percent: 100,
            message: `Geliştirme modu aktif (v${app.getVersion()})`,
        });
    }

    configureFeed();

    if (checkInFlightPromise) {
        await checkInFlightPromise;
        return getUpdaterStatus();
    }

    try {
        emitStatus({ state: 'checking', percent: 0, message: 'Yeni sürüm denetleniyor...' });
        checkInFlightPromise = autoUpdater.checkForUpdates();
        const result = await checkInFlightPromise;
        if (result?.downloadPromise) {
            await result.downloadPromise;
        }
        return getUpdaterStatus();
    } catch (err) {
        const firstLine = String(err?.message || err || 'Bağlantı hatası').split('\n')[0];
        log.warn('Manual update check error:', firstLine);
        return emitStatus({
            state: 'error',
            message: 'Güncelleme denetlenemedi: ' + firstLine,
        });
    } finally {
        checkInFlightPromise = null;
    }
}

/**
 * İndirilmiş masaüstü güncellemesini Kiosk/AlwaysOnTop kilidini güvenle serbest bırakarak
 * anında kurar ve uygulamayı yeni sürümle yeniden başlatır.
 */
function installUpdateNow() {
    if (!app.isPackaged || !pendingUpdateReady) {
        return false;
    }
    pendingUpdateReady = false;
    stopAutoUpdater();
    log.info('User confirmed immediate update installation; unlocking Kiosk window and running quitAndInstall...');
    if (typeof prepareForInstallCallback === 'function') {
        try { prepareForInstallCallback(); } catch { /* ignore */ }
    }
    setImmediate(() => {
        autoUpdater.quitAndInstall(false, true);
    });
    return true;
}

function stopAutoUpdater() {
    if (updateCheckTimer) {
        clearInterval(updateCheckTimer);
        updateCheckTimer = null;
    }
    if (maintenanceWindowTimer) {
        clearInterval(maintenanceWindowTimer);
        maintenanceWindowTimer = null;
    }
}

module.exports = {
    setupAutoUpdater,
    stopAutoUpdater,
    checkForUpdatesManual,
    installUpdateNow,
    getUpdaterStatus,
};
