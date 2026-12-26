package com.kurmatik.exchangeapp;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Test;

public class TvWebBundleUpdaterUnitTest {

    private static final String SHA_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private static final String SHA_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    private static final String SHA_C = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

    @Test
    public void trustedBundleUrlEnforcesHttpsHostAndReleasesPath() {
        assertTrue(TvWebBundleUpdater.isTrustedWebBundleUrl("https://kurmatik.net/indir/web-releases/v1.3.46/web-bundle.zip"));
        assertTrue(TvWebBundleUpdater.isTrustedWebBundleUrl("https://www.kurmatik.net/indir/web-releases/v1.3.47/web-bundle.zip"));

        assertFalse(TvWebBundleUpdater.isTrustedWebBundleUrl("http://kurmatik.net/indir/web-releases/v1.3.46/web-bundle.zip"));
        assertFalse(TvWebBundleUpdater.isTrustedWebBundleUrl("https://evil.example/indir/web-releases/v1.3.46/web-bundle.zip"));
        assertFalse(TvWebBundleUpdater.isTrustedWebBundleUrl("https://kurmatik.net/assets/index.js"));
        assertFalse(TvWebBundleUpdater.isTrustedWebBundleUrl("https://kurmatik.net/indir/web-releases/../secret.zip"));
        assertFalse(TvWebBundleUpdater.isTrustedWebBundleUrl("https://kurmatik.net:8443/indir/web-releases/v1.3.46/web-bundle.zip"));
    }

    @Test
    public void decideRemoteActionHandlesForwardRollbackIncompatibleAndRejected() {
        // Yeni sürüm ve native uyumlu -> indir
        assertEquals(
                TvWebBundleUpdater.RemoteAction.DOWNLOAD_TO_INACTIVE,
                TvWebBundleUpdater.decideRemoteAction(50, SHA_B, SHA_A, "", "", "", 50)
        );
        // Yedek odada zaten mevcut (Admin rollback) -> indirmeden aktifleştir
        assertEquals(
                TvWebBundleUpdater.RemoteAction.ACTIVATE_CACHED_INACTIVE,
                TvWebBundleUpdater.decideRemoteAction(50, SHA_A, SHA_B, "", SHA_A, "", 50)
        );
        // Daha yeni APK gerektiriyor -> bloke et
        assertEquals(
                TvWebBundleUpdater.RemoteAction.BLOCKED_INCOMPATIBLE_NATIVE,
                TvWebBundleUpdater.decideRemoteAction(55, SHA_C, SHA_A, "", "", "", 50)
        );
        // Yangında geri alınmış SHA-256 -> tekrar indirme/deneme!
        assertEquals(
                TvWebBundleUpdater.RemoteAction.SKIP_REJECTED,
                TvWebBundleUpdater.decideRemoteAction(50, SHA_B, SHA_A, "", "", SHA_B, 50)
        );
        // Zaten aktif veya pending -> işlem yok
        assertEquals(
                TvWebBundleUpdater.RemoteAction.NONE,
                TvWebBundleUpdater.decideRemoteAction(50, SHA_A, SHA_A, "", "", "", 50)
        );
        assertEquals(
                TvWebBundleUpdater.RemoteAction.NONE,
                TvWebBundleUpdater.decideRemoteAction(50, SHA_B, SHA_A, SHA_B, "", "", 50)
        );
    }

