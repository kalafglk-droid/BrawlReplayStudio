@echo off
setlocal
cd /d "%~dp0"
title Build Brawl Replay Studio Installer
where node >nul 2>nul || (echo Node.js 22 LTS+ is required.& pause & exit /b 1)
if not exist node_modules\electron-builder\out\bin\electron-builder.exe (
  call npm install --no-audit --no-fund
  if errorlevel 1 (echo npm install failed.& pause & exit /b 1)
)
call npm run dist:win
if errorlevel 1 (echo Build failed.& pause & exit /b 1)
echo.
echo Installer created in the release folder.
pause
endlocal
