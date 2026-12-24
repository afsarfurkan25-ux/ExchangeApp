package com.kurmatik.exchangeapp;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Kurmatik Exchange — Android TV 08:00-20:00 (ve 7/24) Kesintisiz Vitrin Koruma Motoru
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "KurmatikTV";
    private static final int DARK_SHOWCASE_BG = Color.parseColor("#0A0E1A");
    private static final long WATCHDOG_INTERVAL_MS = 300_000L; // 5 dakika
    private static final long BACK_EXIT_CONFIRM_WINDOW_MS = 2_500L;
    private static final long[] CRASH_BACKOFF_MS = {500L, 2_000L, 5_000L, 15_000L, 30_000L};

    // Çökme fırtınasını (sonsuz recreate döngüsünü) önleyen statik geri çekilme sayacı
    private static int consecutiveCrashCount = 0;
    private static long lastCrashElapsedMs = 0L;

    private PowerManager.WakeLock cpuWakeLock;
    private TvApkUpdater tvApkUpdater;
    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private boolean crashGuardAttached = false;
    private boolean isActivityResumed = false;
    private boolean needsRecreateOnResume = false;
    private volatile boolean initialLoadCompleted = false;
    private int mainFrameRetryCount = 0;
    private long lastRootBackPressElapsedMs = 0L;

    private final Runnable screenWatchdog = new Runnable() {
        @Override
        public void run() {
            if (!isFinishing() && !isDestroyed() && isActivityResumed) {
                // 60 saniyeden uzun stabil çalışmada çökme sayacını sıfırla
                if (consecutiveCrashCount > 0 && (SystemClock.elapsedRealtime() - lastCrashElapsedMs) > 60_000L) {
                    consecutiveCrashCount = 0;
                }
                mainFrameRetryCount = 0;
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                // Her 5 dakikada WindowInsets sistem çubuğu çağrısı yaparak 100vh zıplaması (git-gel) tetikleme!
                ensureCpuWakeLock();
                watchdogHandler.postDelayed(this, WATCHDOG_INTERVAL_MS);
            }
        }
    };

    private final Runnable recreateRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed()) return;
            if (!isActivityResumed) {
                // Gece TV kumandadan standby'a alındığında arka planda recreate() çağırıp
                // setTurnScreenOn(true) ile kapalı TV ekranını uyandırma; sabah açılışa ertele.
                needsRecreateOnResume = true;
                return;
            }
            recreate();
        }
    };

    private final Runnable mainFrameReloadRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityResumed) return;
            Bridge currentBridge = getBridge();
            if (currentBridge != null && currentBridge.getWebView() != null) {
                String targetUrl = currentBridge.getAppUrl();
                if (targetUrl == null || targetUrl.isEmpty()) {
                    targetUrl = currentBridge.getLocalUrl();
                }
                currentBridge.getWebView().loadUrl(targetUrl != null ? targetUrl : "https://localhost");
            }
        }
    };

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void load() {
        // WebView.loadUrl() çağrılmadan ÖNCE JS arayüzünü bağla (soğuk açılışta race condition'ı sıfırlar)
        WebView preLoadWebView = findViewById(com.getcapacitor.android.R.id.webview);
        if (preLoadWebView != null) {
            preLoadWebView.setBackgroundColor(DARK_SHOWCASE_BG);
            preLoadWebView.getSettings().setJavaScriptEnabled(true);
            if (tvApkUpdater == null) {
                tvApkUpdater = new TvApkUpdater(this);
            }
            tvApkUpdater.attachToWebView(preLoadWebView);
        }
        super.load();
        attachWebViewSurvivalShield();
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle savedInstanceState) {
        getWindow().setBackgroundDrawable(new ColorDrawable(DARK_SHOWCASE_BG));
        super.onCreate(savedInstanceState);
        getWindow().getDecorView().setBackgroundColor(DARK_SHOWCASE_BG);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        }

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applyImmersiveFullscreen();
        if (tvApkUpdater == null) {
            tvApkUpdater = new TvApkUpdater(this);
        }
        tvApkUpdater.scheduleSilentStartupPrefetch();
        attachWebViewSurvivalShield();
        registerTvRemoteBackGuard();
    }

    private void registerTvRemoteBackGuard() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (isFinishing() || isDestroyed()) return;
                Bridge currentBridge = getBridge();
                WebView webView = currentBridge != null ? currentBridge.getWebView() : null;
                if (webView == null) {
                    confirmOrExitShowcase();
                    return;
                }

                String script = "(typeof window.__kurmatikHandleBack === 'function') ? window.__kurmatikHandleBack() : 'at_root'";
                webView.evaluateJavascript(script, result -> {
                    if (isFinishing() || isDestroyed()) return;
                    if (result != null && result.contains("handled")) {
                        lastRootBackPressElapsedMs = 0L;
                        return;
                    }
                    confirmOrExitShowcase();
                });
            }
        });
    }

    private void confirmOrExitShowcase() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastRootBackPressElapsedMs <= BACK_EXIT_CONFIRM_WINDOW_MS) {
            lastRootBackPressElapsedMs = 0L;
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

    @Override
    public void onStart() {
        super.onStart();
        attachWebViewSurvivalShield();
    }

    @Override
    public void onResume() {
        super.onResume();
        isActivityResumed = true;

        if (needsRecreateOnResume) {
            needsRecreateOnResume = false;
            watchdogHandler.post(this::recreate);
            return;
        }

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applyImmersiveFullscreen();
        ensureCpuWakeLock();
        if (tvApkUpdater != null) {
            tvApkUpdater.onActivityResumed();
        }

        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.postDelayed(screenWatchdog, WATCHDOG_INTERVAL_MS);
    }

    @Override
    public void onPause() {
        isActivityResumed = false;
        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.removeCallbacks(recreateRunnable);
        watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
        releaseCpuWakeLock();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        isActivityResumed = false;
        watchdogHandler.removeCallbacksAndMessages(null);
        if (tvApkUpdater != null) {
            tvApkUpdater.shutdown();
            tvApkUpdater = null;
        }
        releaseCpuWakeLock();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            // TV ses çubuğu (Volume OSD), HDMI bandı veya Toast kapandığında WindowInsets zaten gizliyse
            // tekrar setDecorFitsSystemWindows/hide çağırarak 100vh sarsıntısı (git-gel) yaratma! (Madde 3)
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(getWindow().getDecorView());
            if (insets != null && insets.isVisible(WindowInsetsCompat.Type.systemBars())) {
                applyImmersiveFullscreen();
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        // Ön planda açık vitrin çalışırken clearCache çağırıp font/görsel kaplamalarını düşürme (git-gel'i önler);
        // yalnızca uygulama gerçekten arka plana atılmışsa geçici RAM önbelleğini temizle.
        if (!isActivityResumed && level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || isActivityResumed) return;
                Bridge currentBridge = getBridge();
                if (currentBridge != null && currentBridge.getWebView() != null) {
                    currentBridge.getWebView().clearCache(false);
                }
            });
        }
    }

    private void attachWebViewSurvivalShield() {
        if (crashGuardAttached) return;
        final Bridge currentBridge = getBridge();
        if (currentBridge == null || currentBridge.getWebView() == null) return;

        final WebView webView = currentBridge.getWebView();
        webView.setKeepScreenOn(true);
        webView.setBackgroundColor(DARK_SHOWCASE_BG);

        // Android 8.0+ (API 26): İşletim sistemine bu WebView sürecinin ön plan TV vitrini olduğunu bildir;
        // düşük RAM'li Smart TV'lerde arka plan bellek temizleyicisinin WebView'ı öldürüp beyaz ekrana düşürmesini engeller!
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }

        if (tvApkUpdater == null) {
            tvApkUpdater = new TvApkUpdater(this);
        }
        tvApkUpdater.attachToWebView(webView);

        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        // Bridge.setWebViewClient kullanarak Capacitor'un iç referansını senkron tut
        currentBridge.setWebViewClient(new BridgeWebViewClient(currentBridge) {
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (url != null && (url.startsWith("https://localhost") || url.startsWith("http://localhost") || url.startsWith("capacitor://"))) {
                    initialLoadCompleted = true;
                    mainFrameRetryCount = 0;
                }
            }

            @Override
            @TargetApi(Build.VERSION_CODES.O)
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                boolean didCrash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null && detail.didCrash();
                long nowElapsed = SystemClock.elapsedRealtime();
                if (nowElapsed - lastCrashElapsedMs > 60_000L) {
                    consecutiveCrashCount = 0;
                }
                lastCrashElapsedMs = nowElapsed;
                int idx = Math.min(consecutiveCrashCount, CRASH_BACKOFF_MS.length - 1);
                long delayMs = CRASH_BACKOFF_MS[idx];
                consecutiveCrashCount++;

                Log.e(TAG, "WebView alt süreci sonlandı (didCrash=" + didCrash + ", deneme=" + consecutiveCrashCount + ", bekleme=" + delayMs + "ms)");

                if (!isActivityResumed) {
                    needsRecreateOnResume = true;
                } else {
                    watchdogHandler.removeCallbacks(recreateRunnable);
                    watchdogHandler.postDelayed(recreateRunnable, delayMs);
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request == null || !request.isForMainFrame()) return;
                // Yerel SPA vitrini bir kez belleğe yüklendikten sonra geçici WebView hata geri bildirimleri
                // yüzünden sayfayı ASLA kendi kendine baştan loadUrl ile yenileme! (Madde 3)
                if (initialLoadCompleted) return;

                int errCode = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && error != null)
                        ? error.getErrorCode()
                        : WebViewClient.ERROR_UNKNOWN;
                // İptal edilen navigasyonlarda (-999 / ERROR_UNKNOWN) müdahale etme
                if (errCode == -999) return;
                if (mainFrameRetryCount >= 5) return;

                int idx = Math.min(mainFrameRetryCount, CRASH_BACKOFF_MS.length - 1);
                long delayMs = Math.max(2_000L, CRASH_BACKOFF_MS[idx]);
                mainFrameRetryCount++;

                Log.w(TAG, "Ana çerçeve yükleme hatası (kod=" + errCode + "), " + delayMs + "ms sonra yerel vitrin kurtarılıyor...");
                // ASLA about:blank yükleyip ekranı beyaza/boşa düşürme; koyu tuval üzerinde doğrudan yerel vitrini yeniden yükle
                view.setBackgroundColor(DARK_SHOWCASE_BG);
                watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
                watchdogHandler.postDelayed(mainFrameReloadRunnable, delayMs);
            }
        });

        crashGuardAttached = true;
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
                // setReferenceCounted(false) ile her 5 dakikada bir 14 saatlik zaman aşımını güvenle uzatır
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

    private void applyImmersiveFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.hide(WindowInsetsCompat.Type.systemBars());
            controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        }
    }
}
