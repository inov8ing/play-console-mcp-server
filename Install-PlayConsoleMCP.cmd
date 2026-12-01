@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1" %*
set EXIT_CODE=%ERRORLEVEL%
echo.
if %EXIT_CODE% NEQ 0 (
  echo Installation failed with exit code %EXIT_CODE%.
) else (
  echo Installation succeeded.
)
pause
exit /b %EXIT_CODE%
