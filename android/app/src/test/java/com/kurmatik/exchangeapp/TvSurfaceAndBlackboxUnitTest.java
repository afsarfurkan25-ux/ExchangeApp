package com.kurmatik.exchangeapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;

public class TvSurfaceAndBlackboxUnitTest {

    /**
     * Skia/Android Canvas ile birebir aynı ön-çarpımlı (pre-concatenated: M' = M * Op)
     * 2B afin dönüşüm matrisini uygulayan saf JVM test tuvali.
     */
    private static final class AffineSampleTestCanvas
            implements VisualSurfaceHealthDetector.ViewportCanvasTransform {
        final int width;
        final int height;
        final int[] pixels;
        // 2x3 afin matris: [m00, m01, m02; m10, m11, m12]
        double m00 = 1.0;
        double m01 = 0.0;
        double m02 = 0.0;
        double m10 = 0.0;
        double m11 = 1.0;
        double m12 = 0.0;

        AffineSampleTestCanvas(int width, int height) {
            this.width = width;
            this.height = height;
            this.pixels = new int[width * height];
        }

        @Override
        public void scale(float sx, float sy) {
            // M' = M * S(sx, sy)
            m00 *= sx;
            m01 *= sy;
            m10 *= sx;
            m11 *= sy;
        }

        @Override
        public void translate(float dx, float dy) {
            // M' = M * T(dx, dy)
            m02 += m00 * dx + m01 * dy;
            m12 += m10 * dx + m11 * dy;
        }

        void fillRectInContentCoords(int left, int top, int right, int bottom, int argb) {
            int bx0 = (int) Math.floor(m00 * left + m01 * top + m02);
            int by0 = (int) Math.floor(m10 * left + m11 * top + m12);
            int bx1 = (int) Math.ceil(m00 * right + m01 * bottom + m02);
            int by1 = (int) Math.ceil(m10 * right + m11 * bottom + m12);

            int clampedX0 = Math.max(0, Math.min(width, Math.min(bx0, bx1)));
            int clampedX1 = Math.max(0, Math.min(width, Math.max(bx0, bx1)));
            int clampedY0 = Math.max(0, Math.min(height, Math.min(by0, by1)));
            int clampedY1 = Math.max(0, Math.min(height, Math.max(by0, by1)));

            for (int y = clampedY0; y < clampedY1; y++) {
                int row = y * width;
                for (int x = clampedX0; x < clampedX1; x++) {
                    pixels[row + x] = argb;
                }
            }
        }

        /**
         * View.drawBackground() ve Chromium AwContents.onDraw()'ın görünür pencereyi
         * [scrollX..scrollX+viewW, scrollY..scrollY+viewH] koordinatlarına çizmesini simüle eder.
         */
        void simulateScrolledWebViewDraw(int viewW, int viewH, int scrollX, int scrollY) {
            fillRectInContentCoords(scrollX, scrollY, scrollX + viewW, scrollY + viewH, 0xFF0A0E1A);
            for (int rowIdx = 0; rowIdx < 8; rowIdx++) {
                int top = scrollY + 90 + rowIdx * 110;
                int bottom = top + 72;
                int cardColor = (rowIdx % 2 == 0) ? 0xFF131B33 : 0xFF17223F;
                fillRectInContentCoords(scrollX + 80, top, scrollX + viewW - 80, bottom, cardColor);
                // Input alanları, altın başlıklar ve yeşil kaydet butonları
                fillRectInContentCoords(scrollX + 140, top + 18, scrollX + 520, top + 52, 0xFFE2E8F0);
                fillRectInContentCoords(scrollX + 760, top + 18, scrollX + 1080, top + 52, 0xFFF5D56E);
                fillRectInContentCoords(scrollX + 1220, top + 18, scrollX + 1540, top + 52, 0xFF4ADE80);
            }
        }
    }

