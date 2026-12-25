package com.kurmatik.exchangeapp;

import android.annotation.SuppressLint;
import android.app.ActivityManager;
import android.app.UiModeManager;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.webkit.WebView;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Kurmatik Exchange — Android TV Kara Kutu Telemetrisi & Donanım Güvenli Çizim Karar Motoru
 *
 * 1. Oturum boyunca yaşanan çökme (sessionTotalCrashCount) ve görsel yüzey kilitlenmelerini
 *    (sessionSurfaceLockCount) 90 saniyede sıfırlamadan monotonik olarak izler; <=1080p düşük
 *    RAM'li / Mali GPU'lu TV'lerde doğrudan ve kalıcı olarak Güvenli Çizim Modunu
 *    (LAYER_TYPE_SOFTWARE) devreye alır.
 * 2. onTrimMemory, onRenderProcessGone, PixelCopy yüzey kilitlenmesi, DOM zaman aşımı, ağ kopması
 *    ve JS hatalarını cihaz RAM durumu + WebView sürümüyle birlikte sabit 60 kayıtlık döngüsel
 *    (FIFO) halkada tutar (sıfır bellek şişmesi, yeniden başlatmalarda kalıcı).
 */
public class TvBlackbox {
    private static final String TAG = "KurmatikBlackbox";
    private static final String PREFS_NAME = "kurmatik_tv_blackbox_v1";
    private static final String KEY_EVENTS_JSON = "events_ring_json";
    private static final String KEY_SAFE_RASTER_OVERRIDE = "safe_raster_override";
    private static final String KEY_TOTAL_RECOVERIES = "total_persisted_recoveries";
    static final int MAX_RING_EVENTS = 60;
    static final long MAX_SAFE_SOFTWARE_PIXELS = 1920L * 1200L;
    private static final long DUPLICATE_COOLDOWN_MS = 5_000L;

    public static final class MemorySnapshot {
        public final long totalRamMb;
        public final long availRamMb;
        public final long thresholdRamMb;
        public final boolean lowMemory;
        public final boolean isLowRamDevice;

        public MemorySnapshot(
                long totalRamMb,
                long availRamMb,
                long thresholdRamMb,
                boolean lowMemory,
                boolean isLowRamDevice
        ) {
            this.totalRamMb = totalRamMb;
            this.availRamMb = availRamMb;
            this.thresholdRamMb = thresholdRamMb;
            this.lowMemory = lowMemory;
            this.isLowRamDevice = isLowRamDevice;
        }
    }

    private final Context appContext;
    private final SharedPreferences prefs;

    // Oturum boyunca ASLA 90 sn sonra sıfırlanmayan monotonik sayaçlar (sonsuz çökme döngüsü koruması!)
    private int sessionTotalCrashCount = 0;
    private int sessionSurfaceLockCount = 0;
    private int sessionRecoveryCount = 0;
    private String lastPixelHealth = "WAITING_FIRST_SAMPLE";
    private long lastPixelCheckEpochMs = 0L;
    private String lastDedupSignature = "";
    private long lastDedupElapsedMs = 0L;
    private String cachedWebViewVersion = null;
    private long cachedWebViewVersionAtElapsedMs = 0L;
    private String cachedDeviceModel = null;
    private static final long WEBVIEW_VERSION_CACHE_MS = 30L * 60_000L;

