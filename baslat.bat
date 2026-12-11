@echo off
title Kurmatik Exchange - Local Sunucu
echo ===================================================
echo     Kurmatik Exchange Local Baslatiliyor...
echo ===================================================
echo.
cd /d "%~dp0"

echo Vite Dev Sunucusu baslatiliyor... (Tarayici 3 sn icinde acilacak)
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:5173"
call npm run dev
pause
