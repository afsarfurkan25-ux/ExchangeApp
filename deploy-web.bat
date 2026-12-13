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

if exist "Kurmatik-Exchange-TV.apk" copy /Y "Kurmatik-Exchange-TV.apk" "C:\KurmatikWeb\indir\Kurmatik-Exchange-TV.apk" >nul
if exist "Kurmatik-Exchange-PC-Setup.exe" copy /Y "Kurmatik-Exchange-PC-Setup.exe" "C:\KurmatikWeb\indir\Kurmatik-Exchange-PC-Setup.exe" >nul

echo.
echo [BASARILI] https://kurmatik.net canli yayini guncellendi!
pause
