@echo off
setlocal
cd /d "%~dp0" || exit /b 1
docker info >nul 2>&1 || goto :needDocker
powershell.exe -NoProfile -NonInteractive -Command "if ((Get-FileHash -Algorithm SHA256 -LiteralPath 'echobim-site.tar.gz').Hash -ne (Get-Content -LiteralPath 'SHA256SUMS' -TotalCount 1).Split(' ')[0]) { exit 1 }" || goto :error
if not exist tiles mkdir tiles
if not exist empty mkdir empty
docker image load -i echobim-site.tar.gz || goto :error
docker compose up -d --no-build --pull never --wait || goto :error
set "endpoint="
for /f "delims=" %%A in ('docker compose port site 4318') do set "endpoint=%%A"
if not defined endpoint goto :error
echo Open http://%endpoint%/
if not "%NO_BROWSER%"=="1" start "" "http://%endpoint%/"
exit /b 0
:needDocker
echo Start Docker Desktop in Linux containers mode and try again.
:error
echo Start failed. Check Docker, the archive and the host port in .env.
pause
exit /b 1
