@echo off
setlocal
cd /d "%~dp0.."

set "PAUSE=1"
for %%A in (%*) do if /I "%%~A"=="--no-pause" set "PAUSE=0"

rem Runs unit, integration and security in turn; each writes tests\<suite>\logs\<suite>_<stamp>.log and .xml.
call npm test
set "ERR=%ERRORLEVEL%"

echo.
echo Exit %ERR%
if "%PAUSE%"=="1" pause
exit /b %ERR%