package com.kurmatik.exchangeapp;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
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
 * Kurmatik Exchange — Android TV 7/24 Kesintisiz Vitrin & Sinyal Koruma Motoru
 *
 * Beyaz-siyah ekran ve görüntü kaybına karşı doğrulanmış donanım kalkanları:
 * 1. Doğal HDMI EDID Koruması: Pencere üzerinde yapay yenileme hızı (preferredRefreshRate / modeId)
 *    zorlaması yapılmaz; sabah şalter açılışında veya TV kumandadan kapatılıp açıldığında (HDMI hotplug)
 *    EDID el sıkışması kesintisiz korunur.
 * 2. Güvenilir Origin Kilitli Koyu Perde (#0A0E1A recoveryCurtainView): about:blank veya geçici
 *    chrome-error:// geçişlerinde perde ASLA erken açılmaz; yalnızca gerçek vitrin (https://localhost)
 *    hatasız çizildiğinde kalkar.
 * 3. Yerinde (In-Place) Ölü-Yüzeysiz WebView Kurtarma: onRenderProcessGone anında ölü (beyaz) WebView
 *    yüzeyini hemen söküp imha eder; Google Play arka planda Android System WebView güncellerken
 *    new WebView() geçici hata fırlatsa bile 3 sn aralıkla otomatik yeniden dener.
 * 4. 8 sn Zaman Aşımlı DOM Kalp Atışı: Hem boş #root ağacını hem de kilitlenmiş JS iş parçacığını yakalar.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "KurmatikTV";
    private static final int DARK_SHOWCASE_BG = Color.parseColor("#0A0E1A");
    private static final long WATCHDOG_INTERVAL_MS = 300_000L; // 5 dakika
    private static final long CURTAIN_FAILSAFE_MS = 12_000L;
    private static final long HEARTBEAT_CALLBACK_TIMEOUT_MS = 8_000L;
    private static final long BACK_EXIT_CONFIRM_WINDOW_MS = 2_500L;
    private static final long[] CRASH_BACKOFF_MS = {400L, 1_500L, 4_000L, 10_000L, 25_000L};

    private static int consecutiveCrashCount = 0;
    private static long lastCrashElapsedMs = 0L;

    private PowerManager.WakeLock cpuWakeLock;
    private TvApkUpdater tvApkUpdater;
    private WebView activeWebView;
    private boolean bridgeWebViewReplaced = false;
    private ViewGroup cachedWebViewParent;
    private ViewGroup.LayoutParams cachedWebViewLayoutParams;
    private int cachedWebViewIndex = 0;
    private View recoveryCurtainView;
    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private boolean crashGuardAttached = false;
    private boolean isActivityResumed = false;
    private boolean needsWebViewRecoveryOnResume = false;
    private volatile boolean initialLoadCompleted = false;
    private volatile boolean mainFrameErrorPending = false;
    private int mainFrameRetryCount = 0;
    private int emptyDomStrikeCount = 0;
    private long lastRootBackPressElapsedMs = 0L;

    private final Runnable hideCurtainFailsafeRunnable = new Runnable() {
        @Override
        public void run() {
            // Arka planda halen aktif bir kurtarma veya hata yeniden yüklemesi bekliyorsa perdeyi erken kaldırma!
            if (activeWebView != null && !mainFrameErrorPending) {
                hideRecoveryCurtain();
            }
        }
    };

    private final Runnable domHeartbeatTimeoutRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityResumed) return;
            emptyDomStrikeCount++;
            Log.w(TAG, "DOM kalp atışı 8 sn içinde yanıt vermedi (JS donması şüphesi, strike=" + emptyDomStrikeCount + ")");
            if (emptyDomStrikeCount >= 2) {
                emptyDomStrikeCount = 0;
                recoverWebViewInPlace();
            }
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
            } else {
                recoverWebViewInPlace();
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

    private WebView getActiveWebView() {
        if (activeWebView != null) {
            return activeWebView;
        }
        // Ölü başlangıç WebView'ı bir kez söküldükten sonra Bridge içindeki eski referansa ASLA geri dönme!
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
            cachedWebViewParent = parent;
            cachedWebViewIndex = Math.max(0, parent.indexOfChild(view));
        }
    }

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void load() {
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
        showRecoveryCurtain(0L);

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

    private void installRecoveryCurtain() {
        if (recoveryCurtainView != null) return;
        View content = findViewById(android.R.id.content);
        if (!(content instanceof ViewGroup)) return;

        ViewGroup rootGroup = (ViewGroup) content;
        rootGroup.setBackgroundColor(DARK_SHOWCASE_BG);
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

    private void showRecoveryCurtain(long extraDelayMs) {
        installRecoveryCurtain();
        if (recoveryCurtainView != null) {
            recoveryCurtainView.bringToFront();
            recoveryCurtainView.setAlpha(1f);
            recoveryCurtainView.setVisibility(View.VISIBLE);
        }
        watchdogHandler.removeCallbacks(hideCurtainFailsafeRunnable);
        watchdogHandler.postDelayed(hideCurtainFailsafeRunnable, Math.max(0L, extraDelayMs) + CURTAIN_FAILSAFE_MS);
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

    private void detachAndDestroyWebView(WebView deadView) {
        if (deadView == null) return;
        cacheParentSlotIfAvailable(deadView);
        bridgeWebViewReplaced = true;
        if (activeWebView == deadView) {
            activeWebView = null;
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

    private void verifyDomHeartbeat() {
        final WebView wv = getActiveWebView();
        if (wv == null || !initialLoadCompleted) {
            emptyDomStrikeCount++;
            Log.w(TAG, "DOM kalp atışı: WebView hazır değil (strike=" + emptyDomStrikeCount + ")");
            if (emptyDomStrikeCount >= 2) {
                emptyDomStrikeCount = 0;
                recoverWebViewInPlace();
            }
            return;
        }

        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
        watchdogHandler.postDelayed(domHeartbeatTimeoutRunnable, HEARTBEAT_CALLBACK_TIMEOUT_MS);

        try {
            wv.evaluateJavascript(
                    "(function(){var r=document.getElementById('root');return r&&r.childElementCount>0?'ok':'empty';})()",
                    result -> {
                        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
                        if (isFinishing() || isDestroyed() || !isActivityResumed) return;
                        if (result != null && result.contains("ok")) {
                            emptyDomStrikeCount = 0;
                        } else {
                            emptyDomStrikeCount++;
                            Log.w(TAG, "DOM kalp atışı boş döndü (strike=" + emptyDomStrikeCount + ")");
                            if (emptyDomStrikeCount >= 2) {
                                emptyDomStrikeCount = 0;
                                initialLoadCompleted = false;
                                mainFrameRetryCount = 0;
                                showRecoveryCurtain(0L);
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
        applyImmersiveFullscreen();
        ensureCpuWakeLock();

        if (needsWebViewRecoveryOnResume || (bridgeWebViewReplaced && activeWebView == null)) {
            needsWebViewRecoveryOnResume = false;
            showRecoveryCurtain(0L);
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
        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
        watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
        watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
        releaseCpuWakeLock();
        super.onPause();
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
        isActivityResumed = false;
        watchdogHandler.removeCallbacksAndMessages(null);
        if (tvApkUpdater != null) {
            tvApkUpdater.shutdown();
            tvApkUpdater = null;
        }
        if (bridgeWebViewReplaced && activeWebView != null) {
            detachAndDestroyWebView(activeWebView);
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
                    try {
                        wv.clearCache(false);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    private BridgeWebViewClient createSurvivalWebViewClient(final Bridge currentBridge) {
        return new BridgeWebViewClient(currentBridge) {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                if (isTrustedShowcaseUrl(url)) {
                    mainFrameErrorPending = false;
                }
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                if (isTrustedShowcaseUrl(url) && !mainFrameErrorPending) {
                    if (tvApkUpdater != null) {
                        tvApkUpdater.setLastMainFrameUrl(url);
                    }
                    hideRecoveryCurtain();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (isTrustedShowcaseUrl(url) && !mainFrameErrorPending) {
                    if (tvApkUpdater != null) {
                        tvApkUpdater.setLastMainFrameUrl(url);
                    }
                    initialLoadCompleted = true;
                    mainFrameRetryCount = 0;
                    emptyDomStrikeCount = 0;
                    hideRecoveryCurtain();
                }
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

                Log.e(TAG, "WebView alt süreci sonlandı (didCrash=" + didCrash
                        + ", deneme=" + consecutiveCrashCount
                        + ", bekleme=" + delayMs + "ms)");

                // Önce koyu perdeyi kapat, hemen ardından ölü (beyaz) WebView yüzeyini hiyerarşiden sök!
                showRecoveryCurtain(delayMs);
                initialLoadCompleted = false;
                detachAndDestroyWebView(view);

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

                mainFrameErrorPending = true;
                int idx = Math.min(mainFrameRetryCount, CRASH_BACKOFF_MS.length - 1);
                long delayMs = Math.max(2_000L, CRASH_BACKOFF_MS[idx]);
                mainFrameRetryCount++;

                Log.w(TAG, "Ana çerçeve yükleme hatası (kod=" + errCode + "), " + delayMs + "ms sonra yerel vitrin kurtarılıyor...");
                view.setBackgroundColor(DARK_SHOWCASE_BG);
                showRecoveryCurtain(delayMs);
                watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
                watchdogHandler.postDelayed(mainFrameReloadRunnable, delayMs);
            }
        };
    }

    /**
     * Activity.recreate() çağırmadan (pencereyi ve HDMI sinyalini yıkmadan) ölü WebView'ı
     * koyu lacivert (#0A0E1A) perde altında taze bir WebView ile yerinde değiştirir.
     * Google Play arka planda Android System WebView APK'sını güncellerken geçici paket kilidi
     * oluşursa 3 sn sonra otomatik olarak tekrar dener (kalıcı siyah ekranda ASLA kalmaz!).
     */
    private void recoverWebViewInPlace() {
        if (isFinishing() || isDestroyed()) return;
        final Bridge currentBridge = getBridge();
        if (currentBridge == null) return;

        showRecoveryCurtain(0L);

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
            bridgeWebViewReplaced = true;
            initialLoadCompleted = false;
            mainFrameErrorPending = false;
            freshWebView.loadUrl(resolveLocalAppUrl());
            Log.i(TAG, "WebView yerinde (in-place) başarıyla kurtarıldı.");
        } catch (Throwable t) {
            Log.e(TAG, "Yerinde WebView kurtarma geçici hatası (3 sn sonra tekrar denenecek): " + t.getMessage());
            showRecoveryCurtain(3_000L);
            watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
            watchdogHandler.postDelayed(inPlaceRecoveryRunnable, 3_000L);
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
