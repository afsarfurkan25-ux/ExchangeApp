package com.kurmatik.exchangeapp;

import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.plugin.WebView;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Kurmatik Exchange — TV İçi Blue-Green Hibrit Web OTA Motoru
 *
 * - Android izni (REQUEST_INSTALL_PACKAGES vb.) GEREKTİRMEZ.
 * - filesDir/web-ota/{blue,green} şeklinde 2 oda (~2 MB) yönetir.
 * - Yeni sürüm arka planda PASİF odaya indirilir, SHA-256 + ZIP slip/bomb
 *   doğrulamasından geçer ve yayın ortasında ekranı ASLA yenilemez.
 * - Yeni oda bir sonraki açılışta (CapWebViewSettings.serverBasePath) devreye girer.
 * - Yangın kalkanı: Henüz doğrulanmamış (confirmed=false) yeni oda 22 sn içinde
 *   boyanamazsa, çökerse veya 2 ardışık açılışta doğrulama alamazsa anında önceki
 *   sağlam odaya (veya APK içi assets/public) geri döner ve bozuk SHA-256'yı reddeder.
 */
public class TvWebBundleUpdater {
    private static final String TAG = "KurmatikWebOTA";
    static final String PREFS_NAME = "KurmatikWebOtaState";
    static final String KEY_ACTIVE_SLOT = "active_slot";
    static final String KEY_ACTIVE_VERSION = "active_version";
    static final String KEY_ACTIVE_SHA = "active_sha256";
    static final String KEY_ACTIVE_CONFIRMED = "active_confirmed";
    static final String KEY_ACTIVE_BOOT_ATTEMPTS = "active_boot_attempts";
    static final String KEY_PREV_SLOT = "prev_slot";
    static final String KEY_PREV_VERSION = "prev_version";
    static final String KEY_PREV_SHA = "prev_sha256";
    static final String KEY_PENDING_SLOT = "pending_slot";
    static final String KEY_PENDING_VERSION = "pending_version";
    static final String KEY_PENDING_SHA = "pending_sha256";
    static final String KEY_REJECTED_SHA = "rejected_sha256";
    static final String KEY_LAST_APK_CODE = "last_apk_version_code";

    static final String SLOT_BLUE = "blue";
    static final String SLOT_GREEN = "green";
    static final String SLOT_BUNDLED = "bundled";

    private static final String SUPABASE_RELEASES_URL =
            "https://sptmzqontngwkdqyhvdg.supabase.co/rest/v1/app_releases"
                    + "?channel=eq.public&select=version_name,version_code,min_native_version_code,bundle_url,sha256,size_bytes,slot&limit=1";
    private static final String SUPABASE_HOST = "sptmzqontngwkdqyhvdg.supabase.co";
    private static final String SUPABASE_ANON_KEY = "sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl";
    private static final String MANIFEST_URL = "https://kurmatik.net/indir/web-latest.json";
    private static final String TRUSTED_HOST = "kurmatik.net";
    private static final String TRUSTED_WWW_HOST = "www.kurmatik.net";
    private static final String TRUSTED_BUNDLE_PREFIX = "/indir/web-releases/";
    static final long MAX_BUNDLE_BYTES = 20L * 1024L * 1024L;
    static final long MAX_EXTRACTED_BYTES = 40L * 1024L * 1024L;
    static final int MAX_ZIP_ENTRIES = 500;
    static final int MAX_UNCONFIRMED_BOOTS = 2;
    private static final int MAX_REDIRECTS = 3;
    private static final long INITIAL_CHECK_DELAY_MS = 20_000L;
    private static final long PERIODIC_CHECK_INTERVAL_MS = 15L * 60L * 1000L;

    enum RemoteAction {
        NONE,
        ACTIVATE_CACHED_INACTIVE,
        DOWNLOAD_TO_INACTIVE,
        BLOCKED_INCOMPATIBLE_NATIVE,
        SKIP_REJECTED
    }

    static final class SlotState {
        String activeSlot = SLOT_BUNDLED;
        String activeVersion = "";
        String activeSha256 = "";
        boolean activeConfirmed = true;
        int activeBootAttempts = 0;

        String prevSlot = SLOT_BUNDLED;
        String prevVersion = "";
        String prevSha256 = "";

        String pendingSlot = "";
        String pendingVersion = "";
        String pendingSha256 = "";

        String rejectedSha256 = "";
        int lastApkVersionCode = 0;

        boolean isUsingOtaSlot() {
            return SLOT_BLUE.equals(activeSlot) || SLOT_GREEN.equals(activeSlot);
        }

