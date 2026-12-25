param(
    [string]$DeviceSerial = "",
    [string]$ConnectAddress = "",
    [int]$DurationSeconds = 120,
    [int]$SampleIntervalSeconds = 20,
    [string]$PackageName = "com.kurmatik.exchangeapp",
    [string]$OutputDir = ""
)

$ErrorActionPreference = "Continue"

function Resolve-AdbPath {
    $cmd = Get-Command adb -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",
        "C:\Android\Sdk\platform-tools\adb.exe",
        "C:\Users\Administrator\AppData\Local\Android\Sdk\platform-tools\adb.exe"
    ) | Select-Object -Unique
    foreach ($c in $candidates) {
        if (Test-Path $c) { return $c }
    }
    throw "adb.exe bulunamadi. Android platform-tools kurulu olmali."
}

$adb = Resolve-AdbPath
if ($ConnectAddress) {
    Write-Host "[ADB] Ag cihazina baglaniliyor: $ConnectAddress" -ForegroundColor Cyan
    & $adb connect $ConnectAddress
}

$rawDevices = & $adb devices -l
Write-Host $rawDevices
$onlineLines = $rawDevices | Select-String "\sdevice\s"
if (-not $onlineLines) {
    Write-Error "Bagli fiziksel Android Box/TV bulunamadi. USB hata ayiklamayi acin veya -ConnectAddress '<IP>:5555' verin."
    exit 2
}

$adbArgs = @()
if ($DeviceSerial) {
    $adbArgs += @("-s", $DeviceSerial)
} elseif ($ConnectAddress) {
    $adbArgs += @("-s", $ConnectAddress)
}

if (-not $OutputDir) {
    $OutputDir = Join-Path (Get-Location) ("tv-soak-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
}
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Kurmatik TV Box 7/24 Sabit Ekran & Bellek Soak Testi" -ForegroundColor Cyan
Write-Host "  Sure: ${DurationSeconds}s | Ornekleme: her ${SampleIntervalSeconds}s" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# Cihaz kimligi ve kurulu APK surumu
$model = (& $adb @adbArgs shell getprop ro.product.model) -join ""
$androidVer = (& $adb @adbArgs shell getprop ro.build.version.release) -join ""
$apkVer = (& $adb @adbArgs shell dumpsys package $PackageName | Select-String "versionName=|versionCode=") -join " | "
$webViewVer = (& $adb @adbArgs shell dumpsys webviewupdate | Select-String "Current WebView package") -join " "
Write-Host "Model   : $model (Android $androidVer)"
Write-Host "Kurulu  : $apkVer"
Write-Host "WebView : $webViewVer"

# Logcat ve gfxinfo sayaclarini sifirla
& $adb @adbArgs logcat -c
& $adb @adbArgs shell dumpsys gfxinfo $PackageName reset | Out-Null

$csvPath = Join-Path $OutputDir "samples.csv"
"Timestamp,TotalPssKB,FramesRendered,JankyFrames,TopActivity" | Set-Content -Path $csvPath -Encoding UTF8

$startTime = Get-Date
$endTime = $startTime.AddSeconds($DurationSeconds)
$sampleIdx = 0

while ((Get-Date) -lt $endTime) {
    $sampleIdx++
    $ts = Get-Date -Format "HH:mm:ss"
    $memOut = & $adb @adbArgs shell dumpsys meminfo $PackageName
    $pssLine = ($memOut | Select-String "TOTAL PSS:" | Select-Object -First 1).ToString()
    $pssKb = if ($pssLine -match "TOTAL PSS:\s+(\d+)") { $Matches[1] } else { "0" }

    $gfxOut = & $adb @adbArgs shell dumpsys gfxinfo $PackageName
    $totalFramesLine = ($gfxOut | Select-String "Total frames rendered:" | Select-Object -First 1).ToString()
    $jankyLine = ($gfxOut | Select-String "Janky frames:" | Select-Object -First 1).ToString()
    $frames = if ($totalFramesLine -match ":\s*(\d+)") { $Matches[1] } else { "0" }
    $janky = if ($jankyLine -match ":\s*(\d+)") { $Matches[1] } else { "0" }

    $actOut = (& $adb @adbArgs shell dumpsys activity activities | Select-String "mResumedActivity|topResumedActivity" | Select-Object -First 1).ToString().Trim()
    "$ts,$pssKb,$frames,$janky,`"$actOut`"" | Add-Content -Path $csvPath -Encoding UTF8
    Write-Host "[$sampleIdx] $ts | PSS=$([math]::Round([double]$pssKb/1024,1)) MB | Kare=$frames | Janky=$janky"

    Start-Sleep -Seconds $SampleIntervalSeconds
}

# Ekran goruntusu ve hata loglarini kaydet
$shotPath = Join-Path $OutputDir "tv-final-screen.png"
cmd /c "`"$adb`" $($adbArgs -join ' ') exec-out screencap -p > `"$shotPath`""

$logPath = Join-Path $OutputDir "tv-logcat-critical.txt"
& $adb @adbArgs logcat -d | Select-String "KurmatikTV|KurmatikBlackbox|KurmatikSurfaceGuard|AndroidRuntime|FATAL|EGL_CONTEXT_LOST|onRenderProcessGone|TRIM_MEMORY|SURFACE_ZOMBIE_LOCK" | Set-Content -Path $logPath -Encoding UTF8

Write-Host "==========================================================" -ForegroundColor Green
Write-Host "  Soak testi tamamlandi!" -ForegroundColor Green
Write-Host "  Ornekler : $csvPath" -ForegroundColor Green
Write-Host "  Logcat   : $logPath" -ForegroundColor Green
Write-Host "  Ekran    : $shotPath" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
