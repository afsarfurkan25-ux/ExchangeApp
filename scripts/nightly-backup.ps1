param(
    [string]$BackupRoot = "C:\Backups\Kurmatik",
    [int]$RetentionDays = 30
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$DateStamp = (Get-Date).ToString("yyyy-MM-dd")
$TargetDir = Join-Path $BackupRoot $DateStamp
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $BackupRoot)) {
    New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
}
# SEC-13: Yedek klasorune dusuk yetkili BUILTIN\Users erisimini kapat (yalnizca SYSTEM ve Administrators)
& icacls $BackupRoot /inheritance:r /grant:r "NT AUTHORITY\SYSTEM:(OI)(CI)F" "BUILTIN\Administrators:(OI)(CI)F" | Out-Null

if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

function Read-DotEnvValue([string]$FilePath, [string]$KeyName) {
    if (-not (Test-Path $FilePath)) { return "" }
    foreach ($line in (Get-Content $FilePath)) {
        if ($line -match "^\s*$([regex]::Escape($KeyName))\s*=\s*(.*)$") {
            return $Matches[1].Trim().Trim('"').Trim("'")
        }
    }
    return ""
}

$rootEnv = Join-Path $RootDir ".env"
$ingEnv  = Join-Path $RootDir "ingestion\.env"

$supaUrl = Read-DotEnvValue $rootEnv "VITE_SUPABASE_URL"
if ([string]::IsNullOrWhiteSpace($supaUrl)) {
    $supaUrl = Read-DotEnvValue $ingEnv "SUPABASE_URL"
}
if ([string]::IsNullOrWhiteSpace($supaUrl)) {
    $supaUrl = "https://sptmzqontngwkdqyhvdg.supabase.co"
}
$supaUrl = $supaUrl.TrimEnd('/')

$anonKey = Read-DotEnvValue $rootEnv "VITE_SUPABASE_ANON_KEY"
if ([string]::IsNullOrWhiteSpace($anonKey)) {
    $anonKey = "sb_publishable_oCgFRkEYm91EGrGSGu6lDg_37jS2TZl"
}

$serviceKey = Read-DotEnvValue $ingEnv "SUPABASE_SECRET_KEY"
if ([string]::IsNullOrWhiteSpace($serviceKey)) {
    $serviceKey = Read-DotEnvValue $ingEnv "SUPABASE_SERVICE_ROLE_KEY"
}

$activeKey = if (-not [string]::IsNullOrWhiteSpace($serviceKey)) { $serviceKey } else { $anonKey }
$authMode  = if (-not [string]::IsNullOrWhiteSpace($serviceKey)) { "service_role" } else { "anon_public" }

$headers = @{
    "apikey"        = $activeKey
    "Authorization" = "Bearer $activeKey"
}

$tablesToBackup = @(
    @{ Name = "settings";     Query = "select=*" },
    @{ Name = "rates";        Query = "select=*&order=id.asc" },
    @{ Name = "ticker_items"; Query = "select=*&order=id.asc" },
    @{ Name = "live_rates";   Query = "select=*" }
)

if ($authMode -eq "service_role") {
    $tablesToBackup += @{ Name = "members";         Query = "select=id,name,username,role,status,shop_name,email,created_at" }
    $tablesToBackup += @{ Name = "member_settings"; Query = "select=*" }
}

$tableSummary = @{}

foreach ($tbl in $tablesToBackup) {
    $tName = $tbl.Name
    $uri = "$supaUrl/rest/v1/$($tName)?$($tbl.Query)"
    try {
        $resp = Invoke-WebRequest -Uri $uri -Headers $headers -UseBasicParsing -TimeoutSec 20
        $rawJson = if ($resp.Content -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($resp.Content) } else { [string]$resp.Content }
        $parsed = $rawJson | ConvertFrom-Json
        $rowCount = if ($parsed -is [System.Array]) { $parsed.Count } elseif ($null -ne $parsed) { 1 } else { 0 }
        $prettyJson = $parsed | ConvertTo-Json -Depth 10
        [System.IO.File]::WriteAllText((Join-Path $TargetDir "$tName.json"), $prettyJson, $utf8NoBom)
        $tableSummary[$tName] = $rowCount
    } catch {
        Write-Warning "Tablo yedeklenemedi ($tName): $($_.Exception.Message)"
        $tableSummary[$tName] = "ERROR: $($_.Exception.Message)"
    }
}

# Android Release Keystore Yedegi (SHA-256 Butunluk Dogrulamali)
$keystorePath = "C:\Users\Administrator\AppData\Local\Android\kurmatik-release.jks"
$keystoreSha256 = ""
if (Test-Path $keystorePath) {
    $srcHash = (Get-FileHash $keystorePath -Algorithm SHA256).Hash.ToLower()
    $dstKeystore = Join-Path $TargetDir "kurmatik-release.jks"
    Copy-Item -Force $keystorePath $dstKeystore
    $dstHash = (Get-FileHash $dstKeystore -Algorithm SHA256).Hash.ToLower()
    if ($srcHash -ne $dstHash) {
        throw "Keystore yedek SHA-256 dogrulamasi basarisiz oldu!"
    }
    $keystoreSha256 = $dstHash
}

# Caddyfile Yedegi
if (Test-Path "C:\Caddy\Caddyfile") {
    Copy-Item -Force "C:\Caddy\Caddyfile" (Join-Path $TargetDir "Caddyfile.bak")
}

# Yedek Manifesti
$manifest = [ordered]@{
    timestamp      = (Get-Date).ToString("o")
    authMode       = $authMode
    keystoreBacked = (-not [string]::IsNullOrEmpty($keystoreSha256))
    keystoreSha256 = $keystoreSha256
    tables         = $tableSummary
}
[System.IO.File]::WriteAllText(
    (Join-Path $TargetDir "backup-manifest.json"),
    ($manifest | ConvertTo-Json -Depth 6),
    $utf8NoBom
)

# 30 Gunden Eski Yedekleri Otomatik Temizle
$cutoff = (Get-Date).AddDays(-$RetentionDays)
$pruned = 0
Get-ChildItem -Path $BackupRoot -Directory | Where-Object {
    $_.Name -match '^\d{4}-\d{2}-\d{2}$' -and $_.LastWriteTime -lt $cutoff
} | ForEach-Object {
    Remove-Item -Path $_.FullName -Recurse -Force
    $pruned++
}

Write-Host "[KURMATIK-BACKUP] Yedekleme tamamlandi -> $TargetDir (Keystore SHA256: $($keystoreSha256.Substring(0, [Math]::Min(12, $keystoreSha256.Length)))..., Silinen eski klasor: $pruned)" -ForegroundColor Green
