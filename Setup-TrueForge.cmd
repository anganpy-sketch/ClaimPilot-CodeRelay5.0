@echo off
cd /d "%~dp0"
node --env-file-if-exists=.env integration/setup-trueforge.ts
pause
