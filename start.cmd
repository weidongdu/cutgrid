@echo off
chcp 65001 >nul
if "%1"=="doctor" goto doctor
where node >nul 2>&1
if errorlevel 1 goto nonode
node "%~dp0server.mjs" %*
goto end
:doctor
node "%~dp0doctor.mjs" %*
goto end
:nonode
echo Node.js 18 or newer is required.
exit /b 1
:end
