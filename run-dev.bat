@echo off
setlocal
set "CARGO_HOME=%~dp0.cargo-home"
if not exist "%CARGO_HOME%" mkdir "%CARGO_HOME%"
cd /d "%~dp0src-tauri"
cargo tauri dev
if errorlevel 1 (
  echo.
  echo Dev launcher failed.
  pause
)