        boolean applyNewBinaryReset(int currentApkCode) {
            if (currentApkCode <= 0) return false;
            if (lastApkVersionCode == currentApkCode) return false;
            lastApkVersionCode = currentApkCode;
            activeSlot = SLOT_BUNDLED;
            activeVersion = "";
            activeSha256 = "";
            activeConfirmed = true;
            activeBootAttempts = 0;
            prevSlot = SLOT_BUNDLED;
            prevVersion = "";
            prevSha256 = "";
            pendingSlot = "";
            pendingVersion = "";
            pendingSha256 = "";
            rejectedSha256 = "";
            return true;
        }

        /**
         * Açılışta çağrılır:
         * 1) Bekleyen (pending) doğrulanmış oda varsa aktif odaya geçirir (confirmed=false).
         * 2) Aktif oda doğrulanmamış ve 2 ardışık açılışı doldurduysa eski odaya geri döner.
         */
        String resolveOnBoot(boolean hasPendingDir, boolean hasActiveDir, boolean hasPrevDir) {
            if (!pendingSlot.isEmpty() && (SLOT_BLUE.equals(pendingSlot) || SLOT_GREEN.equals(pendingSlot))) {
                if (hasPendingDir && !pendingSha256.isEmpty()) {
                    if (isUsingOtaSlot() && activeConfirmed && hasActiveDir) {
                        prevSlot = activeSlot;
                        prevVersion = activeVersion;
                        prevSha256 = activeSha256;
                    } else if (SLOT_BUNDLED.equals(activeSlot)) {
                        prevSlot = SLOT_BUNDLED;
                        prevVersion = "";
                        prevSha256 = "";
                    }
                    activeSlot = pendingSlot;
                    activeVersion = pendingVersion;
                    activeSha256 = pendingSha256;
                    activeConfirmed = false;
                    activeBootAttempts = 1;
                    pendingSlot = "";
                    pendingVersion = "";
                    pendingSha256 = "";
                    return "PROMOTED_PENDING:" + activeSlot + ":" + activeVersion;
                } else {
                    pendingSlot = "";
                    pendingVersion = "";
                    pendingSha256 = "";
                }
            }

            if (isUsingOtaSlot()) {
                if (!hasActiveDir) {
                    return rollbackOnFailure("MISSING_ACTIVE_DIR", hasPrevDir);
                }
                if (!activeConfirmed) {
                    if (activeBootAttempts >= MAX_UNCONFIRMED_BOOTS) {
                        return rollbackOnFailure("UNCONFIRMED_BOOT_LIMIT", hasPrevDir);
                    }
                    activeBootAttempts++;
                    return "RETRY_UNCONFIRMED:" + activeSlot + ":" + activeBootAttempts;
                }
            }
            return "KEEP:" + activeSlot;
        }

        boolean markConfirmed() {
            if (!isUsingOtaSlot() || activeConfirmed) return false;
            activeConfirmed = true;
            activeBootAttempts = 0;
            return true;
        }

        String rollbackOnFailure(String reason, boolean hasPrevDir) {
            if (!isUsingOtaSlot() || activeConfirmed) {
                return "NO_ROLLBACK";
            }
            String badSlot = activeSlot;
            String badSha = activeSha256;
            if (!badSha.isEmpty()) {
                rejectedSha256 = badSha;
            }
            if ((SLOT_BLUE.equals(prevSlot) || SLOT_GREEN.equals(prevSlot))
                    && !prevSlot.equals(badSlot)
                    && hasPrevDir
                    && !prevSha256.isEmpty()) {
                activeSlot = prevSlot;
                activeVersion = prevVersion;
                activeSha256 = prevSha256;
                activeConfirmed = true;
                activeBootAttempts = 0;
            } else {
                activeSlot = SLOT_BUNDLED;
                activeVersion = "";
                activeSha256 = "";
                activeConfirmed = true;
                activeBootAttempts = 0;
            }
            prevSlot = SLOT_BUNDLED;
            prevVersion = "";
            prevSha256 = "";
            pendingSlot = "";
            pendingVersion = "";
            pendingSha256 = "";
            return "ROLLED_BACK:" + badSlot + "->" + activeSlot + "(" + reason + ")";
        }
    }

    private final MainActivity activity;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean checkRunning = new AtomicBoolean(false);
    private final Object stateLock = new Object();
    private volatile boolean initialCheckScheduled = false;
    private volatile boolean initialCheckTriggered = false;

    private final Runnable periodicCheckRunnable = new Runnable() {
        @Override
        public void run() {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            initialCheckTriggered = true;
            checkRemoteManifestAsync();
            mainHandler.postDelayed(this, PERIODIC_CHECK_INTERVAL_MS);
        }
    };

    public TvWebBundleUpdater(MainActivity activity) {
        this.activity = activity;
    }

    private File getOtaRootDir() {
        return new File(activity.getFilesDir(), "web-ota");
    }

    private File getSlotDir(String slot) {
        return new File(getOtaRootDir(), slot);
    }

