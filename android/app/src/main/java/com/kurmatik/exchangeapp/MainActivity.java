package com.kurmatik.exchangeapp;

import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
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
import android.widget.LinearLayout;
import android.widget.TextView;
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
import com.getcapacitor.CapacitorWebView;

/**
 * Kurmatik Exchange — Android TV 7/24 Kesintisiz Vitrin & Donanım Sinyal Koruma Motoru
 *
 * Beyaz-siyah ekran ve görüntü kaybına karşı doğrulanmış tam katmanlı donanım kalkanları:
 * 1. Doğal HDMI EDID Koruması: Yapay modeId/refreshRate zorlaması yapılmaz; HDMI hotplug ve sabah
 *    şalter açılışında EDID el sıkışması korunur.
 * 2. Arka Aydınlatma Dostu Koyu Perde (#0A0E1A + #F5D56E "KURMATİK" Rozeti):
 *    - load() içinde super.load()'dan ÖNCE kurulur (0. karede dahi beyaz WebView yüzeyi sızmaz).
 *    - MStar/Realtek/MediaTek TV panellerinin (Onvo, Vestel, Sunny, Awox, TCL) %100 düz siyah/lacivert
 *      ekranda LED arka aydınlatmayı %0'a kesmesini ("Görüntü Kaybı" yanılsaması) merkezdeki %83
 *      parlaklıklı statik altın rozetle kesin olarak engeller.
 *    - onPageCommitVisible anında erken açılmaz; yalnızca React #root DOM ağacı gerçekten çizildiğinde
 *      (notifyShowcaseReady + hızlı DOM doğrulaması) kalkar.
 * 3. Tam Bridge + CapacitorWebView Yerinde Yeniden İnşası & Mali GPU Sürücü Çökme Koruması:
 *    - onRenderProcessGone anında ölü WebView yüzeyini hemen söküp imha eder; Bridge'i Activity'yi
 *      kapatmadan taze CapacitorWebView üzerinde yeniden kurar, onResume() + resumeTimers() çağırır.
 *    - Ardışık 3 donanım çökmesinde (<=1080p) otomatik LAYER_TYPE_SOFTWARE moduna geçerek bozuk Mali
 *      OpenGL ES sürücü döngüsünü kalıcı olarak kırar.
 * 4. Görünürlük Odaklı Yaşam Döngüsü (onStart/onStop) & Ön Plan Düşük RAM Tahliyesi (onTrimMemory):
 *    - TV üzerinde küçük sistem pencereleri (Wi-Fi, kumanda pili, ses/CEC) açıldığında onPause tetiklense
 *      dahi vitrin görünür olduğu sürece WakeLock, kurtarma ve 45 sn'lik DOM kalp atışı kesilmez.
 *    - 1 GB RAM'li TV'lerde Linux lmkd WebView'ı öldürmeden önce TRIM_MEMORY_RUNNING_LOW seviyesinde
 *      Chromium bellek önbelleğini sıfır titremeyle boşaltır.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "KurmatikTV";
    private static final int DARK_SHOWCASE_BG = Color.parseColor("#0A0E1A");
    private static final int GOLD_BRAND_COLOR = Color.parseColor("#F5D56E");
    private static final int SUBTITLE_COLOR = Color.parseColor("#94A3B8");
    private static final long WATCHDOG_INTERVAL_MS = 45_000L; // 45 saniye
    private static final long CURTAIN_FAILSAFE_MS = 7_500L;
    private static final long HEARTBEAT_CALLBACK_TIMEOUT_MS = 8_000L;
    private static final long BACK_EXIT_CONFIRM_WINDOW_MS = 2_500L;
    private static final long[] CRASH_BACKOFF_MS = {250L, 800L, 2_000L, 4_000L};
    private static final long[] DOM_READY_POLL_STEPS_MS = {80L, 200L, 450L, 900L, 1_800L, 3_200L};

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
    private boolean isActivityStarted = false;
    private boolean isActivityResumed = false;
    private boolean needsWebViewRecoveryOnStart = false;
    private volatile boolean initialLoadCompleted = false;
    private volatile boolean mainFrameErrorPending = false;
    private int mainFrameRetryCount = 0;
    private int emptyDomStrikeCount = 0;
    private int domReadyPollStep = 0;
    private long lastRootBackPressElapsedMs = 0L;

    private final Runnable hideCurtainFailsafeRunnable = new Runnable() {
        @Override
        public void run() {
            if (activeWebView != null && !mainFrameErrorPending) {
                hideRecoveryCurtain();
            }
        }
    };

    private final Runnable domReadyCurtainCheckRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityStarted || mainFrameErrorPending) return;
            final WebView wv = getActiveWebView();
            if (wv == null) return;

            try {
                wv.evaluateJavascript(
                        "(function(){var r=document.getElementById('root');return (r&&r.childElementCount>0)?'ready':'wait';})()",
                        result -> {
                            if (isFinishing() || isDestroyed() || mainFrameErrorPending) return;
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

    private final Runnable domHeartbeatTimeoutRunnable = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed() || !isActivityStarted || !isDisplayInteractive()) return;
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
            if (!isFinishing() && !isDestroyed() && isActivityStarted) {
                if (consecutiveCrashCount > 0 && (SystemClock.elapsedRealtime() - lastCrashElapsedMs) > 90_000L) {
                    consecutiveCrashCount = 0;
                }
                if (!mainFrameErrorPending) {
                    mainFrameRetryCount = 0;
                }
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                getWindow().getDecorView().setKeepScreenOn(true);
                ensureCpuWakeLock();
                if (isDisplayInteractive()) {
                    verifyDomHeartbeat();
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
            recoverWebViewInPlace();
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

    void onJsShowcaseReady() {
        if (isFinishing() || isDestroyed() || mainFrameErrorPending) return;
        initialLoadCompleted = true;
        mainFrameRetryCount = 0;
        emptyDomStrikeCount = 0;
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
        hideRecoveryCurtain();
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

    private boolean shouldEngageSoftwareLayerFallback() {
        if (consecutiveCrashCount < 3) return false;
        try {
            DisplayMetrics dm = getResources().getDisplayMetrics();
            long totalPixels = (long) dm.widthPixels * (long) dm.heightPixels;
            return totalPixels > 0 && totalPixels <= (1920L * 1080L);
        } catch (Throwable ignored) {
            return false;
        }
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
            cachedWebViewParent = parent;
            cachedWebViewIndex = Math.max(0, parent.indexOfChild(view));
        }
    }

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void load() {
        // BridgeActivity.setContentView() tamamlanır tamamlanmaz (Bridge WebView'a dokunmadan ÖNCE)
        // koyu lacivert + altın rozetli koruma perdesini 0. karede devreye al!
        installRecoveryCurtain();
        showRecoveryCurtain(0L);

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
        if (recoveryCurtainView != null) {
            recoveryCurtainView.bringToFront();
        }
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

        View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(DARK_SHOWCASE_BG);
        decorView.setKeepScreenOn(true);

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

        // Statik altın "KURMATİK" markalı koyu perde:
        // Sıfır animasyon / sıfır GPU yükü ile hem beyaz flaşı örter hem de MStar/Realtek TV panellerinin
        // düz siyah ekranda arka aydınlatmayı (LED Backlight PWM) kapatmasını kesin engeller!
        FrameLayout curtain = new FrameLayout(this);
        curtain.setBackgroundColor(DARK_SHOWCASE_BG);
        curtain.setKeepScreenOn(true);
        curtain.setClickable(false);
        curtain.setFocusable(false);

        LinearLayout brandBox = new LinearLayout(this);
        brandBox.setOrientation(LinearLayout.VERTICAL);
        brandBox.setGravity(Gravity.CENTER);

        TextView titleView = new TextView(this);
        titleView.setText("KURMATİK");
        titleView.setTextColor(GOLD_BRAND_COLOR);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30f);
        titleView.setTypeface(Typeface.SERIF, Typeface.BOLD);
        titleView.setGravity(Gravity.CENTER);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            titleView.setLetterSpacing(0.14f);
        }

        TextView subView = new TextView(this);
        subView.setText("CANLI KUR & VİTRİN SİSTEMİ");
        subView.setTextColor(SUBTITLE_COLOR);
        subView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        subView.setTypeface(Typeface.SANS_SERIF, Typeface.BOLD);
        subView.setGravity(Gravity.CENTER);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            subView.setLetterSpacing(0.18f);
        }

        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
        );
        subLp.topMargin = Math.round(6f * getResources().getDisplayMetrics().density);

        brandBox.addView(titleView);
        brandBox.addView(subView, subLp);

        FrameLayout.LayoutParams centerLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER
        );
        curtain.addView(brandBox, centerLp);

        FrameLayout.LayoutParams rootLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        );
        rootGroup.addView(curtain, rootLp);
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
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
        if (recoveryCurtainView != null && recoveryCurtainView.getVisibility() == View.VISIBLE) {
            recoveryCurtainView.setVisibility(View.GONE);
        }
    }

    private void configureWebViewSurface(WebView webView) {
        if (webView == null) return;
        webView.setBackgroundColor(DARK_SHOWCASE_BG);
        webView.setKeepScreenOn(true);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        if (shouldEngageSoftwareLayerFallback()) {
            Log.w(TAG, "Ardışık GPU çökmesi tespit edildi (>=3); 1080p güvenli yazılım katmanı (LAYER_TYPE_SOFTWARE) devreye alındı.");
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

    private void verifyDomHeartbeat() {
        if (!isDisplayInteractive()) {
            return;
        }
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
                                showRecoveryCurtain(0L);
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
        isActivityStarted = true;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setKeepScreenOn(true);
        ensureCpuWakeLock();
        attachWebViewSurvivalShield();

        if (needsWebViewRecoveryOnStart || (bridgeWebViewReplaced && activeWebView == null)) {
            needsWebViewRecoveryOnStart = false;
            showRecoveryCurtain(0L);
            watchdogHandler.post(this::recoverWebViewInPlace);
        } else {
            resumeWebViewSafely(getActiveWebView());
        }

        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.postDelayed(screenWatchdog, WATCHDOG_INTERVAL_MS);
    }

    @Override
    public void onResume() {
        super.onResume();
        isActivityResumed = true;

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setKeepScreenOn(true);
        applyImmersiveFullscreen();
        ensureCpuWakeLock();
        resumeWebViewSafely(getActiveWebView());

        if (needsWebViewRecoveryOnStart || (bridgeWebViewReplaced && activeWebView == null)) {
            needsWebViewRecoveryOnStart = false;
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
        // TV üzerinde yarı saydam sistem diyalogları (Wi-Fi uyarısı, kumanda pili, ses/CEC)
        // onPause() tetiklerken vitrin arkada %100 görünür kalır; bu nedenle kurtarma ve WakeLock
        // onPause'da DEĞİL, yalnızca ekran tamamen kapandığında (onStop) durdurulur!
        isActivityResumed = false;
        super.onPause();
    }

    @Override
    public void onStop() {
        isActivityStarted = false;
        isActivityResumed = false;
        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.removeCallbacks(domHeartbeatTimeoutRunnable);
        watchdogHandler.removeCallbacks(domReadyCurtainCheckRunnable);
        watchdogHandler.removeCallbacks(inPlaceRecoveryRunnable);
        watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
        releaseCpuWakeLock();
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
        // 1 GB - 1.5 GB RAM'li TV'lerde Linux lmkd WebView render sürecini öldürmeden ÖNCE
        // ön plan düşük RAM uyarılarında (RUNNING_LOW / RUNNING_CRITICAL) RAM önbelleğini sıfır titremeyle boşalt!
        boolean isForegroundLowRam = level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
                && level < ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN;
        boolean isBackgroundTrim = !isActivityStarted && level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND;
        if (isForegroundLowRam || isBackgroundTrim) {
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
        mainFrameErrorPending = true;
        initialLoadCompleted = false;
        int idx = Math.min(mainFrameRetryCount, CRASH_BACKOFF_MS.length - 1);
        long delayMs = mainFrameRetryCount >= CRASH_BACKOFF_MS.length
                ? 8_000L
                : Math.max(1_500L, CRASH_BACKOFF_MS[idx]);
        mainFrameRetryCount++;

        Log.w(TAG, "Ana çerçeve yükleme hatası (" + reason + ", deneme=" + mainFrameRetryCount
                + "), " + delayMs + "ms sonra koyu perde altında vitrin kurtarılıyor...");
        if (view != null) {
            view.setBackgroundColor(DARK_SHOWCASE_BG);
        }
        showRecoveryCurtain(delayMs);
        watchdogHandler.removeCallbacks(mainFrameReloadRunnable);
        watchdogHandler.postDelayed(mainFrameReloadRunnable, delayMs);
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
                    // Perdeyi henüz React #root ağacı çizilmeden ERKEN KALDIRMA; hızlı DOM hazırlık kontrolünü başlat!
                    scheduleDomReadyCurtainCheck(80L);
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
                    scheduleDomReadyCurtainCheck(60L);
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

                showRecoveryCurtain(delayMs);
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
                if (request == null || !request.isForMainFrame() || errorResponse == null) return;
                int status = errorResponse.getStatusCode();
                if (status >= 400) {
                    scheduleMainFrameErrorReload(view, "HTTP " + status);
                }
            }
        };
    }

    /**
     * Activity.recreate() çağırmadan (pencereyi ve HDMI sinyalini yıkmadan) ölü WebView'ı
     * koyu lacivert + altın rozetli perde altında taze bir CapacitorWebView + taze Bridge ile
     * yerinde yeniden inşa eder.
     */
    private void recoverWebViewInPlace() {
        if (isFinishing() || isDestroyed()) return;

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
            if (recoveryCurtainView != null) {
                recoveryCurtainView.bringToFront();
            }

            if (tvApkUpdater == null) {
                tvApkUpdater = new TvApkUpdater(this);
            }
            tvApkUpdater.attachToWebView(freshWebView);

            Bridge oldBridge = this.bridge;
            boolean rebuiltFullBridge = false;
            try {
                if (oldBridge != null) {
                    try {
                        oldBridge.onDestroy();
                    } catch (Throwable ignored) {
                    }
                }
                Bridge freshBridge = new Bridge.Builder(this)
                        .addPlugins(initialPlugins)
                        .setConfig(config)
                        .create();
                this.bridge = freshBridge;
                freshBridge.setWebViewClient(createSurvivalWebViewClient(freshBridge));
                rebuiltFullBridge = true;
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
            resumeWebViewSafely(freshWebView);
            if (!rebuiltFullBridge) {
                freshWebView.loadUrl(resolveLocalAppUrl());
            }
            Log.i(TAG, "WebView yerinde (in-place, fullBridge=" + rebuiltFullBridge + ") başarıyla kurtarıldı.");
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
