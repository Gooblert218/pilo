@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -Command "try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:4317/).Content.Contains('Pilo')) { exit 0 } } catch {}; exit 1"
if not errorlevel 1 (
    start "" "http://127.0.0.1:4317/"
    exit /b 0
)
cargo build --locked --release
if errorlevel 1 (
    pause
    exit /b 1
)
start "" /b powershell.exe -NoProfile -WindowStyle Hidden -Command "foreach ($i in 1..30) { try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 http://127.0.0.1:4317/).Content.Contains('Pilo')) { Start-Process 'http://127.0.0.1:4317/'; break } } catch {}; Start-Sleep -Milliseconds 400 }"
target\release\pilo.exe
if errorlevel 1 pause
