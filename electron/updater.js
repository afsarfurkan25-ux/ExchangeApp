const { autoUpdater } = require('electron-updater');
const log = require('electron-log');

const SELF_HOSTED_UPDATE_URL = 'https://kurmatik.net/indir';

let updateCheckTimer = null;
let maintenanceWindowTimer = null;
let pendingUpdateReady = false;
let listenersAttached = false;

function tryInstallInMaintenanceWindow() {
    if (!pendingUpdateReady) return;
    const hour = new Date().getHours();
    // Müşteri satış saatlerinde (08:00-20:00) ekranı asla kapatma; yalnızca gece 03:00-05:00 arasında kur
    if (hour >= 3 && hour < 5) {
        pendingUpdateReady = false;
        log.info('Nightly maintenance window (03:00-05:00): installing queued update silently...');
        autoUpdater.quitAndInstall(true, true);
    }
}

function setupAutoUpdater() {
    log.info('Setting up background auto-updater (feed:', SELF_HOSTED_UPDATE_URL + ')');

    // electron-updater dahili yığın izi (stack-trace) spam'ini kapat; yalnızca aşağıdaki tek satırlık özet logları yaz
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

    if (!listenersAttached) {
        listenersAttached = true;

        autoUpdater.on('checking-for-update', () => {
            log.info('Checking for update...');
        });

        autoUpdater.on('update-available', (info) => {
            log.info('Update available:', info?.version);
        });

        autoUpdater.on('update-not-available', () => {
            log.info('Update not available.');
        });

        autoUpdater.on('error', (err) => {
            const firstLine = String(err?.message || err || 'Unknown updater error').split('\n')[0];
            log.warn('Auto-updater warning (non-fatal): ' + firstLine);
        });

        autoUpdater.on('download-progress', (progressObj) => {
            const pct = typeof progressObj?.percent === 'number' ? progressObj.percent.toFixed(1) : '0.0';
            log.info(`Update download: ${pct}% (${progressObj?.transferred ?? 0}/${progressObj?.total ?? 0})`);
        });

        autoUpdater.on('update-downloaded', (info) => {
            log.info('Update downloaded:', info?.version);
            pendingUpdateReady = true;
            const hour = new Date().getHours();
            if (hour >= 3 && hour < 5) {
                tryInstallInMaintenanceWindow();
            } else {
                log.info('Business hours: update queued for 03:00-05:00 maintenance window or next restart.');
            }
        });
    }

    const safeCheck = () => {
        if (pendingUpdateReady) return;
        try {
            autoUpdater.checkForUpdates().catch((err) => {
                const firstLine = String(err?.message || err || 'skipped').split('\n')[0];
                log.warn('Background update check skipped:', firstLine);
            });
        } catch (err) {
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

module.exports = { setupAutoUpdater, stopAutoUpdater };
