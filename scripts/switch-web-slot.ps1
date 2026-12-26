param(
    [ValidateSet("blue", "green", "")]
    [string]$TargetSlot = "",
    [switch]$Rollback,
    [switch]$Status,
    [switch]$VerifyOnly,
    [switch]$PromoteNative,
    [string]$WebRoot = "C:\KurmatikWeb",
    [string]$Caddyfile = "C:\Caddy\Caddyfile",
    [string]$PublicBaseUrl = "https://kurmatik.net"
)

$ErrorActionPreference = "Stop"

$statePath = Join-Path $WebRoot "blue-green-state.json"
$activeRootFile = Join-Path $WebRoot "active-root.caddy"
$caddyExe = "C:\ProgramData\chocolatey\lib\caddy\tools\caddy.exe"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Read-State {
    if (-not (Test-Path $statePath)) {
        return [ordered]@{
            activeSlot = "blue"
            previousSlot = "green"
            switchedAt = (Get-Date).ToUniversalTime().ToString("o")
            slots = [ordered]@{
                blue = [ordered]@{ version = "unknown"; updatedAt = "" }
                green = [ordered]@{ version = "unknown"; updatedAt = "" }
            }
        }
    }
    return [System.IO.File]::ReadAllText($statePath) | ConvertFrom-Json
}

function Write-AtomicText([string]$Path, [string]$Content) {
    $dir = Split-Path -Parent $Path
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, $Content, $utf8NoBom)
    Move-Item -Force $tmp $Path
}

function Test-SlotHealthy([string]$SlotName) {
    $slotDir = Join-Path $WebRoot $SlotName
    $idx = Join-Path $slotDir "index.html"
    $assets = Join-Path $slotDir "assets"
    if (-not (Test-Path $idx) -or (Get-Item $idx).Length -lt 200) {
        throw "Slot '$SlotName' gecersiz: index.html eksik veya bos ($idx)"
    }
    if (-not (Test-Path $assets) -or ((Get-ChildItem $assets -File | Measure-Object).Count -lt 1)) {
        throw "Slot '$SlotName' gecersiz: assets/ bos ($assets)"
    }
}

function Invoke-Verify([string]$ExpectedSlot) {
    $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $rootResp = Invoke-WebRequest -Uri "$PublicBaseUrl/?t=$ts" -UseBasicParsing -TimeoutSec 15
    if ($rootResp.StatusCode -ne 200) { throw "$PublicBaseUrl HTTP $($rootResp.StatusCode)" }

    $kurResp = Invoke-WebRequest -Uri "$PublicBaseUrl/kur?t=$ts" -UseBasicParsing -TimeoutSec 15
    if ($kurResp.StatusCode -ne 200) { throw "$PublicBaseUrl/kur HTTP $($kurResp.StatusCode)" }

    $apiResp = Invoke-WebRequest -Uri "$PublicBaseUrl/api/live-quotes?t=$ts" -UseBasicParsing -TimeoutSec 15
    if ($apiResp.StatusCode -ne 200) { throw "$PublicBaseUrl/api/live-quotes HTTP $($apiResp.StatusCode)" }

    $andResp = Invoke-WebRequest -Uri "$PublicBaseUrl/indir/android-latest.json?t=$ts" -UseBasicParsing -TimeoutSec 15
    if ($andResp.StatusCode -ne 200) { throw "$PublicBaseUrl/indir/android-latest.json HTTP $($andResp.StatusCode)" }

    $slotResp = Invoke-WebRequest -Uri "$PublicBaseUrl/bg-slot.json?t=$ts" -UseBasicParsing -TimeoutSec 15
    $slotJson = $slotResp.Content | ConvertFrom-Json
    if ($ExpectedSlot -and $slotJson.slot -ne $ExpectedSlot) {
        throw "Canli slot uyusmadi! Beklenen=$ExpectedSlot, Gelen=$($slotJson.slot)"
    }

    return $slotJson
}

function Apply-CaddyRoot([string]$SlotName) {
    $slotPath = Join-Path $WebRoot $SlotName
    Write-AtomicText $activeRootFile "root * $slotPath`n"
    & $caddyExe validate --config $Caddyfile | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Caddy validate basarisiz oldu!"
    }
    & $caddyExe reload --config $Caddyfile | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "Caddy reload basarisiz oldu!"
    }
}

$state = Read-State
$currentSlot = [string]$state.activeSlot
$prevSlot = [string]$state.previousSlot

if ($Status) {
    Write-Host "=== BLUE-GREEN DURUMU ===" -ForegroundColor Cyan
    Write-Host "Aktif Slot  : $currentSlot"
    Write-Host "Onceki Slot : $prevSlot"
    Write-Host "Son Gecis   : $($state.switchedAt)"
    if (Test-Path $activeRootFile) {
        Write-Host "Caddy Root  : $([System.IO.File]::ReadAllText($activeRootFile).Trim())"
    }
    $live = Invoke-Verify ""
    Write-Host "Canli Yanit : slot=$($live.slot) version=$($live.version) at=$($live.deployedAt)" -ForegroundColor Green
    exit 0
}

if ($VerifyOnly) {
    $live = Invoke-Verify $currentSlot
    Write-Host "[OK] Blue-Green dogrulandi: slot=$($live.slot) version=$($live.version)" -ForegroundColor Green
    exit 0
}

