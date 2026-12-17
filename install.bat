@echo off
setlocal
title Mel's Workshop - Installer
rem Self-elevate via UAC if not already administrator.
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo Asking for administrator permission...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1"
echo.
echo ----------------------------------------------------------
echo Finished. Read the messages above, then press any key to close.
pause >nul
