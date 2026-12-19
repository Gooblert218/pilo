@echo off
cd /d "%~dp0"
python .tools\phone\test_phone.py
if errorlevel 1 pause
