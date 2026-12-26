@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || goto :failed
if not exist "runtime\node.exe" goto :missing
if not exist "sing-box.exe" goto :missing
if not exist "libcronet.dll" goto :missing
if not exist "manager\node_modules\yaml\package.json" goto :missing
if not exist "manager\node_modules\undici\package.json" goto :missing
"%~dp0runtime\node.exe" "%~dp0manager\src\cli\launch.mjs" --restart
if errorlevel 1 goto :failed
exit /b 0

:missing
echo Missing portable files. Extract the entire ZIP before starting Feiyu.
:failed
echo Could not start Feiyu. Check the folder and manager\runtime\manager.log.
pause
exit /b 1
