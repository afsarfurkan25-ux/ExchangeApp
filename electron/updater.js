const { autoUpdater } = require('electron-updater');
const log = require('electron-log');

let updateCheckTimer = null;

function setupAutoUpdater() {
    log.info('Setting up background auto-updater...');

    autoUpdater.logger = log;
    autoUpdater.logger.transports.file.level = 'info';
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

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
        log.warn('Auto-updater warning (non-fatal): ' + (err?.message || err));
    });

    autoUpdater.on('download-progress', (progressObj) => {
        log.info(
            `Update download: ${progressObj.percent.toFixed(1)}% (${progressObj.transferred}/${progressObj.total})`
        );
    });

    autoUpdater.on('update-downloaded', (info) => {
        log.info('Update downloaded:', info?.version);
        // Müşteri satış saatlerinde ekranı aniden kapatma!
        // Gece 03:00 - 05:00 bakım saatindeyse sessizce kur, değilse bir sonraki kapanışta kur.
        const hour = new Date().getHours();
        if (hour >= 3 && hour < 5) {
            log.info('Nightly maintenance window: installing update silently...');
            autoUpdater.quitAndInstall(true, true);
        } else {
            log.info('Business hours: update queued for automatic installation on next restart.');
        }
    });

    const safeCheck = () => {
        try {
            autoUpdater.checkForUpdates().catch((err) => {
                log.warn('Background update check skipped:', err?.message || err);
            });
        } catch (err) {
            log.warn('Auto-updater invocation error:', err?.message || err);
        }
    };

    safeCheck();
    if (updateCheckTimer) clearInterval(updateCheckTimer);
    // Her 4 saatte bir arka planda sessizce güncelleme denetle
    updateCheckTimer = setInterval(safeCheck, 4 * 60 * 60 * 1000);
}

module.exports = { setupAutoUpdater };
