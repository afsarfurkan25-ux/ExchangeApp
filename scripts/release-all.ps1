param(
    [string]$Version = "",
    [string]$WebRoot = "C:\KurmatikWeb",
    [string]$PublicBaseUrl = "https://kurmatik.net",
    [switch]$SkipDeploy,
    [switch]$StageOnly,
    [switch]$AllowDirectLive,
    [switch]$WebOnly,
    [int]$MinNativeVersionCode = 0
)

# Guvenlik Kapisi: Admin onaylamadan hicbir kod canliya / uye-yonetici panellerine sizmasin.
# -AllowDirectLive verilmedikce her calistirma varsayilan olarak STAGED modunda calisir.
$IsStaged = -not $AllowDirectLive
if ($StageOnly -and $AllowDirectLive) {
    throw "-StageOnly ve -AllowDirectLive ayni anda kullanilamaz."
}

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Kurmatik Exchange — Birlesik Capraz Platform Yayin Motoru" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$pkgPath = Join-Path $RootDir "package.json"
$gradlePath = Join-Path $RootDir "android\app\build.gradle"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$pkgText = [System.IO.File]::ReadAllText($pkgPath)
$gradleText = [System.IO.File]::ReadAllText($gradlePath)

$curVerMatch = [regex]::Match($pkgText, '"version"\s*:\s*"([^"]+)"')
$curCodeMatch = [regex]::Match($gradleText, 'versionCode\s+(\d+)')
if (-not $curVerMatch.Success -or -not $curCodeMatch.Success) {
    throw "package.json veya build.gradle icinde surum bilgisi okunamadi."
}

$currentVersion = $curVerMatch.Groups[1].Value
$currentCode = [int]$curCodeMatch.Groups[1].Value

function Compare-Semver([string]$A, [string]$B) {
    $pa = ($A -replace '^[^0-9]+', '').Split('.')
    $pb = ($B -replace '^[^0-9]+', '').Split('.')
    $len = [Math]::Max($pa.Length, $pb.Length)
    for ($i = 0; $i -lt $len; $i++) {
        $na = if ($i -lt $pa.Length -and ($pa[$i] -replace '[^0-9].*$', '') -ne '') { [int]($pa[$i] -replace '[^0-9].*$', '') } else { 0 }
        $nb = if ($i -lt $pb.Length -and ($pb[$i] -replace '[^0-9].*$', '') -ne '') { [int]($pb[$i] -replace '[^0-9].*$', '') } else { 0 }
        if ($na -ne $nb) { return $na.CompareTo($nb) }
    }
    return 0
}

