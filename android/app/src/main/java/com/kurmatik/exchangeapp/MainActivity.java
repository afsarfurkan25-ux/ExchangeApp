package com.kurmatik.exchangeapp;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.content.BroadcastReceiver;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.CapacitorWebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginLoadException;
import com.getcapacitor.PluginManager;
import java.util.ArrayList;
import java.util.List;

/**
 * Kurmatik Exchange — Android TV 7/24 Kesintisiz Vitrin, Mali GPU & Donanım Yüzey Koruma Motoru
 *
 * 1. Mali GPU / EGL_CONTEXT_LOST & "Zombi Siyah/Beyaz Ekran" Kök Çözümü:
 *    - <=1080p düşük RAM'li / Mali GPU'lu Android TV'lerde (Onvo, Vestel, Sunny, Awox, TCL)
 *      bozuk OpenGL ES DrawGLFunctor / VRAM taşması döngüsünü TV Güvenli Çizim Modu
 *      (LAYER_TYPE_SOFTWARE) ile doğrudan devre dışı bırakır.
 *    - Oturum çökme sayacı (sessionTotalCrashCount) 90 sn sonra ASLA sıfırlanmaz; seyrek (5-15 dk)
 *      aralıklı çökmelerde dahi sonsuz donanım çökme döngüsü imkânsızdır.
 *    - Donanım düzeyinde PixelCopy + iç çizim örneklemesi (VisualSurfaceHealthDetector) ile
 *      onRenderProcessGone tetiklenmese ve #root.childElementCount > 0 kalsa bile siyah/beyaz/boş
 *      kilitlenmiş GPU yüzeylerini tespit edip otomatik kurtarır.
 * 2. Yerel (Native Android View) Sıfır-Boşluk (Zero-Blank) Vitrin Kalkanı:
 *    - Kör 7.5 sn perde düşürme zamanlayıcısı kaldırılmıştır! WebView arkada yüklenirken veya
 *      yeniden inşa edilirken NativeShowcaseShieldView son doğrulanmış gerçek kur tablosunu ve
 *      canlı Türkiye saatini yerel Android View katmanında kesintisiz ekranda tutar; kalkan yalnızca
 *      yeni WebView hem DOM hem de piksel doğrulamasını (Aşama 1 + Aşama 2) geçtiğinde kalkar.
 * 3. Fiziksel TV Paneli, DreamService, HDMI-CEC, Wi-Fi Uyku ve Arka Aydınlatma Kalkanı:
 *    - DreamService (Ekran Koruyucu), pencere odak kaybı, Wi-Fi PSM uykusu ve karanlık sahne
 *      LED arka aydınlatma (Auto-Backlight PWM) kapanmalarına karşı tam donanım koruması sağlar.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "KurmatikTV";
    private static final int DARK_SHOWCASE_BG = Color.parseColor("#0A0E1A");
    private static final long WATCHDOG_INTERVAL_MS = 60_000L; // 60 sn'de bir sakin DOM + PixelCopy yüzey denetimi (2x daha az GPU readback; çökme olayı 0 ms'de yakalanır)
    private static final long LOAD_STALL_RECOVERY_MS = 22_000L; // Kalkanı körlemesine düşürmez; takılı kalan WebView'ı kalkan altında tazeler
    private static final long HEARTBEAT_CALLBACK_TIMEOUT_MS = 8_000L;
    private static final long BACK_EXIT_CONFIRM_WINDOW_MS = 2_500L;
    private static final long BACKOFF_RESET_UPTIME_MS = 600_000L; // 10 dk sağlıklı çalışma sonrası bekleme adımını sıfırlar; toplam çökme sayacını ASLA sıfırlamaz!
    private static final long SURFACE_REBUILD_COOLDOWN_MS = 600_000L; // Ardışık 3 yüzey onarımına rağmen ROM okuma hatası sürerse sonsuz döngüyü önler
    private static final long DREAM_FOREGROUND_GRACE_MS = 15_000L; // DreamService onStop tetikledikten hemen sonra gelen yayını yakalar
    private static final int MAX_PRE_HANDOFF_PIXEL_RETRIES = 20;
    private static final long[] CRASH_BACKOFF_MS = {1_000L, 4_000L, 15_000L, 30_000L, 60_000L, 300_000L};
    private static final long[] DOM_READY_POLL_STEPS_MS = {80L, 180L, 400L, 850L, 1_600L, 2_800L};

    private PowerManager.WakeLock cpuWakeLock;
    private WifiManager.WifiLock highPerfWifiLock;
    private TvApkUpdater tvApkUpdater;
    private TvWebBundleUpdater tvWebBundleUpdater;
    private TvBlackbox tvBlackbox;
    private VisualSurfaceHealthDetector surfaceDetector;
    private NativeShowcaseShieldView nativeShieldView;

    private WebView activeWebView;
    private boolean activeSoftwareLayer = false;
    private boolean bridgeWebViewReplaced = false;
    private ViewGroup cachedWebViewParent;
    private ViewGroup.LayoutParams cachedWebViewLayoutParams;
    private int cachedWebViewIndex = 0;

    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private boolean crashGuardAttached = false;
    private boolean powerReceiverRegistered = false;
    private boolean isActivityStarted = false;
    private boolean isActivityResumed = false;
    private boolean needsWebViewRecoveryOnStart = false;
    private boolean pendingWebOtaApplyOnStart = false;
    private boolean isRecoveringInPlace = false;
    private int webViewGeneration = 0;
    private volatile boolean initialLoadCompleted = false;
    private volatile boolean mainFrameErrorPending = false;

    private int backoffStepCount = 0;
    private long lastCrashOrLockElapsedMs = 0L;
    private long recoveryStartedElapsedMs = 0L;
    private int mainFrameRetryCount = 0;
    private int emptyDomStrikeCount = 0;
    private int surfaceAnomalyStrikeCount = 0;
    private int preHandoffVerifyAttempt = 0;
    private int preHandoffRecoveryStreak = 0;
    private int consecutiveSurfaceRecoveries = 0;
    private long surfaceRebuildCooldownUntilMs = 0L;
    private long lastForegroundActiveElapsedMs = 0L;
    private int domReadyPollStep = 0;
    private long lastRootBackPressElapsedMs = 0L;

    /**
     * KÖR 7.5 SN PERDE DÜŞÜRME KALDIRILDI:
     * Yavaş 1 GB RAM'li TV'de 22 sn içinde WebView boyama tamamlanamazsa kalkan ASLA boyanmamış
     * beyaz/siyah yüzey üstüne açılmaz; kalkan (canlı kur tablosuyla) ekranda kalmaya devam ederken
     * arkada WebView güvenli çizim modunda yeniden inşa edilir!
     */
    private final Runnable loadStallRecoveryRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityStarted) return;
            if (isNativeShieldVisible() && !mainFrameErrorPending) {
                Log.w(TAG, "WebView 22 sn içinde piksel-doğrulanmış ilk kareyi üretemedi; kalkan korunarak yeniden inşa ediliyor...");
                if (tvWebBundleUpdater != null) {
                    String rb = tvWebBundleUpdater.rollbackIfUnconfirmed("LOAD_STALL_TIMEOUT");
                    if (rb.startsWith("ROLLED_BACK:")) {
                        ensureBlackbox().recordEvent("WEB_OTA_ROLLBACK", rb, activeSoftwareLayer);
                    }
                }
                ensureBlackbox().incrementSurfaceLockCount();
                ensureBlackbox().persistForceSafeSoftwareRaster(true);
                ensureBlackbox().recordEvent("LOAD_STALL_TIMEOUT", "22sn icinde boyama tamamlanmadi -> LAYER_TYPE_SOFTWARE kurtarma", activeSoftwareLayer);
                recoverWebViewInPlace("LOAD_STALL_TIMEOUT");
            }
        }
    };

    private final Runnable domReadyCurtainCheckRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityStarted || mainFrameErrorPending) return;
            final WebView wv = getActiveWebView();
            if (wv == null) return;
            final int gen = webViewGeneration;

            try {
                wv.evaluateJavascript(
                        "(function(){var r=document.getElementById('root');return (r&&r.childElementCount>0&&r.offsetHeight>80)?'ready':'wait';})()",
                        result -> {
                            if (isFinishing() || isDestroyed() || mainFrameErrorPending || gen != webViewGeneration) return;
                            if (result != null && result.contains("ready")) {
                                onJsShowcaseReady();
                            } else if (domReadyPollStep < DOM_READY_POLL_STEPS_MS.length) {
                                long nextDelay = DOM_READY_POLL_STEPS_MS[domReadyPollStep++];
                                watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
                                watchdogHandler.postDelayed(domReadyCurtainCheckRunnable, nextDelay);
                            }
                        }
                );
            } catch (Throwable ignored) {
            }
        }
    };

    private final Runnable preHandoffPixelVerifyRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityStarted || mainFrameErrorPending) return;
            if (!isNativeShieldVisible()) return;
            final WebView wv = getActiveWebView();
            if (wv == null || surfaceDetector == null) return;
            final int gen = webViewGeneration;

            surfaceDetector.inspectWebViewInternalDraw(wv, result -> {
                if (isFinishing() || isDestroyed() || !isActivityStarted || mainFrameErrorPending || gen != webViewGeneration) return;
                if (!isNativeShieldVisible()) return;

                if (result.isHealthy()) {
                    preHandoffRecoveryStreak = 0;
                    ensureBlackbox().updatePixelHealth("PRE_LIFT_" + result.summary);
                    completeVerifiedShieldLift();
                    return;
                }

                preHandoffVerifyAttempt++;
                if (preHandoffVerifyAttempt < MAX_PRE_HANDOFF_PIXEL_RETRIES) {
                    watchdogHandler.removeCallbacks(preHandoffPixelVerifyRunnable);
                    watchdogHandler.postDelayed(preHandoffPixelVerifyRunnable, 200L);
                    return;
                }

                if (result.verdict == VisualSurfaceHealthDetector.Verdict.CAPTURE_ERROR) {
                    // Özel ROM'da yazılım tuvali boyutu alınamadıysa DOM doğrulamasıyla aç ve hemen Aşama 2 PixelCopy ile denetle
                    completeVerifiedShieldLift();
                } else if (preHandoffRecoveryStreak >= 1
                        && result.verdict == VisualSurfaceHealthDetector.Verdict.LOCKED_FLAT_UNPAINTED) {
                    // 4K HARDWARE_GL (OOP-R) veya özel ROM WebView'larında GPU karoları yazılım Canvas'ına
                    // çizilmeyebilir; 1 kez onarım denendikten sonra sonsuz 3 sn yıkım döngüsüne girmemek için
                    // DOM yüksekliğini doğrulayıp Aşama 2 donanım PixelCopy denetimine devret!
                    verifyDomAndLiftShieldOnPreHandoffFallback(wv, result.summary);
                } else if (preHandoffRecoveryStreak >= 2) {
                    // Üst üste 2 ön-teslim kurtarmasına rağmen yazılım tuvali okunamıyorsa sonsuz döngüyü kes
                    verifyDomAndLiftShieldOnPreHandoffFallback(wv, "STREAK2_" + result.summary);
                } else {
                    preHandoffRecoveryStreak++;
                    Log.e(TAG, "Aşama 1 ön-teslim yüzey kilidi tespit edildi (streak="
                            + preHandoffRecoveryStreak + "): " + result.summary);
                    if (tvWebBundleUpdater != null) {
                        String rb = tvWebBundleUpdater.rollbackIfUnconfirmed("PRE_HANDOFF_" + result.verdict.name());
                        if (rb.startsWith("ROLLED_BACK:")) {
                            ensureBlackbox().recordEvent("WEB_OTA_ROLLBACK", rb, activeSoftwareLayer);
                        }
                    }
                    ensureBlackbox().incrementSurfaceLockCount();
                    ensureBlackbox().persistForceSafeSoftwareRaster(true);
                    ensureBlackbox().recordEvent("PRE_HANDOFF_SURFACE_LOCK", result.summary, activeSoftwareLayer);
                    recoverWebViewInPlace("PRE_HANDOFF_" + result.verdict.name());
                }
            });
        }
    };

    private final Runnable postHandoffWindowSurfaceCheckRunnable = new Runnable() {
        @Override
        public void run() {
            verifyVisualSurfaceHealth();
        }
    };

    private final Runnable domHeartbeatTimeoutRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityStarted || !isActivityResumed) return;
            if (!hasWindowFocus() || !isDisplayInteractive()) return;
            emptyDomStrikeCount++;
            Log.w(TAG, "DOM kalp atışı 8 sn içinde yanıt vermedi (JS donması şüphesi, strike=" + emptyDomStrikeCount + ")");
            if (emptyDomStrikeCount >= 2) {
                emptyDomStrikeCount = 0;
                ensureBlackbox().recordEvent("DOM_HEARTBEAT_TIMEOUT", "JS ana is parcacigi 2x8sn yanit vermedi", activeSoftwareLayer);
                recoverWebViewInPlace("DOM_HEARTBEAT_TIMEOUT");
            }
        }
    };

    private final Runnable screenWatchdog = new Runnable() {
        @Override
        public void run() {
            if (!isFinishing() && !isDestroyed() && isActivityStarted) {
                if (backoffStepCount > 0 && (SystemClock.elapsedRealtime() - lastCrashOrLockElapsedMs) > BACKOFF_RESET_UPTIME_MS) {
                    backoffStepCount = 0;
                }
                if (!mainFrameErrorPending) {
                    mainFrameRetryCount = 0;
                }
                assertTvDisplayAndPowerShield();
                if (isDisplayInteractive()) {
                    verifyDomHeartbeat();
                    verifyVisualSurfaceHealth();
                }
                watchdogHandler.postDelayed(this, WATCHDOG_INTERVAL_MS);
            }
        }
    };

    private final Runnable inPlaceRecoveryRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed()) return;
            if (!isActivityStarted) {
                needsWebViewRecoveryOnStart = true;
                return;
            }
            recoverWebViewInPlace("SCHEDULED_RECOVERY");
        }
    };

    private final Runnable mainFrameReloadRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed()) return;
            if (!isActivityStarted) {
                needsWebViewRecoveryOnStart = true;
                return;
            }
            WebView wv = getActiveWebView();
            if (wv != null) {
                wv.setBackgroundColor(DARK_SHOWCASE_BG);
                resumeWebViewSafely(wv);
                wv.loadUrl(resolveLocalAppUrl());
            } else {
                recoverWebViewInPlace("MAIN_FRAME_NULL_WEBVIEW");
            }
        }
    };

    private final BroadcastReceiver tvPowerAndDreamReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || intent.getAction() == null || isFinishing() || isDestroyed()) return;
            String action = intent.getAction();
            if (Intent.ACTION_DREAMING_STARTED.equals(action)) {
                // DreamService tam ekran TYPE_DREAM penceresi açtığı anda onPause/onStop tetikleyebildiği için
                // hem aktif durumu hem de son 15 sn içinde vitrinin ön planda olup olmadığını kontrol et!
                long nowElapsed = SystemClock.elapsedRealtime();
                boolean dreamInterruptedShowcase = isActivityStarted
                        || (lastForegroundActiveElapsedMs > 0L
                        && (nowElapsed - lastForegroundActiveElapsedMs) <= DREAM_FOREGROUND_GRACE_MS);
                if (!dreamInterruptedShowcase) {
                    return;
                }
                ensureBlackbox().recordEvent("DREAM_INTERCEPTED", "Android TV DreamService sinyali yakalandi; vitrin uyanik tutuluyor", activeSoftwareLayer);
                pulseScreenWakeFromDream();
                assertTvDisplayAndPowerShield();
                boolean canReorder = isActivityStarted
                        || (tvApkUpdater != null && tvApkUpdater.canAutoStartOnBoot());
                if (canReorder) {
                    try {
                        Intent bringFront = new Intent(MainActivity.this, MainActivity.class);
                        bringFront.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                        startActivity(bringFront);
                    } catch (Throwable ignored) {
                    }
                }
            } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                ensureBlackbox().recordEvent("HDMI_SCREEN_ON", "Ekran / HDMI sinyali uyandi; WebView ve yuzey dogrulaniyor", activeSoftwareLayer);
                assertTvDisplayAndPowerShield();
                resumeWebViewSafely(getActiveWebView());
                watchdogHandler.removeCallbacks(postHandoffWindowSurfaceCheckRunnable);
                watchdogHandler.postDelayed(postHandoffWindowSurfaceCheckRunnable, 1_500L);
            } else if (Intent.ACTION_TIME_CHANGED.equals(action)
                    || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
                if (nativeShieldView != null) {
                    nativeShieldView.onSystemTimeChanged();
                }
            }
        }
    };

    static boolean isTrustedShowcaseUrl(String url) {
        if (url == null || url.isEmpty()) return false;
        try {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return false;
            boolean validScheme = "https".equalsIgnoreCase(scheme)
                    || "http".equalsIgnoreCase(scheme)
                    || "capacitor".equalsIgnoreCase(scheme);
            return validScheme && "localhost".equalsIgnoreCase(host);
        } catch (Exception e) {
            return false;
        }
    }

    private TvBlackbox ensureBlackbox() {
        if (tvBlackbox == null) {
            tvBlackbox = new TvBlackbox(this);
        }
        return tvBlackbox;
    }

    private VisualSurfaceHealthDetector ensureSurfaceDetector() {
        if (surfaceDetector == null) {
            surfaceDetector = new VisualSurfaceHealthDetector();
        }
        return surfaceDetector;
    }

    public boolean isSoftwareLayerActive() {
        return activeSoftwareLayer;
    }

    public String getActiveRasterModeLabel() {
        return ensureBlackbox().getActiveRasterModeLabel(activeSoftwareLayer);
    }

    public void updateNativeShowcaseSnapshot(String snapshotJson) {
        installNativeShowcaseShield();
        if (nativeShieldView != null) {
            nativeShieldView.updateFromJsSnapshot(snapshotJson);
        }
    }

    public String getBlackboxDiagnosticsJson(String versionName, int versionCode) {
        return ensureBlackbox().toDiagnosticsJson(versionName, versionCode, activeSoftwareLayer);
    }

    public String getBlackboxPresenceSummary(String versionName) {
        return ensureBlackbox().getPresenceSummary(versionName, activeSoftwareLayer);
    }

    public void recordBlackboxEventFromJs(String type, String reason) {
        ensureBlackbox().recordEvent(type, reason, activeSoftwareLayer);
    }

    public void clearBlackboxDiagnostics() {
        ensureBlackbox().clearEvents();
        ensureBlackbox().recordEvent("DIAGNOSTICS_CLEARED", "Kara kutu kayitlari kullanici tarafindan temizlendi", activeSoftwareLayer);
    }

    public void setUserForceSafeRasterMode(boolean forceSoftware) {
        ensureBlackbox().persistForceSafeSoftwareRaster(forceSoftware);
        WebView wv = getActiveWebView();
        if (wv != null) {
            configureWebViewSurface(wv);
            wv.invalidate();
        } else {
            activeSoftwareLayer = ensureBlackbox().shouldUseSafeSoftwareLayer();
        }
        ensureBlackbox().recordEvent(
                "RASTER_MODE_TOGGLE",
                "İstenen=" + (forceSoftware ? "SAFE_SOFTWARE_1080P" : "HARDWARE_GL")
                        + ", Etkin=" + getActiveRasterModeLabel(),
                activeSoftwareLayer
        );
    }

    private void verifyDomAndLiftShieldOnPreHandoffFallback(final WebView wv, final String diagSummary) {
        if (wv == null) return;
        final int gen = webViewGeneration;
        try {
            wv.evaluateJavascript(
                    "(function(){var r=document.getElementById('root');return (r&&r.childElementCount>0&&r.offsetHeight>80)?'ready':'empty';})()",
                    domState -> {
                        if (isFinishing() || isDestroyed() || !isActivityStarted || mainFrameErrorPending || gen != webViewGeneration) return;
                        if (domState != null && domState.contains("ready")) {
                            ensureBlackbox().recordEvent(
                                    "PRE_HANDOFF_DOM_FALLBACK",
                                    "Yazilim tuvali kisiti (" + diagSummary + "); DOM hazir -> Asama 2 PixelCopy devraliyor",
                                    activeSoftwareLayer
                            );
                            completeVerifiedShieldLift();
                        } else {
                            ensureBlackbox().recordEvent(
                                    "PRE_HANDOFF_DOM_EMPTY",
                                    "On-teslimde #root bos (" + diagSummary + ") -> yerel URL yeniden yukleniyor",
                                    activeSoftwareLayer
                            );
                            wv.loadUrl(resolveLocalAppUrl());
                        }
                    }
            );
        } catch (Throwable t) {
            completeVerifiedShieldLift();
        }
    }

    void onJsShowcaseReady() {
        if (isFinishing() || isDestroyed() || mainFrameErrorPending || isRecoveringInPlace) return;
        initialLoadCompleted = true;
        mainFrameRetryCount = 0;
        emptyDomStrikeCount = 0;
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);

        if (!isNativeShieldVisible()) {
            return;
        }
        // Kalkanı anında körlemesine düşürme; Aşama 1 piksel doğrulamasıyla yeni WebView'ın boyandığını kanıtla!
        preHandoffVerifyAttempt = 0;
        watchdogHandler.removeCallbacks(preHandoffPixelVerifyRunnable);
        watchdogHandler.postDelayed(preHandoffPixelVerifyRunnable, 70L);
    }

    private void completeVerifiedShieldLift() {
        hideNativeShowcaseShield();
        if (tvWebBundleUpdater != null) {
            tvWebBundleUpdater.markCurrentSlotConfirmed();
        }
        if (recoveryStartedElapsedMs > 0L) {
            long durMs = SystemClock.elapsedRealtime() - recoveryStartedElapsedMs;
            recoveryStartedElapsedMs = 0L;
            ensureBlackbox().recordEvent(
                    "SHOWCASE_SURFACE_READY",
                    "Piksel dogrulamali sifir-bosluk gecisi tamamlandi (" + durMs + "ms)",
                    activeSoftwareLayer
            );
        }
        watchdogHandler.removeCallbacks(postHandoffWindowSurfaceCheckRunnable);
        watchdogHandler.postDelayed(postHandoffWindowSurfaceCheckRunnable, 450L);
    }

    private void scheduleDomReadyCurtainCheck(long initialDelayMs) {
        domReadyPollStep = 0;
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
        watchdogHandler.postDelayed(domReadyCurtainCheckRunnable, Math.max(40L, initialDelayMs));
    }

    private boolean isDisplayInteractive() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                return pm.isInteractive();
            }
        } catch (Throwable ignored) {
        }
        return true;
    }

    private void resumeWebViewSafely(WebView webView) {
        if (webView == null) return;
        try {
            webView.onResume();
        } catch (Throwable ignored) {
        }
        try {
            webView.resumeTimers();
        } catch (Throwable ignored) {
        }
    }

    private WebView getActiveWebView() {
        if (activeWebView != null) {
            return activeWebView;
        }
        if (!bridgeWebViewReplaced) {
            Bridge currentBridge = getBridge();
            if (currentBridge != null && currentBridge.getWebView() != null) {
                activeWebView = currentBridge.getWebView();
            }
        }
        return activeWebView;
    }

    private String resolveLocalAppUrl() {
        Bridge currentBridge = getBridge();
        if (currentBridge != null) {
            String targetUrl = currentBridge.getAppUrl();
            if (targetUrl == null || targetUrl.isEmpty()) {
                targetUrl = currentBridge.getLocalUrl();
            }
            if (targetUrl != null && !targetUrl.isEmpty()) {
                return targetUrl;
            }
        }
        return "https://localhost";
    }

    private void cacheParentSlotIfAvailable(WebView view) {
        if (view == null) return;
        if (view.getLayoutParams() != null) {
            cachedWebViewLayoutParams = view.getLayoutParams();
        }
        if (view.getParent() instanceof ViewGroup) {
            ViewGroup parent = (ViewGroup) view.getParent();
            parent.setBackgroundColor(DARK_SHOWCASE_BG);
            parent.setKeepScreenOn(true);
            cachedWebViewParent = parent;
            cachedWebViewIndex = Math.max(0, parent.indexOfChild(view));
        }
    }

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void load() {
        ensureBlackbox();
        ensureSurfaceDetector();

        // BridgeActivity.setContentView() biter bitmez (WebView 0. karesinden ÖNCE)
        // yerel Android kur tablosu kalkanını devreye al!
        recoveryStartedElapsedMs = SystemClock.elapsedRealtime();
        installNativeShowcaseShield();
        showNativeShowcaseShield(0L);

        WebView preLoadWebView = findViewById(com.getcapacitor.android.R.id.webview);
        if (preLoadWebView != null) {
            activeWebView = preLoadWebView;
            cacheParentSlotIfAvailable(preLoadWebView);
            configureWebViewSurface(preLoadWebView);
            preLoadWebView.getSettings().setJavaScriptEnabled(true);
            if (tvApkUpdater == null) {
                tvApkUpdater = new TvApkUpdater(this);
            }
            tvApkUpdater.attachToWebView(preLoadWebView);
        }
        if (tvWebBundleUpdater == null) {
            tvWebBundleUpdater = new TvWebBundleUpdater(this);
        }
        String bootSlotAction = tvWebBundleUpdater.applyBootSlotBeforeBridgeLoad();
        ensureBlackbox().recordEvent("WEB_OTA_BOOT", bootSlotAction, activeSoftwareLayer);
        super.load();
        if (nativeShieldView != null) {
            nativeShieldView.bringToFront();
        }
        attachWebViewSurvivalShield();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        try {
            SplashScreen.installSplashScreen(this);
        } catch (Exception ignored) {
        }
        getWindow().setBackgroundDrawable(new ColorDrawable(DARK_SHOWCASE_BG));
        super.onCreate(savedInstanceState);

        View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(DARK_SHOWCASE_BG);
        decorView.setKeepScreenOn(true);

        installNativeShowcaseShield();
        showNativeShowcaseShield(0L);

        assertTvDisplayAndPowerShield();
        applyImmersiveFullscreen();
        registerTvPowerAndDreamShield();

        if (tvApkUpdater == null) {
            tvApkUpdater = new TvApkUpdater(this);
        }
        tvApkUpdater.scheduleSilentStartupPrefetch();
        if (tvWebBundleUpdater == null) {
            tvWebBundleUpdater = new TvWebBundleUpdater(this);
        }
        tvWebBundleUpdater.scheduleBackgroundChecks();
        attachWebViewSurvivalShield();
        registerTvRemoteBackGuard();

        ensureBlackbox().recordEvent(
                "APP_BOOT",
                "Kurmatik TV baslatildi (bootIntent=" + isBootLaunchIntent(getIntent()) + ")",
                activeSoftwareLayer
        );
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        assertTvDisplayAndPowerShield();
    }

    private boolean isBootLaunchIntent(Intent intent) {
        return intent != null && intent.getBooleanExtra(BootReceiver.EXTRA_BOOT_LAUNCH, false);
    }

    private void registerTvPowerAndDreamShield() {
        if (powerReceiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter();
            filter.addAction(Intent.ACTION_DREAMING_STARTED);
            filter.addAction(Intent.ACTION_SCREEN_ON);
            filter.addAction(Intent.ACTION_TIME_CHANGED);
            filter.addAction(Intent.ACTION_TIMEZONE_CHANGED);
            ContextCompat.registerReceiver(
                    this,
                    tvPowerAndDreamReceiver,
                    filter,
                    ContextCompat.RECEIVER_NOT_EXPORTED
            );
            powerReceiverRegistered = true;
        } catch (Throwable t) {
            Log.w(TAG, "DreamService/ScreenOn alıcısı kaydedilemedi: " + t.getMessage());
        }
    }

    private void unregisterTvPowerAndDreamShield() {
        if (!powerReceiverRegistered) return;
        powerReceiverRegistered = false;
        try {
            unregisterReceiver(tvPowerAndDreamReceiver);
        } catch (Throwable ignored) {
        }
    }

    private void installNativeShowcaseShield() {
        if (nativeShieldView != null) return;
        View content = findViewById(android.R.id.content);
        if (!(content instanceof ViewGroup)) return;

        ViewGroup rootGroup = (ViewGroup) content;
        rootGroup.setBackgroundColor(DARK_SHOWCASE_BG);
        rootGroup.setKeepScreenOn(true);

        NativeShowcaseShieldView shield = new NativeShowcaseShieldView(this);
        FrameLayout.LayoutParams rootLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        );
        rootGroup.addView(shield, rootLp);
        nativeShieldView = shield;
    }

    private boolean isNativeShieldVisible() {
        return nativeShieldView != null && nativeShieldView.getVisibility() == View.VISIBLE;
    }

    private void showNativeShowcaseShield(long extraDelayMs) {
        installNativeShowcaseShield();
        if (nativeShieldView != null) {
            nativeShieldView.bringToFront();
            nativeShieldView.setAlpha(1f);
            nativeShieldView.setVisibility(View.VISIBLE);
        }
        watchdogHandler.removeCallbacks(loadStallRecoveryRunnable);
        watchdogHandler.postDelayed(loadStallRecoveryRunnable, Math.max(0L, extraDelayMs) + LOAD_STALL_RECOVERY_MS);
    }

    private void hideNativeShowcaseShield() {
        watchdogHandler.removeCallbacks(loadStallRecoveryRunnable);
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
        watchdogHandler.removeCallbacks(preHandoffPixelVerifyRunnable);
        if (nativeShieldView != null && nativeShieldView.getVisibility() == View.VISIBLE) {
            nativeShieldView.setVisibility(View.GONE);
        }
    }

    private void configureWebViewSurface(WebView webView) {
        if (webView == null) return;
        webView.setBackgroundColor(DARK_SHOWCASE_BG);
        webView.setKeepScreenOn(true);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        boolean useSafeSoftware = ensureBlackbox().shouldUseSafeSoftwareLayer();
        int desiredLayer = useSafeSoftware ? View.LAYER_TYPE_SOFTWARE : View.LAYER_TYPE_NONE;
        if (webView.getLayerType() != desiredLayer) {
            webView.setLayerType(desiredLayer, null);
        }
        activeSoftwareLayer = useSafeSoftware;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebViewSettings(WebView webView) {
        webView.setHorizontalScrollBarEnabled(false);
        webView.setVerticalScrollBarEnabled(false);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
    }

    private void detachAndDestroyWebView(WebView deadView) {
        if (deadView == null) return;
        cacheParentSlotIfAvailable(deadView);
        bridgeWebViewReplaced = true;
        if (activeWebView == deadView) {
            activeWebView = null;
        }
        if (tvApkUpdater != null) {
            tvApkUpdater.detachFromWebView(deadView);
        }
        try {
            deadView.setVisibility(View.GONE);
        } catch (Throwable ignored) {
        }
        try {
            if (deadView.getParent() instanceof ViewGroup) {
                ((ViewGroup) deadView.getParent()).removeView(deadView);
            }
        } catch (Throwable ignored) {
        }
        try {
            deadView.stopLoading();
        } catch (Throwable ignored) {
        }
        try {
            deadView.removeAllViews();
            deadView.destroy();
        } catch (Throwable ignored) {
        }
    }

    /**
     * Donanım Düzeyinde Görsel Yüzey Sağlığı Denetimi (PixelCopy):
     * onRenderProcessGone tetiklenmediği ve DOM'da #root dolu olduğu halde Mali GPU sürücüsü /
     * EGL_CONTEXT_LOST yüzünden ekran düz beyaz, düz siyah veya çizimsiz arka plan olarak
     * kilitlenmişse yakalar ve yerel kalkan altında WebView'ı güvenli modda tazeler.
     */
    private void verifyVisualSurfaceHealth() {
        if (isFinishing() || isDestroyed() || !isActivityStarted || !isActivityResumed) return;
        if (!hasWindowFocus() || !isDisplayInteractive() || isNativeShieldVisible()) return;
        if (!initialLoadCompleted || mainFrameErrorPending) return;

        final WebView wv = getActiveWebView();
        if (wv == null) return;

        ensureSurfaceDetector().inspectWindowSurface(this, wv, result -> {
            if (isFinishing() || isDestroyed() || !isActivityStarted || !isActivityResumed) return;
            if (!hasWindowFocus() || !isDisplayInteractive() || isNativeShieldVisible()) return;

            ensureBlackbox().updatePixelHealth(result.summary);

            if (result.isHealthy() || result.verdict == VisualSurfaceHealthDetector.Verdict.CAPTURE_ERROR) {
                if (result.isHealthy()) {
                    surfaceAnomalyStrikeCount = 0;
                    consecutiveSurfaceRecoveries = 0;
                }
                return;
            }

            long nowElapsed = SystemClock.elapsedRealtime();
            if (nowElapsed < surfaceRebuildCooldownUntilMs) {
                return;
            }

            // LAYER_TYPE_SOFTWARE zaten aktifken PixelCopy siyah/düz döndüyse önce WebView iç çizimini doğrula
            // (OEM HWComposer katman uyumsuzluğunda sağlıklı yazılım WebView'ını gereksiz yıkmayı engeller!)
            if (activeSoftwareLayer && result.verdict != VisualSurfaceHealthDetector.Verdict.LOCKED_WHITE) {
                ensureSurfaceDetector().inspectWebViewInternalDraw(wv, internalRes -> {
                    if (isFinishing() || isDestroyed() || !isActivityStarted || !isActivityResumed) return;
                    if (internalRes.isHealthy()) {
                        surfaceAnomalyStrikeCount = 0;
                        consecutiveSurfaceRecoveries = 0;
                        ensureBlackbox().updatePixelHealth("SW_INTERNAL_" + internalRes.summary);
                        return;
                    }
                    handleConfirmedSurfaceAnomalyStrike(result);
                });
                return;
            }

            handleConfirmedSurfaceAnomalyStrike(result);
        });
    }

    private void handleConfirmedSurfaceAnomalyStrike(VisualSurfaceHealthDetector.AnalysisResult result) {
        surfaceAnomalyStrikeCount++;
        long retryDelayMs = (result.verdict == VisualSurfaceHealthDetector.Verdict.LOCKED_WHITE) ? 350L : 1_200L;
        Log.w(TAG, "Görsel yüzey anomalisi tespit edildi (strike=" + surfaceAnomalyStrikeCount + "): " + result.summary);
        if (surfaceAnomalyStrikeCount == 1) {
            watchdogHandler.removeCallbacks(postHandoffWindowSurfaceCheckRunnable);
            watchdogHandler.postDelayed(postHandoffWindowSurfaceCheckRunnable, retryDelayMs);
            return;
        }

        surfaceAnomalyStrikeCount = 0;
        consecutiveSurfaceRecoveries++;
        long nowElapsed = SystemClock.elapsedRealtime();
        lastCrashOrLockElapsedMs = nowElapsed;
        ensureBlackbox().incrementSurfaceLockCount();
        ensureBlackbox().persistForceSafeSoftwareRaster(true);

        boolean safeLayerAlreadyMaxed = activeSoftwareLayer || !ensureBlackbox().shouldUseSafeSoftwareLayer();
        if (consecutiveSurfaceRecoveries > 3 && safeLayerAlreadyMaxed) {
            surfaceRebuildCooldownUntilMs = nowElapsed + SURFACE_REBUILD_COOLDOWN_MS;
            ensureBlackbox().recordEvent(
                    "SURFACE_REBUILD_COOLDOWN",
                    "3 ardisik yuzey onarimi sonrasi 10dk soguma (ROM PixelCopy kisiti): " + result.summary,
                    activeSoftwareLayer
            );
            return;
        }

        ensureBlackbox().recordEvent(
                "SURFACE_ZOMBIE_LOCK",
                (result.verdict == VisualSurfaceHealthDetector.Verdict.LOCKED_WHITE
                        ? "Beyaz GL tampon kilidi: "
                        : "Siyah/olu GPU yuzeyi: ") + result.summary,
                activeSoftwareLayer
        );
        showNativeShowcaseShield(0L);
        recoverWebViewInPlace("SURFACE_" + result.verdict.name());
    }

    private void verifyDomHeartbeat() {
        if (!isDisplayInteractive() || !isActivityResumed || !hasWindowFocus()) {
            watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
            return;
        }
        final WebView wv = getActiveWebView();
        if (wv == null || !initialLoadCompleted) {
            emptyDomStrikeCount++;
            Log.w(TAG, "DOM kalp atışı: WebView hazır değil (strike=" + emptyDomStrikeCount + ")");
            if (emptyDomStrikeCount >= 2) {
                emptyDomStrikeCount = 0;
                ensureBlackbox().recordEvent("DOM_NOT_READY", "WebView 2x30sn icinde hazir olmadi", activeSoftwareLayer);
                recoverWebViewInPlace("DOM_NOT_READY");
            }
            return;
        }

        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
        watchdogHandler.postDelayed(domHeartbeatTimeoutRunnable, HEARTBEAT_CALLBACK_TIMEOUT_MS);

        try {
            wv.evaluateJavascript(
                    "(function(){var r=document.getElementById('root');return (r&&r.childElementCount>0&&r.offsetHeight>80)?'ok':'empty';})()",
                    result -> {
                        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
                        if (isFinishing() || isDestroyed() || !isActivityStarted || !isDisplayInteractive()) return;
                        if (result != null && result.contains("ok")) {
                            emptyDomStrikeCount = 0;
                        } else {
                            emptyDomStrikeCount++;
                            Log.w(TAG, "DOM kalp atışı boş döndü (strike=" + emptyDomStrikeCount + ")");
                            if (emptyDomStrikeCount >= 2) {
                                emptyDomStrikeCount = 0;
                                initialLoadCompleted = false;
                                mainFrameErrorPending = false;
                                mainFrameRetryCount = 0;
                                recoveryStartedElapsedMs = SystemClock.elapsedRealtime();
                                ensureBlackbox().recordEvent("DOM_EMPTY_RELOAD", "#root bosaldigi icin yerel kalkan altinda tazeleniyor", activeSoftwareLayer);
                                showNativeShowcaseShield(0L);
                                resumeWebViewSafely(wv);
                                wv.loadUrl(resolveLocalAppUrl());
                            }
                        }
                    }
            );
        } catch (Throwable t) {
            watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
            Log.w(TAG, "DOM kalp atışı kontrolü başarısız: " + t.getMessage());
        }
    }

    private void registerTvRemoteBackGuard() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (isFinishing() || isDestroyed()) return;
                WebView webView = getActiveWebView();
                if (webView == null) {
                    confirmOrExitShowcase();
                    return;
                }

                String script = "(typeof window.__kurmatikHandleBack === 'function') ? window.__kurmatikHandleBack() : 'at_root'";
                try {
                    webView.evaluateJavascript(script, result -> {
                        if (isFinishing() || isDestroyed()) return;
                        if (result != null && result.contains("handled")) {
                            lastRootBackPressElapsedMs = 0L;
                            return;
                        }
                        confirmOrExitShowcase();
                    });
                } catch (Throwable t) {
                    confirmOrExitShowcase();
                }
            }
        });
    }

    private void confirmOrExitShowcase() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastRootBackPressElapsedMs <= BACK_EXIT_CONFIRM_WINDOW_MS) {
            lastRootBackPressElapsedMs = 0L;
            lastForegroundActiveElapsedMs = 0L;
            finish();
        } else {
            lastRootBackPressElapsedMs = now;
            Toast.makeText(
                    this,
                    "Uygulamadan çıkmak için GERİ tuşuna tekrar basın",
                    Toast.LENGTH_SHORT
            ).show();
        }
    }

    private void cancelPendingRecoveryRunnables() {
        watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
        watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
        watchdogHandler.removeCallbacks(preHandoffPixelVerifyRunnable);
        watchdogHandler.removeCallbacks(postHandoffWindowSurfaceCheckRunnable);
        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
    }

    private void rescheduleShieldChecksIfVisible() {
        if (!isNativeShieldVisible() || isRecoveringInPlace || mainFrameErrorPending) return;
        watchdogHandler.removeCallbacks(loadStallRecoveryRunnable);
        watchdogHandler.postDelayed(loadStallRecoveryRunnable, LOAD_STALL_RECOVERY_MS);
        if (initialLoadCompleted) {
            preHandoffVerifyAttempt = 0;
            watchdogHandler.removeCallbacks(preHandoffPixelVerifyRunnable);
            watchdogHandler.postDelayed(preHandoffPixelVerifyRunnable, 120L);
        } else {
            scheduleDomReadyCurtainCheck(120L);
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        isActivityStarted = true;
        assertTvDisplayAndPowerShield();
        attachWebViewSurvivalShield();

        if (pendingWebOtaApplyOnStart) {
            pendingWebOtaApplyOnStart = false;
            watchdogHandler.post(this::applyPendingWebBundleInPlace);
        } else if (needsWebViewRecoveryOnStart || (bridgeWebViewReplaced && activeWebView == null)) {
            needsWebViewRecoveryOnStart = false;
            showNativeShowcaseShield(0L);
            watchdogHandler.post(() -> recoverWebViewInPlace("ON_START_PENDING"));
        } else {
            resumeWebViewSafely(getActiveWebView());
            rescheduleShieldChecksIfVisible();
        }

        if (tvWebBundleUpdater != null) {
            tvWebBundleUpdater.resumeBackgroundChecks();
        }

        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.postDelayed(screenWatchdog, WATCHDOG_INTERVAL_MS);
    }

    @Override
    public void onResume() {
        super.onResume();
        isActivityResumed = true;
        lastForegroundActiveElapsedMs = SystemClock.elapsedRealtime();

        assertTvDisplayAndPowerShield();
        applyImmersiveFullscreen();
        resumeWebViewSafely(getActiveWebView());

        if (pendingWebOtaApplyOnStart) {
            pendingWebOtaApplyOnStart = false;
            watchdogHandler.post(this::applyPendingWebBundleInPlace);
        } else if (needsWebViewRecoveryOnStart || (bridgeWebViewReplaced && activeWebView == null)) {
            needsWebViewRecoveryOnStart = false;
            showNativeShowcaseShield(0L);
            watchdogHandler.post(() -> recoverWebViewInPlace("ON_RESUME_PENDING"));
        } else if (isNativeShieldVisible()) {
            rescheduleShieldChecksIfVisible();
        } else if (initialLoadCompleted) {
            watchdogHandler.removeCallbacks(postHandoffWindowSurfaceCheckRunnable);
            watchdogHandler.postDelayed(postHandoffWindowSurfaceCheckRunnable, 900L);
        }

        if (tvApkUpdater != null) {
            tvApkUpdater.onActivityResumed();
        }

        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.postDelayed(screenWatchdog, WATCHDOG_INTERVAL_MS);
    }

    @Override
    public void onPause() {
        if (isActivityResumed) {
            lastForegroundActiveElapsedMs = SystemClock.elapsedRealtime();
        }
        isActivityResumed = false;
        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
        super.onPause();
        // TV üzerinde yarı saydam sistem bildirimleri (ses çubuğu, kumanda pili, Wi-Fi uyarısı, HDMI-CEC)
        // onPause() tetiklerken vitrin arkada %100 görünür kalır; WebView çizimi ve zamanlayıcıları durdurulmaz!
        if (isActivityStarted && isDisplayInteractive()) {
            resumeWebViewSafely(getActiveWebView());
        }
    }

    @Override
    public void onStop() {
        isActivityStarted = false;
        isActivityResumed = false;
        if (tvWebBundleUpdater != null) {
            tvWebBundleUpdater.pauseBackgroundChecks();
        }
        watchdogHandler.removeCallbacks(screenWatchdog);
        cancelPendingRecoveryRunnables();
        watchdogHandler.removeCallbacks(loadStallRecoveryRunnable);
        releaseCpuWakeLock();
        releaseHighPerfWifiLock();
        super.onStop();
    }

    @Override
    public void onDetachedFromWindow() {
        try {
            super.onDetachedFromWindow();
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onDestroy() {
        isActivityStarted = false;
        isActivityResumed = false;
        unregisterTvPowerAndDreamShield();
        watchdogHandler.removeCallbacksAndMessages(null);
        if (nativeShieldView != null) {
            nativeShieldView.shutdown();
            nativeShieldView = null;
        }
        if (surfaceDetector != null) {
            surfaceDetector.shutdown();
            surfaceDetector = null;
        }
        if (tvApkUpdater != null) {
            tvApkUpdater.shutdown();
            tvApkUpdater = null;
        }
        if (tvWebBundleUpdater != null) {
            tvWebBundleUpdater.shutdown();
            tvWebBundleUpdater = null;
        }
        if (bridgeWebViewReplaced && activeWebView != null) {
            detachAndDestroyWebView(activeWebView);
        }
        releaseCpuWakeLock();
        releaseHighPerfWifiLock();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        assertTvDisplayAndPowerShield();
        if (hasFocus) {
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(getWindow().getDecorView());
            if (insets == null || insets.isVisible(WindowInsetsCompat.Type.systemBars())) {
                applyImmersiveFullscreen();
            }
            resumeWebViewSafely(getActiveWebView());
            if (!isNativeShieldVisible() && initialLoadCompleted) {
                watchdogHandler.removeCallbacks(postHandoffWindowSurfaceCheckRunnable);
                watchdogHandler.postDelayed(postHandoffWindowSurfaceCheckRunnable, 750L);
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        boolean isForegroundLowRam = level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
                && level < ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN;
        boolean isBackgroundTrim = !isActivityStarted && level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND;
        if (isForegroundLowRam || isBackgroundTrim) {
            ensureBlackbox().recordEvent(
                    "TRIM_MEMORY",
                    "Seviye=" + TvBlackbox.trimMemoryLevelToName(level) + ", WebView RAM onbellegi tahliye ediliyor",
                    activeSoftwareLayer
            );
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                WebView wv = getActiveWebView();
                if (wv != null) {
                    try {
                        wv.clearCache(false);
                        Log.i(TAG, "Düşük RAM koruması: WebView bellek önbelleği temizlendi (level=" + level + ")");
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    private void scheduleMainFrameErrorReload(WebView view, String reason) {
        if (tvWebBundleUpdater != null) {
            String rb = tvWebBundleUpdater.rollbackIfUnconfirmed("MAIN_FRAME_ERROR_" + reason);
            if (rb.startsWith("ROLLED_BACK:")) {
                ensureBlackbox().recordEvent("WEB_OTA_ROLLBACK", rb, activeSoftwareLayer);
                mainFrameErrorPending = false;
                mainFrameRetryCount = 0;
                cancelPendingRecoveryRunnables();
                recoverWebViewInPlace("MAIN_FRAME_ERROR_ROLLBACK");
                return;
            }
        }
        mainFrameErrorPending = true;
        initialLoadCompleted = false;
        int idx = Math.min(mainFrameRetryCount, CRASH_BACKOFF_MS.length - 1);
        long delayMs = mainFrameRetryCount >= CRASH_BACKOFF_MS.length
                ? 8_000L
                : Math.max(1_500L, CRASH_BACKOFF_MS[idx]);
        mainFrameRetryCount++;

        ensureBlackbox().recordEvent(
                "MAIN_FRAME_ERROR",
                reason + " (deneme=" + mainFrameRetryCount + ", bekleme=" + delayMs + "ms)",
                activeSoftwareLayer
        );
        Log.w(TAG, "Ana çerçeve yükleme hatası (" + reason + ", deneme=" + mainFrameRetryCount
                + "), " + delayMs + "ms sonra yerel kalkan altında vitrin kurtarılıyor...");
        if (view != null) {
            view.setBackgroundColor(DARK_SHOWCASE_BG);
        }
        recoveryStartedElapsedMs = SystemClock.elapsedRealtime();
        // Kalkanı göster ama tekrar eden hatalarda 22 sn geri-dönüş sayacını sonsuza dek öteleme!
        if (!isNativeShieldVisible() || mainFrameRetryCount == 1) {
            showNativeShowcaseShield(delayMs);
        }
        watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
        watchdogHandler.postDelayed(mainFrameReloadRunnable, delayMs);
    }

    private BridgeWebViewClient createSurvivalWebViewClient(final Bridge currentBridge) {
        final int expectedGen = webViewGeneration;
        return new BridgeWebViewClient(currentBridge) {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (expectedGen != webViewGeneration) return;
                if (isTrustedShowcaseUrl(url)) {
                    mainFrameErrorPending = false;
                }
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                if (expectedGen != webViewGeneration) return;
                if (isTrustedShowcaseUrl(url) && !mainFrameErrorPending) {
                    if (tvApkUpdater != null) {
                        tvApkUpdater.setLastMainFrameUrl(url);
                    }
                    scheduleDomReadyCurtainCheck(80L);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (expectedGen != webViewGeneration) return;
                if (isTrustedShowcaseUrl(url) && !mainFrameErrorPending) {
                    if (tvApkUpdater != null) {
                        tvApkUpdater.setLastMainFrameUrl(url);
                    }
                    initialLoadCompleted = true;
                    mainFrameRetryCount = 0;
                    emptyDomStrikeCount = 0;
                    scheduleDomReadyCurtainCheck(60L);
                }
            }

            @Override
            @TargetApi(Build.VERSION_CODES.O)
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (expectedGen != webViewGeneration) return true;
                boolean didCrash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null && detail.didCrash();
                int priorityAtExit = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null)
                        ? detail.rendererPriorityAtExit()
                        : -1;

                long nowElapsed = SystemClock.elapsedRealtime();
                if (nowElapsed - lastCrashOrLockElapsedMs > BACKOFF_RESET_UPTIME_MS) {
                    backoffStepCount = 0;
                }
                lastCrashOrLockElapsedMs = nowElapsed;

                int idx = Math.min(backoffStepCount, CRASH_BACKOFF_MS.length - 1);
                long delayMs = CRASH_BACKOFF_MS[idx];
                backoffStepCount++;

                // Oturum çökme sayacı 90 saniye sonra ASLA sıfırlanmaz; <=1080p TV'de kalıcı güvenli çizim modunu kilitler!
                if (tvWebBundleUpdater != null) {
                    String rb = tvWebBundleUpdater.rollbackIfUnconfirmed("RENDER_PROCESS_GONE");
                    if (rb.startsWith("ROLLED_BACK:")) {
                        ensureBlackbox().recordEvent("WEB_OTA_ROLLBACK", rb, activeSoftwareLayer);
                    }
                }
                int totalSessionCrashes = ensureBlackbox().incrementSessionCrashCount();
                ensureBlackbox().persistForceSafeSoftwareRaster(true);
                ensureBlackbox().recordEvent(
                        "RENDER_PROCESS_GONE",
                        "didCrash=" + didCrash + ", priority=" + priorityAtExit
                                + ", oturumCokme=" + totalSessionCrashes + ", bekleme=" + delayMs + "ms",
                        activeSoftwareLayer
                );

                Log.e(TAG, "WebView alt süreci sonlandı (didCrash=" + didCrash
                        + ", oturumToplam=" + totalSessionCrashes
                        + ", bekleme=" + delayMs + "ms)");

                recoveryStartedElapsedMs = nowElapsed;
                showNativeShowcaseShield(delayMs);
                initialLoadCompleted = false;
                detachAndDestroyWebView(view);

                if (!isActivityStarted) {
                    needsWebViewRecoveryOnStart = true;
                } else {
                    watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
                    watchdogHandler.postDelayed(inPlaceRecoveryRunnable, delayMs);
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (expectedGen != webViewGeneration) return;
                if (request == null || !request.isForMainFrame()) return;

                int errCode = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && error != null)
                        ? error.getErrorCode()
                        : WebViewClient.ERROR_UNKNOWN;
                if (errCode == -999) return;

                scheduleMainFrameErrorReload(view, "errCode=" + errCode);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (expectedGen != webViewGeneration) return;
                if (request == null || !request.isForMainFrame() || errorResponse == null) return;
                int status = errorResponse.getStatusCode();
                if (status >= 400) {
                    scheduleMainFrameErrorReload(view, "HTTP " + status);
                }
            }
        };
    }

    /**
     * Activity.recreate() çağırmadan (pencereyi ve HDMI EDID sinyalini yıkmadan) ölü WebView'ı
     * yerel Android canlı kur tablosu kalkanı (NativeShowcaseShieldView) altında taze bir
     * CapacitorWebView + tüm eklentileri yüklenmiş taze Bridge ile yerinde yeniden inşa eder.
     */
    void triggerImmediateWebBundleUpdate() {
        if (tvWebBundleUpdater == null) {
            tvWebBundleUpdater = new TvWebBundleUpdater(this);
        }
        tvWebBundleUpdater.checkRemoteManifestAsync(true);
    }

    void applyPendingWebBundleInPlace() {
        if (isFinishing() || isDestroyed() || tvWebBundleUpdater == null) return;
        if (!isActivityStarted || isRecoveringInPlace) {
            pendingWebOtaApplyOnStart = true;
            return;
        }
        String action = tvWebBundleUpdater.applyBootSlotBeforeBridgeLoad();
        if (action != null && action.startsWith("PROMOTED_PENDING:")) {
            ensureBlackbox().recordEvent("WEB_OTA_APPLY", action, activeSoftwareLayer);
            recoverWebViewInPlace("WEB_OTA_APPLY");
        }
    }

    private void recoverWebViewInPlace(String triggerReason) {
        if (isFinishing() || isDestroyed() || isRecoveringInPlace) return;
        isRecoveringInPlace = true;
        webViewGeneration++;
        cancelPendingRecoveryRunnables();
        emptyDomStrikeCount = 0;
        preHandoffVerifyAttempt = 0;
        domReadyPollStep = 0;
        mainFrameRetryCount = 0;
        if (triggerReason == null || !triggerReason.startsWith("PRE_HANDOFF_")) {
            preHandoffRecoveryStreak = 0;
        }

        try {
        recoveryStartedElapsedMs = SystemClock.elapsedRealtime();
        showNativeShowcaseShield(0L);

        if (activeWebView != null) {
            detachAndDestroyWebView(activeWebView);
        }

        ViewGroup parentGroup = cachedWebViewParent;
        ViewGroup.LayoutParams layoutParams = cachedWebViewLayoutParams != null
                ? cachedWebViewLayoutParams
                : new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                );
        int insertIndex = cachedWebViewIndex;

        if (parentGroup == null) {
            View content = findViewById(android.R.id.content);
            if (content instanceof ViewGroup) {
                parentGroup = (ViewGroup) content;
                for (int i = parentGroup.getChildCount() - 1; i >= 0; i--) {
                    View child = parentGroup.getChildAt(i);
                    if (child != nativeShieldView) {
                        parentGroup.removeViewAt(i);
                    }
                }
                insertIndex = 0;
            }
        }
        if (parentGroup == null) return;

        try {
            WebView freshWebView;
            try {
                freshWebView = new CapacitorWebView(this, null);
            } catch (Throwable ignored) {
                freshWebView = new WebView(this);
            }
            freshWebView.setId(com.getcapacitor.android.R.id.webview);
            configureWebViewSurface(freshWebView);
            configureWebViewSettings(freshWebView);

            int safeIndex = Math.min(insertIndex, parentGroup.getChildCount());
            parentGroup.addView(freshWebView, safeIndex, layoutParams);
            if (nativeShieldView != null) {
                nativeShieldView.bringToFront();
            }

            if (tvApkUpdater == null) {
                tvApkUpdater = new TvApkUpdater(this);
            }
            tvApkUpdater.attachToWebView(freshWebView);

            Bridge oldBridge = this.bridge;
            boolean rebuiltFullBridge = false;
            try {
                List<Class<? extends Plugin>> allPlugins = new ArrayList<>(initialPlugins);
                try {
                    PluginManager loader = new PluginManager(getAssets());
                    allPlugins.addAll(loader.loadPluginClasses());
                } catch (PluginLoadException ignored) {
                }

                // KRİTİK SIRA: Yalnızca freshBridge hatasız oluştuktan SONRA oldBridge kapatılır;
                // aksi halde Google Play arka plan WebView güncellemesi sırasında create() hata fırlatırsa
                // yedekteki oldBridge ölü HandlerThread ile kalırdı!
                Bridge freshBridge = new Bridge.Builder(this)
                        .addPlugins(allPlugins)
                        .setConfig(config)
                        .create();
                this.bridge = freshBridge;
                freshBridge.setWebViewClient(createSurvivalWebViewClient(freshBridge));
                rebuiltFullBridge = true;

                if (oldBridge != null && oldBridge != freshBridge) {
                    try {
                        oldBridge.onStop();
                    } catch (Throwable ignored) {
                    }
                    try {
                        oldBridge.onDestroy();
                    } catch (Throwable ignored) {
                    }
                }

                if (isActivityStarted) {
                    try {
                        freshBridge.onStart();
                    } catch (Throwable ignored) {
                    }
                }
                if (isActivityResumed) {
                    try {
                        freshBridge.getApp().fireStatusChange(true);
                        freshBridge.onResume();
                    } catch (Throwable ignored) {
                    }
                }
            } catch (Throwable bridgeErr) {
                Log.w(TAG, "Tam Bridge yeniden inşası yedeğe devredildi: " + bridgeErr.getMessage());
                if (oldBridge != null) {
                    if (freshWebView instanceof CapacitorWebView) {
                        ((CapacitorWebView) freshWebView).setBridge(oldBridge);
                    }
                    freshWebView.setWebChromeClient(new BridgeWebChromeClient(oldBridge));
                    freshWebView.setWebViewClient(createSurvivalWebViewClient(oldBridge));
                }
            }

            activeWebView = freshWebView;
            bridgeWebViewReplaced = true;
            crashGuardAttached = true;
            initialLoadCompleted = false;
            mainFrameErrorPending = false;
            surfaceAnomalyStrikeCount = 0;
            resumeWebViewSafely(freshWebView);
            if (!rebuiltFullBridge) {
                freshWebView.loadUrl(resolveLocalAppUrl());
            }

            int recNum = ensureBlackbox().incrementSessionRecoveryCount();
            ensureBlackbox().recordEvent(
                    "WEBVIEW_RECOVERED",
                    "Tetikleyici=" + triggerReason + ", kurulum=#" + recNum + ", fullBridge=" + rebuiltFullBridge,
                    activeSoftwareLayer
            );
            Log.i(TAG, "WebView yerinde (in-place, fullBridge=" + rebuiltFullBridge
                    + ", layer=" + getActiveRasterModeLabel() + ") başarıyla kurtarıldı.");
        } catch (Throwable t) {
            Log.e(TAG, "Yerinde WebView kurtarma geçici hatası (3 sn sonra tekrar denenecek): " + t.getMessage());
            ensureBlackbox().recordEvent("RECOVERY_RETRY", t.getClass().getSimpleName() + ": " + t.getMessage(), activeSoftwareLayer);
            showNativeShowcaseShield(3_000L);
            watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
            watchdogHandler.postDelayed(inPlaceRecoveryRunnable, 3_000L);
        }
        } finally {
            isRecoveringInPlace = false;
        }
    }

    private void attachWebViewSurvivalShield() {
        if (crashGuardAttached) return;
        final Bridge currentBridge = getBridge();
        if (currentBridge == null || currentBridge.getWebView() == null) return;

        final WebView webView = currentBridge.getWebView();
        activeWebView = webView;
        cacheParentSlotIfAvailable(webView);
        configureWebViewSurface(webView);
        configureWebViewSettings(webView);

        if (tvApkUpdater == null) {
            tvApkUpdater = new TvApkUpdater(this);
        }
        tvApkUpdater.attachToWebView(webView);

        currentBridge.setWebViewClient(createSurvivalWebViewClient(currentBridge));
        if (nativeShieldView != null) {
            nativeShieldView.bringToFront();
        }
        crashGuardAttached = true;
    }

    @SuppressWarnings("deprecation")
    private void assertTvDisplayAndPowerShield() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            }
            getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                            | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                            | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                            | WindowManager.LayoutParams.FLAG_ALLOW_LOCK_WHILE_SCREEN_ON
            );
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            if (lp != null && lp.screenBrightness == 0f) {
                lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                getWindow().setAttributes(lp);
            }
            View decorView = getWindow().getDecorView();
            if (decorView != null) {
                decorView.setKeepScreenOn(true);
            }
        } catch (Throwable ignored) {
        }
        ensureCpuWakeLock();
        ensureHighPerfWifiLock();
    }

    @SuppressWarnings("deprecation")
    private void pulseScreenWakeFromDream() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock dreamBreaker = pm.newWakeLock(
                        PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                        "Kurmatik::TvDreamBreaker"
                );
                dreamBreaker.setReferenceCounted(false);
                dreamBreaker.acquire(3_000L);
            }
        } catch (Throwable ignored) {
        }
    }

    private void ensureCpuWakeLock() {
        try {
            if (cpuWakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    cpuWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Kurmatik::TvShiftWakeLock");
                    cpuWakeLock.setReferenceCounted(false);
                }
            }
            if (cpuWakeLock != null) {
                cpuWakeLock.acquire(14 * 60 * 60 * 1000L);
            }
        } catch (Exception e) {
            Log.w(TAG, "WakeLock alınamadı (FLAG_KEEP_SCREEN_ON devrede): " + e.getMessage());
        }
    }

    private void releaseCpuWakeLock() {
        try {
            if (cpuWakeLock != null && cpuWakeLock.isHeld()) {
                cpuWakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    private void ensureHighPerfWifiLock() {
        try {
            if (highPerfWifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int lockMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                            ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                            : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    highPerfWifiLock = wm.createWifiLock(lockMode, "Kurmatik::TvRealtimeWifiLock");
                    highPerfWifiLock.setReferenceCounted(false);
                }
            }
            if (highPerfWifiLock != null && !highPerfWifiLock.isHeld()) {
                highPerfWifiLock.acquire();
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseHighPerfWifiLock() {
        try {
            if (highPerfWifiLock != null && highPerfWifiLock.isHeld()) {
                highPerfWifiLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveFullscreen() {
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            View decorView = getWindow().getDecorView();
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), decorView);
            if (controller != null) {
                controller.hide(WindowInsetsCompat.Type.systemBars());
                controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R && decorView != null) {
                decorView.setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                );
            }
        } catch (Exception e) {
            Log.w(TAG, "Tam ekran uygulanamadı: " + e.getMessage());
        }
    }
}
