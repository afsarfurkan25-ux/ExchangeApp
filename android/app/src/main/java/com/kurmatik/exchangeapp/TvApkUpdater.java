package com.kurmatik.exchangeapp;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Kurmatik Exchange — Android TV & TV Box Yerel APK Güncelleme Motoru
 * (Google Play gerektirmeden https://kurmatik.net/indir/android-latest.json üzerinden
 * SHA-256 doğrulamalı indirme + Android 8-14 REQUEST_INSTALL_PACKAGES izin akışı).
 */
public class TvApkUpdater {
    private static final String TAG = "KurmatikTVUpdater";
    private static final String TRUSTED_UPDATE_HOST = "kurmatik.net";
    private static final String TRUSTED_UPDATE_WWW_HOST = "www.kurmatik.net";
    private static final String MANIFEST_URL = "https://kurmatik.net/indir/android-latest.json";
    private static final String DEFAULT_APK_URL = "https://kurmatik.net/indir/Kurmatik-Exchange-TV.apk";
    private static final int MAX_TRUSTED_REDIRECTS = 3;

    private final MainActivity activity;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean checkInProgress = new AtomicBoolean(false);
    private final Object cacheLock = new Object();

    private volatile WebView attachedWebView;
    private volatile String lastMainFrameUrl = "https://localhost";
    private volatile File readyApkFile;
    private volatile String readyVersionName = "";
    private volatile int readyVersionCode = 0;
    private volatile String readyApkSha256 = "";
    private volatile boolean waitingForInstallPermission = false;

    private volatile String currentState = "idle";
    private volatile String statusVersion = "";
    private volatile int statusPercent = 0;
    private volatile String statusMessage = "";

    public TvApkUpdater(MainActivity activity) {
        this.activity = activity;
    }

    public void setLastMainFrameUrl(String url) {
        if (url != null && !url.isEmpty()) {
            this.lastMainFrameUrl = url;
        }
    }

    public void attachToWebView(WebView webView) {
        if (webView == null) return;
        this.attachedWebView = webView;
        try {
            webView.removeJavascriptInterface("KurmatikAndroidUpdater");
        } catch (Exception ignored) {
        }
        webView.addJavascriptInterface(this, "KurmatikAndroidUpdater");
    }

