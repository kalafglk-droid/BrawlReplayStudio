@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Publish Brawl Replay Studio to GitHub

where git >nul 2>nul
if errorlevel 1 (
  echo Git for Windows was not found.
  echo Install it from https://git-scm.com/download/win then run this file again.
  pause
  exit /b 1
)

echo This script publishes the application source only.
echo Replay files and MP4 exports are excluded by .gitignore.
echo.
set /p REPO_URL=Press Enter for https://github.com/kalafglk-droid/BrawlReplayStudio.git or paste another empty PUBLIC repository URL: 
if "%REPO_URL%"=="" set REPO_URL=https://github.com/kalafglk-droid/BrawlReplayStudio.git

if not exist .git git init
if errorlevel 1 goto :fail

for /f "delims=" %%N in ('git config user.name') do set GIT_AUTHOR_NAME=%%N
if not defined GIT_AUTHOR_NAME set /p GIT_AUTHOR_NAME=Git commit display name: 
if not defined GIT_AUTHOR_NAME goto :fail
git config user.name "%GIT_AUTHOR_NAME%"
for /f "delims=" %%E in ('git config user.email') do set GIT_AUTHOR_EMAIL=%%E
if not defined GIT_AUTHOR_EMAIL set /p GIT_AUTHOR_EMAIL=Git commit email (GitHub noreply email is fine): 
if not defined GIT_AUTHOR_EMAIL goto :fail
git config user.email "%GIT_AUTHOR_EMAIL%"

git branch -M main
if errorlevel 1 goto :fail

git remote get-url origin >nul 2>nul
if errorlevel 1 (
  git remote add origin "%REPO_URL%"
) else (
  git remote set-url origin "%REPO_URL%"
)
if errorlevel 1 goto :fail

git add -A
if errorlevel 1 goto :fail

git diff --cached --quiet
if errorlevel 1 (
  git commit -m "Update Brawl Replay Studio sources"
  if errorlevel 1 goto :fail
) else (
  echo No new staged changes to commit.
)

git push -u origin main
if errorlevel 1 goto :fail

git tag -f v0.6.1
if errorlevel 1 goto :fail
git push origin v0.6.1
if errorlevel 1 goto :fail

echo.
echo Source uploaded. GitHub Actions will now build and publish the first Release.
echo Open the repository Actions tab and wait for the workflow to finish.
pause
exit /b 0

:fail
echo.
echo Publishing failed. Check the Git error above and your GitHub sign-in.
pause
exit /b 1
