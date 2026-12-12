@echo off
cd /d "%~dp0"
echo Starting the official TrueForge local runtime from npm.
echo Keep ClaimPilot running in its separate window.
echo The first launch downloads the package and may ask to proceed.
set "HOST=127.0.0.1"
set "PORT=8790"
set "SQLITE_PATH=%~dp0data\trueforge.sqlite"
set "SENTRY_ENABLED=false"
set OUTBOUND_URL_ALLOWED_HOSTS=["127.0.0.1","generativelanguage.googleapis.com"]
call npx @truefoundry/trueforge@0.189.0 --port 8790
pause
