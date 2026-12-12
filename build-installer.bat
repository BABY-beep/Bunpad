@echo off
rem Re-open in a window that stays open, so you can always read what happened
if not defined BUNPAD_KEEPOPEN (
  set BUNPAD_KEEPOPEN=1
  cmd /k call "%~f0"
  exit /b
)
setlocal
cd /d "%~dp0"
title BunPad - build installer
echo.
echo   BunPad installer builder
echo   ------------------------
echo   Folder: %cd%
echo.

where node >nul 2>nul
if errorlevel 1 goto nonode
for /f "delims=" %%v in ('node -v') do echo   Node.js %%v found
echo.

echo [1/2] Installing build tools - only slow the first time...
call npm install --no-audit --no-fund
if errorlevel 1 goto fail

echo.
echo [2/2] Building the installer...
call npx electron-builder --win nsis --x64
if errorlevel 1 goto fail

echo.
echo Done! Your installer is in the "dist" folder.
start "" "%~dp0dist"
goto end

:nonode
echo Node.js is not installed, so the installer can't be built.
echo Get the LTS version from https://nodejs.org then run this file again.
echo.
echo You don't need this to use BunPad: just run BunPad-Setup-x.x.x.exe.
goto end

:fail
echo.
echo Something went wrong. Scroll up to see the error, or send a screenshot.

:end
echo.
echo You can close this window.
endlocal
