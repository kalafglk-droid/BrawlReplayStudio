@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Brawl Replay Studio - Setup experimental movement engine

where py >nul 2>nul
if errorlevel 1 (
  echo Python 3.10 or newer is required for the experimental movement preview.
  echo Install Python from https://www.python.org/downloads/windows/ and enable the Python Launcher.
  pause
  exit /b 1
)

py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)"
if errorlevel 1 (
  echo Python 3.10 or newer was not found. The app's normal replay library can still open without it.
  pause
  exit /b 1
)

set "ENGINE_HOME=%LOCALAPPDATA%\BrawlReplayStudio\engine"
set "REPO=%ENGINE_HOME%\My-biggest-work-integration-11.00"
set "ARCHIVE=%TEMP%\brs-research-engine-11.00.zip"

if exist "%REPO%\tools\bh\harness.py" goto patch_engine

if not exist "%ENGINE_HOME%" mkdir "%ENGINE_HOME%"
echo Downloading the public experimental 11.00 research source...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -UseBasicParsing -Uri 'https://codeload.github.com/ArachnoMLK/My-biggest-work/zip/refs/heads/integration-11.00' -OutFile '%ARCHIVE%'"
if errorlevel 1 (
  echo Download failed. Check your internet connection and try again.
  pause
  exit /b 1
)

echo Extracting research source...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ARCHIVE%' -DestinationPath '%ENGINE_HOME%' -Force"
if errorlevel 1 (
  echo Extraction failed.
  pause
  exit /b 1
)
if not exist "%REPO%\tools\bh\harness.py" (
  echo The downloaded archive did not have the expected folder structure.
  echo Expected: %REPO%\tools\bh\harness.py
  pause
  exit /b 1
)

:patch_engine
echo Applying the local trace-output patch...
py -3 "%~dp0engine\patch_harness.py" --repo "%REPO%"
if errorlevel 1 (
  echo The upstream source shape differs from the tested 11.00 branch. No blind patch was applied.
  pause
  exit /b 1
)
echo.
echo Experimental movement engine setup completed.
echo This engine only accepts format 271 / Patch 11.00, 1v1 replays and matching 11.00 game data.
echo Its movement output is approximate research data, not a faithful game replay.
echo.
pause
endlocal
