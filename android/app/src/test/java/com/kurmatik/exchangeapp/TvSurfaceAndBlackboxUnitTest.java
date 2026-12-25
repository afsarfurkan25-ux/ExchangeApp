package com.kurmatik.exchangeapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import org.junit.Test;

public class TvSurfaceAndBlackboxUnitTest {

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
}
