@echo off
title Lab 3 IoT Server + Cloudflare Tunnel
cd /d "%~dp0"

netstat -ano | findstr ":3000 " | findstr "LISTENING" >nul
if %errorlevel%==0 (
  echo [INFO] IoT Server da dang chay san tren cong 3000.
) else (
  echo ========================================================
  echo   Dang khoi dong IoT Server (port 3000)...
  echo ========================================================
  start "Lab3 Node Server" cmd /k "node server.js"
  timeout /t 2 /nobreak >nul
)

:retry_tunnel
echo ========================================================
echo   Dang mo Cloudflare Tunnel (copy link https://...trycloudflare.com)...
echo ========================================================
cloudflared tunnel --url http://localhost:3000
echo.
echo [WARN] Tunnel bi ngat ket noi hoac loi mang/DNS. Thu ket noi lai sau 3 giay...
timeout /t 3 /nobreak >nul
goto retry_tunnel
