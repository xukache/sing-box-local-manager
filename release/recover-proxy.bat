@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
"%~dp0runtime\node.exe" "%~dp0manager\src\cli\recover.mjs"
set "result=%errorlevel%"
pause
exit /b %result%
