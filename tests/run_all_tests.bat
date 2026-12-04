@echo off
setlocal
cd /d "%~dp0.."

set "PAUSE=1"
for %%A in (%*) do if /I "%%~A"=="--no-pause" set "PAUSE=0"

set "R_UNIT=FAIL"
set "R_INT=FAIL"
set "R_SEC=FAIL"
set "R_E2E=FAIL"
set "R_LOAD=FAIL"

echo ===== 1 unit =====
call npm run test:unit
if not errorlevel 1 set "R_UNIT=PASS"

echo.
echo ===== 2 integration =====
call npm run test:integration
if not errorlevel 1 set "R_INT=PASS"

echo.
echo ===== 3 security =====
call npm run test:security
if not errorlevel 1 set "R_SEC=PASS"

echo.
echo ===== 4 e2e =====
call npm run test:e2e
if not errorlevel 1 set "R_E2E=PASS"

echo.
echo ===== 5 load =====
call npm run test:load
if not errorlevel 1 set "R_LOAD=PASS"

echo.
echo ===== SUMMARY =====
echo unit:         %R_UNIT%
echo integration:  %R_INT%
echo security:     %R_SEC%
echo e2e:          %R_E2E%
echo load:         %R_LOAD%

set "ERR=0"
if not "%R_UNIT%%R_INT%%R_SEC%%R_E2E%%R_LOAD%"=="PASSPASSPASSPASSPASS" set "ERR=1"
echo Exit %ERR%
if "%PAUSE%"=="1" pause
exit /b %ERR%
