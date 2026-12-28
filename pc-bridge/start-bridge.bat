@echo off
setlocal
chcp 65001 >nul
title AI Office PC Bridge

rem ============================================================
rem  AI Office PC Bridge launcher (double-click to run)
rem  - moves to the repository root, so the default work folder
rem    for codex / claude / agy is this repository.
rem  - pickle is included automatically when pc-bridge\pickle-session.json
rem    exists (run login-pickle.bat once to create it).
rem  - any arguments are passed through, e.g.
rem      start-bridge.bat --agents codex --cwd "D:\work\project"
rem      start-bridge.bat --no-pickle
rem  - This file is ASCII-only on purpose so that it works no
rem    matter which code page the Korean Windows console uses.
rem    All Korean messages are printed by Node.js (bridge.mjs).
rem ============================================================

cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 goto nonode

rem Prefer the official Claude Code native install location (%USERPROFILE%\.local\bin)
rem over an older or broken copy that may sit earlier on the system PATH.
if exist "%USERPROFILE%\.local\bin" set "PATH=%USERPROFILE%\.local\bin;%PATH%"

rem Prefer the official Antigravity CLI (agy, used for gemini) install location
rem (%LOCALAPPDATA%\agy\bin) so that gemini can be found even if it is not on PATH.
if exist "%LOCALAPPDATA%\agy\bin" set "PATH=%LOCALAPPDATA%\agy\bin;%PATH%"

node "pc-bridge\bridge.mjs" %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo [bridge] exited with code %RC%. See the messages above.
echo.
pause
exit /b %RC%

:nonode
echo.
echo [ERROR] Node.js was not found on this PC.
echo  1. Open https://nodejs.org
echo  2. Download and install the LTS version (Node.js 18 or later)
echo  3. Close this window and run start-bridge.bat again
echo.
pause
exit /b 1
