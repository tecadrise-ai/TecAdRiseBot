@echo off
setlocal
cd /d "%~dp0..\.."

set "PAUSE=1"
for %%A in (%*) do if /I "%%~A"=="--no-pause" set "PAUSE=0"

rem run.mjs writes tests\e2e\logs\e2e_<stamp>.log and .xml and keeps the last 30.
set "TEST_LOG_KIND=e2e"
call npm run test:e2e
set "ERR=%ERRORLEVEL%"

echo.
echo Exit %ERR%
if "%PAUSE%"=="1" pause
exit /b %ERR%
