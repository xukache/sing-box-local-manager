@echo off
setlocal
cd /d "%~dp0"
set "NODE_EXE="
for %%I in (node.exe) do set "NODE_EXE=%%~$PATH:I"
if not defined NODE_EXE (
  for %%D in ("%ProgramFiles%\nodejs" "%ProgramFiles(x86)%\nodejs" "%LOCALAPPDATA%\Programs\nodejs" "%USERPROFILE%\software\nodejs") do (
    if not defined NODE_EXE if exist "%%~D\node.exe" set "NODE_EXE=%%~D\node.exe"
  )
)
if not defined NODE_EXE (
  echo Node.js was not found. Please install Node.js 22 or newer.
  pause
  exit /b 1
)
for %%I in ("%NODE_EXE%") do set "PATH=%%~dpI;%PATH%"
if not exist "%~dp0sing-box.exe" (
  echo Missing sing-box.exe in the project root.
  echo Please download sing-box 1.14.x windows-amd64 from:
  echo   https://github.com/SagerNet/sing-box/releases
  echo and place sing-box.exe in: %~dp0
  pause
  exit /b 1
)
if not exist "%~dp0config.json" if exist "%~dp0config.example.json" (
  copy /y "%~dp0config.example.json" "%~dp0config.json" >nul
)
if not exist "%~dp0manager\node_modules\yaml\package.json" (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo npm was not found. Run: npm ci --prefix manager
    pause
    exit /b 1
  )
  echo Installing the manager's pinned YAML parser...
  call npm --prefix manager ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (
    echo Dependency setup failed. Check the network and run npm ci --prefix manager.
    pause
    exit /b 1
  )
)
"%NODE_EXE%" "%~dp0manager\src\cli\launch.mjs" --restart
if errorlevel 1 pause
