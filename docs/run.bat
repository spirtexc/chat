@echo off
setlocal
if /i "%~1"=="--backend" goto backend
if /i "%~1"=="--frontend" goto frontend
set "CHAT_LAUNCH_ENV_FILE="
if "%~1"=="" goto argsready
if not "%~1"=="--env-file" goto usage
if "%~2"=="" goto usage
if not "%~3"=="" goto usage
if not exist "%~f2" goto badenv
set "CHAT_LAUNCH_ENV_FILE=%~f2"
:argsready
where node >nul 2>nul
if errorlevel 1 goto missing
where npm >nul 2>nul
if errorlevel 1 goto missing
pushd "%~dp0..\chat-server" || goto failed
if defined CHAT_LAUNCH_ENV_FILE (
    node --env-file="%CHAT_LAUNCH_ENV_FILE%" "%~dp0..\scripts\run-preflight.cjs"
) else (
    node "%~dp0..\scripts\run-preflight.cjs"
)
set "result=%errorlevel%"
popd
if not "%result%"=="0" goto failed
set "HOST=127.0.0.1"
set "PORT=3000"
start "Chat backend" cmd /d /c ""%~f0" --backend"
if errorlevel 1 goto failed
start "Chat frontend" cmd /d /c ""%~f0" --frontend"
if errorlevel 1 goto failed
echo Open http://127.0.0.1:5173/ after both service windows are ready.
echo Stop BOTH service windows with Ctrl+C when finished.
exit /b 0

:backend
cd /d "%~dp0..\chat-server" || goto failed
if defined CHAT_LAUNCH_ENV_FILE (
    node --env-file="%CHAT_LAUNCH_ENV_FILE%" server.js
) else (
    node server.js
)
set "result=%errorlevel%"
echo Backend exited with status %result%. Stop the frontend window too.
pause
exit /b %result%

:frontend
cd /d "%~dp0..\chat-ui" || goto failed
call npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
set "result=%errorlevel%"
echo Frontend exited with status %result%. Stop the backend window too.
pause
exit /b %result%

:usage
echo Usage: run.bat [--env-file "C:\private\server.env"]
goto failed
:badenv
echo Environment file not found.
goto failed
:missing
echo Install Node.js and npm first. See docs\RUN.md.
:failed
echo Startup failed. Existing services were NOT stopped. See docs\RUN.md.
pause
exit /b 1
