@echo off
rem ============================================================
rem  BunPad - publish to GitHub (code + installer as a Release)
rem  Repo: https://github.com/BABY-beep/Bunpad
rem ============================================================
if not defined BUNPAD_KEEPOPEN (
  set BUNPAD_KEEPOPEN=1
  cmd /k call "%~f0"
  exit /b
)
setlocal EnableDelayedExpansion
cd /d "%~dp0"
title BunPad - publish to GitHub
set "REPO=BABY-beep/Bunpad"
set "REPO_URL=https://github.com/BABY-beep/Bunpad.git"

echo.
echo   BunPad - publish to GitHub
echo   --------------------------
echo   Folder: !cd!
echo.

rem ---------- tools ----------
where git >nul 2>nul
if errorlevel 1 goto nogit

for /f "usebackq delims=" %%v in (`powershell -NoProfile -Command "(Get-Content -Raw package.json | ConvertFrom-Json).version"`) do set "VERSION=%%v"
if not defined VERSION goto noversion
echo   Version: !VERSION!
echo.

rem ---------- GitHub sign-in (uses GitHub CLI when it's installed) ----------
set "HAVEGH="
where gh >nul 2>nul
if not errorlevel 1 set "HAVEGH=1"
if not defined HAVEGH goto gitrepo
gh auth status >nul 2>nul
if not errorlevel 1 goto ghready
echo   Sign in to GitHub in the browser window that opens...
gh auth login --web --git-protocol https
:ghready
gh auth setup-git >nul 2>nul

:gitrepo
rem ---------- git repo ----------
if exist ".git" goto haverepo
echo [1/5] Setting up git in this folder...
git init >nul
git checkout -B main >nul 2>nul
:haverepo
git checkout -B main >nul 2>nul

for /f "delims=" %%n in ('git config user.name 2^>nul') do set "GITNAME=%%n"
if not defined GITNAME git config user.name "BABY-beep"
for /f "delims=" %%e in ('git config user.email 2^>nul') do set "GITMAIL=%%e"
if not defined GITMAIL git config user.email "BABY-beep@users.noreply.github.com"

git remote get-url origin >nul 2>nul
if errorlevel 1 (git remote add origin "%REPO_URL%") else (git remote set-url origin "%REPO_URL%")

rem ---------- issue templates (kept in github-templates, GitHub wants them in .github) ----------
if exist "github-templates\*.md" (
  if not exist ".github\ISSUE_TEMPLATE" mkdir ".github\ISSUE_TEMPLATE"
  copy /y "github-templates\*.md" ".github\ISSUE_TEMPLATE\" >nul
)

rem ---------- commit ----------
echo [2/5] Saving your changes...
git add -A
git diff --cached --quiet
if errorlevel 1 (git commit -q -m "BunPad v!VERSION!") else (echo       nothing new to save)

rem ---------- sync with GitHub ----------
echo [3/5] Syncing with GitHub...
git fetch -q origin 2>nul
git rev-parse --verify -q origin/main >nul
if errorlevel 1 goto push
git merge-base --is-ancestor origin/main HEAD
if not errorlevel 1 goto push
echo       merging what's already on GitHub (your files win)...
git merge -q origin/main --allow-unrelated-histories -X ours -m "Merge GitHub history"
if errorlevel 1 goto mergefail

:push
echo [4/5] Uploading the code...
git push -u origin main
if errorlevel 1 goto pushfail
echo       done: https://github.com/%REPO%

rem ---------- release with the installer ----------
echo [5/5] Making the download (GitHub Release)...
set "INST="
if exist "dist\BunPad-Setup-!VERSION!.exe" set "INST=dist\BunPad-Setup-!VERSION!.exe"
if not defined INST if exist "..\BunPad-Setup-!VERSION!.exe" set "INST=..\BunPad-Setup-!VERSION!.exe"
if not defined INST goto noinstaller

if not defined HAVEGH goto nogh
gh repo edit %REPO% --description "A cute, free soundboard for Windows: global hotkeys, 21 live effects, sound browser, phone remote" --homepage "https://github.com/%REPO%" --add-topic soundboard --add-topic soundpad --add-topic voice-changer --add-topic electron --add-topic windows --add-topic hotkeys >nul 2>nul

gh release view v!VERSION! --repo %REPO% >nul 2>nul
if errorlevel 1 (
  gh release create v!VERSION! "!INST!" --repo %REPO% --title "BunPad v!VERSION!" --notes-file docs\release-notes.md --latest
) else (
  echo       release v!VERSION! already exists, updating the installer...
  gh release upload v!VERSION! "!INST!" --repo %REPO% --clobber
)
if errorlevel 1 goto releasefail
echo.
echo   All done! Your download page:
echo   https://github.com/%REPO%/releases/latest
start "" "https://github.com/%REPO%"
goto end

:nogit
echo Git isn't installed.
echo Get it from https://git-scm.com/download/win (keep the default options), then run this again.
start "" "https://git-scm.com/download/win"
goto end

:noversion
echo Couldn't read the version from package.json.
goto end

:mergefail
echo.
echo Couldn't merge with what's on GitHub. Scroll up for details, or send a screenshot.
goto end

:pushfail
echo.
echo Upload failed. Usually this means you need to sign in:
echo   a GitHub sign-in window should pop up. If it didn't, install GitHub CLI
echo   (https://cli.github.com), run "gh auth login", then run this file again.
goto end

:noinstaller
echo.
echo The code is on GitHub, but I couldn't find BunPad-Setup-!VERSION!.exe
echo (looked in "dist" and in the folder above this one).
echo Run build-installer.bat first, or copy the installer next to this folder, then run this again.
goto end

:nogh
echo.
echo GitHub CLI isn't installed, so I can't make the Release for you.
echo Option 1: install it from https://cli.github.com and run this again.
echo Option 2: on the page that opens now, drag in "!INST!" and click Publish release.
start "" "https://github.com/%REPO%/releases/new?tag=v!VERSION!&title=BunPad%%20v!VERSION!"
goto end

:releasefail
echo.
echo Making the Release failed. Scroll up for details, or send a screenshot.

:end
echo.
echo You can close this window.
endlocal
