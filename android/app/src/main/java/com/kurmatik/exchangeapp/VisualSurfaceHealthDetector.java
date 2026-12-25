package com.kurmatik.exchangeapp;

import android.annotation.TargetApi;
import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Log;
import android.view.PixelCopy;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Kurmatik Exchange — Donanım Düzeyinde Görsel Yüzey Sağlığı Dedektörü (PixelCopy & Raster Denetçisi)
 *
 * MStar/MediaTek/Realtek/Amlogic SoC ve Mali-400/470/G31 GPU'lu düşük RAM'li Android TV'lerde
 * EGL_CONTEXT_LOST veya VRAM taşması yaşandığında onRenderProcessGone HİÇ tetiklenmeyebilir ve
 * Blink JS motorunda #root.childElementCount > 0 kalmaya devam edebilir; buna rağmen fiziksel
 * yüzey (Surface) tamamen düz siyah (#000000), düz beyaz (#FFFFFF, boş GL tamponu) veya hiç
 * glif/çizgi boyanmamış düz arka plan (#0A0E1A) olarak kilitlenebilir.
 *
 * Bu sınıf 96x54 (yalnızca ~20 KB sabit tampon, sıfır GC çöpü) ölçekli örneklemeyle hem
 * SurfaceFlinger pencere yüzeyini (PixelCopy) hem de perde kalkmadan önceki WebView iç çizimini
 * analiz ederek "Zombi Siyah/Beyaz Ekran" kör noktasını donanım düzeyinde kapatır.
 */
public class VisualSurfaceHealthDetector {
    private static final String TAG = "KurmatikSurfaceGuard";
    static final int SAMPLE_WIDTH = 96;
    static final int SAMPLE_HEIGHT = 54;
    static final int SENTINEL_UNTOUCHED_PIXEL = 0x01FE02FD;

    public enum Verdict {
        HEALTHY,
        LOCKED_WHITE,
        LOCKED_BLACK,
        LOCKED_FLAT_UNPAINTED,
        CAPTURE_ERROR
    }

    public static final class AnalysisResult {
        public final Verdict verdict;
        public final int minLuma;
        public final int maxLuma;
        public final int foregroundPixels;
        public final int distinctBuckets;
        public final float nearWhiteRatio;
        public final float nearBlackRatio;
        public final String summary;

        public AnalysisResult(
                Verdict verdict,
                int minLuma,
                int maxLuma,
                int foregroundPixels,
                int distinctBuckets,
                float nearWhiteRatio,
                float nearBlackRatio,
                String summary
        ) {
            this.verdict = verdict;
            this.minLuma = minLuma;
            this.maxLuma = maxLuma;
            this.foregroundPixels = foregroundPixels;
            this.distinctBuckets = distinctBuckets;
            this.nearWhiteRatio = nearWhiteRatio;
            this.nearBlackRatio = nearBlackRatio;
            this.summary = summary;
        }

        public boolean isHealthy() {
            return verdict == Verdict.HEALTHY;
        }

        public boolean isSurfaceAnomaly() {
            return verdict == Verdict.LOCKED_WHITE
                    || verdict == Verdict.LOCKED_BLACK
                    || verdict == Verdict.LOCKED_FLAT_UNPAINTED;
        }
    }

    public interface SurfaceCheckCallback {
        void onResult(AnalysisResult result);
    }

    public interface ViewportCanvasTransform {
        void scale(float sx, float sy);

        void translate(float dx, float dy);
    }

    /**
     * WebView.draw(Canvas) doğrudan çağrıldığında ViewGroup'un normalde uyguladığı
     * (-scrollX, -scrollY) kaydırması eksiktir; buna karşın View.drawBackground() ve
     * Chromium AwContents.onDraw() tuvali (+scrollX, +scrollY) kadar kaydırarak çizer.
     * Bu yardımcı önce ölçekleyip (sx, sy) ardından (-scrollX, -scrollY) öteleyerek
     * kaydırılmış görünür pencereyi [scrollX..scrollX+viewW, scrollY..scrollY+viewH]
     * tam olarak [0..sampleW, 0..sampleH] örnek tamponuna eşler.
     */
    public static void applyViewportSamplingTransform(
            ViewportCanvasTransform target,
            int viewWidth,
            int viewHeight,
            int scrollX,
            int scrollY,
            int sampleWidth,
            int sampleHeight
    ) {
        if (target == null || viewWidth <= 0 || viewHeight <= 0 || sampleWidth <= 0 || sampleHeight <= 0) {
            return;
        }
        float sx = (float) sampleWidth / (float) viewWidth;
        float sy = (float) sampleHeight / (float) viewHeight;
        target.scale(sx, sy);
        if (scrollX != 0 || scrollY != 0) {
            target.translate((float) -scrollX, (float) -scrollY);
        }
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final HandlerThread pixelThread;
    private final Handler pixelHandler;
    private final AtomicBoolean copyInFlight = new AtomicBoolean(false);
    private final AtomicBoolean shuttingDown = new AtomicBoolean(false);
    private Bitmap windowSampleBitmap;
    private Bitmap webViewSampleBitmap;
    private Canvas webViewSampleCanvas;
    private final int[] windowPixelBuffer = new int[SAMPLE_WIDTH * SAMPLE_HEIGHT];
    private final int[] webViewPixelBuffer = new int[SAMPLE_WIDTH * SAMPLE_HEIGHT];

    public VisualSurfaceHealthDetector() {
        pixelThread = new HandlerThread("KurmatikPixelHealth");
        pixelThread.start();
        pixelHandler = new Handler(pixelThread.getLooper());
    }

    private synchronized Bitmap ensureWindowBitmap() {
        if (windowSampleBitmap == null || windowSampleBitmap.isRecycled()) {
            windowSampleBitmap = Bitmap.createBitmap(SAMPLE_WIDTH, SAMPLE_HEIGHT, Bitmap.Config.ARGB_8888);
        }
        return windowSampleBitmap;
    }

    private synchronized Bitmap ensureWebViewBitmap() {
        if (webViewSampleBitmap == null || webViewSampleBitmap.isRecycled()) {
            webViewSampleBitmap = Bitmap.createBitmap(SAMPLE_WIDTH, SAMPLE_HEIGHT, Bitmap.Config.ARGB_8888);
            webViewSampleCanvas = new Canvas(webViewSampleBitmap);
        } else if (webViewSampleCanvas == null) {
            webViewSampleCanvas = new Canvas(webViewSampleBitmap);
        }
        return webViewSampleBitmap;
    }

    /**
     * Perdeyi (NativeShowcaseShieldView) kaldırmadan ÖNCE ve PixelCopy geri dönüşlerinde
     * WebView'ın gerçekten anlamlı piksel (metin, tablo çizgisi, altın/yeşil fiyat veya
     * kaydırılmış #/admin, #/panel, #/register görünümü) boyayıp boyamadığını doğrular.
     */
    public void inspectWebViewInternalDraw(final WebView webView, final SurfaceCheckCallback callback) {
        if (callback == null || shuttingDown.get()) return;
        if (webView == null) {
            callback.onResult(new AnalysisResult(
                    Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "WEBVIEW_NOT_LAID_OUT"
            ));
            return;
        }

        mainHandler.post(() -> {
            try {
                if (shuttingDown.get()) return;
                final int viewW = webView.getWidth();
                final int viewH = webView.getHeight();
                if (viewW < 32 || viewH < 32) {
                    callback.onResult(new AnalysisResult(
                            Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "WEBVIEW_ZERO_BOUNDS"
                    ));
                    return;
                }
                final int scrollX = webView.getScrollX();
                final int scrollY = webView.getScrollY();
                final int[] snapshot;
                synchronized (VisualSurfaceHealthDetector.this) {
                    if (shuttingDown.get()) return;
                    final Bitmap bmp = ensureWebViewBitmap();
                    bmp.eraseColor(0x00000000);
                    final Canvas canvas = webViewSampleCanvas;
                    final int saveCount = canvas.save();
                    applyViewportSamplingTransform(
                            new ViewportCanvasTransform() {
                                @Override
                                public void scale(float sx, float sy) {
                                    canvas.scale(sx, sy);
                                }

                                @Override
                                public void translate(float dx, float dy) {
                                    canvas.translate(dx, dy);
                                }
                            },
                            viewW,
                            viewH,
                            scrollX,
                            scrollY,
                            SAMPLE_WIDTH,
                            SAMPLE_HEIGHT
                    );
                    webView.draw(canvas);
                    canvas.restoreToCount(saveCount);
                    bmp.getPixels(webViewPixelBuffer, 0, SAMPLE_WIDTH, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
                    snapshot = webViewPixelBuffer.clone();
                }

                pixelHandler.post(() -> {
                    if (shuttingDown.get()) return;
                    final AnalysisResult res = analyzePixelBuffer(snapshot, SAMPLE_WIDTH, SAMPLE_HEIGHT);
                    mainHandler.post(() -> {
                        if (!shuttingDown.get()) {
                            callback.onResult(res);
                        }
                    });
                });
            } catch (Throwable t) {
                Log.w(TAG, "WebView iç çizim örneklemesi başarısız: " + t.getMessage());
                callback.onResult(new AnalysisResult(
                        Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "DRAW_ERR:" + t.getClass().getSimpleName()
                ));
            }
        });
    }

    /**
     * Fiziksel TV HDMI çıkışına giden gerçek Window Surface tamponunu donanım PixelCopy ile örnekler (Aşama 2 & 7/24 Bekçi).
     */
    @TargetApi(Build.VERSION_CODES.O)
    public void inspectWindowSurface(
            final Activity activity,
            final WebView fallbackWebView,
            final SurfaceCheckCallback callback
    ) {
        if (callback == null || shuttingDown.get()) return;
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            inspectWebViewInternalDraw(fallbackWebView, callback);
            return;
        }

        Window window = activity.getWindow();
        if (window == null || window.getDecorView() == null
                || window.getDecorView().getWidth() < 32
                || window.getDecorView().getHeight() < 32) {
            callback.onResult(new AnalysisResult(
                    Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "WINDOW_NOT_READY"
            ));
            return;
        }

        if (!copyInFlight.compareAndSet(false, true)) {
            return;
        }

        try {
            final Bitmap dest = ensureWindowBitmap();
            dest.eraseColor(SENTINEL_UNTOUCHED_PIXEL);
            PixelCopy.request(window, dest, copyResult -> {
                try {
                    if (shuttingDown.get()) {
                        return;
                    }
                    if (copyResult == PixelCopy.SUCCESS) {
                        synchronized (VisualSurfaceHealthDetector.this) {
                            dest.getPixels(windowPixelBuffer, 0, SAMPLE_WIDTH, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
                        }
                        if (isInvalidWindowReadback(windowPixelBuffer, SAMPLE_WIDTH, SAMPLE_HEIGHT)) {
                            // Bazı MStar/Realtek TV ROM'larında HWComposer OSD düzlemi PixelCopy tamponuna
                            // yazmaz (dokunulmamış sentinel) veya alfa=0 sıfırlar; sahte LOCKED_BLACK döngüsünü
                            // önleyip doğrudan WebView iç çizim denetimine düş!
                            if (fallbackWebView != null) {
                                mainHandler.post(() -> {
                                    final boolean usesSoftwareLayer =
                                            fallbackWebView.getLayerType() == View.LAYER_TYPE_SOFTWARE;
                                    inspectWebViewInternalDraw(
                                            fallbackWebView,
                                            internalRes -> callback.onResult(
                                                    reconcileFallbackInternalDrawResult(internalRes, usesSoftwareLayer)
                                            )
                                    );
                                });
                            } else {
                                mainHandler.post(() -> callback.onResult(new AnalysisResult(
                                        Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "PIXELCOPY_ROM_UNREADABLE"
                                )));
                            }
                            return;
                        }
                        final AnalysisResult res = analyzePixelBuffer(windowPixelBuffer, SAMPLE_WIDTH, SAMPLE_HEIGHT);
                        mainHandler.post(() -> callback.onResult(res));
                    } else {
                        final String codeDesc = "PIXELCOPY_ERR_" + copyResult;
                        mainHandler.post(() -> callback.onResult(new AnalysisResult(
                                Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, codeDesc
                        )));
                    }
                } catch (Throwable t) {
                    mainHandler.post(() -> callback.onResult(new AnalysisResult(
                            Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "COPY_PARSE_ERR"
                    )));
                } finally {
                    copyInFlight.set(false);
                }
            }, pixelHandler);
        } catch (Throwable t) {
            copyInFlight.set(false);
            Log.w(TAG, "PixelCopy isteği başlatılamadı: " + t.getMessage());
            callback.onResult(new AnalysisResult(
                    Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "REQUEST_EXCEPTION"
            ));
        }
    }

    /**
     * OEM ROM'da PixelCopy okunamadığı (dokunulmamış sentinel veya alfa=0) için yazılım tuvaline
     * (WebView.draw) düşüldüğünde:
     * - LAYER_TYPE_SOFTWARE etkinken yazılım tuvali %100 yetkilidir; her sonuç doğrudan iletilir.
     * - 4K HARDWARE_GL (OOP-R) WebView'larda GPU karoları yazılım tuvaline çizilmeyip yalnızca
     *   arka plan (#0A0E1A -> LOCKED_FLAT_UNPAINTED) görünebileceğinden sahte yıkım döngüsünü önler.
     */
    public static AnalysisResult reconcileFallbackInternalDrawResult(
            AnalysisResult internalResult,
            boolean webViewUsesSoftwareLayer
    ) {
        if (internalResult == null) {
            return new AnalysisResult(Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "NULL_INTERNAL_RESULT");
        }
        if (!webViewUsesSoftwareLayer && internalResult.verdict == Verdict.LOCKED_FLAT_UNPAINTED) {
            return new AnalysisResult(
                    Verdict.CAPTURE_ERROR,
                    internalResult.minLuma,
                    internalResult.maxLuma,
                    internalResult.foregroundPixels,
                    internalResult.distinctBuckets,
                    internalResult.nearWhiteRatio,
                    internalResult.nearBlackRatio,
                    "PIXELCOPY_FALLBACK_OOPR_UNREADABLE:" + internalResult.summary
            );
        }
        return internalResult;
    }

    /**
     * Tam opak (#0A0E1A) DecorView penceresinde PixelCopy.SUCCESS döndüğü halde tampona hiç
     * yazılmadığını (SENTINEL_UNTOUCHED_PIXEL korundu) veya OEM gralloc/HWComposer tarafından
     * alfa=0 sıfırlandığını tespit eder — bozuk ROM'larda sonsuz sahte kurtarma döngüsünü engeller.
     */
    public static boolean isInvalidWindowReadback(int[] pixels, int width, int height) {
        if (pixels == null || width <= 0 || height <= 0 || pixels.length < width * height) {
            return true;
        }
        int total = width * height;
        int sentinelHits = 0;
        int zeroAlphaHits = 0;
        for (int i = 0; i < total; i++) {
            int px = pixels[i];
            if (px == SENTINEL_UNTOUCHED_PIXEL) {
                sentinelHits++;
            } else if (((px >>> 24) & 0xFF) == 0) {
                zeroAlphaHits++;
            }
        }
        return (sentinelHits * 10 >= total * 9) || (zeroAlphaHits * 50 >= total * 49);
    }

    /**
     * Saf tam sayı bit aritmetiğiyle (sıfır nesne tahsisi, JVM birim testleriyle %100 uyumlu)
     * örneklenmiş ekran piksellerini sınıflandırır.
     */
    public static AnalysisResult analyzePixelBuffer(int[] pixels, int width, int height) {
        if (pixels == null || width <= 0 || height <= 0 || pixels.length < width * height) {
            return new AnalysisResult(Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "INVALID_BUFFER");
        }

        int marginX = width >= 16 ? 2 : 0;
        int marginY = height >= 16 ? 2 : 0;
        int startX = marginX;
        int endX = width - marginX;
        int startY = marginY;
        int endY = height - marginY;

        int sampledCount = 0;
        int nearWhiteCount = 0;
        int nearBlackCount = 0;
        int foregroundPixels = 0;
        int minLuma = 255;
        int maxLuma = 0;
        long bucketMask = 0L; // 64 kuantize RGB kovası (64-bit bitmask -> sıfır dizi tahsisi!)

        for (int y = startY; y < endY; y++) {
            int rowOffset = y * width;
            for (int x = startX; x < endX; x++) {
                int px = pixels[rowOffset + x];
                int a = (px >>> 24) & 0xFF;
                int r;
                int g;
                int b;
                if (a < 16) {
                    // Saydam (boyanmamış) yüzey pikseli SurfaceFlinger altında siyah görünür
                    r = 0;
                    g = 0;
                    b = 0;
                } else {
                    r = (px >> 16) & 0xFF;
                    g = (px >> 8) & 0xFF;
                    b = px & 0xFF;
                }

                sampledCount++;
                int luma = (r * 77 + g * 150 + b * 29) >> 8;
                if (luma < minLuma) minLuma = luma;
                if (luma > maxLuma) maxLuma = luma;

                if (r >= 238 && g >= 238 && b >= 238) {
                    nearWhiteCount++;
                }
                if (r <= 8 && g <= 8 && b <= 12) {
                    nearBlackCount++;
                }

                int maxChannel = Math.max(r, Math.max(g, b));
                if (maxChannel >= 85 && luma >= 60) {
                    foregroundPixels++;
                }

                int bucket = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6); // 0..63
                bucketMask |= (1L << bucket);
            }
        }

        if (sampledCount <= 0) {
            return new AnalysisResult(Verdict.CAPTURE_ERROR, 0, 0, 0, 0, 0f, 0f, "EMPTY_SAMPLE");
        }

        int distinctBuckets = Long.bitCount(bucketMask);
        float whiteRatio = (float) nearWhiteCount / (float) sampledCount;
        float blackRatio = (float) nearBlackCount / (float) sampledCount;
        int lumaSpan = Math.max(0, maxLuma - minLuma);

        Verdict verdict;
        if (whiteRatio >= 0.84f) {
            verdict = Verdict.LOCKED_WHITE;
        } else if (blackRatio >= 0.96f && foregroundPixels < 6) {
            verdict = Verdict.LOCKED_BLACK;
        } else if (lumaSpan < 24 && distinctBuckets <= 2 && foregroundPixels < 6) {
            verdict = Verdict.LOCKED_FLAT_UNPAINTED;
        } else {
            verdict = Verdict.HEALTHY;
        }

        String summary = String.format(
                Locale.US,
                "%s(luma=%d..%d,fg=%d,buckets=%d,w=%.2f,b=%.2f)",
                verdict.name(),
                minLuma,
                maxLuma,
                foregroundPixels,
                distinctBuckets,
                whiteRatio,
                blackRatio
        );
        return new AnalysisResult(
                verdict,
                minLuma,
                maxLuma,
                foregroundPixels,
                distinctBuckets,
                whiteRatio,
                blackRatio,
                summary
        );
    }

    public void shutdown() {
        shuttingDown.set(true);
        mainHandler.removeCallbacksAndMessages(null);
        pixelHandler.removeCallbacksAndMessages(null);
        pixelHandler.post(() -> {
            synchronized (VisualSurfaceHealthDetector.this) {
                if (!copyInFlight.get() && windowSampleBitmap != null && !windowSampleBitmap.isRecycled()) {
                    windowSampleBitmap.recycle();
                }
                windowSampleBitmap = null;
                if (webViewSampleBitmap != null && !webViewSampleBitmap.isRecycled()) {
                    webViewSampleBitmap.recycle();
                }
                webViewSampleBitmap = null;
                webViewSampleCanvas = null;
            }
        });
        try {
            pixelThread.quitSafely();
        } catch (Throwable ignored) {
        }
    }
}
