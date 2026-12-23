@echo off
REM ---------------------------------------------------------------
REM  Hire Alien - starts the server.
REM  Double-click this. It installs what is missing the first time,
REM  then starts. Leave the window open while you use the site.
REM ---------------------------------------------------------------
cd /d "%~dp0backend"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed.
  echo   Get it from https://nodejs.org  ^(choose LTS^), install it,
  echo   restart your computer, then run this file again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo.
  echo   First run - installing what the server needs.
  echo   This takes a minute or two and only happens once.
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo   Install failed. Check your internet connection, then try again.
    echo.
    pause
    exit /b 1
  )
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo   Created backend\.env for you.
  echo   Set JWT_SECRET to any long random text, save, close Notepad,
  echo   then run this file again.
  echo.
  notepad ".env"
  pause
  exit /b 1
)

echo.
echo   Starting Hire Alien...
echo   Open your browser at:  http://localhost:4000
echo   Leave this window open. Closing it stops the server.
echo.
node server.js
pause
