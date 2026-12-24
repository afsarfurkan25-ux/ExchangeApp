package com.kurmatik.exchangeapp;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.view.Display;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Kurmatik Exchange — Android TV 7/24 Kesintisiz Vitrin & HDMI Sinyal Koruma Motoru
 *
 * Beyaz-siyah ekran ve görüntü kaybına karşı 5 katmanlı donanım koruması:
 * 1. HDMI Yenileme Hızı Kilidi (lockHdmiDisplayMode): 0-1Hz saat ile 60Hz animasyon geçişlerinde
 *    Android TV "Match Content Frame Rate" özelliğinin HDMI sinyalini 1-3 sn kesmesini (siyah ekran) önler.
 * 2. Koyu Lacivert (#0A0E1A) Kurtarma Perdesi (recoveryCurtainView): İlk açılışta ve WebView alt süreci
 *    yenilendiğinde yalnızca gerçek DOM pikselleri çizildiğinde (onPageCommitVisible) kalkar; tek kare bile
 *    beyaz/bozuk tampon görünmez.
 * 3. Activity.recreate() YERİNE Yerinde (In-Place) WebView Kurtarma: WebView renderer çökerse veya
 *    arka planda Android System WebView güncellenirse pencereyi/HDMI yüzeyini yıkmadan yeni WebView takar.
 * 4. Yazılımsal Çizim Yedeği (LAYER_TYPE_SOFTWARE): Arızalı TV GPU sürücüsü >=2 kez çökerse donanım
 *    ivmesini otomatik devre dışı bırakıp 7/24 kesintisiz yazılımsal çizime geçer.
 * 5. DOM Kalp Atışı (Heartbeat): 5 dakikada bir #root ağacının canlı olduğunu doğrular.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "KurmatikTV";
    private static final int DARK_SHOWCASE_BG = Color.parseColor("#0A0E1A");
    private static final long WATCHDOG_INTERVAL_MS = 300_000L; // 5 dakika
    private static final long CURTAIN_FAILSAFE_MS = 2_600L;
    private static final long BACK_EXIT_CONFIRM_WINDOW_MS = 2_500L;
    private static final long[] CRASH_BACKOFF_MS = {400L, 1_500L, 4_000L, 10_000L, 25_000L};

    private static int consecutiveCrashCount = 0;
    private static long lastCrashElapsedMs = 0L;
    private static volatile boolean forceSoftwareLayer = false;

    private PowerManager.WakeLock cpuWakeLock;
    private TvApkUpdater tvApkUpdater;
    private WebView activeWebView;
    private View recoveryCurtainView;
    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private boolean crashGuardAttached = false;
    private boolean isActivityResumed = false;
    private boolean needsWebViewRecoveryOnResume = false;
    private volatile boolean initialLoadCompleted = false;
    private int mainFrameRetryCount = 0;
    private int emptyDomStrikeCount = 0;
    private long lastRootBackPressElapsedMs = 0L;

    private final Runnable hideCurtainFailsafeRunnable = new Runnable() {
        @Override
        public void run() {
            hideRecoveryCurtain();
        }
    };

    private final Runnable screenWatchdog = new Runnable() {
        @Override
        public void run() {
            if (!isFinishing() && !isDestroyed() && isActivityResumed) {
                if (consecutiveCrashCount > 0 && (SystemClock.elapsedRealtime() - lastCrashElapsedMs) > 90_000L) {
                    consecutiveCrashCount = 0;
                }
                mainFrameRetryCount = 0;
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                ensureCpuWakeLock();
                verifyDomHeartbeat();
                watchdogHandler.postDelayed(this, WATCHDOG_INTERVAL_MS);
            }
        }
    };

    private final Runnable inPlaceRecoveryRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed()) return;
            if (!isActivityResumed) {
                needsWebViewRecoveryOnResume = true;
                return;
            }
            recoverWebViewInPlace();
        }
    };

    private final Runnable mainFrameReloadRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityResumed) return;
            WebView wv = getActiveWebView();
            if (wv != null) {
                wv.setBackgroundColor(DARK_SHOWCASE_BG);
                wv.loadUrl(resolveLocalAppUrl());
            }
        }
    };

    private WebView getActiveWebView() {
        if (activeWebView != null) {
            return activeWebView;
        }
        Bridge currentBridge = getBridge();
        if (currentBridge != null && currentBridge.getWebView() != null) {
            activeWebView = currentBridge.getWebView();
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

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void load() {
        WebView preLoadWebView = findViewById(com.getcapacitor.android.R.id.webview);
        if (preLoadWebView != null) {
            activeWebView = preLoadWebView;
            configureWebViewSurface(preLoadWebView);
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
        try {
            SplashScreen.installSplashScreen(this);
        } catch (Exception ignored) {
        }
        getWindow().setBackgroundDrawable(new ColorDrawable(DARK_SHOWCASE_BG));
        super.onCreate(savedInstanceState);
        getWindow().getDecorView().setBackgroundColor(DARK_SHOWCASE_BG);

        installRecoveryCurtain();
        showRecoveryCurtain();
        lockHdmiDisplayMode();

        boolean isBootLaunch = isBootLaunchIntent(getIntent());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            if (isBootLaunch) {
                setTurnScreenOn(true);
            }
        } else {
            int flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED;
            if (isBootLaunch) {
                flags |= WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON;
            }
            getWindow().addFlags(flags);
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

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (isBootLaunchIntent(intent)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setTurnScreenOn(true);
            } else {
                //noinspection deprecation
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
            }
        }
    }

    private boolean isBootLaunchIntent(Intent intent) {
        return intent != null && intent.getBooleanExtra(BootReceiver.EXTRA_BOOT_LAUNCH, false);
    }

    /**
     * Android TV'lerde 1Hz saat ile 60Hz kayan yazı/animasyon arasında geçiş olurken
     * işletim sisteminin HDMI yenileme hızını (50Hz <-> 60Hz <-> 24Hz) değiştirip TV ekranında
     * 1-3 saniyelik siyah "Sinyal Yok / Görüntü Kaybı" oluşturmasını engeller.
     */
    @SuppressWarnings("deprecation")
    private void lockHdmiDisplayMode() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        try {
            Display display = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                display = getDisplay();
            }
            if (display == null) {
                WindowManager wm = getWindowManager();
                if (wm != null) {
                    display = wm.getDefaultDisplay();
                }
            }
            if (display == null) return;

            Display.Mode currentMode = display.getMode();
            if (currentMode != null) {
                WindowManager.LayoutParams params = getWindow().getAttributes();
                boolean updated = false;
                if (params.preferredDisplayModeId != currentMode.getModeId()) {
                    params.preferredDisplayModeId = currentMode.getModeId();
                    updated = true;
                }
                if (params.preferredRefreshRate != currentMode.getRefreshRate()) {
                    params.preferredRefreshRate = currentMode.getRefreshRate();
                    updated = true;
                }
                if (updated) {
                    getWindow().setAttributes(params);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "HDMI ekran modu sabitlenemedi: " + e.getMessage());
        }
    }

    private void installRecoveryCurtain() {
        if (recoveryCurtainView != null) return;
        View content = findViewById(android.R.id.content);
        if (!(content instanceof ViewGroup)) return;

        ViewGroup rootGroup = (ViewGroup) content;
        View curtain = new View(this);
        curtain.setBackgroundColor(DARK_SHOWCASE_BG);
        curtain.setClickable(false);
        curtain.setFocusable(false);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        );
        rootGroup.addView(curtain, lp);
        recoveryCurtainView = curtain;
    }

    private void showRecoveryCurtain() {
        installRecoveryCurtain();
        if (recoveryCurtainView != null) {
            recoveryCurtainView.bringToFront();
            recoveryCurtainView.setAlpha(1f);
            recoveryCurtainView.setVisibility(View.VISIBLE);
        }
        watchdogHandler.removeCallbacks(hideCurtainFailsafeRunnable);
        watchdogHandler.postDelayed(hideCurtainFailsafeRunnable, CURTAIN_FAILSAFE_MS);
    }

    private void hideRecoveryCurtain() {
        watchdogHandler.removeCallbacks(hideCurtainFailsafeRunnable);
        if (recoveryCurtainView != null && recoveryCurtainView.getVisibility() == View.VISIBLE) {
            recoveryCurtainView.setVisibility(View.GONE);
        }
    }

    private void configureWebViewSurface(WebView webView) {
        if (webView == null) return;
        webView.setBackgroundColor(DARK_SHOWCASE_BG);
        webView.setKeepScreenOn(true);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        if (forceSoftwareLayer) {
            webView.setLayerType(View.LAYER_TYPE_SOFTWARE, null);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebViewSettings(WebView webView) {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
    }

    private void verifyDomHeartbeat() {
        final WebView wv = getActiveWebView();
        if (wv == null || !initialLoadCompleted) return;
        try {
            wv.evaluateJavascript(
                    "(function(){var r=document.getElementById('root');return r&&r.childElementCount>0?'ok':'empty';})()",
                    result -> {
                        if (isFinishing() || isDestroyed() || !isActivityResumed) return;
                        if (result != null && result.contains("ok")) {
                            emptyDomStrikeCount = 0;
                        } else {
                            emptyDomStrikeCount++;
                            Log.w(TAG, "DOM kalp atışı boş döndü (strike=" + emptyDomStrikeCount + ")");
                            if (emptyDomStrikeCount >= 2) {
                                emptyDomStrikeCount = 0;
                                showRecoveryCurtain();
                                wv.loadUrl(resolveLocalAppUrl());
                            }
                        }
                    }
            );
        } catch (Exception e) {
            Log.w(TAG, "DOM kalp atışı kontrolü başarısız: " + e.getMessage());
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

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        lockHdmiDisplayMode();
        applyImmersiveFullscreen();
        ensureCpuWakeLock();

        if (needsWebViewRecoveryOnResume) {
            needsWebViewRecoveryOnResume = false;
            showRecoveryCurtain();
            watchdogHandler.post(this::recoverWebViewInPlace);
        }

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
        watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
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
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(getWindow().getDecorView());
            if (insets == null || insets.isVisible(WindowInsetsCompat.Type.systemBars())) {
                applyImmersiveFullscreen();
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (!isActivityResumed && level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || isActivityResumed) return;
                WebView wv = getActiveWebView();
                if (wv != null) {
                    wv.clearCache(false);
                }
            });
        }
    }

    private BridgeWebViewClient createSurvivalWebViewClient(final Bridge currentBridge) {
        return new BridgeWebViewClient(currentBridge) {
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                if (tvApkUpdater != null && url != null) {
                    tvApkUpdater.setLastMainFrameUrl(url);
                }
                hideRecoveryCurtain();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (tvApkUpdater != null && url != null) {
                    tvApkUpdater.setLastMainFrameUrl(url);
                }
                if (url != null && (url.startsWith("https://localhost") || url.startsWith("http://localhost") || url.startsWith("capacitor://"))) {
                    initialLoadCompleted = true;
                    mainFrameRetryCount = 0;
                    emptyDomStrikeCount = 0;
                }
                hideRecoveryCurtain();
            }

            @Override
            @TargetApi(Build.VERSION_CODES.O)
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                boolean didCrash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null && detail.didCrash();
                long nowElapsed = SystemClock.elapsedRealtime();
                if (nowElapsed - lastCrashElapsedMs > 90_000L) {
                    consecutiveCrashCount = 0;
                }
                lastCrashElapsedMs = nowElapsed;
                int idx = Math.min(consecutiveCrashCount, CRASH_BACKOFF_MS.length - 1);
                long delayMs = CRASH_BACKOFF_MS[idx];
                consecutiveCrashCount++;

                // 2 veya daha fazla ardışık GPU/Renderer çökmesinde arızalı TV GPU sürücüsünü devre dışı bırak
                if (consecutiveCrashCount >= 2) {
                    forceSoftwareLayer = true;
                }

                Log.e(TAG, "WebView alt süreci sonlandı (didCrash=" + didCrash
                        + ", deneme=" + consecutiveCrashCount
                        + ", softwareLayer=" + forceSoftwareLayer
                        + ", bekleme=" + delayMs + "ms)");

                // Ölü WebView yüzeyinin beyaz/siyah bozuk kare göstermesini anında koyu perdeyle ört
                showRecoveryCurtain();

                if (!isActivityResumed) {
                    needsWebViewRecoveryOnResume = true;
                } else {
                    watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
                    watchdogHandler.postDelayed(inPlaceRecoveryRunnable, delayMs);
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request == null || !request.isForMainFrame()) return;
                if (initialLoadCompleted) return;

                int errCode = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && error != null)
                        ? error.getErrorCode()
                        : WebViewClient.ERROR_UNKNOWN;
                if (errCode == -999) return;
                if (mainFrameRetryCount >= 5) return;

                int idx = Math.min(mainFrameRetryCount, CRASH_BACKOFF_MS.length - 1);
                long delayMs = Math.max(2_000L, CRASH_BACKOFF_MS[idx]);
                mainFrameRetryCount++;

                Log.w(TAG, "Ana çerçeve yükleme hatası (kod=" + errCode + "), " + delayMs + "ms sonra yerel vitrin kurtarılıyor...");
                view.setBackgroundColor(DARK_SHOWCASE_BG);
                showRecoveryCurtain();
                watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
                watchdogHandler.postDelayed(mainFrameReloadRunnable, delayMs);
            }
        };
    }

    /**
     * Activity.recreate() çağırmadan (pencereyi ve HDMI sinyalini yıkmadan) ölü WebView'ı
     * koyu lacivert (#0A0E1A) perde altında taze bir WebView ile yerinde değiştirir.
     */
    private void recoverWebViewInPlace() {
        if (isFinishing() || isDestroyed()) return;
        final Bridge currentBridge = getBridge();
        if (currentBridge == null) return;

        showRecoveryCurtain();

        WebView deadView = getActiveWebView();
        ViewGroup parentGroup = null;
        ViewGroup.LayoutParams layoutParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        );
        int insertIndex = 0;

        if (deadView != null) {
            if (deadView.getLayoutParams() != null) {
                layoutParams = deadView.getLayoutParams();
            }
            if (deadView.getParent() instanceof ViewGroup) {
                parentGroup = (ViewGroup) deadView.getParent();
                insertIndex = Math.max(0, parentGroup.indexOfChild(deadView));
                parentGroup.removeView(deadView);
            }
            try {
                deadView.stopLoading();
            } catch (Exception ignored) {
            }
            try {
                deadView.destroy();
            } catch (Exception ignored) {
            }
        }

        if (parentGroup == null) {
            View content = findViewById(android.R.id.content);
            if (content instanceof ViewGroup) {
                parentGroup = (ViewGroup) content;
                insertIndex = 0;
            }
        }
        if (parentGroup == null) return;

        try {
            WebView freshWebView = new WebView(this);
            freshWebView.setId(com.getcapacitor.android.R.id.webview);
            configureWebViewSurface(freshWebView);
            configureWebViewSettings(freshWebView);

            if (tvApkUpdater == null) {
                tvApkUpdater = new TvApkUpdater(this);
            }
            tvApkUpdater.attachToWebView(freshWebView);

            freshWebView.setWebChromeClient(new BridgeWebChromeClient(currentBridge));
            freshWebView.setWebViewClient(createSurvivalWebViewClient(currentBridge));

            int safeIndex = Math.min(insertIndex, parentGroup.getChildCount());
            parentGroup.addView(freshWebView, safeIndex, layoutParams);
            if (recoveryCurtainView != null) {
                recoveryCurtainView.bringToFront();
            }

            activeWebView = freshWebView;
            initialLoadCompleted = false;
            freshWebView.loadUrl(resolveLocalAppUrl());
            Log.i(TAG, "WebView yerinde (in-place) başarıyla kurtarıldı (softwareLayer=" + forceSoftwareLayer + ")");
        } catch (Exception e) {
            Log.e(TAG, "Yerinde WebView kurtarma hatası: " + e.getMessage(), e);
        }
    }

    private void attachWebViewSurvivalShield() {
        if (crashGuardAttached) return;
        final Bridge currentBridge = getBridge();
        if (currentBridge == null || currentBridge.getWebView() == null) return;

        final WebView webView = currentBridge.getWebView();
        activeWebView = webView;
        configureWebViewSurface(webView);
        configureWebViewSettings(webView);

        if (tvApkUpdater == null) {
            tvApkUpdater = new TvApkUpdater(this);
        }
        tvApkUpdater.attachToWebView(webView);

        currentBridge.setWebViewClient(createSurvivalWebViewClient(currentBridge));
        if (recoveryCurtainView != null) {
            recoveryCurtainView.bringToFront();
        }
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
