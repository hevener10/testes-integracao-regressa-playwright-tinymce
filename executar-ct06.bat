@echo off
setlocal EnableExtensions

if "%~1"=="" (
  echo Uso: %~nx0 "nome-do-documento.docx"
  echo Exemplo: %~nx0 "AMOSTRA DIAGNOSTICA RDS DEC2026.docx"
  exit /b 64
)

set "CT06_SOURCE_FILE=%~nx1"
set "SCENARIOS=CT-06"
set "CT06_REQUEST_MODE=notepad-clipboard"
set "CT06_ROUNDS=1"
set "CT06_MANUAL_TIMEOUT_MS=180000"

pushd "%~dp0"
call npm.cmd run test:scenarios
set "EXIT_CODE=%ERRORLEVEL%"
popd

exit /b %EXIT_CODE%