    @Test
    public void blueGreenStateMachinePromotesConfirmsAndRollsBackOnFire() {
        TvWebBundleUpdater.SlotState state = new TvWebBundleUpdater.SlotState();
        state.lastApkVersionCode = 50;

        // 1) İlk OTA (v1.3.47 -> green) pending olarak hazırlandı
        state.pendingSlot = "green";
        state.pendingVersion = "1.3.47";
        state.pendingSha256 = SHA_A;

        String boot1 = state.resolveOnBoot(true, false, false);
        assertEquals("PROMOTED_PENDING:green:1.3.47", boot1);
        assertEquals("green", state.activeSlot);
        assertFalse(state.activeConfirmed);
        assertEquals(1, state.activeBootAttempts);

        // 2) Piksel doğrulaması geçti -> onaylandı
        assertTrue(state.markConfirmed());
        assertTrue(state.activeConfirmed);
        assertEquals(0, state.activeBootAttempts);

        // 3) Sonraki OTA (v1.3.48 -> blue) indirildi ve açılışta aktif oldu
        state.pendingSlot = "blue";
        state.pendingVersion = "1.3.48";
        state.pendingSha256 = SHA_B;
        assertEquals("PROMOTED_PENDING:blue:1.3.48", state.resolveOnBoot(true, true, true));
        assertEquals("blue", state.activeSlot);
        assertEquals("green", state.prevSlot);
        assertFalse(state.activeConfirmed);

        // 4) YANGIN! (22 sn takılma / çökme) -> anında önceki sağlam green odaya dön ve SHA_B'yi reddet!
        String rb = state.rollbackOnFailure("LOAD_STALL_TIMEOUT", true);
        assertTrue(rb.startsWith("ROLLED_BACK:blue->green"));
        assertEquals("green", state.activeSlot);
        assertEquals("1.3.47", state.activeVersion);
        assertEquals(SHA_A, state.activeSha256);
        assertTrue(state.activeConfirmed);
        assertEquals(SHA_B, state.rejectedSha256);

        // 5) Yeni APK (versionCode 51) kuruldu -> tüm eski OTA state sıfırlanıp bundled açılır
        assertTrue(state.applyNewBinaryReset(51));
        assertEquals("bundled", state.activeSlot);
        assertEquals("", state.rejectedSha256);
        assertEquals(51, state.lastApkVersionCode);
    }

    @Test
    public void unconfirmedBootRollsBackAfterTwoFailedBoots() {
        TvWebBundleUpdater.SlotState state = new TvWebBundleUpdater.SlotState();
        state.lastApkVersionCode = 50;
        state.activeSlot = "green";
        state.activeVersion = "1.3.49";
        state.activeSha256 = SHA_C;
        state.activeConfirmed = false;
        state.activeBootAttempts = 1;
        state.prevSlot = "bundled";

        assertEquals("RETRY_UNCONFIRMED:green:2", state.resolveOnBoot(false, true, false));
        assertEquals("green", state.activeSlot);

        String thirdBoot = state.resolveOnBoot(false, true, false);
        assertTrue(thirdBoot.startsWith("ROLLED_BACK:green->bundled"));
        assertEquals("bundled", state.activeSlot);
        assertEquals(SHA_C, state.rejectedSha256);
    }

    @Test
    public void resolveSafeZipTargetBlocksPathTraversalAndAbsolutePaths() throws Exception {
        File tmpRoot = Files.createTempDirectory("kurmatik-zip-guard").toFile();
        try {
            File safe = TvWebBundleUpdater.resolveSafeZipTarget(tmpRoot, "assets/index.js");
            assertTrue(safe.getCanonicalPath().startsWith(tmpRoot.getCanonicalPath()));

            String[] attacks = {
                    "../evil.txt",
                    "..\\evil.txt",
                    "assets/../../evil.txt",
                    "/etc/passwd",
                    "C:\\Windows\\system32\\evil.dll",
                    "",
                    "good\0evil.js"
            };
            for (String atk : attacks) {
                try {
                    TvWebBundleUpdater.resolveSafeZipTarget(tmpRoot, atk);
                    fail("Saldırı yolu engellenmeliydi: " + atk);
                } catch (SecurityException expected) {
                    // beklenen güvenlik reddi
                }
            }
        } finally {
            tmpRoot.delete();
        }
    }