    @Test
    public void detectsSolidWhiteGlBufferAsLockedWhite() {
        int[] buf = new int[96 * 54];
        Arrays.fill(buf, 0xFFFFFFFF);
        VisualSurfaceHealthDetector.AnalysisResult res =
                VisualSurfaceHealthDetector.analyzePixelBuffer(buf, 96, 54);
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_WHITE, res.verdict);
        assertTrue(res.isSurfaceAnomaly());
        assertFalse(res.isHealthy());
    }

    @Test
    public void detectsSolidBlackAndTransparentSurfaceAsLockedBlack() {
        int[] blackBuf = new int[96 * 54];
        Arrays.fill(blackBuf, 0xFF000000);
        VisualSurfaceHealthDetector.AnalysisResult blackRes =
                VisualSurfaceHealthDetector.analyzePixelBuffer(blackBuf, 96, 54);
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_BLACK, blackRes.verdict);
        assertTrue(blackRes.isSurfaceAnomaly());

        int[] transparentBuf = new int[96 * 54]; // 0x00000000
        VisualSurfaceHealthDetector.AnalysisResult transRes =
                VisualSurfaceHealthDetector.analyzePixelBuffer(transparentBuf, 96, 54);
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_BLACK, transRes.verdict);
    }

    @Test
    public void detectsUnpaintedFlatShowcaseBackgroundAsLockedFlatUnpainted() {
        int[] flatNavy = new int[96 * 54];
        Arrays.fill(flatNavy, 0xFF0A0E1A);
        VisualSurfaceHealthDetector.AnalysisResult res =
                VisualSurfaceHealthDetector.analyzePixelBuffer(flatNavy, 96, 54);
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_FLAT_UNPAINTED, res.verdict);
        assertTrue(res.isSurfaceAnomaly());
    }

    @Test
    public void classifiesRenderedShowcaseAndLoginScreensAsHealthy() {
        int[] showcase = new int[96 * 54];
        Arrays.fill(showcase, 0xFF0A0E1A);
        // Tablo satır zeminleri (#11192E / #17223F) + altın (#F5D56E) + yeşil (#4ADE80) fiyat pikselleri
        for (int y = 6; y < 48; y += 3) {
            int rowBg = (y % 2 == 0) ? 0xFF11192E : 0xFF17223F;
            for (int x = 4; x < 70; x++) {
                showcase[y * 96 + x] = rowBg;
            }
            showcase[y * 96 + 14] = 0xFFE2E8F0; // ürün adı glifi
            showcase[y * 96 + 38] = 0xFFF5D56E; // alış altın fiyatı
            showcase[y * 96 + 56] = 0xFF4ADE80; // satış yeşil fiyatı
        }
        VisualSurfaceHealthDetector.AnalysisResult res =
                VisualSurfaceHealthDetector.analyzePixelBuffer(showcase, 96, 54);
        assertEquals(VisualSurfaceHealthDetector.Verdict.HEALTHY, res.verdict);
        assertTrue(res.isHealthy());
        assertFalse(res.isSurfaceAnomaly());
    }

    @Test
    public void engagesSafeSoftwareRasterOn1080pBudgetTvsAndNeverResetsOnSporadicCrashes() {
        long fhdPixels = 1920L * 1080L;

        // 1.5 GB RAM MStar/Mali Onvo/Vestel TV -> 0. kareden itibaren doğrudan SAFE_SOFTWARE_1080P
        assertTrue(TvBlackbox.shouldEngageSafeSoftwareRaster(
                fhdPixels, 1450L, true, true, "ONVO mstar maserati", 0, 0, null
        ));

        // Kullanıcı manuel olarak HARDWARE_GL (override=false) seçmiş olsa bile oturumda 1 kez dahi
        // çökme veya yüzey kilitlenmesi yaşanırsa (5-15 dk arayla olsa dahi) anında SAFE_SOFTWARE'e geçer!
        assertFalse(TvBlackbox.shouldEngageSafeSoftwareRaster(
                fhdPixels, 3072L, false, false, "generic_arm64", 0, 0, Boolean.FALSE
        ));
        assertTrue(TvBlackbox.shouldEngageSafeSoftwareRaster(
                fhdPixels, 3072L, false, false, "generic_arm64", 1, 0, Boolean.FALSE
        ));
        assertTrue(TvBlackbox.shouldEngageSafeSoftwareRaster(
                fhdPixels, 3072L, false, false, "generic_arm64", 0, 1, Boolean.FALSE
        ));

        // 4K (3840x2160) UI tamponunda aşırı büyük yazılım Bitmap'i oluşturmamak için devreye girmez
        assertFalse(TvBlackbox.shouldEngageSafeSoftwareRaster(
                3840L * 2160L, 2048L, false, true, "mstar", 2, 1, Boolean.TRUE
        ));
    }

    @Test
    public void detectsBrokenOemPixelCopySentinelAndZeroAlphaReadbacksWithoutMaskingRealBlackLock() {
        int[] untouchedSentinel = new int[96 * 54];
        Arrays.fill(untouchedSentinel, VisualSurfaceHealthDetector.SENTINEL_UNTOUCHED_PIXEL);
        assertTrue(VisualSurfaceHealthDetector.isInvalidWindowReadback(untouchedSentinel, 96, 54));

        int[] zeroAlphaRomReadback = new int[96 * 54];
        Arrays.fill(zeroAlphaRomReadback, 0x00000000);
        assertTrue(VisualSurfaceHealthDetector.isInvalidWindowReadback(zeroAlphaRomReadback, 96, 54));

        // Gerçek opak siyah GL kilidi (0xFF000000) ve düz beyaz GL tamponu (0xFFFFFFFF) geçerli okumadır
        int[] realOpaqueBlackLock = new int[96 * 54];
        Arrays.fill(realOpaqueBlackLock, 0xFF000000);
        assertFalse(VisualSurfaceHealthDetector.isInvalidWindowReadback(realOpaqueBlackLock, 96, 54));
        assertEquals(
                VisualSurfaceHealthDetector.Verdict.LOCKED_BLACK,
                VisualSurfaceHealthDetector.analyzePixelBuffer(realOpaqueBlackLock, 96, 54).verdict
        );

        int[] realOpaqueWhiteLock = new int[96 * 54];
        Arrays.fill(realOpaqueWhiteLock, 0xFFFFFFFF);
        assertFalse(VisualSurfaceHealthDetector.isInvalidWindowReadback(realOpaqueWhiteLock, 96, 54));
    }

    @Test
    public void sanitizesTokensAndSecretsFromBlackboxLogs() {
        String dirty = "Fetch error https://x.supabase.co/rest?apikey=eyJhbGci123&access_token=sec999 Authorization: Bearer myJwt.123.456";
        String clean = TvBlackbox.sanitizeDiagnosticText(dirty);
        assertFalse(clean.contains("eyJhbGci123"));
        assertFalse(clean.contains("sec999"));
        assertFalse(clean.contains("myJwt.123.456"));
        assertTrue(clean.contains("[REDACTED]"));
    }

    @Test
    public void scrolledWebViewViewportSamplingTranslatesVisibleContentInto96x54Bitmap() {
        final int viewW = 1920;
        final int viewH = 1080;
        final int scrollX = 240;
        final int scrollY = 1620; // scrollY >= viewH (#/admin, #/panel veya #/register aşağı kaydırılmış)

        // 1. Regresyon kanıtı: (-scrollX, -scrollY) ötelemesi OLMADAN yalnızca scale(sx, sy) yapılırsa
        // görünür pencere [96x54] tamponunun tamamen dışına düşer ve sahte LOCKED_BLACK üretir!
        AffineSampleTestCanvas buggyUnscrolledCanvas = new AffineSampleTestCanvas(
                VisualSurfaceHealthDetector.SAMPLE_WIDTH,
                VisualSurfaceHealthDetector.SAMPLE_HEIGHT
        );
        VisualSurfaceHealthDetector.applyViewportSamplingTransform(
                buggyUnscrolledCanvas,
                viewW,
                viewH,
                0,
                0,
                VisualSurfaceHealthDetector.SAMPLE_WIDTH,
                VisualSurfaceHealthDetector.SAMPLE_HEIGHT
        );
        buggyUnscrolledCanvas.simulateScrolledWebViewDraw(viewW, viewH, scrollX, scrollY);
        VisualSurfaceHealthDetector.AnalysisResult buggyRes =
                VisualSurfaceHealthDetector.analyzePixelBuffer(
                        buggyUnscrolledCanvas.pixels,
                        VisualSurfaceHealthDetector.SAMPLE_WIDTH,
                        VisualSurfaceHealthDetector.SAMPLE_HEIGHT
                );
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_BLACK, buggyRes.verdict);

        // 2. Düzeltilmiş üretim dönüşümü: scale(sx, sy) + translate(-scrollX, -scrollY) ile
        // kaydırılmış görünür pencere tam olarak [0..96, 0..54] içine eşlenir ve HEALTHY döner!
        AffineSampleTestCanvas fixedScrolledCanvas = new AffineSampleTestCanvas(
                VisualSurfaceHealthDetector.SAMPLE_WIDTH,
                VisualSurfaceHealthDetector.SAMPLE_HEIGHT
        );
        VisualSurfaceHealthDetector.applyViewportSamplingTransform(
                fixedScrolledCanvas,
                viewW,
                viewH,
                scrollX,
                scrollY,
                VisualSurfaceHealthDetector.SAMPLE_WIDTH,
                VisualSurfaceHealthDetector.SAMPLE_HEIGHT
        );
        fixedScrolledCanvas.simulateScrolledWebViewDraw(viewW, viewH, scrollX, scrollY);
        VisualSurfaceHealthDetector.AnalysisResult fixedRes =
                VisualSurfaceHealthDetector.analyzePixelBuffer(
                        fixedScrolledCanvas.pixels,
                        VisualSurfaceHealthDetector.SAMPLE_WIDTH,
                        VisualSurfaceHealthDetector.SAMPLE_HEIGHT
                );
        assertEquals(VisualSurfaceHealthDetector.Verdict.HEALTHY, fixedRes.verdict);
        assertTrue(fixedRes.isHealthy());
        assertFalse(fixedRes.isSurfaceAnomaly());

        // 3. Çok derin dikey kaydırma (scrollY = 5 * viewH) ve negatif overscroll (scrollY = -120) sınır testleri
        for (int testScrollY : new int[]{0, 5400, -120}) {
            AffineSampleTestCanvas edgeCanvas = new AffineSampleTestCanvas(96, 54);
            VisualSurfaceHealthDetector.applyViewportSamplingTransform(
                    edgeCanvas, viewW, viewH, 0, testScrollY, 96, 54
            );
            edgeCanvas.simulateScrolledWebViewDraw(viewW, viewH, 0, testScrollY);
            assertEquals(
                    VisualSurfaceHealthDetector.Verdict.HEALTHY,
                    VisualSurfaceHealthDetector.analyzePixelBuffer(edgeCanvas.pixels, 96, 54).verdict
            );
        }

        // 4. Sıfır / negatif geçersiz boyutlarda sıfıra bölme hatası olmadan güvenli çıkış
        AffineSampleTestCanvas zeroBoundsCanvas = new AffineSampleTestCanvas(96, 54);
        VisualSurfaceHealthDetector.applyViewportSamplingTransform(zeroBoundsCanvas, 0, -10, 100, 200, 96, 54);
        assertEquals(1.0, zeroBoundsCanvas.m00, 1e-9);
        assertEquals(0.0, zeroBoundsCanvas.m02, 1e-9);
    }

    @Test
    public void nativeShieldSyncedClockAppliesPositiveNegativeAnd1970RtcOffsetsAndRejectsOverflow() {
        // Gerçek sunucu zamanı: 25 Aralık 2026 Cuma 11:30:45 Türkiye (GMT+03:00) = 2026-12-25T08:30:45Z
        final long realServerEpochMs = 1_798_187_445_000L;

        // 1. RTC pili bitmiş / NTP bozuk TV (1970-01-01 00:05:00 UTC = 300.000 ms)
        long broken1970TvClockMs = 300_000L;
        long offsetFrom1970 = realServerEpochMs - broken1970TvClockMs;
        NativeShowcaseShieldView.FormattedTurkeyClock synced1970 =
                NativeShowcaseShieldView.formatTurkeyClockParts(broken1970TvClockMs, offsetFrom1970);
        assertEquals("25.12.2026", synced1970.headerDateDots);
        assertEquals("11:30:45", synced1970.timeHms);
        assertEquals("25 Aralık Cuma", synced1970.dateSubtitleTr);

        // 2. İleri kaymış TV sistem saati (+3 saat 15 dk ileride -> negatif clockOffsetMs)
        long driftedAheadTvClockMs = realServerEpochMs + (3L * 3600_000L + 15L * 60_000L);
        long negativeOffset = realServerEpochMs - driftedAheadTvClockMs;
        NativeShowcaseShieldView.FormattedTurkeyClock syncedNegative =
                NativeShowcaseShieldView.formatTurkeyClockParts(driftedAheadTvClockMs, negativeOffset);
        assertEquals("25.12.2026", syncedNegative.headerDateDots);
        assertEquals("11:30:45", syncedNegative.timeHms);
        assertEquals("25 Aralık Cuma", syncedNegative.dateSubtitleTr);

        // 3. Long.MAX_VALUE / Long.MIN_VALUE taşma koruması (Math.abs(Long.MIN_VALUE) tuzağına düşmez!)
        assertEquals(0L, NativeShowcaseShieldView.sanitizeClockOffsetMs(Long.MAX_VALUE));
        assertEquals(0L, NativeShowcaseShieldView.sanitizeClockOffsetMs(Long.MIN_VALUE));

        // 4. Geçerli sistem saatini 2023 öncesine düşürecek bayat negatif ofset koruması
        assertEquals(
                realServerEpochMs,
                NativeShowcaseShieldView.computeSyncedEpochMs(realServerEpochMs, -400_000_000_000L)
        );
    }

    @Test
    public void nativeShieldRendersThickAyarDividerAndBottomHasOnsUsdEurQuotes() {
        // 1. 14 Ayar altın kalın ayırıcı (Madde #47) doğrulaması
        assertTrue(NativeShowcaseShieldView.shouldRenderThickAyarDivider(
                "14 Ayar", "gold", "gold", true, Boolean.TRUE
        ));
        // Eski v1.3.38 kalıcı JSON (type ve explicitThickFlag yokken) geriye dönük uyumluluk
        assertTrue(NativeShowcaseShieldView.shouldRenderThickAyarDivider(
                "14 Ayar", "", "", true, null
        ));
        assertTrue(NativeShowcaseShieldView.shouldRenderThickAyarDivider(
                "14 AYAR ALTIN", "gold", "gold", true, null
        ));
        // Tablonun en son satırıysa veya hemen arkasından döviz satırı geliyorsa kalın ayar çizgisi çizilmez
        assertFalse(NativeShowcaseShieldView.shouldRenderThickAyarDivider(
                "14 Ayar", "gold", "gold", false, Boolean.TRUE
        ));
        assertFalse(NativeShowcaseShieldView.shouldRenderThickAyarDivider(
                "14 Ayar", "gold", "currency", true, null
        ));
        assertFalse(NativeShowcaseShieldView.shouldRenderThickAyarDivider(
                "18 Ayar", "gold", "gold", true, null
        ));

        // 2. Alt çubuk USD/TRY, EUR/TRY solda ve HAS, ONS sağda sırasıyla doğrulaması (BottomBar.tsx v1.3.70+ ile eşleşir)
        List<NativeShowcaseShieldView.BottomQuoteItem> usdEurExtras = Arrays.asList(
                new NativeShowcaseShieldView.BottomQuoteItem("USD/TRY", "51.00 - 51.75"),
                new NativeShowcaseShieldView.BottomQuoteItem("EUR/TRY", "55.00 - 55.25")
        );
        List<NativeShowcaseShieldView.BottomQuoteItem> fullBottom =
                NativeShowcaseShieldView.buildBottomQuoteItems("6010.00", "3640.00", usdEurExtras, true);
        assertEquals(4, fullBottom.size());
        assertEquals("USD/TRY", fullBottom.get(0).label);
        assertEquals("51.00 - 51.75", fullBottom.get(0).value);
        assertEquals("EUR/TRY", fullBottom.get(1).label);
        assertEquals("55.00 - 55.25", fullBottom.get(1).value);
        assertEquals("HAS", fullBottom.get(2).label);
        assertEquals("6010.00", fullBottom.get(2).value);
        assertEquals("ONS", fullBottom.get(3).label);
        assertEquals("3640.00", fullBottom.get(3).value);

        // İlk kurulum (henüz hiçbir veri yokken) boş liste dönerek yedek koruma metnini korur
        assertTrue(NativeShowcaseShieldView.buildBottomQuoteItems(
                "", "", Collections.emptyList(), false
        ).isEmpty());
    }

    @Test
    public void nativeShieldPreventsPostNtpYear2083DoubleOffsetAndPreservesDeadRtc1970Boot() {
        final long realServer2026Ms = 1_798_187_445_000L; // 25.12.2026 11:30:45 TRT
        final long boot1970Ms = 30_000L; // 1970-01-01 00:00:30 UTC
        final long offsetFrom1970 = realServer2026Ms - boot1970Ms;

        // 1. Canlı oturum sırasında (elapsedRealtime 10.000 -> 20.000ms ilerlerken) Android NTP servisi
        // sistem saatini 1970'ten 2026'ya sıçratsa bile monotonik çapa 2083 yılına FIRLAMAZ!
        long midSessionNtpFixedWallMs = realServer2026Ms + 10_000L;
        long liveResolved = NativeShowcaseShieldView.resolveLiveAnchoredEpochMs(
                midSessionNtpFixedWallMs,
                20_000L,
                true,
                realServer2026Ms,
                10_000L,
                offsetFrom1970,
                realServer2026Ms
        );
        NativeShowcaseShieldView.FormattedTurkeyClock liveParts =
                NativeShowcaseShieldView.formatTurkeyClockAtEpoch(liveResolved);
        assertEquals("25.12.2026", liveParts.headerDateDots);
        assertEquals("11:30:55", liveParts.timeHms);

        // 2. NTP saati düzelttikten sonra uygulama soğuk yeniden başlatıldığında SharedPreferences'ta
        // eski +56.9 yıllık (veya 2020 derleme tarihinden +6.9 yıllık) ofset kalmış olsa bile çift eklenmez!
        long offsetFrom2020BuildDate = realServer2026Ms - 1_577_836_800_000L; // ~+6.98 yıl
        long nextBootWall2026Ms = realServer2026Ms + 120_000L;
        assertEquals(
                nextBootWall2026Ms,
                NativeShowcaseShieldView.computeSyncedEpochMs(nextBootWall2026Ms, offsetFrom1970, realServer2026Ms)
        );
        assertEquals(
                nextBootWall2026Ms,
                NativeShowcaseShieldView.computeSyncedEpochMs(nextBootWall2026Ms, offsetFrom2020BuildDate, realServer2026Ms)
        );
        // Eski v1.3.39 kaydı (refEpoch=0L) ile yükseltmede dahi 2026 saatinin üstüne +56 yıl eklenmez
        assertEquals(
                nextBootWall2026Ms,
                NativeShowcaseShieldView.computeSyncedEpochMs(nextBootWall2026Ms, offsetFrom1970, 0L)
        );

        // 3. Ancak RTC pili hala bitikse ve TV tekrar 1970 tarihinde çevrimdışı açıldıysa ofset korunur!
        long coldOffline1970Ms = 45_000L;
        NativeShowcaseShieldView.FormattedTurkeyClock offline1970Parts =
                NativeShowcaseShieldView.formatTurkeyClockParts(coldOffline1970Ms, offsetFrom1970, realServer2026Ms);
        assertEquals("25.12.2026", offline1970Parts.headerDateDots);

        // 4. 64-bit işaretli toplama taşması (overflow wrap) koruması
        long nearMax = Long.MAX_VALUE - 500L;
        assertTrue(NativeShowcaseShieldView.computeSyncedEpochMs(nearMax, 5_000L, 0L) > 0L);
    }

    @Test
    public void nativeShieldPreservesLastValidHasOnsAcrossOfflineBootAndScales720pLayoutWithoutClipping() {
        // 1. Çevrimdışı açılışta veya /api/live-quotes yanıtından önce gelen "—" yer tutucusu
        // önbellekteki son geçerli HAS/ONS değerlerini ezmez
        assertEquals("6010.00", NativeShowcaseShieldView.resolveEffectiveLiveQuote("—", "6010.00"));
        assertEquals("3640.00", NativeShowcaseShieldView.resolveEffectiveLiveQuote("", "3640.00"));
        assertEquals("6025.50", NativeShowcaseShieldView.resolveEffectiveLiveQuote("6025.50", "6010.00"));
        assertEquals("—", NativeShowcaseShieldView.resolveEffectiveLiveQuote("—", ""));

        // 2. 32" HD-Ready Android TV (1280x720 @240dpi -> 853x480dp) 4'lü alt bantta (HAS|ONS|USD|EUR)
        // daraltılmış DIP ölçeği ve kısa alt bilgi ("kurmatik.net") kullanarak taşmayı sıfırlar
        NativeShowcaseShieldView.AdaptiveShieldLayout hd720 =
                NativeShowcaseShieldView.computeAdaptiveShieldLayout(1280, 720, 1.5f, 4);
        assertTrue(hd720.uiScale < 0.92f && hd720.uiScale >= 0.76f);
        assertTrue(hd720.useCompactFooter);
        assertTrue(hd720.rowPriceDip <= 14.5f);

        // 3. Standart Full HD Android TV (1920x1080 @320dpi -> 960x540dp) tam alt bilgiyi korur
        NativeShowcaseShieldView.AdaptiveShieldLayout fhd1080 =
                NativeShowcaseShieldView.computeAdaptiveShieldLayout(1920, 1080, 2.0f, 4);
        assertEquals(1.0f, fhd1080.uiScale, 0.01f);
        assertFalse(fhd1080.useCompactFooter);
    }

    @Test
    public void pixelCopyFallbackReconciles4kHardwareOoprUnpaintedCanvasWithoutMaskingSoftwareLocks() {
        int[] flatNavy = new int[96 * 54];
        Arrays.fill(flatNavy, 0xFF0A0E1A);
        VisualSurfaceHealthDetector.AnalysisResult rawFlat =
                VisualSurfaceHealthDetector.analyzePixelBuffer(flatNavy, 96, 54);
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_FLAT_UNPAINTED, rawFlat.verdict);

        // 4K HARDWARE_GL (OOP-R, softwareLayer=false) + bozuk ROM PixelCopy geri dönüşünde
        // yazılım Canvas'ına GPU karoları çizilemediği için CAPTURE_ERROR dönmeli (sonsuz yıkım döngüsü engeli!)
        VisualSurfaceHealthDetector.AnalysisResult ooprFallback =
                VisualSurfaceHealthDetector.reconcileFallbackInternalDrawResult(rawFlat, false);
        assertEquals(VisualSurfaceHealthDetector.Verdict.CAPTURE_ERROR, ooprFallback.verdict);
        assertFalse(ooprFallback.isSurfaceAnomaly());

        // <=1080p SAFE_SOFTWARE_1080P (softwareLayer=true) modunda ise yazılım tuvali %100 yetkilidir
        VisualSurfaceHealthDetector.AnalysisResult swFallback =
                VisualSurfaceHealthDetector.reconcileFallbackInternalDrawResult(rawFlat, true);
        assertEquals(VisualSurfaceHealthDetector.Verdict.LOCKED_FLAT_UNPAINTED, swFallback.verdict);
        assertTrue(swFallback.isSurfaceAnomaly());
    }

    @Test
    public void apkUpdaterForcesRedownloadWhenCachedSha256DiffersAtEqualVersionCodeAndReusesExactMatch()
            throws Exception {
        final String shaBuildA = "1111111122222222333333334444444455555555666666667777777788888888";
        final String shaBuildB = "aaaaaaaabbbbbbbbccccccccddddddddeeeeeeeeffffffff0000000099999999";

        // 1. Eşit versionCode (43) ve versionName ("1.3.39") olsa bile manifest.sha256 farklıysa
        // önbellekteki eski APK ASLA yeniden kullanılmaz; taze indirme zorlanır!
        assertFalse(TvApkUpdater.shouldReuseCachedUpdateApk(
                43, "1.3.39", 3_618_712L, shaBuildA,
                43, "1.3.39", 3_618_712L, shaBuildB
        ));

        // 2. Eşit SHA-256 görünse dahi dosya boyutu beklenen boyuttan farklıysa veya <500 KB ise reddedilir
        assertFalse(TvApkUpdater.shouldReuseCachedUpdateApk(
                44, "1.3.40", 3_618_712L, shaBuildB,
                44, "1.3.40", 3_622_817L, shaBuildB
        ));
        assertFalse(TvApkUpdater.shouldReuseCachedUpdateApk(
                44, "1.3.40", 499_999L, shaBuildB,
                44, "1.3.40", 499_999L, shaBuildB
        ));

        // 3. Sunucuda geri alma (rollback: önbellekte code=45, sunucuda code=44) veya bozuk/boş SHA-256 reddedilir
        assertFalse(TvApkUpdater.shouldReuseCachedUpdateApk(
                45, "1.3.41", 3_622_817L, shaBuildB,
                44, "1.3.40", 3_622_817L, shaBuildB
        ));
        assertFalse(TvApkUpdater.shouldReuseCachedUpdateApk(
                44, "1.3.40", 3_622_817L, "",
                44, "1.3.40", 3_622_817L, shaBuildB
        ));
        assertFalse(TvApkUpdater.shouldReuseCachedUpdateApk(
                44, "1.3.40", 3_622_817L, null,
                44, "1.3.40", 3_622_817L, shaBuildB
        ));
        assertFalse(TvApkUpdater.isValidSha256Hex("zzzzzzzz22222222333333334444444455555555666666667777777788888888"));

        // 4. Birebir sürüm, boyut ve büyük/küçük harf duyarsız SHA-256 eşleşmesinde önbellek güvenle kullanılır
        assertTrue(TvApkUpdater.shouldReuseCachedUpdateApk(
                44, "1.3.40", 3_622_817L, shaBuildB.toUpperCase(),
                44, "1.3.40", 3_622_817L, shaBuildB
        ));
        // Manifestte size belirtilmemişse (-1L) geçerli >=500 KB boyut + birebir SHA-256 kabul edilir
        assertTrue(TvApkUpdater.shouldReuseCachedUpdateApk(
                44, "1.3.40", 500_000L, shaBuildB,
                44, "1.3.40", -1L, shaBuildB
        ));

        // 5. Gerçek dosya üzerinde computeFileSha256 doğrulaması (tek blok + >32KB çoklu blok) ve eksik/boş dosya sınır testleri
        File tempFile = File.createTempFile("kurmatik-sha-test-", ".bin");
        try {
            assertEquals("", TvApkUpdater.computeFileSha256(tempFile)); // 0 bayt dosya -> ""
            try (FileOutputStream fos = new FileOutputStream(tempFile)) {
                fos.write("kurmatik-tv-ota-integrity".getBytes(StandardCharsets.UTF_8));
            }
            String actualHash = TvApkUpdater.computeFileSha256(tempFile);
            assertTrue(TvApkUpdater.isValidSha256Hex(actualHash));
            assertEquals(
                    "2541699a9d12c46d75446f0ce6e5daefc73b6104a0a2de86bd59cc34583604b0",
                    actualHash
            );

            // >32 KB (80 KB) çoklu okuma bloğu doğrulaması
            byte[] multiChunkPayload = new byte[80 * 1024];
            Arrays.fill(multiChunkPayload, (byte) 0x5A);
            try (FileOutputStream fos = new FileOutputStream(tempFile)) {
                fos.write(multiChunkPayload);
            }
            String multiChunkHash = TvApkUpdater.computeFileSha256(tempFile);
            assertTrue(TvApkUpdater.isValidSha256Hex(multiChunkHash));
            java.security.MessageDigest expectedMd = java.security.MessageDigest.getInstance("SHA-256");
            expectedMd.update(multiChunkPayload);
            StringBuilder expectedHex = new StringBuilder(64);
            for (byte b : expectedMd.digest()) {
                expectedHex.append(String.format(java.util.Locale.US, "%02x", b & 0xff));
            }
            assertEquals(expectedHex.toString(), multiChunkHash);
        } finally {
            //noinspection ResultOfMethodCallIgnored
            tempFile.delete();
        }
        assertEquals("", TvApkUpdater.computeFileSha256(null));
        assertEquals("", TvApkUpdater.computeFileSha256(new File("non-existent-kurmatik-file.apk")));

        // 6. .sha256 yan dosyası (sidecar) atomik okuma/yazma ve bozuk/eksik yan dosya reddi
        File sidecar = File.createTempFile("kurmatik-sidecar-test-", ".sha256");
        File apkCandidate = File.createTempFile("kurmatik-apk-candidate-", ".apk");
        try {
            byte[] validApkBytes = new byte[520 * 1024];
            Arrays.fill(validApkBytes, (byte) 0x3C);
            try (FileOutputStream fos = new FileOutputStream(apkCandidate, false)) {
                fos.write(validApkBytes);
            }
            String realApkSha = TvApkUpdater.computeFileSha256(apkCandidate);
            assertTrue(TvApkUpdater.isValidSha256Hex(realApkSha));

            // Yan dosya henüz yazılmamışsa veya silinmişse DOĞRULANMAMIŞ APK ASLA KABUL EDİLMEZ!
            //noinspection ResultOfMethodCallIgnored
            sidecar.delete();
            assertEquals(
                    "",
                    TvApkUpdater.verifyCachedApkSha256AgainstSidecar(
                            apkCandidate, sidecar, TvApkUpdater.MIN_VALID_APK_BYTES
                    )
            );

            // Atomik yan dosya yazımı başarılı olduğunda birebir eşleşir
            assertTrue(TvApkUpdater.writeSha256SidecarAtomically(sidecar, realApkSha.toUpperCase()));
            assertEquals(realApkSha, TvApkUpdater.readSha256SidecarQuietly(sidecar));
            assertEquals(
                    realApkSha,
                    TvApkUpdater.verifyCachedApkSha256AgainstSidecar(
                            apkCandidate, sidecar, TvApkUpdater.MIN_VALID_APK_BYTES
                    )
            );

            // Yan dosya bozulduğunda (non-hex veya boş 0 bayt) "" dönerek doğrulamayı kesinlikle REDDEDER!
            try (FileOutputStream fos = new FileOutputStream(sidecar, false)) {
                fos.write("corrupted-non-hex-sidecar".getBytes(StandardCharsets.UTF_8));
            }
            assertEquals("", TvApkUpdater.readSha256SidecarQuietly(sidecar));
            assertEquals(
                    "",
                    TvApkUpdater.verifyCachedApkSha256AgainstSidecar(
                            apkCandidate, sidecar, TvApkUpdater.MIN_VALID_APK_BYTES
                    )
            );

            // Yan dosya geçerli hex ama farklı bir APK özetiyse reddeder
            assertTrue(TvApkUpdater.writeSha256SidecarAtomically(sidecar, shaBuildA));
            assertEquals(
                    "",
                    TvApkUpdater.verifyCachedApkSha256AgainstSidecar(
                            apkCandidate, sidecar, TvApkUpdater.MIN_VALID_APK_BYTES
                    )
            );
        } finally {
            //noinspection ResultOfMethodCallIgnored
            sidecar.delete();
            //noinspection ResultOfMethodCallIgnored
            apkCandidate.delete();
        }
    }

    @Test
    public void apkUpdaterRejectsDeMorganVersionDowngradePromotesSilentCheckAndStagesIsolatedInstallCopy()
            throws Exception {
        final String shaOld = "1111111122222222333333334444444455555555666666667777777788888888";

        // 1. De Morgan regresyon testi: archiveCode < installedCode (43 < 44) iken versionName daha yüksek
        // ("2.0.0" > "1.3.40") görünse dahi Android PackageManager INSTALL_FAILED_VERSION_DOWNGRADE
        // fırlatacağı için KESİNLİKLE reddedilmelidir!
        assertFalse(TvApkUpdater.isArchiveNewerThanInstalled(43, "2.0.0", 44, "1.3.40"));
        assertFalse(TvApkUpdater.isArchiveNewerThanInstalled(0, "2.0.0", 44, "1.3.40"));
        assertFalse(TvApkUpdater.isArchiveNewerThanInstalled(44, "1.3.40", 44, "1.3.40"));
        assertFalse(TvApkUpdater.isArchiveNewerThanInstalled(44, "1.3.39", 44, "1.3.40"));
        assertTrue(TvApkUpdater.isArchiveNewerThanInstalled(45, "1.3.41", 44, "1.3.40"));
        assertTrue(TvApkUpdater.isArchiveNewerThanInstalled(44, "1.3.41", 44, "1.3.40"));

        // 2. İndirme öncesi önbellek geçersiz kılma politikası:
        // - Eşit versionCode + farklı SHA-256 (hatalı hotfix) -> hemen silinmeli (true)
        assertTrue(TvApkUpdater.shouldInvalidateCachedApkBeforeDownload(
                43, "1.3.39", 3_618_712L, shaOld, 43, "1.3.39"
        ));
        // - Sunucu geri alması (rollback: cached 45 > remote 44) -> hemen silinmeli (true)
        assertTrue(TvApkUpdater.shouldInvalidateCachedApkBeforeDownload(
                45, "1.3.41", 3_625_070L, shaOld, 44, "1.3.40"
        ));
        // - Geçerli ara sürüm yedeği (local 42 < cached 43 < remote 44) -> yeni .part inip doğrulanana dek KORUNMALI (false)
        assertFalse(TvApkUpdater.shouldInvalidateCachedApkBeforeDownload(
                43, "1.3.39", 3_622_817L, shaOld, 44, "1.3.40"
        ));

        // 3. Sessiz açılış denetimi (checkForUpdates(true)) sürerken kullanıcı "Güncellemeleri Al"
        // (checkForUpdates(false)) tıkladığında denetim etkileşimli moda yükseltilir ve "up-to-date" / "error"
        // bitiş olayları yutulmadan WebView JS katmanına iletilir!
        AtomicBoolean activeSilent = new AtomicBoolean(true);
        assertFalse(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "checking"));
        assertFalse(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "up-to-date"));
        assertFalse(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "error"));
        assertTrue(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "downloaded"));

        // İkinci bir sessiz çağrı etkileşimli moda yükseltmez
        assertFalse(TvApkUpdater.promoteCheckToInteractiveIfNeeded(activeSilent, true));
        assertTrue(activeSilent.get());

        // Kullanıcının manuel tıklaması (requestedSilent=false) anında etkileşimli moda yükseltir!
        assertTrue(TvApkUpdater.promoteCheckToInteractiveIfNeeded(activeSilent, false));
        assertFalse(activeSilent.get());
        assertTrue(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "downloading"));
        assertTrue(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "up-to-date"));
        assertTrue(TvApkUpdater.shouldDispatchUpdaterEventToJs(activeSilent.get(), "error"));

        // 4. PackageInstaller FileProvider yarışı koruması: Kurmatik-Exchange-TV-install.apk kopyası
        // hazırlandıktan sonra arka planda Kurmatik-Exchange-TV.apk silinse veya yeni sürümle değişse bile
        // kurulum kopyası bozulmadan kalır!
        File sourceApk = File.createTempFile("kurmatik-src-", ".apk");
        File handoffApk = File.createTempFile("kurmatik-handoff-", ".apk");
        //noinspection ResultOfMethodCallIgnored
        handoffApk.delete();
        try {
            byte[] payload = new byte[512 * 1024];
            Arrays.fill(payload, (byte) 0x7E);
            try (FileOutputStream fos = new FileOutputStream(sourceApk, false)) {
                fos.write(payload);
            }
            String srcSha = TvApkUpdater.computeFileSha256(sourceApk);

            // Yanlış SHA-256 ile kopyalama reddedilir
            assertNull(TvApkUpdater.stageApkForPackageInstaller(sourceApk, handoffApk, shaOld));
            assertFalse(handoffApk.exists());

            // Doğru SHA-256 ile izole kurulum kopyası üretilir
            File staged = TvApkUpdater.stageApkForPackageInstaller(sourceApk, handoffApk, srcSha);
            assertNotNull(staged);
            assertTrue(staged.isFile());
            assertEquals(srcSha, TvApkUpdater.computeFileSha256(staged));

            // Kaynak APK arka planda silinse dahi PackageInstaller'ın okuduğu handoff dosyası sağlamdır
            assertTrue(sourceApk.delete());
            assertTrue(handoffApk.isFile());
            assertEquals(srcSha, TvApkUpdater.computeFileSha256(handoffApk));
        } finally {
            //noinspection ResultOfMethodCallIgnored
            sourceApk.delete();
            //noinspection ResultOfMethodCallIgnored
            handoffApk.delete();
        }
    }

    @Test
    public void blackboxPresenceSummaryFormatsLightweightTelemetryWithoutParsingEventRing() {
        String summary = TvBlackbox.formatPresenceSummary(
                "1.3.42",
                "ONVO OV43F250",
                "SAFE_SOFTWARE_1080P",
                312L,
                1024L,
                "com.google.android.webview@120.0.6099.230",
                2
        );
        assertTrue(summary.contains("v1.3.42"));
        assertTrue(summary.contains("ONVO OV43F250"));
        assertTrue(summary.contains("SAFE_SOFTWARE_1080P"));
        assertTrue(summary.contains("RAM 312/1024MB"));
        assertTrue(summary.contains("Kurtarma:2"));
        assertTrue(summary.length() <= 180);
    }
}
