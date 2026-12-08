@echo off
rem Started by Task Scheduler ("Oikonomika coupons"). Browsers live next to the code so the task
rem can run under any account.
cd /d "%~dp0"
set PLAYWRIGHT_BROWSERS_PATH=%~dp0browsers
set NODE=node
if exist "%ProgramFiles%\nodejs\node.exe" set NODE="%ProgramFiles%\nodejs\node.exe"
%NODE% run.mjs >> logs\task.log 2>&1
