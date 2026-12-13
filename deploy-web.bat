@echo off
title Kurmatik.net Canli Web Guncelleme
echo ===================================================
echo   Kurmatik.net Web Paketi Derleniyor ve Yayinlaniyor
echo ===================================================
cd /d "%~dp0"

call npm run build
if %ERRORLEVEL% NEQ 0 (
    echo [HATA] Derleme basarisiz oldu!
    pause
    exit /b %ERRORLEVEL%
)

robocopy "dist" "C:\KurmatikWeb" /MIR /XD indir
if %ERRORLEVEL% GEQ 8 (
    echo [HATA] C:\KurmatikWeb klasorune kopyalama basarisiz oldu!
    pause
    exit /b %ERRORLEVEL%
)

if not exist "C:\KurmatikWeb\indir" mkdir "C:\KurmatikWeb\indir"

if exist "Kurmatik-Exchange-TV.apk" (
    copy /Y "Kurmatik-Exchange-TV.apk" "C:\KurmatikWeb\indir\Kurmatik-Exchange-TV.apk" >nul
    node "scripts\generate-android-manifest.mjs" "C:\KurmatikWeb\indir\Kurmatik-Exchange-TV.apk" "C:\KurmatikWeb\indir\android-latest.json"
)

REM Atomik electron-updater yayini: once .exe ve .blockmap kopyalanir, EN SON latest.yml yazilir!
if exist "build-release\Kurmatik-Exchange-PC-Setup.exe" (
    copy /Y "build-release\Kurmatik-Exchange-PC-Setup.exe" "Kurmatik-Exchange-PC-Setup.exe" >nul
    copy /Y "build-release\Kurmatik-Exchange-PC-Setup.exe" "C:\KurmatikWeb\indir\Kurmatik-Exchange-PC-Setup.exe" >nul
) else if exist "Kurmatik-Exchange-PC-Setup.exe" (
    copy /Y "Kurmatik-Exchange-PC-Setup.exe" "C:\KurmatikWeb\indir\Kurmatik-Exchange-PC-Setup.exe" >nul
)

if exist "build-release\Kurmatik-Exchange-PC-Setup.exe.blockmap" (
    copy /Y "build-release\Kurmatik-Exchange-PC-Setup.exe.blockmap" "C:\KurmatikWeb\indir\Kurmatik-Exchange-PC-Setup.exe.blockmap" >nul
)

if exist "build-release\latest.yml" (
    copy /Y "build-release\latest.yml" "C:\KurmatikWeb\indir\latest.yml" >nul
)

echo.
echo [BASARILI] https://kurmatik.net canli yayini guncellendi!
pause
