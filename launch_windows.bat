@echo off
setlocal
cd /d "%~dp0"
title Brawl Replay Studio 0.6.1

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 LTS first.
  pause
  exit /b 1
)

for /f "tokens=1 delims=v" %%v in ('node -v') do set NODEVER=%%v
for /f "tokens=1 delims=." %%v in ("%NODEVER%") do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 22 (
  echo Node.js 22 LTS or newer is required. Your version is:
  node -v
  pause
  exit /b 1
)

if not exist node_modules\electron\dist\electron.exe (
  echo Installing desktop app packages for the first run...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo Package installation failed. Check your internet connection and npm output.
    pause
    exit /b 1
  )
)

call npm start
if errorlevel 1 pause
endlocal