    public TvBlackbox(Context context) {
        this.appContext = context.getApplicationContext();
        this.prefs = this.appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public synchronized int incrementSessionCrashCount() {
        sessionTotalCrashCount++;
        incrementPersistedRecoveries();
        return sessionTotalCrashCount;
    }

    public synchronized int incrementSurfaceLockCount() {
        sessionSurfaceLockCount++;
        incrementPersistedRecoveries();
        return sessionSurfaceLockCount;
    }

    public synchronized int incrementSessionRecoveryCount() {
        sessionRecoveryCount++;
        return sessionRecoveryCount;
    }

    public synchronized int getSessionTotalCrashCount() {
        return sessionTotalCrashCount;
    }

    public synchronized int getSessionSurfaceLockCount() {
        return sessionSurfaceLockCount;
    }

    private void incrementPersistedRecoveries() {
        try {
            int total = prefs.getInt(KEY_TOTAL_RECOVERIES, 0) + 1;
            prefs.edit().putInt(KEY_TOTAL_RECOVERIES, total).apply();
        } catch (Throwable ignored) {
        }
    }

    public synchronized void updatePixelHealth(String summary) {
        if (summary != null && !summary.isEmpty()) {
            this.lastPixelHealth = summary;
            this.lastPixelCheckEpochMs = System.currentTimeMillis();
        }
    }

    public synchronized void persistForceSafeSoftwareRaster(boolean forceSoftware) {
        try {
            prefs.edit().putBoolean(KEY_SAFE_RASTER_OVERRIDE, forceSoftware).apply();
        } catch (Throwable ignored) {
        }
    }

    public synchronized Boolean getPersistedSafeRasterOverride() {
        try {
            if (prefs.contains(KEY_SAFE_RASTER_OVERRIDE)) {
                return prefs.getBoolean(KEY_SAFE_RASTER_OVERRIDE, true);
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    public static boolean isKnownMaliOrBudgetTvHardware(String hardwareTag) {
        if (hardwareTag == null || hardwareTag.isEmpty()) return false;
        String lower = hardwareTag.toLowerCase(Locale.US);
        String[] signatures = {
                "mstar", "mt58", "mt96", "mt92", "m7322", "m7632", "maserati", "ancona", "monet", "messi",
                "realtek", "rtd28", "macarthur",
                "amlogic", "meson", "gxbb", "gxl", "g12", "sm1", "sc2",
                "rk322", "rk3328", "sun50iw", "allwinner",
                "onvo", "vestel", "sunny", "awox", "dijitsu", "saba", "hi-level", "axen", "next"
        };
        for (String sig : signatures) {
            if (lower.contains(sig)) return true;
        }
        return false;
    }

    /**
     * Saf karar fonksiyonu (birim testleriyle doğrulanabilir):
     * <=1080p (<=1920x1200) ekranlarda Mali EGL_CONTEXT_LOST / VRAM taşmasını kökten engellemek için
     * Güvenli Çizim Modunun (LAYER_TYPE_SOFTWARE) açılıp açılmayacağını belirler.
     */
    public static boolean shouldEngageSafeSoftwareRaster(
            long totalPixels,
            long totalRamMb,
            boolean isLowRamDevice,
            boolean isTelevision,
            String hardwareTag,
            int sessionTotalCrashCount,
            int sessionSurfaceLockCount,
            Boolean persistedOverride
    ) {
        if (totalPixels <= 0L || totalPixels > MAX_SAFE_SOFTWARE_PIXELS) {
            return false;
        }
        if (sessionTotalCrashCount >= 1 || sessionSurfaceLockCount >= 1) {
            return true;
        }
        if (persistedOverride != null) {
            return persistedOverride;
        }
        if (isLowRamDevice || (totalRamMb > 0L && totalRamMb <= 2200L)) {
            return true;
        }
        return isTelevision || isKnownMaliOrBudgetTvHardware(hardwareTag);
    }

    public synchronized boolean shouldUseSafeSoftwareLayer() {
        DisplayMetrics dm = appContext.getResources().getDisplayMetrics();
        long totalPixels = (long) dm.widthPixels * (long) dm.heightPixels;
        MemorySnapshot mem = getMemorySnapshot(appContext);
        boolean isTv = isTelevisionDevice(appContext);
        String hwTag = getHardwareDescriptor();
        return shouldEngageSafeSoftwareRaster(
                totalPixels,
                mem.totalRamMb,
                mem.isLowRamDevice,
                isTv,
                hwTag,
                sessionTotalCrashCount,
                sessionSurfaceLockCount,
                getPersistedSafeRasterOverride()
        );
    }

    public String getActiveRasterModeLabel(boolean softwareLayerActive) {
        return softwareLayerActive ? "SAFE_SOFTWARE_1080P" : "HARDWARE_GL";
    }

    public static MemorySnapshot getMemorySnapshot(Context context) {
        try {
            ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                long totalMb = mi.totalMem > 0 ? (mi.totalMem / (1024L * 1024L)) : 0L;
                long availMb = mi.availMem > 0 ? (mi.availMem / (1024L * 1024L)) : 0L;
                long threshMb = mi.threshold > 0 ? (mi.threshold / (1024L * 1024L)) : 0L;
                return new MemorySnapshot(totalMb, availMb, threshMb, mi.lowMemory, am.isLowRamDevice());
            }
        } catch (Throwable ignored) {
        }
        return new MemorySnapshot(0L, 0L, 0L, false, false);
    }

    public static boolean isTelevisionDevice(Context context) {
        try {
            UiModeManager uiModeManager = (UiModeManager) context.getSystemService(Context.UI_MODE_SERVICE);
            if (uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
                return true;
            }
            PackageManager pm = context.getPackageManager();
            return pm != null && pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK);
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static String getHardwareDescriptor() {
        StringBuilder sb = new StringBuilder();
        appendToken(sb, Build.MANUFACTURER);
        appendToken(sb, Build.BRAND);
        appendToken(sb, Build.MODEL);
        appendToken(sb, Build.HARDWARE);
        appendToken(sb, Build.BOARD);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            appendToken(sb, Build.SOC_MODEL);
        }
        return sb.toString();
    }

    private static void appendToken(StringBuilder sb, String val) {
        if (val != null && !val.trim().isEmpty() && !"unknown".equalsIgnoreCase(val.trim())) {
            if (sb.length() > 0) sb.append(' ');
            sb.append(val.trim());
        }
    }

    @SuppressLint("WebViewApiAvailability")
    @SuppressWarnings("deprecation")
    public static String getWebViewVersion(Context context) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                PackageInfo info = WebView.getCurrentWebViewPackage();
                if (info != null) {
                    return info.packageName + "@" + info.versionName;
                }
            }
        } catch (Throwable ignored) {
        }
        String[] candidates = {
                "com.google.android.webview",
                "com.android.webview",
                "com.android.chrome"
        };
        try {
            PackageManager pm = context.getPackageManager();
            if (pm != null) {
                for (String pkg : candidates) {
                    try {
                        PackageInfo pi = pm.getPackageInfo(pkg, 0);
                        if (pi != null && pi.versionName != null) {
                            return pkg + "@" + pi.versionName;
                        }
                    } catch (Throwable ignored) {
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return "unknown";
    }

    public static String trimMemoryLevelToName(int level) {
        switch (level) {
            case ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE:
                return "RUNNING_MODERATE(5)";
            case ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW:
                return "RUNNING_LOW(10)";
            case ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL:
                return "RUNNING_CRITICAL(15)";
            case ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN:
                return "UI_HIDDEN(20)";
            case ComponentCallbacks2.TRIM_MEMORY_BACKGROUND:
                return "BACKGROUND(40)";
            case ComponentCallbacks2.TRIM_MEMORY_MODERATE:
                return "MODERATE(60)";
            case ComponentCallbacks2.TRIM_MEMORY_COMPLETE:
                return "COMPLETE(80)";
            default:
                return "LEVEL_" + level;
        }
    }

    public static String sanitizeDiagnosticText(String raw) {
        if (raw == null) return "";
        String cleaned = raw
                .replaceAll("(?i)(access_token|refresh_token|apikey|token|password|secret)=[^&\\s]+", "$1=[REDACTED]")
                .replaceAll("(?i)Bearer\\s+[A-Za-z0-9._\\-]+", "Bearer [REDACTED]")
                .replace('\n', ' ')
                .replace('\r', ' ')
                .trim();
        if (cleaned.length() > 220) {
            return cleaned.substring(0, 220) + "...";
        }
        return cleaned;
    }

    private static String formatTurkeyTimestamp(long epochMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("dd.MM.yyyy HH:mm:ss", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("GMT+03:00"));
        return sdf.format(new Date(epochMs));
    }

    public synchronized void recordEvent(String type, String reason, boolean softwareLayerActive) {
        String safeType = sanitizeDiagnosticText(type);
        if (safeType.isEmpty()) safeType = "INFO";
        if (safeType.length() > 40) safeType = safeType.substring(0, 40);
        String safeReason = sanitizeDiagnosticText(reason);

        long nowMs = System.currentTimeMillis();
        long nowElapsedMs = SystemClock.elapsedRealtime();
        String sig = safeType + "|" + safeReason;
        if (sig.equals(lastDedupSignature)
                && lastDedupElapsedMs > 0L
                && nowElapsedMs >= lastDedupElapsedMs
                && (nowElapsedMs - lastDedupElapsedMs) < DUPLICATE_COOLDOWN_MS) {
            return;
        }
        lastDedupSignature = sig;
        lastDedupElapsedMs = nowElapsedMs;

        MemorySnapshot mem = getMemorySnapshot(appContext);
        String wvVer = getCachedWebViewVersion();
        String rasterLabel = getActiveRasterModeLabel(softwareLayerActive);

        try {
            JSONArray existing = loadEventsArrayLocked();
            JSONObject entry = new JSONObject();
            entry.put("ts", nowMs);
            entry.put("time", formatTurkeyTimestamp(nowMs));
            entry.put("type", safeType);
            entry.put("reason", safeReason);
            entry.put("availRamMb", mem.availRamMb);
            entry.put("totalRamMb", mem.totalRamMb);
            entry.put("lowMemory", mem.lowMemory);
            entry.put("webView", wvVer);
            entry.put("rasterMode", rasterLabel);
            entry.put("crashes", sessionTotalCrashCount);
            entry.put("surfaceLocks", sessionSurfaceLockCount);

            JSONArray next = new JSONArray();
            next.put(entry);
            int copyLimit = Math.min(existing.length(), MAX_RING_EVENTS - 1);
            for (int i = 0; i < copyLimit; i++) {
                JSONObject prev = existing.optJSONObject(i);
                if (prev != null) {
                    next.put(prev);
                }
            }
            prefs.edit().putString(KEY_EVENTS_JSON, next.toString()).apply();
            Log.i(TAG, "[" + safeType + "] " + safeReason + " | RAM=" + mem.availRamMb + "/" + mem.totalRamMb + "MB | " + rasterLabel);
        } catch (Throwable t) {
            Log.w(TAG, "Kara kutu kaydı yazılamadı: " + t.getMessage());
        }
    }

    private JSONArray loadEventsArrayLocked() {
        try {
            String raw = prefs.getString(KEY_EVENTS_JSON, "[]");
            if (raw != null && !raw.isEmpty()) {
                return new JSONArray(raw);
            }
        } catch (Throwable ignored) {
        }
        return new JSONArray();
    }

    public synchronized void clearEvents() {
        lastDedupSignature = "";
        lastDedupElapsedMs = 0L;
        try {
            prefs.edit().putString(KEY_EVENTS_JSON, "[]").apply();
        } catch (Throwable ignored) {
        }
    }

    private String getCachedDeviceModel() {
        if (cachedDeviceModel == null) {
            cachedDeviceModel = (Build.MANUFACTURER + " " + Build.MODEL).trim();
        }
        return cachedDeviceModel;
    }

    private String getCachedWebViewVersion() {
        long nowElapsed = SystemClock.elapsedRealtime();
        if (cachedWebViewVersion == null
                || (nowElapsed - cachedWebViewVersionAtElapsedMs) >= WEBVIEW_VERSION_CACHE_MS) {
            cachedWebViewVersion = getWebViewVersion(appContext);
            cachedWebViewVersionAtElapsedMs = nowElapsed;
        }
        return cachedWebViewVersion;
    }

    public static String formatPresenceSummary(
            String appVersion,
            String deviceModel,
            String rasterMode,
            long availRamMb,
            long totalRamMb,
            String webViewVersion,
            int totalRecoveries
    ) {
        String ramPart = totalRamMb > 0L
                ? ("RAM " + availRamMb + "/" + totalRamMb + "MB")
                : "RAM ?";
        String verPart = (appVersion != null && !appVersion.isEmpty()) ? ("v" + appVersion) : "";
        String safeModel = sanitizeDiagnosticText(deviceModel != null ? deviceModel : "Android TV");
        String safeWv = sanitizeDiagnosticText(webViewVersion != null ? webViewVersion : "unknown");
        String raw = "Android TV " + verPart + " (" + safeModel + ") • "
                + rasterMode + " • " + ramPart + " • " + safeWv + " • Kurtarma:" + totalRecoveries;
        if (raw.length() > 180) {
            return raw.substring(0, 180);
        }
        return raw;
    }

    /**
     * 90 saniyelik presence kalp atışları için ultra-hafif telemetri özeti:
     * SharedPreferences'taki 60 kayıtlık events_ring_json dizisini HİÇ okumaz/parse etmez
     * ve WebView sürümünü 30 dk önbellekten döndürür (sıfır GC şişmesi!).
     */
    public synchronized String getPresenceSummary(String appVersionName, boolean softwareLayerActive) {
        MemorySnapshot mem = getMemorySnapshot(appContext);
        return formatPresenceSummary(
                appVersionName,
                getCachedDeviceModel(),
                getActiveRasterModeLabel(softwareLayerActive),
                mem.availRamMb,
                mem.totalRamMb,
                getCachedWebViewVersion(),
                sessionTotalCrashCount + sessionSurfaceLockCount
        );
    }

    public synchronized String toDiagnosticsJson(String appVersionName, int appVersionCode, boolean softwareLayerActive) {
        try {
            MemorySnapshot mem = getMemorySnapshot(appContext);
            DisplayMetrics dm = appContext.getResources().getDisplayMetrics();
            JSONObject root = new JSONObject();
            root.put("platform", "android-tv");
            root.put("appVersion", appVersionName != null ? appVersionName : "");
            root.put("versionCode", appVersionCode);
            root.put("deviceModel", getCachedDeviceModel());
            root.put("hardware", (Build.HARDWARE + " / " + Build.BOARD).trim());
            root.put("androidVersion", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ")");
            root.put("webViewVersion", getCachedWebViewVersion());
            root.put("screenResolution", dm.widthPixels + "x" + dm.heightPixels + " @" + dm.densityDpi + "dpi");
            root.put("isTelevision", isTelevisionDevice(appContext));
            root.put("totalRamMb", mem.totalRamMb);
            root.put("availRamMb", mem.availRamMb);
            root.put("thresholdRamMb", mem.thresholdRamMb);
            root.put("lowMemory", mem.lowMemory);
            root.put("isLowRamDevice", mem.isLowRamDevice);
            root.put("rasterMode", getActiveRasterModeLabel(softwareLayerActive));
            root.put("softwareLayerActive", softwareLayerActive);
            Boolean override = getPersistedSafeRasterOverride();
            root.put("persistedSafeOverride", override != null ? override : JSONObject.NULL);
            root.put("sessionCrashCount", sessionTotalCrashCount);
            root.put("sessionSurfaceLockCount", sessionSurfaceLockCount);
            root.put("sessionRecoveryCount", sessionRecoveryCount);
            root.put("totalPersistedRecoveries", prefs.getInt(KEY_TOTAL_RECOVERIES, 0));
            root.put("lastPixelHealth", lastPixelHealth);
            root.put("lastPixelCheckAtMs", lastPixelCheckEpochMs);
            root.put("events", loadEventsArrayLocked());
            return root.toString();
        } catch (Throwable t) {
            return "{\"platform\":\"android-tv\",\"events\":[]}";
        }
    }
}
