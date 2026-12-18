@echo off
setlocal
cd /d "%~dp0"
node "%~dp0manager\src\cli\recover.mjs"
pause
