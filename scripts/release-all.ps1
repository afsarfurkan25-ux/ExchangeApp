param(
    [string]$Version = "",
    [string]$WebRoot = "C:\KurmatikWeb",
    [string]$PublicBaseUrl = "https://kurmatik.net",
    [switch]$SkipDeploy
)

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
    $targetCode = if ($cmpCurrent -gt 0) { $baseCode + 1 } else { $currentCode }
    Write-Host "[1/6] Surum guncelleniyor: v$currentVersion (code=$currentCode) -> v$targetVersion (code=$targetCode)" -ForegroundColor Green

    $pkgUpdated = ([regex]'"version"\s*:\s*"[^"]+"').Replace($pkgText, "`"version`": `"$targetVersion`"", 1)
    [System.IO.File]::WriteAllText($pkgPath, $pkgUpdated, $utf8NoBom)

    $gradleUpdated = [regex]::Replace($gradleText, 'versionCode\s+\d+', "versionCode $targetCode")
    $gradleUpdated = [regex]::Replace($gradleUpdated, 'versionName\s+"[^"]+"', "versionName `"$targetVersion`"")
    [System.IO.File]::WriteAllText($gradlePath, $gradleUpdated, $utf8NoBom)

    $kurHtmlPath = Join-Path $RootDir "public\kur.html"
    if (Test-Path $kurHtmlPath) {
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

Write-Host "[3/6] Web paketi ve imzali Android TV APK (v$targetVersion) derleniyor..." -ForegroundColor Cyan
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

if ($SkipDeploy) {
    Write-Host "[TAMAMLANDI] Derleme hazir (-SkipDeploy secildi). APK=$localApkSize B, EXE=$localExeSize B" -ForegroundColor Green
    exit 0
}

if ($liveVersionCode -gt 0 -and $targetCode -le $liveVersionCode -and -not [string]::IsNullOrWhiteSpace($liveApkSha256) -and $localApkHash -ne $liveApkSha256) {
    throw "OTA Surum Cakismasi Engellendi! Canli sunucuda versionCode=$liveVersionCode (v$liveVersionName, sha256=$liveApkSha256) zaten yayinda. Farkli bir APK ikilisini ($localApkHash) ayni veya daha dusuk versionCode ($targetCode) ile yayinlamak kurulu TV'lerin guncellemeyi atlamasina yol acar! Yeni semver ile calistirin: -Version 'x.y.z'"
}

Write-Host "[5/6] Canli sunucu dizinine ($WebRoot) sifir-kesinti asamali dagitim yapiliyor..." -ForegroundColor Cyan
function Copy-AtomicFile([string]$SourcePath, [string]$DestPath) {
    $tmpPath = "$DestPath.tmp"
    Copy-Item -Force $SourcePath $tmpPath
    Move-Item -Force $tmpPath $DestPath
}

$distDir = Join-Path $RootDir "dist"
$distAssets = Join-Path $distDir "assets"
$webAssets = Join-Path $WebRoot "assets"

# 1. Once yeni hash'li JS/CSS chunk'larini eski chunk'lari SILMEDEN ekle (/MIR KULLANILMAZ -> anlik tarayici 404/beyaz ekran sifir!)
if (Test-Path $distAssets) {
    if (-not (Test-Path $webAssets)) {
        New-Item -ItemType Directory -Path $webAssets | Out-Null
    }
    robocopy $distAssets $webAssets /E | Out-Host
    if ($LASTEXITCODE -ge 8) { throw "Assets robocopy hatasi: $LASTEXITCODE" }

    # Yalnizca 14 gunden eski artik chunk dosyalarini temizle
    $cutoff = (Get-Date).AddDays(-14)
    Get-ChildItem -Path $webAssets -File | Where-Object { $_.LastWriteTime -lt $cutoff } | Remove-Item -Force -ErrorAction SilentlyContinue
}

# 2. Ardindan kok dosyalari (index.html, boot-guard.js, kur.html, logolar, fonts vb.) indir ve assets klasorlerine dokunmadan kopyala
robocopy $distDir $WebRoot /E /XD indir assets | Out-Host
if ($LASTEXITCODE -ge 8) { throw "Kok dizin robocopy hatasi: $LASTEXITCODE" }

$indirDir = Join-Path $WebRoot "indir"
if (-not (Test-Path $indirDir)) {
    New-Item -ItemType Directory -Path $indirDir | Out-Null
}

# 3. Atomik Android TV OTA yayini (.tmp -> Move-Item ile yarim indirme kesin olarak imkansiz): once APK, sonra android-latest.json
$liveApkPath = Join-Path $indirDir "Kurmatik-Exchange-TV.apk"
$liveManifestTmp = Join-Path $indirDir "android-latest.json.tmp"
$liveManifestPath = Join-Path $indirDir "android-latest.json"
Copy-AtomicFile $targetApk $liveApkPath
node (Join-Path $RootDir "scripts\generate-android-manifest.mjs") $liveApkPath $liveManifestTmp
if ($LASTEXITCODE -ne 0) { throw "android-latest.json uretilemedi!" }
Move-Item -Force $liveManifestTmp $liveManifestPath

# 4. Atomik Windows PC OTA yayini (.tmp -> Move-Item): once EXE + blockmap, EN SON latest.yml
Copy-AtomicFile $builtExe (Join-Path $indirDir "Kurmatik-Exchange-PC-Setup.exe")
Copy-AtomicFile $builtBlockmap (Join-Path $indirDir "Kurmatik-Exchange-PC-Setup.exe.blockmap")
Copy-AtomicFile $builtYml (Join-Path $indirDir "latest.yml")

Write-Host "[6/6] Canli HTTPS OTA uc noktalari dogrulaniyor ($PublicBaseUrl)..." -ForegroundColor Cyan
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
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

Write-Host "==========================================================" -ForegroundColor Green
Write-Host "  BASARILI: Kurmatik Exchange v$targetVersion Canli Yayinda!" -ForegroundColor Green
Write-Host "  Android TV APK : $localApkSize bayt | SHA256: $localApkHash" -ForegroundColor Green
Write-Host "  Windows PC EXE : $localExeSize bayt" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
