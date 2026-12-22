@echo off
title Lab 3 IoT Server + Cloudflare Tunnel
cd /d "%~dp0"
echo ========================================================
echo   Dang khoi dong IoT Server (port 3000)...
echo ========================================================
start "Lab3 Node Server" cmd /k "node server.js"
timeout /t 2 /nobreak >nul
echo ========================================================
echo   Dang mo Cloudflare Tunnel (copy link https://...trycloudflare.com)...
echo ========================================================
cloudflared tunnel --url http://localhost:3000
pause