    @Test
    public void extractVerifiedZipAcceptsValidBundleAndRejectsZipSlip() throws Exception {
        File work = Files.createTempDirectory("kurmatik-zip-extract").toFile();
        try {
            File validZip = new File(work, "valid.zip");
            String html = "<!doctype html><html><head><title>Kurmatik Exchange TV</title></head><body><div id='root'>"
                    + "Kurmatik Canli Altin ve Doviz Ekrani</div></body></html>";
            try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(validZip))) {
                zos.putNextEntry(new ZipEntry("index.html"));
                zos.write(html.getBytes(StandardCharsets.UTF_8));
                zos.closeEntry();
                zos.putNextEntry(new ZipEntry("assets/app.js"));
                zos.write("console.log('ok');".getBytes(StandardCharsets.UTF_8));
                zos.closeEntry();
            }
            File destOk = new File(work, "ok");
            assertTrue(destOk.mkdirs());
            TvWebBundleUpdater.extractVerifiedZip(validZip, destOk);
            assertTrue(new File(destOk, "index.html").isFile());
            assertTrue(new File(destOk, "assets/app.js").isFile());

            File badZip = new File(work, "bad.zip");
            try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(badZip))) {
                zos.putNextEntry(new ZipEntry("../escape.txt"));
                zos.write("boom".getBytes(StandardCharsets.UTF_8));
                zos.closeEntry();
            }
            File destBad = new File(work, "bad");
            assertTrue(destBad.mkdirs());
            try {
                TvWebBundleUpdater.extractVerifiedZip(badZip, destBad);
                fail("ZIP-slip paketi reddedilmeliydi");
            } catch (SecurityException expected) {
                // beklenen güvenlik reddi
            }
        } finally {
            deleteDir(work);
        }
    }

    @Test
    public void chooseInactiveSlotAlwaysFlipsBetweenBlueAndGreen() {
        assertEquals("green", TvWebBundleUpdater.chooseInactiveSlot("blue"));
        assertEquals("blue", TvWebBundleUpdater.chooseInactiveSlot("green"));
        assertEquals("green", TvWebBundleUpdater.chooseInactiveSlot("bundled"));
    }

    @Test
    public void parseManifestJsonSupportsSupabaseArrayAndStaticManifest() {
        String supaArr = "[{\"version_name\":\"1.3.47\",\"version_code\":51,\"min_native_version_code\":50,"
                + "\"bundle_url\":\"https://kurmatik.net/indir/web-releases/v1.3.47/web-bundle.zip\","
                + "\"sha256\":\"" + SHA_A + "\",\"size_bytes\":385000,\"slot\":\"green\"}]";
        TvWebBundleUpdater.ManifestRecord r1 = TvWebBundleUpdater.parseManifestJson(supaArr);
        assertEquals("1.3.47", r1.versionName);
        assertEquals(51, r1.versionCode);
        assertEquals(50, r1.minNativeVersionCode);
        assertEquals(385000L, r1.sizeBytes);
        assertEquals(SHA_A, r1.sha256);

        String staticJson = "{\"versionName\":\"1.3.46\",\"versionCode\":50,\"minNativeVersionCode\":50,"
                + "\"bundleUrl\":\"https://kurmatik.net/indir/web-releases/v1.3.46/web-bundle.zip\","
                + "\"sha256\":\"" + SHA_B + "\",\"size\":383166}";
        TvWebBundleUpdater.ManifestRecord r2 = TvWebBundleUpdater.parseManifestJson(staticJson);
        assertEquals("1.3.46", r2.versionName);
        assertEquals(50, r2.versionCode);
        assertEquals(383166L, r2.sizeBytes);
        assertEquals(SHA_B, r2.sha256);

        assertEquals(null, TvWebBundleUpdater.parseManifestJson("[]"));
        assertEquals(null, TvWebBundleUpdater.parseManifestJson("{\"versionName\":\"1.0.0\",\"sha256\":\"bad\"}"));
    }

    private static void deleteDir(File f) {
        if (f == null || !f.exists()) return;
        File[] list = f.listFiles();
        if (list != null) {
            for (File c : list) deleteDir(c);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
