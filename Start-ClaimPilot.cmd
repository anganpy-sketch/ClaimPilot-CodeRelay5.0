@echo off
cd /d "%~dp0"
title ClaimPilot - Local prototype
echo Starting ClaimPilot at http://127.0.0.1:4310
echo Keep this window open while using the prototype.
node --watch --env-file-if-exists=.env server/main.ts
pause