$liveVersionCode = 0
$liveVersionName = ""
$liveApkSha256 = ""
$existingLiveManifestPath = Join-Path $WebRoot "indir\android-latest.json"
if (Test-Path $existingLiveManifestPath) {
    try {
        $existingLiveJson = [System.IO.File]::ReadAllText($existingLiveManifestPath) | ConvertFrom-Json
        if ($existingLiveJson.versionCode) { $liveVersionCode = [int]$existingLiveJson.versionCode }
        if ($existingLiveJson.versionName) { $liveVersionName = ([string]$existingLiveJson.versionName).Trim() }
        if ($existingLiveJson.sha256) { $liveApkSha256 = ([string]$existingLiveJson.sha256).Trim().ToLower() }
    } catch {
        # Bozuk eski manifest varsa görmezden gel
    }
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    $targetVersion = $currentVersion
    $targetCode = $currentCode
    Write-Host "[1/6] Mevcut surum korunuyor: v$targetVersion (versionCode=$targetCode)" -ForegroundColor Yellow
} else {
    if ($Version -notmatch '^\d+\.\d+\.\d+$') {
        throw "Gecersiz semver formati: '$Version' (Ornek: 1.3.41)"
    }
    $cmpCurrent = Compare-Semver $Version $currentVersion
    if ($cmpCurrent -lt 0) {
        throw "Surum dusurme (downgrade) engellendi: Istenen v$Version < mevcut v$currentVersion"
    }
    if (-not $SkipDeploy -and -not [string]::IsNullOrWhiteSpace($liveVersionName) -and (Compare-Semver $Version $liveVersionName) -lt 0) {
        throw "Canli sunucudaki surumden (v$liveVersionName) daha eski bir surum (v$Version) yayinlanamaz!"
    }
    $targetVersion = $Version
    $baseCode = if (-not $SkipDeploy -and $liveVersionCode -gt $currentCode) { $liveVersionCode } else { $currentCode }
    # -WebOnly derlemelerinde Android/PC native versionCode kaymasini onlemek icin build.gradle versionCode sabit tutulur
    $targetCode = if ($WebOnly) { $currentCode } elseif ($cmpCurrent -gt 0) { $baseCode + 1 } else { $currentCode }
    Write-Host "[1/6] Surum guncelleniyor: v$currentVersion (code=$currentCode) -> v$targetVersion (code=$targetCode)$(if ($WebOnly) { ' [-WebOnly]' } else { '' })" -ForegroundColor Green

    $pkgUpdated = ([regex]'"version"\s*:\s*"[^"]+"').Replace($pkgText, "`"version`": `"$targetVersion`"", 1)
    if (-not $WebOnly) {
        if ($pkgUpdated -match '"kurmatikNativeVersionCode"\s*:\s*\d+') {
            $pkgUpdated = [regex]::Replace($pkgUpdated, '"kurmatikNativeVersionCode"\s*:\s*\d+', "`"kurmatikNativeVersionCode`": $targetCode")
        } else {
            $pkgUpdated = ([regex]'"version"\s*:\s*"[^"]+"').Replace($pkgUpdated, "`"version`": `"$targetVersion`",`n  `"kurmatikNativeVersionCode`": $targetCode", 1)
        }
    }
    [System.IO.File]::WriteAllText($pkgPath, $pkgUpdated, $utf8NoBom)

    if (-not $WebOnly) {
        $gradleUpdated = [regex]::Replace($gradleText, 'versionCode\s+\d+', "versionCode $targetCode")
        $gradleUpdated = [regex]::Replace($gradleUpdated, 'versionName\s+"[^"]+"', "versionName `"$targetVersion`"")
        [System.IO.File]::WriteAllText($gradlePath, $gradleUpdated, $utf8NoBom)
    }

    $kurHtmlPath = Join-Path $RootDir "public\kur.html"
    if (-not $WebOnly -and (Test-Path $kurHtmlPath)) {
        $kurText = [System.IO.File]::ReadAllText($kurHtmlPath)
        $kurText = [regex]::Replace($kurText, 'Kurmatik-Exchange-TV\.apk(\?v=[^"]+)?', "Kurmatik-Exchange-TV.apk?v=$targetVersion")
        $kurText = [regex]::Replace($kurText, 'Kurmatik-Exchange-PC-Setup\.exe(\?v=[^"]+)?', "Kurmatik-Exchange-PC-Setup.exe?v=$targetVersion")
        $kurText = [regex]::Replace($kurText, 'En Güncel Sürüm:\s*v\d+\.\d+\.\d+', "En Güncel Sürüm: v$targetVersion")
        [System.IO.File]::WriteAllText($kurHtmlPath, $kurText, $utf8NoBom)
    }
}

Write-Host "[2/6] Kalite ve guvenlik kapilari kosuluyor (typecheck + eslint + vitest)..." -ForegroundColor Cyan
cmd /c "npm run typecheck"
if ($LASTEXITCODE -ne 0) { throw "TypeScript typecheck basarisiz oldu!" }

cmd /c "npm run lint"
if ($LASTEXITCODE -ne 0) { throw "ESLint kontrolu basarisiz oldu!" }

cmd /c "npx vitest run"
if ($LASTEXITCODE -ne 0) { throw "Vitest birim/dayaniklilik testleri basarisiz oldu!" }

Write-Host "[3/6] Web paketi$(if ($WebOnly) { ' (-WebOnly)' } else { ' ve imzali Android TV APK' }) (v$targetVersion) derleniyor..." -ForegroundColor Cyan
if ($WebOnly) {
    cmd /c "npm run build"
    if ($LASTEXITCODE -ne 0) { throw "Web build basarisiz oldu!" }
    $localApkHash = ""
    $localApkSize = 0
    $localExeSize = 0
    $targetApk = ""
    $builtExe = ""
    $builtBlockmap = ""
    $builtYml = ""
} else {
    cmd /c "npm run cap:sync"
    if ($LASTEXITCODE -ne 0) { throw "Capacitor sync basarisiz oldu!" }

    if (-not $env:JAVA_HOME) {
        $jdkCandidate = "C:\Users\Administrator\AppData\Local\Android\jdk21\jdk-21.0.13.1+2"
        if (Test-Path $jdkCandidate) {
            $env:JAVA_HOME = $jdkCandidate
        }
    }
    if (-not $env:ANDROID_HOME -and (Test-Path "$env:LOCALAPPDATA\Android\Sdk")) {
        $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
    }
    if ($env:JAVA_HOME) {
        $env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
    }

    Push-Location (Join-Path $RootDir "android")
    try {
        .\gradlew.bat testReleaseUnitTest
        if ($LASTEXITCODE -ne 0) { throw "Gradle testReleaseUnitTest basarisiz oldu!" }
        .\gradlew.bat assembleRelease
        if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease basarisiz oldu!" }
    } finally {
        Pop-Location
    }

    $builtApk = Join-Path $RootDir "android\app\build\outputs\apk\release\app-release.apk"
    $targetApk = Join-Path $RootDir "Kurmatik-Exchange-TV.apk"
    if (-not (Test-Path $builtApk)) {
        throw "Imzali APK bulunamadi ($builtApk). Keystore ayarlari eksik olabilir!"
    }
    Copy-Item -Force $builtApk $targetApk

    Write-Host "[4/6] Windows PC Kiosk kurulum paketi (v$targetVersion) derleniyor..." -ForegroundColor Cyan
    cmd /c "npm run electron:build"
    if ($LASTEXITCODE -ne 0) { throw "Electron PC derlemesi basarisiz oldu!" }

    $builtExe = Join-Path $RootDir "build-release\Kurmatik-Exchange-PC-Setup.exe"
    $builtBlockmap = Join-Path $RootDir "build-release\Kurmatik-Exchange-PC-Setup.exe.blockmap"
    $builtYml = Join-Path $RootDir "build-release\latest.yml"
    Copy-Item -Force $builtExe (Join-Path $RootDir "Kurmatik-Exchange-PC-Setup.exe")

    $localApkHash = (Get-FileHash $targetApk -Algorithm SHA256).Hash.ToLower()
    $localApkSize = (Get-Item $targetApk).Length
    $localExeSize = (Get-Item $builtExe).Length
}

if ($SkipDeploy) {
    Write-Host "[TAMAMLANDI] Derleme hazir (-SkipDeploy secildi). APK=$localApkSize B, EXE=$localExeSize B" -ForegroundColor Green
    exit 0
}

if (-not $WebOnly -and $liveVersionCode -gt 0 -and $targetCode -le $liveVersionCode -and -not [string]::IsNullOrWhiteSpace($liveApkSha256) -and $localApkHash -ne $liveApkSha256) {
    throw "OTA Surum Cakismasi Engellendi! Canli sunucuda versionCode=$liveVersionCode (v$liveVersionName, sha256=$liveApkSha256) zaten yayinda. Farkli bir APK ikilisini ($localApkHash) ayni veya daha dusuk versionCode ($targetCode) ile yayinlamak kurulu TV'lerin guncellemeyi atlamasina yol acar! Yeni semver ile calistirin: -Version 'x.y.z'"
}

Write-Host "[5/6] Canli sunucu dizinine ($WebRoot) Blue-Green sifir-kesinti dagitim yapiliyor..." -ForegroundColor Cyan
function Copy-AtomicFile([string]$SourcePath, [string]$DestPath) {
    $tmpPath = "$DestPath.tmp"
    Copy-Item -Force $SourcePath $tmpPath
    Move-Item -Force $tmpPath $DestPath
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$distDir = Join-Path $RootDir "dist"
$distAssets = Join-Path $distDir "assets"
$indirDir = Join-Path $WebRoot "indir"
if (-not (Test-Path $indirDir)) {
    New-Item -ItemType Directory -Path $indirDir | Out-Null
}

# Blue-Green slot belirleme: her yeni dagitim pasif (inactive) slota yazilir, canli trafik bozulmaz!
$bgStatePath = Join-Path $WebRoot "blue-green-state.json"
if (-not (Test-Path $bgStatePath)) {
    throw "blue-green-state.json bulunamadi ($bgStatePath). Canli slotun uzerine yazmamak icin islem durduruldu."
}
$bgState = [System.IO.File]::ReadAllText($bgStatePath) | ConvertFrom-Json
$activeSlot = [string]$bgState.activeSlot
if ($activeSlot -ne "blue" -and $activeSlot -ne "green") {
    throw "blue-green-state.json gecersiz activeSlot: '$activeSlot'"
}
$targetSlot = if ($activeSlot -eq "blue") { "green" } else { "blue" }

$slotDir = Join-Path $WebRoot $targetSlot
$slotAssets = Join-Path $slotDir "assets"
if (-not (Test-Path $slotAssets)) {
    New-Item -ItemType Directory -Path $slotAssets -Force | Out-Null
}

# 1. Once mevcut aktif slotun hash'li chunk'larini koruyarak yeni chunk'lari pasif slota ekle (404 / beyaz ekran sifir!)
$activeAssets = Join-Path (Join-Path $WebRoot $activeSlot) "assets"
if ((Test-Path $activeAssets) -and ($activeSlot -ne $targetSlot)) {
    robocopy $activeAssets $slotAssets /E | Out-Host
    if ($LASTEXITCODE -ge 8) { throw "Aktif assets kopyalama hatasi: $LASTEXITCODE" }
}
if (Test-Path $distAssets) {
    robocopy $distAssets $slotAssets /E | Out-Host
    if ($LASTEXITCODE -ge 8) { throw "Yeni assets robocopy hatasi: $LASTEXITCODE" }

    $cutoff = (Get-Date).AddDays(-14)
    Get-ChildItem -Path $slotAssets -File | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force -ErrorAction SilentlyContinue
}

# 2. Kok dosyalari pasif slota kopyala (+ bg-slot.json damgasi)
robocopy $distDir $slotDir /E /XD indir assets | Out-Host
if ($LASTEXITCODE -ge 8) { throw "Slot kok dizin robocopy hatasi: $LASTEXITCODE" }
$deployStamp = (Get-Date).ToUniversalTime().ToString("o")
$slotInfoJson = ([ordered]@{
    slot = $targetSlot
    version = $targetVersion
    versionCode = $targetCode
    deployedAt = $deployStamp
} | ConvertTo-Json) + "`n"
[System.IO.File]::WriteAllText((Join-Path $slotDir "bg-slot.json"), $slotInfoJson, $utf8NoBom)

# Slot durum bilgisini guncelle
$bgState.slots.$targetSlot = [ordered]@{
    version = $targetVersion
    versionCode = $targetCode
    updatedAt = $deployStamp
}
[System.IO.File]::WriteAllText("$bgStatePath.tmp", (($bgState | ConvertTo-Json -Depth 6) + "`n"), $utf8NoBom)
Move-Item -Force "$bgStatePath.tmp" $bgStatePath

# 3. Immutable Web OTA ZIP paketi + staged manifest uret
$webZipPath = Join-Path $indirDir "web-releases\v$targetVersion\web-bundle.zip"
if (Test-Path $webZipPath) {
    throw "Immutable ZIP korumasi: $webZipPath zaten mevcut! Canli SHA-256 bozulmamasi icin yeni bir -Version numarasi ile calistirin."
}
$slotManifestPath = Join-Path $indirDir "web-manifest-$targetSlot.json"
$stagedManifestPath = Join-Path $indirDir "web-latest-staged.json"
$pkgSourceForNative = if ($pkgUpdated) { $pkgUpdated } else { $pkgText }
$nativeCodeMatch = [regex]::Match($pkgSourceForNative, '"kurmatikNativeVersionCode"\s*:\s*(\d+)')
$defaultMinNative = if ($nativeCodeMatch.Success) { [int]$nativeCodeMatch.Groups[1].Value } else { $targetCode }
$effectiveMinNative = if ($MinNativeVersionCode -gt 0) { $MinNativeVersionCode } else { $defaultMinNative }
node (Join-Path $RootDir "scripts\generate-web-manifest.mjs") --dist $distDir --zip-out $webZipPath --manifest-out $slotManifestPath --slot $targetSlot --channel staged --min-native-code "$effectiveMinNative"
if ($LASTEXITCODE -ne 0) { throw "web-bundle.zip veya manifest uretilemedi!" }
Copy-AtomicFile $slotManifestPath $stagedManifestPath
$stagedMeta = [System.IO.File]::ReadAllText($stagedManifestPath) | ConvertFrom-Json
Write-Host ""
Write-Host "=== SUPABASE STAGED ADAY KAYDI (Admin Onay Panelinde Gormek Icin) ===" -ForegroundColor Yellow
Write-Host "UPDATE public.app_releases SET channel = 'archived' WHERE channel = 'staged' AND slot = '$($stagedMeta.slot)';" -ForegroundColor Cyan
Write-Host "INSERT INTO public.app_releases (version_name, version_code, min_native_version_code, bundle_url, sha256, size_bytes, file_count, slot, channel, release_notes) VALUES ('$($stagedMeta.versionName)', $($stagedMeta.versionCode), $($stagedMeta.minNativeVersionCode), '$($stagedMeta.bundleUrl)', '$($stagedMeta.sha256)', $($stagedMeta.size), $($stagedMeta.fileCount), '$($stagedMeta.slot)', 'staged', 'v$($stagedMeta.versionName) yayin adayi') ON CONFLICT (version_name, slot) DO UPDATE SET version_code = EXCLUDED.version_code, min_native_version_code = EXCLUDED.min_native_version_code, bundle_url = EXCLUDED.bundle_url, sha256 = EXCLUDED.sha256, size_bytes = EXCLUDED.size_bytes, file_count = EXCLUDED.file_count, channel = 'staged', release_notes = EXCLUDED.release_notes WHERE public.app_releases.channel <> 'public';" -ForegroundColor Cyan
Write-Host ""

if ($IsStaged) {
    # Admin onayi olmadan canli /indir/ (android-latest.json, latest.yml, APK, EXE) ASLA degistirilmez!
    if (-not $WebOnly) {
        $stagedNativeDir = Join-Path $WebRoot "staged-native\v$targetVersion"
        if (-not (Test-Path $stagedNativeDir)) {
            New-Item -ItemType Directory -Path $stagedNativeDir -Force | Out-Null
        }
        $stagedApkPath = Join-Path $stagedNativeDir "Kurmatik-Exchange-TV.apk"
        $stagedAndManifestTmp = Join-Path $stagedNativeDir "android-latest.json.tmp"
        $stagedAndManifestPath = Join-Path $stagedNativeDir "android-latest.json"
        Copy-AtomicFile $targetApk $stagedApkPath
        node (Join-Path $RootDir "scripts\generate-android-manifest.mjs") $stagedApkPath $stagedAndManifestTmp
        if ($LASTEXITCODE -ne 0) { throw "Staged android-latest.json uretilemedi!" }
        Move-Item -Force $stagedAndManifestTmp $stagedAndManifestPath

        Copy-AtomicFile $builtExe (Join-Path $stagedNativeDir "Kurmatik-Exchange-PC-Setup.exe")
        Copy-AtomicFile $builtBlockmap (Join-Path $stagedNativeDir "Kurmatik-Exchange-PC-Setup.exe.blockmap")
        Copy-AtomicFile $builtYml (Join-Path $stagedNativeDir "latest.yml")
        Write-Host "[STAGED-NATIVE] APK ve PC paketleri canli /indir disinda beklemeye alindi: $stagedNativeDir" -ForegroundColor Yellow
    }

    Write-Host "[STAGED] v$targetVersion '$targetSlot' slotuna yuklendi; canli trafik hala '$activeSlot' slotunda." -ForegroundColor Yellow
    Write-Host "[STAGED] Canli android-latest.json, latest.yml, APK, EXE ve web-latest.json HIC DEGISMEDI." -ForegroundColor Green
    $promoteHint = if ($WebOnly) { "" } else { " -PromoteNative" }
    Write-Host "Admin onayindan sonra canliya gecirmek icin: powershell -ExecutionPolicy Bypass -File scripts\switch-web-slot.ps1 -TargetSlot $targetSlot$promoteHint" -ForegroundColor Yellow
    exit 0
}

# 4. Atomik Android TV OTA yayini (-AllowDirectLive ile): once APK, sonra android-latest.json
if (-not $WebOnly) {
    $liveApkPath = Join-Path $indirDir "Kurmatik-Exchange-TV.apk"
    $liveManifestTmp = Join-Path $indirDir "android-latest.json.tmp"
    $liveManifestPath = Join-Path $indirDir "android-latest.json"
    Copy-AtomicFile $targetApk $liveApkPath
    node (Join-Path $RootDir "scripts\generate-android-manifest.mjs") $liveApkPath $liveManifestTmp
    if ($LASTEXITCODE -ne 0) { throw "android-latest.json uretilemedi!" }
    Move-Item -Force $liveManifestTmp $liveManifestPath

    # 5. Atomik Windows PC OTA yayini (.tmp -> Move-Item): once EXE + blockmap, EN SON latest.yml
    Copy-AtomicFile $builtExe (Join-Path $indirDir "Kurmatik-Exchange-PC-Setup.exe")
    Copy-AtomicFile $builtBlockmap (Join-Path $indirDir "Kurmatik-Exchange-PC-Setup.exe.blockmap")
    Copy-AtomicFile $builtYml (Join-Path $indirDir "latest.yml")
}

# 6. Blue -> Green atomik gecis (Caddy validate + reload + otomatik rollback!)
& powershell -ExecutionPolicy Bypass -File (Join-Path $RootDir "scripts\switch-web-slot.ps1") -TargetSlot $targetSlot -WebRoot $WebRoot -PublicBaseUrl $PublicBaseUrl
if ($LASTEXITCODE -ne 0) { throw "Blue-Green slot gecisi basarisiz oldu (otomatik rollback devrede)!" }

Write-Host "[6/6] Canli HTTPS OTA uc noktalari dogrulaniyor ($PublicBaseUrl)..." -ForegroundColor Cyan
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
if (-not $WebOnly) {
    $andResp = Invoke-WebRequest -Uri "$PublicBaseUrl/indir/android-latest.json?t=$ts" -UseBasicParsing -TimeoutSec 15
    $andJson = $andResp.Content | ConvertFrom-Json
    if ($andJson.versionName -ne $targetVersion -or $andJson.sha256 -ne $localApkHash -or [long]$andJson.size -ne $localApkSize) {
        throw "Canli android-latest.json dogrulama hatasi! Beklenen: v$targetVersion ($localApkHash), Gelen: v$($andJson.versionName) ($($andJson.sha256))"
    }

    $ymlResp = Invoke-WebRequest -Uri "$PublicBaseUrl/indir/latest.yml?t=$ts" -UseBasicParsing -TimeoutSec 15
    $ymlText = if ($ymlResp.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($ymlResp.Content) } else { [string]$ymlResp.Content }
    if ($ymlText -notmatch "version:\s*$([regex]::Escape($targetVersion))") {
        throw "Canli latest.yml surum dogrulama hatasi! Icerik:`n$ymlText"
    }
}

Write-Host "==========================================================" -ForegroundColor Green
Write-Host "  BASARILI: Kurmatik Exchange v$targetVersion Canli Yayinda!" -ForegroundColor Green
Write-Host "  Android TV APK : $localApkSize bayt | SHA256: $localApkHash" -ForegroundColor Green
Write-Host "  Windows PC EXE : $localExeSize bayt" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
