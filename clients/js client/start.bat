@echo off
echo ========================================
echo   TELEMETRY CLIENT - JAVASCRIPT
echo ========================================
echo.

echo [1/3] Checking Node.js...
where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo ERROR: Node.js is not installed
    echo Download from: https://nodejs.org/
    pause
    exit /b 1
)

echo [OK] Node.js found
echo.

echo [2/3] Installing dependencies...
call npm install
if %ERRORLEVEL% neq 0 (
    echo ERROR: npm install failed
    pause
    exit /b 1
)

echo [OK] Dependencies installed
echo.

echo [3/3] Starting the web client...
echo.
echo  - Web client and WebSocket bridge: http://localhost:8080
echo.
echo IMPORTANT: Start the C server first.
echo.

start "" http://localhost:8080
node server.js
