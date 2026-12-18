@echo off
setlocal
chcp 65001 >nul
title AI Office PC Bridge - Pickle Passkey Login

rem ============================================================
rem  Pickle passkey login (run once, double-click)
rem  - shows a QR code in the terminal
rem  - scan it with the phone camera (Pickle app passkey, Bluetooth on)
rem  - saves a bridge-only session to pc-bridge\pickle-session.json
rem    (gitignored; never share this file)
rem  - This file is ASCII-only on purpose so that it works no
rem    matter which code page the Korean Windows console uses.
rem    All Korean messages are printed by Node.js (bridge.mjs).
rem ============================================================

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 goto nonode

node "pc-bridge\bridge.mjs" pickle-login
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo [pickle-login] exited with code %RC%. See the messages above.
echo.
pause
exit /b %RC%

:nonode
echo.
echo [ERROR] Node.js was not found on this PC.
echo  1. Open https://nodejs.org
echo  2. Download and install the LTS version (Node.js 18 or later)
echo  3. Close this window and run login-pickle.bat again
echo.
pause
exit /b 1
