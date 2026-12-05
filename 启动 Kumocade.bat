@echo off
chcp 65001 >nul
title Kumocade 云游戏
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo [Kumocade] 首次运行，正在安装依赖...
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

if not exist "build\icon.ico" (
  node scripts\make-ico.js >nul 2>&1
)

echo [Kumocade] 启动中...
start "" "node_modules\electron\dist\electron.exe" .
exit
