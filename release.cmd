@echo off
setlocal
chcp 65001 >nul

set "ROOT=%~dp0"
set "TARGET_DIR=%ROOT%build"
set "OUT_DIR=%ROOT%release"

if not "%~1"=="" set "OUT_DIR=%~1"
if not "%OUT_DIR:~-1%"=="\" set "OUT_DIR=%OUT_DIR%\"

pushd "%ROOT%" || exit /b 1

cargo build --release --target-dir "%TARGET_DIR%" || goto :fail

taskkill /IM CodexLauncher.exe /F >nul 2>&1 && (ping -n 2 127.0.0.1 >nul) || ver >nul

if not exist "%OUT_DIR%" (
    mkdir "%OUT_DIR%" || goto :fail
)

copy /Y "%TARGET_DIR%\release\CodexLauncher.exe" "%OUT_DIR%CodexLauncher.exe" >nul || goto :fail

echo 已输出: %OUT_DIR%CodexLauncher.exe
popd
exit /b 0

:fail
set "ERR=%errorlevel%"
if "%ERR%"=="0" set "ERR=1"
popd
exit /b %ERR%
