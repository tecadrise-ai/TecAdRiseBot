@echo off
setlocal
cd /d "%~dp0..\.."

set "PAUSE=1"
for %%A in (%*) do if /I "%%~A"=="--no-pause" set "PAUSE=0"

set "LOGDIR=%~dp0logs"
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH-mm-ss"') do set "STAMP=%%I"
set "UNITY_TEST_STAMP=%STAMP%"
set "TEST_LOG_KIND=integration"
set "LOG=%LOGDIR%\integration_%STAMP%.log"
set "XML=%LOGDIR%\integration_%STAMP%.xml"
echo Writing %LOG%
echo Writing %XML%
powershell -NoProfile -ExecutionPolicy Bypass -Command "npm run test:integration 2>&1 | Tee-Object -FilePath $env:LOG; if ($null -eq $LASTEXITCODE) { exit 0 }; exit $LASTEXITCODE"
set "ERR=%ERRORLEVEL%"

powershell -NoProfile -Command "foreach ($pat in @('integration_*.log','integration_*.xml')) { Get-ChildItem -Path $env:LOGDIR -Filter $pat -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -Skip 30 | Remove-Item -Force }"

echo.
echo Log: %LOG%
echo Xml: %XML%
echo Exit %ERR%
if "%PAUSE%"=="1" pause
exit /b %ERR%