    public void detachFromWebView(WebView webView) {
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("KurmatikAndroidUpdater");
            } catch (Throwable ignored) {
            }
            if (this.attachedWebView == webView) {
                this.attachedWebView = null;
            }
        }
    }

    @JavascriptInterface
    public void notifyShowcaseReady() {
        mainHandler.post(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                activity.onJsShowcaseReady();
            }
        });
    }

    @JavascriptInterface
    public void syncNativeShowcaseSnapshot(final String snapshotJson) {
        if (!isTrustedLocalWebViewOrigin()) return;
        if (snapshotJson == null || snapshotJson.isEmpty() || snapshotJson.length() > 32_768) return;
        mainHandler.post(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                activity.updateNativeShowcaseSnapshot(snapshotJson);
            }
        });
    }

    @JavascriptInterface
    public String getDiagnosticsJson() {
        return activity.getBlackboxDiagnosticsJson(getLocalVersionName(), getLocalVersionCode());
    }

    @JavascriptInterface
    public void recordJsDiagnostic(final String type, final String reason) {
        if (!isTrustedLocalWebViewOrigin()) return;
        activity.recordBlackboxEventFromJs(type, reason);
    }

    @JavascriptInterface
    public void clearDiagnostics() {
        if (!isTrustedLocalWebViewOrigin()) return;
        activity.clearBlackboxDiagnostics();
    }

    @JavascriptInterface
    public boolean setForceSafeRasterMode(final boolean forceSoftware) {
        if (!isTrustedLocalWebViewOrigin()) return false;
        mainHandler.post(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                activity.setUserForceSafeRasterMode(forceSoftware);
            }
        });
        return true;
    }

    public void scheduleSilentStartupPrefetch() {
        // TV açılışından 15 sn sonra yeni APK varsa arka planda sessizce önbelleğe indir (ekranı bölmez)
        mainHandler.postDelayed(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                checkForUpdates(true);
            }
        }, 15_000L);
    }

    public void onActivityResumed() {
        emitAutoStartPermissionState();
        if (waitingForInstallPermission && canInstallPackages()) {
            waitingForInstallPermission = false;
            if (worker.isShutdown()) return;
            try {
                worker.execute(() -> {
                    File apk = getVerifiedCachedUpdateApk();
                    if (apk != null && apk.exists()) {
                        Log.i(TAG, "Yükleme izni verildi, bekleyen APK kurulumu otomatik başlatılıyor...");
                        launchPackageInstallerOnMain(apk);
                    }
                });
            } catch (Exception ignored) {
            }
        }
    }

    public void shutdown() {
        mainHandler.removeCallbacksAndMessages(null);
        worker.shutdownNow();
    }

    @JavascriptInterface
    public String getAppInfoJson() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("versionName", getLocalVersionName());
            obj.put("versionCode", getLocalVersionCode());
            obj.put("canInstall", canInstallPackages());
            obj.put("canAutoStartOnBoot", canAutoStartOnBoot());
            obj.put("rasterMode", activity.getActiveRasterModeLabel());
            obj.put("softwareLayerActive", activity.isSoftwareLayerActive());
            return obj.toString();
        } catch (Exception e) {
            return "{\"versionName\":\"\",\"versionCode\":0,\"canInstall\":false,\"canAutoStartOnBoot\":true}";
        }
    }

    @JavascriptInterface
    public boolean canAutoStartOnBoot() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                return Settings.canDrawOverlays(activity);
            } catch (Exception e) {
                return true;
            }
        }
        return true;
    }

    @JavascriptInterface
    public boolean requestAutoStartPermission() {
        if (!isTrustedLocalWebViewOrigin()) {
            Log.w(TAG, "Yetkisiz WebView kaynagindan requestAutoStartPermission cagri denemesi engellendi.");
            return false;
        }
        if (canAutoStartOnBoot()) {
            emitAutoStartPermissionState();
            return true;
        }
        mainHandler.post(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            Toast.makeText(
                    activity,
                    "Elektrik kesintisi sonrası otomatik açılış için 'Diğer uygulamaların üzerinde göster' iznini aktif edip GERİ tuşuna basın.",
                    Toast.LENGTH_LONG
            ).show();
            openOverlayPermissionSettings();
        });
        return false;
    }

    private void openOverlayPermissionSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent pkgOverlay = new Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + activity.getPackageName())
                );
                pkgOverlay.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(pkgOverlay);
                return;
            } catch (Exception e) {
                Log.w(TAG, "Paket bazli overlay ekrani bulunamadi, genel overlay ayarlari deneniyor.");
            }
            try {
                Intent generalOverlay = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION);
                generalOverlay.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(generalOverlay);
                return;
            } catch (Exception e) {
                Log.w(TAG, "Genel overlay ekrani bulunamadi, uygulama detaylari aciliyor.");
            }
        }
        try {
            Intent appDetails = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + activity.getPackageName())
            );
            appDetails.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(appDetails);
        } catch (Exception e) {
            try {
                Intent settingsIntent = new Intent(Settings.ACTION_SETTINGS);
                settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(settingsIntent);
            } catch (Exception ignored) {
            }
        }
    }

    private void emitAutoStartPermissionState() {
        final boolean granted = canAutoStartOnBoot();
        mainHandler.post(() -> {
            WebView wv = attachedWebView;
            if (wv == null || activity.isFinishing() || activity.isDestroyed()) return;
            String js = "window.dispatchEvent(new CustomEvent('kurmatik-autostart-permission',{detail:{granted:" + granted + "}}));";
            try {
                wv.evaluateJavascript(js, null);
            } catch (Throwable ignored) {
            }
        });
    }

    @JavascriptInterface
    public String getUpdaterStatusJson() {
        return buildStatusJson(currentState, statusVersion, statusPercent, statusMessage).toString();
    }

    private static boolean isTrustedHost(String host) {
        return TRUSTED_UPDATE_HOST.equalsIgnoreCase(host)
                || TRUSTED_UPDATE_WWW_HOST.equalsIgnoreCase(host);
    }

    private HttpURLConnection openTrustedHttpsConnection(
            String initialUrlStr,
            int connectTimeoutMs,
            int readTimeoutMs,
            boolean identityEncoding
    ) throws Exception {
        String currentUrlStr = initialUrlStr;
        for (int hop = 0; hop <= MAX_TRUSTED_REDIRECTS; hop++) {
            URL url = new URL(currentUrlStr);
            if (!"https".equalsIgnoreCase(url.getProtocol()) || !isTrustedHost(url.getHost())) {
                throw new Exception("Güvenilmeyen güncelleme sunucusu reddedildi: " + url.getHost());
            }
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Cache-Control", "no-cache, no-store, must-revalidate");
            conn.setRequestProperty("Pragma", "no-cache");
            if (identityEncoding) {
                conn.setRequestProperty("Accept-Encoding", "identity");
            }

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new Exception("Yönlendirme hedefi boş (HTTP " + code + ")");
                }
                URL resolved = new URL(url, location.trim());
                currentUrlStr = resolved.toString();
                continue;
            }
            return conn;
        }
        throw new Exception("Çok fazla yönlendirme (maksimum " + MAX_TRUSTED_REDIRECTS + ")");
    }

    @JavascriptInterface
    public void checkForUpdates(final boolean silent) {
        if (worker.isShutdown()) {
            return;
        }
        if (!checkInProgress.compareAndSet(false, true)) {
            if (!silent) {
                emitStatus(currentState, statusVersion, statusPercent, statusMessage, false);
            }
            return;
        }

        worker.execute(() -> {
            HttpURLConnection manifestConn = null;
            HttpURLConnection apkConn = null;
            try {
                int localCode = getLocalVersionCode();
                String localName = getLocalVersionName();
                emitStatus("checking", localName, 0, "Yeni TV sürümü denetleniyor...", silent);

                manifestConn = openTrustedHttpsConnection(
                        MANIFEST_URL + "?t=" + System.currentTimeMillis(),
                        10_000,
                        15_000,
                        false
                );

                int code = manifestConn.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new Exception("Sunucu yanıt kodu: HTTP " + code);
                }

                StringBuilder sb = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(manifestConn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line);
                    }
                }

                JSONObject manifest = new JSONObject(sb.toString());
                int remoteCode = manifest.optInt("versionCode", 0);
                String remoteName = manifest.optString("versionName", "").trim();
                String apkUrlStr = manifest.optString("apkUrl", DEFAULT_APK_URL).trim();
                String expectedSha256 = manifest.optString("sha256", "").trim();
                long expectedSize = manifest.optLong("size", -1L);

                if (apkUrlStr.isEmpty()) {
                    apkUrlStr = DEFAULT_APK_URL;
                }

                URL validatedBaseUrl = new URL(apkUrlStr);
                if (!"https".equalsIgnoreCase(validatedBaseUrl.getProtocol())
                        || !isTrustedHost(validatedBaseUrl.getHost())) {
                    throw new Exception("Güvenilmeyen güncelleme sunucusu reddedildi: " + validatedBaseUrl.getHost());
                }
                if (!isValidSha256Hex(expectedSha256)) {
                    throw new Exception("Güncelleme manifestinde geçerli SHA-256 bütünlük özeti bulunamadı.");
                }

                File updatesDir = new File(activity.getCacheDir(), "updates");
                File finalFile = new File(updatesDir, "Kurmatik-Exchange-TV.apk");
                File shaSidecarFile = new File(updatesDir, "Kurmatik-Exchange-TV.apk.sha256");

                boolean hasNewerVersion = (remoteCode > localCode)
                        || (remoteCode == localCode && compareSemver(remoteName, localName) > 0);

                if (!hasNewerVersion) {
                    clearCachedUpdateArtifacts(finalFile, shaSidecarFile);
                    emitStatus("up-to-date", localName, 100, "TV uygulaması güncel (v" + localName + ")", silent);
                    return;
                }

                // Önbellekte daha önce indirilmiş APK uzak manifestteki sürüm, boyut ve SHA-256 ile birebir eşleşiyorsa yeniden indirme;
                // eşit versionCode altında bile manifest.sha256 farklıysa eski önbelleği silip güncel paketi indir!
                File cachedApk = getVerifiedCachedUpdateApk();
                if (cachedApk != null && cachedApk.exists()) {
                    String cachedSha256 = readyApkSha256;
                    if (shouldReuseCachedUpdateApk(
                            readyVersionCode,
                            readyVersionName,
                            cachedApk.length(),
                            cachedSha256,
                            remoteCode,
                            remoteName,
                            expectedSize,
                            expectedSha256
                    )) {
                        writeSha256SidecarQuietly(shaSidecarFile, cachedSha256);
                        emitStatus("downloaded", readyVersionName, 100, "Yeni TV sürümü (v" + readyVersionName + ") kuruluma hazır.", silent);
                        return;
                    }
                    Log.i(TAG, "Önbellekteki APK uzak manifest ile eşleşmiyor (cachedCode=" + readyVersionCode
                            + ", remoteCode=" + remoteCode
                            + ", shaMatch=" + expectedSha256.equalsIgnoreCase(cachedSha256)
                            + "); eski önbellek temizlenip yeniden indiriliyor.");
                    clearCachedUpdateArtifacts(cachedApk, shaSidecarFile);
                } else if (finalFile.exists() || shaSidecarFile.exists()) {
                    clearCachedUpdateArtifacts(finalFile, shaSidecarFile);
                }

                String targetLabel = remoteName.isEmpty() ? String.valueOf(remoteCode) : remoteName;
                emitStatus("downloading", targetLabel, 0, "Yeni TV sürümü (v" + targetLabel + ") indiriliyor...", silent);

                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new Exception("Güncelleme önbellek klasörü oluşturulamadı.");
                }

                File partFile = new File(updatesDir, "Kurmatik-Exchange-TV.part");
                if (partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }

                String apkDownloadUrl = apkUrlStr + (apkUrlStr.contains("?") ? "&" : "?") + "t=" + System.currentTimeMillis();
                apkConn = openTrustedHttpsConnection(apkDownloadUrl, 15_000, 30_000, true);

                int apkHttpCode = apkConn.getResponseCode();
                if (apkHttpCode != HttpURLConnection.HTTP_OK) {
                    throw new Exception("APK indirme hatası: HTTP " + apkHttpCode);
                }

                long totalBytes = apkConn.getContentLengthLong();
                if (totalBytes <= 0 && expectedSize > 0) {
                    totalBytes = expectedSize;
                }

                MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                long downloaded = 0L;
                int lastReportedPct = -1;
                long lastReportTime = 0L;

                try (InputStream in = apkConn.getInputStream();
                     FileOutputStream out = new FileOutputStream(partFile)) {
                    byte[] buffer = new byte[32 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        sha256.update(buffer, 0, read);
                        downloaded += read;

                        if (totalBytes > 0) {
                            int pct = (int) Math.min(99L, (downloaded * 100L) / totalBytes);
                            long now = SystemClock.elapsedRealtime();
                            if (pct >= lastReportedPct + 2 || (now - lastReportTime) > 300L) {
                                lastReportedPct = pct;
                                lastReportTime = now;
                                emitStatus("downloading", targetLabel, pct, "TV güncellemesi indiriliyor (%" + pct + ")...", silent);
                            }
                        }
                    }
                    out.getFD().sync();
                }

                if (downloaded < 500_000L || (expectedSize > 0 && downloaded != expectedSize)) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new Exception("İndirilen APK boyutu eksik veya bozuk (" + downloaded + " bayt).");
                }

                String actualSha256 = bytesToHex(sha256.digest());
                if (!expectedSha256.equalsIgnoreCase(actualSha256)) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new Exception("APK bütünlük doğrulaması (SHA-256) başarısız oldu.");
                }

                PackageInfo archiveInfo = getArchivePackageInfo(partFile);
                if (archiveInfo == null || !activity.getPackageName().equals(archiveInfo.packageName)) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new Exception("İndirilen paket geçerli bir Kurmatik TV APK dosyası değil.");
                }
                int archiveCode = getPackageVersionCode(archiveInfo);
                if (archiveCode < localCode) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                    throw new Exception("İndirilen APK sürüm kodu mevcut sürümden eski (" + archiveCode + " < " + localCode + ").");
                }

                synchronized (cacheLock) {
                    if (finalFile.exists() && !finalFile.delete()) {
                        Log.w(TAG, "Eski önbellek APK silinemedi, üzerine yazılıyor.");
                    }
                    if (!partFile.renameTo(finalFile)) {
                        throw new Exception("İndirilen APK hazırlanamadı.");
                    }
                    writeSha256SidecarQuietly(shaSidecarFile, actualSha256);
                    readyApkFile = finalFile;
                    readyVersionName = targetLabel;
                    readyVersionCode = archiveCode > 0 ? archiveCode : remoteCode;
                    readyApkSha256 = actualSha256;
                }
                Log.i(TAG, "Yeni TV APK indirildi ve doğrulandı: v" + readyVersionName + " (code=" + readyVersionCode + ")");
                emitStatus("downloaded", readyVersionName, 100, "Yeni TV sürümü (v" + readyVersionName + ") indirildi ve kuruluma hazır.", silent);
            } catch (Exception e) {
                Log.w(TAG, "TV güncelleme denetimi hatası: " + e.getMessage());
                // Ağ geçici kesikse ama önbellekte doğrulanmış yeni sürüm hazır duruyorsa onu koru
                File fallbackApk = getVerifiedCachedUpdateApk();
                if (fallbackApk != null && fallbackApk.exists() && readyVersionCode > getLocalVersionCode()) {
                    emitStatus("downloaded", readyVersionName, 100, "Yeni TV sürümü (v" + readyVersionName + ") kuruluma hazır.", silent);
                } else {
                    emitStatus("error", getLocalVersionName(), 0, "Güncelleme denetlenemedi: " + e.getMessage(), silent);
                }
            } finally {
                if (manifestConn != null) {
                    try { manifestConn.disconnect(); } catch (Exception ignored) {}
                }
                if (apkConn != null) {
                    try { apkConn.disconnect(); } catch (Exception ignored) {}
                }
                checkInProgress.set(false);
            }
        });
    }

    @JavascriptInterface
    public boolean installDownloadedUpdate() {
        if (!isTrustedLocalWebViewOrigin()) {
            Log.w(TAG, "Yetkisiz WebView kaynagindan installDownloadedUpdate cagri denemesi engellendi.");
            return false;
        }
        final File apk = getVerifiedCachedUpdateApk();
        if (apk == null || !apk.exists()) {
            emitStatus("error", getLocalVersionName(), 0, "Kurulacak hazır APK bulunamadı, lütfen tekrar denetleyin.", false);
            return false;
        }
        launchPackageInstallerOnMain(apk);
        return true;
    }

    private void launchPackageInstallerOnMain(final File apkFile) {
        mainHandler.post(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;

            if (!canInstallPackages()) {
                waitingForInstallPermission = true;
                emitStatus(
                        "permission_required",
                        readyVersionName,
                        100,
                        "Android TV güvenlik ekranından 'Kurmatik Exchange' için yükleme iznini açıp kumandadan GERİ tuşuna basın; kurulum otomatik başlayacaktır.",
                        false
                );
                openUnknownSourcesSettings();
                return;
            }

            try {
                waitingForInstallPermission = false;
                Uri apkUri = FileProvider.getUriForFile(
                        activity,
                        activity.getPackageName() + ".fileprovider",
                        apkFile
                );

                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                                | Intent.FLAG_ACTIVITY_NEW_TASK
                                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                );
                installIntent.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true);
                installIntent.putExtra(Intent.EXTRA_INSTALLER_PACKAGE_NAME, activity.getPackageName());

                emitStatus("installing", readyVersionName, 100, "Android TV kurulum ekranı açılıyor...", false);
                activity.startActivity(installIntent);
            } catch (Exception e) {
                Log.e(TAG, "APK kurulum ekranı açılamadı: " + e.getMessage());
                emitStatus("error", readyVersionName, 0, "Kurulum başlatılamadı: " + e.getMessage(), false);
            }
        });
    }

    private void openUnknownSourcesSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(intent);
                return;
            } catch (Exception e) {
                Log.w(TAG, "Paket bazlı bilinmeyen kaynaklar ekranı bulunamadı, genel güvenlik ayarları deneniyor.");
            }
        }
        try {
            Intent secIntent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
            secIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(secIntent);
        } catch (Exception e) {
            try {
                Intent settingsIntent = new Intent(Settings.ACTION_SETTINGS);
                settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(settingsIntent);
            } catch (Exception ignored) {
            }
        }
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                return activity.getPackageManager().canRequestPackageInstalls();
            } catch (Exception e) {
                return true;
            }
        }
        return true;
    }

    private void resetReadyStateLocked() {
        readyApkFile = null;
        readyVersionName = "";
        readyVersionCode = 0;
        readyApkSha256 = "";
    }

    private void clearCachedUpdateArtifacts(File apkFile, File shaSidecarFile) {
        synchronized (cacheLock) {
            clearCachedUpdateArtifactsLocked(apkFile, shaSidecarFile);
        }
    }

    private void clearCachedUpdateArtifactsLocked(File apkFile, File shaSidecarFile) {
        resetReadyStateLocked();
        if (apkFile != null && apkFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            apkFile.delete();
        }
        if (shaSidecarFile != null && shaSidecarFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            shaSidecarFile.delete();
        }
    }

    static void writeSha256SidecarQuietly(File sidecarFile, String sha256) {
        if (sidecarFile == null || !isValidSha256Hex(sha256)) return;
        try (FileOutputStream out = new FileOutputStream(sidecarFile, false)) {
            out.write(sha256.toLowerCase(Locale.US).getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (Exception ignored) {
        }
    }

    static String readSha256SidecarQuietly(File sidecarFile) {
        if (sidecarFile == null || !sidecarFile.isFile() || sidecarFile.length() > 256L) {
            return "";
        }
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(new FileInputStream(sidecarFile), StandardCharsets.UTF_8))) {
            String line = reader.readLine();
            if (line == null) return "";
            String trimmed = line.trim();
            return isValidSha256Hex(trimmed) ? trimmed : "";
        } catch (Exception e) {
            return "";
        }
    }

    static boolean isValidSha256Hex(String sha256) {
        if (sha256 == null || sha256.length() != 64) return false;
        for (int i = 0; i < 64; i++) {
            char c = sha256.charAt(i);
            boolean hex = (c >= '0' && c <= '9')
                    || (c >= 'a' && c <= 'f')
                    || (c >= 'A' && c <= 'F');
            if (!hex) return false;
        }
        return true;
    }

    static String computeFileSha256(File file) {
        if (file == null || !file.isFile() || file.length() <= 0L) {
            return "";
        }
        try (InputStream in = new FileInputStream(file)) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[32 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                digest.update(buffer, 0, read);
            }
            return bytesToHex(digest.digest());
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Önbellekteki APK'nın uzak manifest ile kriptografik (SHA-256), boyut ve sürüm olarak
     * birebir eşleşip eşleşmediğini doğrular.
     * Eşit versionCode / versionName altında farklı SHA-256 yayınlandığında veya önbellek
     * dosyası değiştiğinde false dönerek yeniden indirmeyi zorlar.
     */
    static boolean shouldReuseCachedUpdateApk(
            int cachedVersionCode,
            String cachedVersionName,
            long cachedFileSize,
            String cachedSha256,
            int remoteVersionCode,
            String remoteVersionName,
            long expectedRemoteSize,
            String expectedRemoteSha256
    ) {
        if (cachedVersionCode <= 0 || remoteVersionCode <= 0) {
            return false;
        }
        if (cachedFileSize < 500_000L) {
            return false;
        }
        if (expectedRemoteSize > 0L && cachedFileSize != expectedRemoteSize) {
            return false;
        }
        if (!isValidSha256Hex(cachedSha256) || !isValidSha256Hex(expectedRemoteSha256)) {
            return false;
        }
        if (!cachedSha256.equalsIgnoreCase(expectedRemoteSha256)) {
            return false;
        }
        if (cachedVersionCode != remoteVersionCode) {
            return false;
        }
        if (remoteVersionName != null && !remoteVersionName.trim().isEmpty()) {
            if (cachedVersionName == null || cachedVersionName.trim().isEmpty()) {
                return false;
            }
            if (compareSemver(cachedVersionName.trim(), remoteVersionName.trim()) != 0) {
                return false;
            }
        }
        return true;
    }

    private File getVerifiedCachedUpdateApk() {
        synchronized (cacheLock) {
            File updatesDir = new File(activity.getCacheDir(), "updates");
            File file = readyApkFile != null ? readyApkFile : new File(updatesDir, "Kurmatik-Exchange-TV.apk");
            File shaSidecarFile = new File(updatesDir, "Kurmatik-Exchange-TV.apk.sha256");
            if (!file.exists() || file.length() < 500_000L) {
                resetReadyStateLocked();
                return null;
            }

            String actualDiskSha = computeFileSha256(file);
            if (!isValidSha256Hex(actualDiskSha)) {
                resetReadyStateLocked();
                return null;
            }

            String expectedSidecarSha = readSha256SidecarQuietly(shaSidecarFile);
            if (!expectedSidecarSha.isEmpty() && !expectedSidecarSha.equalsIgnoreCase(actualDiskSha)) {
                Log.w(TAG, "Önbellek APK bütünlük özeti (.sha256) bozulmuş; geçersiz dosya temizleniyor.");
                clearCachedUpdateArtifactsLocked(file, shaSidecarFile);
                return null;
            }

            PackageInfo info = getArchivePackageInfo(file);
            if (info == null || !activity.getPackageName().equals(info.packageName)) {
                resetReadyStateLocked();
                return null;
            }
            int archiveCode = getPackageVersionCode(info);
            if (archiveCode <= getLocalVersionCode() && compareSemver(info.versionName, getLocalVersionName()) <= 0) {
                resetReadyStateLocked();
                return null;
            }
            readyApkFile = file;
            readyVersionName = (info.versionName != null && !info.versionName.isEmpty())
                    ? info.versionName
                    : String.valueOf(archiveCode);
            readyVersionCode = archiveCode;
            readyApkSha256 = actualDiskSha;
            return file;
        }
    }

    @SuppressWarnings("deprecation")
    private PackageInfo getArchivePackageInfo(File apkFile) {
        try {
            PackageManager pm = activity.getPackageManager();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), PackageManager.PackageInfoFlags.of(0));
            }
            return pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), 0);
        } catch (Exception e) {
            return null;
        }
    }

    @SuppressWarnings("deprecation")
    private PackageInfo getSelfPackageInfo() {
        try {
            PackageManager pm = activity.getPackageManager();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return pm.getPackageInfo(activity.getPackageName(), PackageManager.PackageInfoFlags.of(0));
            }
            return pm.getPackageInfo(activity.getPackageName(), 0);
        } catch (Exception e) {
            return null;
        }
    }

    @SuppressWarnings("deprecation")
    private int getPackageVersionCode(PackageInfo info) {
        if (info == null) return 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return (int) info.getLongVersionCode();
        }
        return info.versionCode;
    }

    private int getLocalVersionCode() {
        return getPackageVersionCode(getSelfPackageInfo());
    }

    private String getLocalVersionName() {
        PackageInfo info = getSelfPackageInfo();
        return (info != null && info.versionName != null) ? info.versionName : "1.0.0";
    }

    private JSONObject buildStatusJson(String state, String version, int percent, String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("state", state != null ? state : "idle");
            obj.put("version", version != null ? version : "");
            obj.put("currentVersion", getLocalVersionName());
            obj.put("percent", Math.max(0, Math.min(100, percent)));
            obj.put("message", message != null ? message : "");
        } catch (Exception ignored) {
        }
        return obj;
    }

    private void emitStatus(String state, String version, int percent, String message, boolean silent) {
        this.currentState = state;
        this.statusVersion = version;
        this.statusPercent = percent;
        this.statusMessage = message;

        if (silent && !"downloaded".equals(state)) {
            return;
        }

        final String payloadJson = buildStatusJson(state, version, percent, message).toString();
        mainHandler.post(() -> {
            WebView wv = attachedWebView;
            if (wv == null || activity.isFinishing() || activity.isDestroyed()) return;
            String js = "window.dispatchEvent(new CustomEvent('kurmatik-apk-updater',{detail:" + payloadJson + "}));";
            try {
                wv.evaluateJavascript(js, null);
            } catch (Throwable ignored) {
            }
        });
    }

    /**
     * Ana iş parçacığını CountDownLatch ile bloklamadan (ANR/kilitlenme sıfır) son doğrulanmış
     * ana çerçeve adresinin kesinlikle yerel vitrin (localhost) olduğunu doğrular.
     */
    private boolean isTrustedLocalWebViewOrigin() {
        if (attachedWebView == null) return false;
        return MainActivity.isTrustedShowcaseUrl(lastMainFrameUrl);
    }

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static int compareSemver(String a, String b) {
        if (a == null || b == null || a.isEmpty() || b.isEmpty()) return 0;
        String[] pa = a.replaceAll("^[^0-9]+", "").split("\\.");
        String[] pb = b.replaceAll("^[^0-9]+", "").split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int na = 0;
            int nb = 0;
            try {
                if (i < pa.length) na = Integer.parseInt(pa[i].replaceAll("[^0-9].*$", ""));
            } catch (Exception ignored) {}
            try {
                if (i < pb.length) nb = Integer.parseInt(pb[i].replaceAll("[^0-9].*$", ""));
            } catch (Exception ignored) {}
            if (na != nb) return Integer.compare(na, nb);
        }
        return 0;
    }
}
