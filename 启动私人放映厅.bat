@echo off
chcp 65001 >nul
title Velvet Cinema · 午夜私人放映厅
cd /d "%~dp0"

:: 1. 检查 Python 是否已安装
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo ========================================================
    echo   未检测到 Python！请先安装 Python 3.10 或更高版本。
    echo.
    echo   最简单安装方式（任选其一）：
    echo   1. 打开 PowerShell 运行：winget install Python.Python.3.12
    echo   2. 或前往 https://www.python.org/downloads/ 下载安装
    echo      （安装界面务必勾选 "Add python.exe to PATH"）
    echo ========================================================
    pause
    exit /b 1
)

:: 2. 温和提示 FFmpeg（用于自动截取视频封面）
where ffmpeg >nul 2>&1
if %errorlevel% neq 0 (
    echo [提示] 未检测到 FFmpeg，封面自动截帧将暂不可用（视频播放不受影响）。
    echo        如需自动封面墙，可在 PowerShell 运行：winget install Gyan.FFmpeg
    echo        安装完成后重新打开本脚本即可。
    echo.
)

:: 3. 如果放映厅已在运行，直接打开浏览器，不重复启动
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
