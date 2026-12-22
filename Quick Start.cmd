@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || goto :needNode
where npm.cmd >nul 2>&1 || goto :needNode
call npm.cmd start -- --open
if errorlevel 1 goto :failed
exit /b 0
:needNode
echo Install Node.js 24 with npm from https://nodejs.org/ and try again.
:failed
pause
exit /b 1
