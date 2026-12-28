@echo off
chcp 65001 >nul
title Velvet Cinema · 午夜私人放映厅
cd /d "%~dp0"

:: 如果放映厅已在运行，直接打开浏览器，不重复启动
python -c "import socket,sys; s=socket.socket(); s.settimeout(0.5); r=s.connect_ex(('127.0.0.1',8765)); s.close(); sys.exit(0 if r==0 else 1)" >nul 2>&1
if %errorlevel%==0 (
    echo 放映厅正在营业中，直接为你打开浏览器...
    start http://127.0.0.1:8765
    exit /b 0
)

echo ========================================================
echo   VELVET CINEMA · 午夜私人放映厅 (本地独立绿色版)
echo   正在点亮暖灯并自动同步片库，请稍候...
echo   (完全本地离线运行，关闭此窗口即可打烊停止服务)
echo ========================================================
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://127.0.0.1:8765"
python server.py
pause
