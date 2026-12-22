@echo off
title Lab 3 IoT Server + Cloudflare Tunnel
cd /d "%~dp0"

netstat -ano | findstr ":3000 " | findstr "LISTENING" >nul
if %errorlevel%==0 goto server_running

echo ========================================================
echo   Dang khoi dong IoT Server tren cong 3000...
echo ========================================================
start "Lab3 Node Server" cmd /k "node server.js"
timeout /t 2 /nobreak >nul
goto retry_tunnel

:server_running
echo [INFO] IoT Server da dang chay san tren cong 3000.

:retry_tunnel
echo ========================================================
echo   Dang mo Cloudflare Tunnel...
echo   Hay copy link https://...trycloudflare.com ben duoi
echo ========================================================
cloudflared tunnel --url http://localhost:3000
echo.
echo [WARN] Tunnel bi ngat ket noi. Thu ket noi lai sau 3 giay...
timeout /t 3 /nobreak >nul
goto retry_tunnel