if ($Rollback) {
    if (-not $prevSlot -or $prevSlot -eq $currentSlot) {
        $TargetSlot = if ($currentSlot -eq "blue") { "green" } else { "blue" }
    } else {
        $TargetSlot = $prevSlot
    }
    Write-Host "[ROLLBACK] $currentSlot -> $TargetSlot gecisi hazirlaniyor..." -ForegroundColor Yellow
} elseif ([string]::IsNullOrWhiteSpace($TargetSlot)) {
    $TargetSlot = if ($currentSlot -eq "blue") { "green" } else { "blue" }
}

if ($TargetSlot -eq $currentSlot) {
    $live = Invoke-Verify $currentSlot
    Write-Host "[BILGI] '$TargetSlot' zaten aktif (version=$($live.version)). Degisiklik yapilmadi." -ForegroundColor Yellow
    exit 0
}

Test-SlotHealthy $TargetSlot

$oldSlot = $currentSlot
Write-Host "[BLUE-GREEN] Atomik gecis basliyor: $oldSlot -> $TargetSlot" -ForegroundColor Cyan
try {
    Apply-CaddyRoot $TargetSlot
    Start-Sleep -Milliseconds 400
    $live = Invoke-Verify $TargetSlot

    # Web OTA genel manifestini de aktif slota esitle (varsa)
    $slotManifest = Join-Path $WebRoot "indir\web-manifest-$TargetSlot.json"
    $publicManifest = Join-Path $WebRoot "indir\web-latest.json"
    if (Test-Path $slotManifest) {
        $mObj = [System.IO.File]::ReadAllText($slotManifest) | ConvertFrom-Json
        $mObj | Add-Member -NotePropertyName "channel" -NotePropertyValue "public" -Force
        Write-AtomicText $publicManifest (($mObj | ConvertTo-Json -Depth 5) + "`n")
    }

    # Admin onayindan sonra bekletilen APK/EXE paketlerini de canli /indir rafina atomik tasi
    if ($PromoteNative) {
        $indirDir = Join-Path $WebRoot "indir"
        $stagedNativeDir = Join-Path $WebRoot "staged-native\v$($live.version)"
        if (-not (Test-Path $stagedNativeDir)) {
            throw "Staged native klasoru bulunamadi: $stagedNativeDir"
        }
        $copyAtomic = {
            param([string]$Src, [string]$Dst)
            $tmp = "$Dst.tmp"
            Copy-Item -Force $Src $tmp
            Move-Item -Force $tmp $Dst
        }
        $stApk = Join-Path $stagedNativeDir "Kurmatik-Exchange-TV.apk"
        $stAndJson = Join-Path $stagedNativeDir "android-latest.json"
        if ((Test-Path $stApk) -and (Test-Path $stAndJson)) {
            $meta = [System.IO.File]::ReadAllText($stAndJson) | ConvertFrom-Json
            $actualHash = (Get-FileHash $stApk -Algorithm SHA256).Hash.ToLower()
            if ($meta.sha256 -and $actualHash -ne ([string]$meta.sha256).ToLower()) {
                throw "Staged APK SHA-256 uyusmadi! Beklenen=$($meta.sha256), Bulunan=$actualHash"
            }
            & $copyAtomic $stApk (Join-Path $indirDir "Kurmatik-Exchange-TV.apk")
            & $copyAtomic $stAndJson (Join-Path $indirDir "android-latest.json")
            Write-Host "[PROMOTE-NATIVE] TV APK ve android-latest.json -> v$($meta.versionName)" -ForegroundColor Green
        }
        $stExe = Join-Path $stagedNativeDir "Kurmatik-Exchange-PC-Setup.exe"
        $stBlk = Join-Path $stagedNativeDir "Kurmatik-Exchange-PC-Setup.exe.blockmap"
        $stYml = Join-Path $stagedNativeDir "latest.yml"
        if ((Test-Path $stExe) -and (Test-Path $stBlk) -and (Test-Path $stYml)) {
            & $copyAtomic $stExe (Join-Path $indirDir "Kurmatik-Exchange-PC-Setup.exe")
            & $copyAtomic $stBlk (Join-Path $indirDir "Kurmatik-Exchange-PC-Setup.exe.blockmap")
            & $copyAtomic $stYml (Join-Path $indirDir "latest.yml")
            Write-Host "[PROMOTE-NATIVE] PC EXE ve latest.yml -> v$($live.version)" -ForegroundColor Green
        }
    }

    $nextState = [ordered]@{
        activeSlot = $TargetSlot
        previousSlot = $oldSlot
        switchedAt = (Get-Date).ToUniversalTime().ToString("o")
        slots = [ordered]@{
            blue = $state.slots.blue
            green = $state.slots.green
        }
    }
    Write-AtomicText $statePath (($nextState | ConvertTo-Json -Depth 6) + "`n")
    Write-Host "[BASARILI] Canli trafik artik '$TargetSlot' slotunda (v$($live.version)) | Onceki: '$oldSlot'" -ForegroundColor Green
} catch {
    Write-Host "[UYARI] Gecis dogrulamasi basarisiz: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "[OTOMATIK ROLLBACK] '$oldSlot' slotuna geri donuluyor..." -ForegroundColor Yellow
    Apply-CaddyRoot $oldSlot
    throw
}