    private SharedPreferences getStatePrefs() {
        return activity.getSharedPreferences(PREFS_NAME, Activity.MODE_PRIVATE);
    }

    private SharedPreferences getCapWebViewPrefs() {
        return activity.getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, Activity.MODE_PRIVATE);
    }

    private int getLocalApkVersionCode() {
        try {
            PackageManager pm = activity.getPackageManager();
            PackageInfo info = pm.getPackageInfo(activity.getPackageName(), 0);
            return (int) PackageInfoCompat.getLongVersionCode(info);
        } catch (Exception e) {
            return 0;
        }
    }

    private SlotState loadStateLocked() {
        SharedPreferences p = getStatePrefs();
        SlotState s = new SlotState();
        s.activeSlot = p.getString(KEY_ACTIVE_SLOT, SLOT_BUNDLED);
        s.activeVersion = p.getString(KEY_ACTIVE_VERSION, "");
        s.activeSha256 = p.getString(KEY_ACTIVE_SHA, "");
        s.activeConfirmed = p.getBoolean(KEY_ACTIVE_CONFIRMED, true);
        s.activeBootAttempts = p.getInt(KEY_ACTIVE_BOOT_ATTEMPTS, 0);
        s.prevSlot = p.getString(KEY_PREV_SLOT, SLOT_BUNDLED);
        s.prevVersion = p.getString(KEY_PREV_VERSION, "");
        s.prevSha256 = p.getString(KEY_PREV_SHA, "");
        s.pendingSlot = p.getString(KEY_PENDING_SLOT, "");
        s.pendingVersion = p.getString(KEY_PENDING_VERSION, "");
        s.pendingSha256 = p.getString(KEY_PENDING_SHA, "");
        s.rejectedSha256 = p.getString(KEY_REJECTED_SHA, "");
        s.lastApkVersionCode = p.getInt(KEY_LAST_APK_CODE, 0);
        return s;
    }

    private void saveStateLocked(SlotState s) {
        getStatePrefs().edit()
                .putString(KEY_ACTIVE_SLOT, s.activeSlot)
                .putString(KEY_ACTIVE_VERSION, s.activeVersion)
                .putString(KEY_ACTIVE_SHA, s.activeSha256)
                .putBoolean(KEY_ACTIVE_CONFIRMED, s.activeConfirmed)
                .putInt(KEY_ACTIVE_BOOT_ATTEMPTS, s.activeBootAttempts)
                .putString(KEY_PREV_SLOT, s.prevSlot)
                .putString(KEY_PREV_VERSION, s.prevVersion)
                .putString(KEY_PREV_SHA, s.prevSha256)
                .putString(KEY_PENDING_SLOT, s.pendingSlot)
                .putString(KEY_PENDING_VERSION, s.pendingVersion)
                .putString(KEY_PENDING_SHA, s.pendingSha256)
                .putString(KEY_REJECTED_SHA, s.rejectedSha256)
                .putInt(KEY_LAST_APK_CODE, s.lastApkVersionCode)
                .commit();
    }

    private void syncCapacitorServerBasePathLocked(SlotState s) {
        SharedPreferences.Editor ed = getCapWebViewPrefs().edit();
        if (s.isUsingOtaSlot() && isValidSlotDirectory(getSlotDir(s.activeSlot))) {
            ed.putString(WebView.CAP_SERVER_PATH, getSlotDir(s.activeSlot).getAbsolutePath());
        } else {
            ed.remove(WebView.CAP_SERVER_PATH);
        }
        ed.commit();
    }

    private boolean isValidSlotDirectory(File dir) {
        if (dir == null || !dir.isDirectory()) return false;
        File idx = new File(dir, "index.html");
        return idx.isFile() && idx.length() > 128L;
    }

    private String readSlotSidecarSha(File slotDir) {
        File sidecar = new File(slotDir, ".sha256");
        if (!sidecar.isFile() || sidecar.length() > 256L) return "";
        try (BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(sidecar), StandardCharsets.UTF_8))) {
            String line = br.readLine();
            String clean = line != null ? line.trim().toLowerCase(Locale.US) : "";
            return TvApkUpdater.isValidSha256Hex(clean) ? clean : "";
        } catch (IOException e) {
            return "";
        }
    }

    private void writeSlotSidecarSha(File slotDir, String sha256) throws IOException {
        File sidecar = new File(slotDir, ".sha256");
        try (FileOutputStream out = new FileOutputStream(sidecar, false)) {
            out.write((sha256.toLowerCase(Locale.US) + "\n").getBytes(StandardCharsets.UTF_8));
        }
    }

    /**
     * Bridge.loadWebView() çalışmadan HEMEN ÖNCE çağrılır; doğru Blue/Green odasını
     * veya yeni APK kurulduysa yerleşik assets/public klasörünü çerçeve-0'da bağlar.
     */
    public String applyBootSlotBeforeBridgeLoad() {
        synchronized (stateLock) {
            SlotState s = loadStateLocked();
            int localApkCode = getLocalApkVersionCode();
            boolean apkReset = s.applyNewBinaryReset(localApkCode);
            if (apkReset) {
                deleteRecursive(getOtaRootDir());
                saveStateLocked(s);
                syncCapacitorServerBasePathLocked(s);
                return "RESET_FOR_NEW_APK:" + localApkCode;
            }

            boolean hasPending = !s.pendingSlot.isEmpty() && isValidSlotDirectory(getSlotDir(s.pendingSlot));
            boolean hasActive = s.isUsingOtaSlot() && isValidSlotDirectory(getSlotDir(s.activeSlot));
            boolean hasPrev = (SLOT_BLUE.equals(s.prevSlot) || SLOT_GREEN.equals(s.prevSlot))
                    && isValidSlotDirectory(getSlotDir(s.prevSlot));

            String action = s.resolveOnBoot(hasPending, hasActive, hasPrev);
            saveStateLocked(s);
            syncCapacitorServerBasePathLocked(s);
            Log.i(TAG, "Açılış slot kararı: " + action);
            return action;
        }
    }

    /** İlk sağlıklı piksel doğrulaması tamamlanınca aktif odayı 'sağlam' olarak kilitler. */
    public void markCurrentSlotConfirmed() {
        synchronized (stateLock) {
            SlotState s = loadStateLocked();
            if (s.markConfirmed()) {
                saveStateLocked(s);
                Log.i(TAG, "Blue-Green oda onaylandı: " + s.activeSlot + " (v" + s.activeVersion + ")");
            }
        }
    }

    /**
     * Yangın kalkanı: Yeni açılan oda henüz onaylanmadıysa (confirmed=false) ve çökme /
     * 22 sn takılma yaşandıysa derhal önceki sağlam odaya veya APK içine geri döner.
     */
    public String rollbackIfUnconfirmed(String reason) {
        synchronized (stateLock) {
            SlotState s = loadStateLocked();
            boolean hasPrev = (SLOT_BLUE.equals(s.prevSlot) || SLOT_GREEN.equals(s.prevSlot))
                    && isValidSlotDirectory(getSlotDir(s.prevSlot));
            String result = s.rollbackOnFailure(reason, hasPrev);
            if (result.startsWith("ROLLED_BACK:")) {
                saveStateLocked(s);
                syncCapacitorServerBasePathLocked(s);
                Log.e(TAG, "WEB OTA YANGIN ROLLBACK -> " + result);
            }
            return result;
        }
    }

    public String getActiveSlotLabel() {
        synchronized (stateLock) {
            SlotState s = loadStateLocked();
            if (!s.isUsingOtaSlot()) return "bundled";
            return s.activeSlot + (s.activeVersion.isEmpty() ? "" : ":v" + s.activeVersion);
        }
    }

    public void scheduleBackgroundChecks() {
        initialCheckScheduled = true;
        initialCheckTriggered = false;
        mainHandler.removeCallbacks(periodicCheckRunnable);
        mainHandler.postDelayed(periodicCheckRunnable, INITIAL_CHECK_DELAY_MS);
    }

    public void pauseBackgroundChecks() {
        mainHandler.removeCallbacks(periodicCheckRunnable);
    }

    public void resumeBackgroundChecks() {
        mainHandler.removeCallbacks(periodicCheckRunnable);
        long delayMs = (initialCheckScheduled && !initialCheckTriggered)
                ? INITIAL_CHECK_DELAY_MS
                : PERIODIC_CHECK_INTERVAL_MS;
        mainHandler.postDelayed(periodicCheckRunnable, delayMs);
    }

    public void checkRemoteManifestAsync() {
        checkRemoteManifestAsync(false);
    }

    public void checkRemoteManifestAsync(boolean applyImmediately) {
        if (worker.isShutdown()) return;
        if (!checkRunning.compareAndSet(false, true)) return;
        try {
            worker.execute(() -> {
                try {
                    runManifestCheckAndStage(applyImmediately);
                } catch (Throwable t) {
                    Log.w(TAG, "Web OTA sessiz kontrol atlandı: " + t.getMessage());
                } finally {
                    checkRunning.set(false);
                }
            });
        } catch (Throwable t) {
            checkRunning.set(false);
        }
    }

    static final class ManifestRecord {
        final String versionName;
        final int versionCode;
        final int minNativeVersionCode;
        final String bundleUrl;
        final String sha256;
        final long sizeBytes;

        ManifestRecord(String versionName, int versionCode, int minNativeVersionCode, String bundleUrl, String sha256, long sizeBytes) {
            this.versionName = versionName;
            this.versionCode = versionCode;
            this.minNativeVersionCode = minNativeVersionCode;
            this.bundleUrl = bundleUrl;
            this.sha256 = sha256;
            this.sizeBytes = sizeBytes;
        }
    }

    static ManifestRecord parseManifestJson(String rawJson) {
        if (rawJson == null || rawJson.trim().isEmpty()) return null;
        try {
            String trimmed = rawJson.trim();
            JSONObject obj;
            if (trimmed.startsWith("[")) {
                JSONArray arr = new JSONArray(trimmed);
                if (arr.length() == 0) return null;
                obj = arr.getJSONObject(0);
            } else {
                obj = new JSONObject(trimmed);
            }
            String versionName = obj.has("version_name")
                    ? obj.optString("version_name", "").trim()
                    : obj.optString("versionName", "").trim();
            int versionCode = obj.has("version_code")
                    ? obj.optInt("version_code", 0)
                    : obj.optInt("versionCode", 0);
            int minNative = obj.has("min_native_version_code")
                    ? obj.optInt("min_native_version_code", 0)
                    : obj.optInt("minNativeVersionCode", 0);
            String bundleUrl = obj.has("bundle_url")
                    ? obj.optString("bundle_url", "").trim()
                    : obj.optString("bundleUrl", "").trim();
            String sha = obj.optString("sha256", "").trim().toLowerCase(Locale.US);
            long size = obj.has("size_bytes")
                    ? obj.optLong("size_bytes", 0L)
                    : obj.optLong("size", 0L);
            if (versionName.isEmpty() || versionCode <= 0 || !TvApkUpdater.isValidSha256Hex(sha)) {
                return null;
            }
            return new ManifestRecord(versionName, versionCode, minNative, bundleUrl, sha, size);
        } catch (Exception e) {
            return null;
        }
    }

    private void runManifestCheckAndStage(boolean applyImmediately) throws Exception {
        // 1) Birincil: Supabase app_releases (channel=public) — Admin "Kullanıcılara Gönder" bastığı an aktif olur!
        ManifestRecord manifest = null;
        try {
            String supaJson = fetchTextTrusted(SUPABASE_RELEASES_URL, true);
            manifest = parseManifestJson(supaJson);
        } catch (Throwable supaErr) {
            Log.w(TAG, "Supabase app_releases erişilemedi, statik yedeğe düşülüyor: " + supaErr.getMessage());
        }
        // 2) Yedek: https://kurmatik.net/indir/web-latest.json
        if (manifest == null) {
            String fallbackJson = fetchTextTrusted(MANIFEST_URL, false);
            manifest = parseManifestJson(fallbackJson);
        }
        if (manifest == null) {
            Log.w(TAG, "Geçerli Web OTA manifesti bulunamadı.");
            return;
        }

        String remoteVersion = manifest.versionName;
        int remoteVersionCode = manifest.versionCode;
        int minNativeCode = manifest.minNativeVersionCode;
        String bundleUrl = manifest.bundleUrl;
        String remoteSha = manifest.sha256;
        long remoteSize = manifest.sizeBytes;

        if (remoteVersion.isEmpty() || remoteVersionCode <= 0 || !TvApkUpdater.isValidSha256Hex(remoteSha)) {
            Log.w(TAG, "Geçersiz web-latest.json manifesti yoksayıldı.");
            return;
        }
        if (!isTrustedWebBundleUrl(bundleUrl)) {
            Log.w(TAG, "Güvenilmeyen bundleUrl engellendi: " + bundleUrl);
            return;
        }
        if (remoteSize <= 0L || remoteSize > MAX_BUNDLE_BYTES) {
            Log.w(TAG, "Geçersiz bundle boyutu engellendi: " + remoteSize);
            return;
        }

        int localApkCode = getLocalApkVersionCode();
        String targetSlot;
        RemoteAction action;
        synchronized (stateLock) {
            SlotState s = loadStateLocked();
            if (s.isUsingOtaSlot() && !s.activeConfirmed) {
                Log.i(TAG, "Aktif OTA odası (" + s.activeSlot + ") henüz onaylanmadığı için yeni Web OTA kontrolü ertelendi.");
                return;
            }
            if (SLOT_BUNDLED.equals(s.activeSlot)) {
                String localApkVersion = getLocalApkVersionName();
                if (!localApkVersion.isEmpty() && compareSemver(remoteVersion, localApkVersion) <= 0) {
                    Log.i(TAG, "Yerleşik APK sürümü (v" + localApkVersion + ") uzak pakete eşit veya daha yeni (v" + remoteVersion + "); Web OTA indirimi atlandı.");
                    return;
                }
            }
            targetSlot = chooseInactiveSlot(s.activeSlot);
            String inactiveSha = isValidSlotDirectory(getSlotDir(targetSlot))
                    ? readSlotSidecarSha(getSlotDir(targetSlot))
                    : "";
            action = decideRemoteAction(
                    minNativeCode,
                    remoteSha,
                    s.activeSha256,
                    s.pendingSha256,
                    inactiveSha,
                    s.rejectedSha256,
                    localApkCode
            );
            if (action == RemoteAction.ACTIVATE_CACHED_INACTIVE) {
                s.pendingSlot = targetSlot;
                s.pendingVersion = remoteVersion;
                s.pendingSha256 = remoteSha;
                saveStateLocked(s);
                if (applyImmediately) {
                    Log.i(TAG, "Yedek oda (" + targetSlot + ") zaten güncel v" + remoteVersion + " içeriyor; kullanıcı isteğiyle devreye alınıyor.");
                    notifyApplyPendingInPlace();
                } else {
                    Log.i(TAG, "Yedek oda (" + targetSlot + ") güncel v" + remoteVersion + " ile hazır; bir sonraki açılışta devreye girecek.");
                }
                return;
            }
        }

        if (action == RemoteAction.BLOCKED_INCOMPATIBLE_NATIVE) {
            Log.i(TAG, "Web paketi v" + remoteVersion + " daha yeni APK gerektiriyor (minNative=" + minNativeCode + " > " + localApkCode + ").");
            return;
        }
        if (action == RemoteAction.SKIP_REJECTED || action == RemoteAction.NONE) {
            return;
        }

        File otaRoot = getOtaRootDir();
        if (!otaRoot.exists() && !otaRoot.mkdirs()) {
            throw new IOException("web-ota klasörü oluşturulamadı");
        }
        File partZip = new File(otaRoot, targetSlot + ".zip.part");
        File stageDir = new File(otaRoot, targetSlot + ".tmp");
        File finalSlotDir = getSlotDir(targetSlot);
        File backupDir = new File(otaRoot, targetSlot + ".old");

        try {
            downloadFileTrusted(bundleUrl, partZip, remoteSize);
            String actualSha = TvApkUpdater.computeFileSha256(partZip);
            if (!remoteSha.equalsIgnoreCase(actualSha)) {
                throw new SecurityException("SHA-256 doğrulama hatası: beklenen=" + remoteSha + ", gerçek=" + actualSha);
            }

            deleteRecursive(stageDir);
            if (!stageDir.mkdirs()) {
                throw new IOException("Geçici extract klasörü oluşturulamadı");
            }
            extractVerifiedZip(partZip, stageDir);
            writeSlotSidecarSha(stageDir, remoteSha);

            deleteRecursive(backupDir);
            if (finalSlotDir.exists() && !finalSlotDir.renameTo(backupDir)) {
                deleteRecursive(finalSlotDir);
            }
            if (!stageDir.renameTo(finalSlotDir)) {
                if (backupDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    backupDir.renameTo(finalSlotDir);
                }
                throw new IOException("Oda atomik geçişi başarısız oldu: " + targetSlot);
            }
            deleteRecursive(backupDir);

            synchronized (stateLock) {
                SlotState s = loadStateLocked();
                if (!targetSlot.equals(s.activeSlot)) {
                    s.pendingSlot = targetSlot;
                    s.pendingVersion = remoteVersion;
                    s.pendingSha256 = remoteSha;
                    saveStateLocked(s);
                    if (applyImmediately) {
                        Log.i(TAG, "Web OTA v" + remoteVersion + " pasif '" + targetSlot + "' odasına indirildi ve doğrulandı; kullanıcı isteğiyle devreye alınıyor.");
                    } else {
                        Log.i(TAG, "Web OTA v" + remoteVersion + " pasif '" + targetSlot + "' odasına indirildi ve doğrulandı; bir sonraki açılışta devreye girecek.");
                    }
                }
            }
            if (applyImmediately) {
                notifyApplyPendingInPlace();
            }
        } finally {
            //noinspection ResultOfMethodCallIgnored
            partZip.delete();
            deleteRecursive(stageDir);
        }
    }

    private String getLocalApkVersionName() {
        try {
            PackageManager pm = activity.getPackageManager();
            PackageInfo info = pm.getPackageInfo(activity.getPackageName(), 0);
            return info.versionName != null ? info.versionName.trim() : "";
        } catch (Exception e) {
            return "";
        }
    }

    private void notifyApplyPendingInPlace() {
        mainHandler.post(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                activity.applyPendingWebBundleInPlace();
            }
        });
    }

    public void shutdown() {
        mainHandler.removeCallbacks(periodicCheckRunnable);
        worker.shutdownNow();
    }

    // ─── Saf JVM Birim Testi Yardımcıları ───────────────────────────────────

    static int compareSemver(String a, String b) {
        String ca = normalizeSemverCore(a);
        String cb = normalizeSemverCore(b);
        if (ca.isEmpty() || cb.isEmpty()) return 1;
        if (ca.equalsIgnoreCase(cb)) return 0;
        if (!ca.matches("^\\d+(\\.\\d+)*$") || !cb.matches("^\\d+(\\.\\d+)*$")) {
            return 1;
        }
        String[] pa = ca.split("\\.");
        String[] pb = cb.split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int va = i < pa.length ? Integer.parseInt(pa[i]) : 0;
            int vb = i < pb.length ? Integer.parseInt(pb[i]) : 0;
            if (va != vb) return Integer.compare(va, vb);
        }
        return 0;
    }

    private static String normalizeSemverCore(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.startsWith("v") || s.startsWith("V")) {
            s = s.substring(1).trim();
        }
        int dash = s.indexOf('-');
        if (dash >= 0) s = s.substring(0, dash);
        int plus = s.indexOf('+');
        if (plus >= 0) s = s.substring(0, plus);
        return s.trim();
    }

    static String chooseInactiveSlot(String activeSlot) {
        return SLOT_GREEN.equals(activeSlot) ? SLOT_BLUE : SLOT_GREEN;
    }

    static boolean isCompatibleNativeVersion(int minNativeVersionCode, int localVersionCode) {
        if (minNativeVersionCode <= 0 || localVersionCode <= 0) return false;
        return localVersionCode >= minNativeVersionCode;
    }

    static boolean isTrustedWebBundleUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL parsed = new URL(rawUrl.trim());
            if (!"https".equalsIgnoreCase(parsed.getProtocol())) return false;
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.US) : "";
            if (!TRUSTED_HOST.equals(host) && !TRUSTED_WWW_HOST.equals(host)) return false;
            int port = parsed.getPort();
            if (port != -1 && port != 443) return false;
            String path = parsed.getPath() != null ? parsed.getPath() : "";
            String lowerPath = path.toLowerCase(Locale.US);
            return path.startsWith(TRUSTED_BUNDLE_PREFIX)
                    && lowerPath.endsWith(".zip")
                    && !path.contains("..")
                    && !lowerPath.contains("%2e%2e")
                    && !path.contains("\\");
        } catch (Exception e) {
            return false;
        }
    }

    static RemoteAction decideRemoteAction(
            int minNativeVersionCode,
            String remoteSha256,
            String activeSha256,
            String pendingSha256,
            String inactiveCachedSha256,
            String rejectedSha256,
            int localApkVersionCode
    ) {
        if (!TvApkUpdater.isValidSha256Hex(remoteSha256)) return RemoteAction.NONE;
        if (!isCompatibleNativeVersion(minNativeVersionCode, localApkVersionCode)) {
            return RemoteAction.BLOCKED_INCOMPATIBLE_NATIVE;
        }
        String rSha = remoteSha256.toLowerCase(Locale.US);
        if (rejectedSha256 != null && !rejectedSha256.isEmpty() && rSha.equalsIgnoreCase(rejectedSha256)) {
            return RemoteAction.SKIP_REJECTED;
        }
        if (activeSha256 != null && !activeSha256.isEmpty() && rSha.equalsIgnoreCase(activeSha256)) {
            return RemoteAction.NONE;
        }
        if (pendingSha256 != null && !pendingSha256.isEmpty() && rSha.equalsIgnoreCase(pendingSha256)) {
            return RemoteAction.NONE;
        }
        if (inactiveCachedSha256 != null && !inactiveCachedSha256.isEmpty() && rSha.equalsIgnoreCase(inactiveCachedSha256)) {
            return RemoteAction.ACTIVATE_CACHED_INACTIVE;
        }
        return RemoteAction.DOWNLOAD_TO_INACTIVE;
    }

    static File resolveSafeZipTarget(File destRoot, String rawEntryName) throws IOException {
        if (rawEntryName == null || rawEntryName.isEmpty()) {
            throw new SecurityException("Boş ZIP dosya adı reddedildi");
        }
        if (rawEntryName.indexOf('\0') >= 0) {
            throw new SecurityException("NUL bayt içeren ZIP dosya adı reddedildi");
        }
        String normalized = rawEntryName.replace('\\', '/');
        if (normalized.startsWith("/") || normalized.matches("^[A-Za-z]:.*")) {
            throw new SecurityException("Mutlak yollu ZIP girdisi reddedildi: " + rawEntryName);
        }
        String rootCanonical = destRoot.getCanonicalPath();
        File target = new File(destRoot, normalized);
        String targetCanonical = target.getCanonicalPath();
        String prefix = rootCanonical.endsWith(File.separator) ? rootCanonical : (rootCanonical + File.separator);
        if (!targetCanonical.equals(rootCanonical) && !targetCanonical.startsWith(prefix)) {
            throw new SecurityException("ZIP path-traversal girişimi engellendi: " + rawEntryName);
        }
        return target;
    }

    static void extractVerifiedZip(File zipFile, File destDir) throws IOException {
        int entries = 0;
        long totalBytes = 0L;
        byte[] buf = new byte[16 * 1024];

        try (ZipInputStream zis = new ZipInputStream(new FileInputStream(zipFile))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                entries++;
                if (entries > MAX_ZIP_ENTRIES) {
                    throw new SecurityException("ZIP girdi sayısı sınırı aşıldı: " + entries);
                }
                File outFile = resolveSafeZipTarget(destDir, entry.getName());
                if (entry.isDirectory()) {
                    if (!outFile.exists() && !outFile.mkdirs()) {
                        throw new IOException("Klasör oluşturulamadı: " + outFile.getAbsolutePath());
                    }
                    zis.closeEntry();
                    continue;
                }
                File parent = outFile.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw new IOException("Üst klasör oluşturulamadı: " + parent.getAbsolutePath());
                }
                try (FileOutputStream fos = new FileOutputStream(outFile, false)) {
                    int n;
                    while ((n = zis.read(buf)) != -1) {
                        totalBytes += n;
                        if (totalBytes > MAX_EXTRACTED_BYTES) {
                            throw new SecurityException("ZIP açılmış boyut sınırı aşıldı");
                        }
                        fos.write(buf, 0, n);
                    }
                }
                zis.closeEntry();
            }
        }
        File indexFile = new File(destDir, "index.html");
        if (!indexFile.isFile() || indexFile.length() <= 128L) {
            throw new IOException("ZIP paketi geçerli bir index.html içermiyor");
        }
    }

    private String fetchTextTrusted(String startUrl, boolean isSupabaseApi) throws Exception {
        HttpURLConnection conn = openTrustedConnection(startUrl, false, isSupabaseApi);
        try {
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("HTTP " + code);
            }
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder sb = new StringBuilder();
                char[] buf = new char[4096];
                int n;
                while ((n = br.read(buf)) != -1) {
                    if (sb.length() + n > 64_000) throw new IOException("Manifest boyutu aşırı büyük");
                    sb.append(buf, 0, n);
                }
                return sb.toString();
            }
        } finally {
            conn.disconnect();
        }
    }

    private void downloadFileTrusted(String startUrl, File dest, long expectedSize) throws Exception {
        HttpURLConnection conn = openTrustedConnection(startUrl, true, false);
        try {
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("İndirme HTTP " + code);
            }
            long written = 0L;
            byte[] buf = new byte[16 * 1024];
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(dest, false)) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    written += n;
                    if (written > MAX_BUNDLE_BYTES) {
                        throw new SecurityException("İndirilen ZIP sınırı aşıldı");
                    }
                    out.write(buf, 0, n);
                }
            }
            if (expectedSize > 0L && written != expectedSize) {
                throw new IOException("Boyut uyuşmazlığı: beklenen=" + expectedSize + ", inen=" + written);
            }
        } finally {
            conn.disconnect();
        }
    }

    private HttpURLConnection openTrustedConnection(String urlStr, boolean bundlePath, boolean allowSupabaseHost) throws Exception {
        String current = urlStr;
        for (int hops = 0; hops <= MAX_REDIRECTS; hops++) {
            URL u = new URL(current);
            if (!"https".equalsIgnoreCase(u.getProtocol())) {
                throw new SecurityException("Yalnızca HTTPS bağlantısına izin verilir");
            }
            String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.US) : "";
            boolean hostOk = TRUSTED_HOST.equals(host)
                    || TRUSTED_WWW_HOST.equals(host)
                    || (allowSupabaseHost && !bundlePath && SUPABASE_HOST.equals(host));
            if (!hostOk) {
                throw new SecurityException("Güvenilmeyen güncelleme sunucusu: " + host);
            }
            if (bundlePath && !isTrustedWebBundleUrl(current)) {
                throw new SecurityException("Güvenilmeyen bundle yolu: " + current);
            }
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(20_000);
            conn.setRequestProperty("Cache-Control", "no-cache");
            if (allowSupabaseHost && SUPABASE_HOST.equals(host)) {
                conn.setRequestProperty("apikey", SUPABASE_ANON_KEY);
                conn.setRequestProperty("Authorization", "Bearer " + SUPABASE_ANON_KEY);
            }
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.trim().isEmpty()) throw new IOException("Boş redirect konumu");
                current = new URL(u, loc.trim()).toString();
                continue;
            }
            return conn;
        }
        throw new IOException("Çok fazla yönlendirme (redirect)");
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursive(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }
}
