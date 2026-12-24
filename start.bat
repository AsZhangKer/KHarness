@echo off
title KHarness
cd /d "%~dp0"

echo ============================================
echo   KHarness - ���� AI Harness (Windows)
echo ============================================

where node >nul 2>nul
if errorlevel 1 (
  echo [����] δ��⵽ Node.js�����Ȱ�װ Node.js 20 LTS��https://nodejs.org/
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -v') do set NODEV=%%v
echo ��⵽ Node.js %NODEV%

if not exist "server\node_modules\better-sqlite3" (
  echo.
  echo �״����У���װ����������ǰ�ˣ�������Ҫ�����ӣ�...
  call npm run setup
  if errorlevel 1 (
    echo [����] ������װʧ�ܡ��� better-sqlite3 ���뱨�����밲װ Visual Studio Build Tools �����ԡ�
    pause
    exit /b 1
  )
) else if not exist "client\dist\index.html" (
  echo.
  echo ����ǰ��...
  call npm run build
  if errorlevel 1 (
    echo [����] ǰ�˹���ʧ��
    pause
    exit /b 1
  )
)

set NODE_ENV=production
echo.
echo ��������http://localhost:8317  ������������ http://����IP:8317��
echo ֹͣ���񣺹رձ����ڻ� Ctrl+C
echo.
start "" "http://localhost:8317"
node server\index.js
pause
