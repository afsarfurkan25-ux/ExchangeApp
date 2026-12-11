package com.kurmatik.exchangeapp;

import android.content.ComponentCallbacks2;
import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

/**
 * Kurmatik Exchange — Android TV 08:00-20:00 (ve 7/24) Kesintisiz Vitrin Koruma Motoru
 *
 * 1. Ekran Uyku & Ekran Koruyucu Engeli: FLAG_KEEP_SCREEN_ON + PARTIAL_WAKE_LOCK + 5 dk periyodik teyit.
 * 2. WebView Renderer Çökme Kalkanı (API 26+): Düşük RAM'li Android TV Box'larda Chromium
 *    alt süreci bellekten düşürülürse (onRenderProcessGone), uygulamanın ana ekrana atıp kapanmasını
 *    engeller (return true) ve Activity'yi <1 sn içinde sessizce yeniden ayağa kaldırır.
 * 3. Ana Çerçeve Yükleme Kurtarma: Geçici yükleme hatasında beyaz/hata ekranında kalmaz, yerel paketi yükler.
 * 4. Bellek Basıncı Yönetimi (onTrimMemory): TV işletim sistemi bellek darlığı bildirdiğinde
 *    IndexedDB/LocalStorage verilerine dokunmadan geçici WebView RAM önbelleğini boşaltır.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "KurmatikTV";
    private static final long WATCHDOG_INTERVAL_MS = 300_000L; // 5 dakika

    private PowerManager.WakeLock cpuWakeLock;
    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private boolean crashGuardAttached = false;

    private final Runnable screenWatchdog = new Runnable() {
        @Override
        public void run() {
            if (!isFinishing() && !isDestroyed()) {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                applyImmersiveFullscreen();
                ensureCpuWakeLock();
                watchdogHandler.postDelayed(this, WATCHDOG_INTERVAL_MS);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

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
        attachWebViewSurvivalShield();
    }

    @Override
    public void onStart() {
        super.onStart();
        attachWebViewSurvivalShield();
    }

    @Override
    public void onResume() {
        super.onResume();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applyImmersiveFullscreen();
        ensureCpuWakeLock();

        watchdogHandler.removeCallbacks(screenWatchdog);
        watchdogHandler.postDelayed(screenWatchdog, WATCHDOG_INTERVAL_MS);
    }

    @Override
    public void onPause() {
        watchdogHandler.removeCallbacks(screenWatchdog);
        releaseCpuWakeLock();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        watchdogHandler.removeCallbacksAndMessages(null);
        releaseCpuWakeLock();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            applyImmersiveFullscreen();
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        // 12+ saatlik çalışmada Android TV RAM uyarısı verirse diske dokunmadan RAM önbelleğini temizle
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            Bridge currentBridge = getBridge();
            if (currentBridge != null && currentBridge.getWebView() != null) {
                Log.i(TAG, "Android TV RAM basıncı algılandı (level=" + level + "), geçici RAM önbelleği temizleniyor.");
                currentBridge.getWebView().clearCache(false);
            }
        }
    }

    private void attachWebViewSurvivalShield() {
        if (crashGuardAttached) return;
        final Bridge currentBridge = getBridge();
        if (currentBridge == null || currentBridge.getWebView() == null) return;

        final WebView webView = currentBridge.getWebView();
        webView.setKeepScreenOn(true);

        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);

        webView.setWebViewClient(new BridgeWebViewClient(currentBridge) {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                boolean didCrash = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail != null && detail.didCrash();
                Log.e(TAG, "WebView alt süreci sonlandı (didCrash=" + didCrash + ")! Ana ekrana düşmeden otomatik kurtarılıyor...");
                watchdogHandler.postDelayed(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        recreate();
                    }
                }, 400);
                // true döndürmek Android'in uygulamayı kapatmasını (force-close) kesin olarak engeller!
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    Log.w(TAG, "Ana çerçeve yükleme hatası algılandı; 2 sn sonra yerel vitrin kurtarılıyor...");
                    watchdogHandler.postDelayed(() -> {
                        if (!isFinishing() && !isDestroyed() && currentBridge.getWebView() != null) {
                            String localUrl = currentBridge.getLocalUrl();
                            currentBridge.getWebView().loadUrl(localUrl != null ? localUrl : "https://localhost");
                        }
                    }, 2000);
                }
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
            if (cpuWakeLock != null && !cpuWakeLock.isHeld()) {
                // 14 saatlik üst sınırla (08:00 - 20:00 vardiyasını fazlasıyla kapsar) güvenli kilit; her 5 dk'da yenilenir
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            View decorView = getWindow().getDecorView();
            decorView.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN
            );
        }
    }
}
