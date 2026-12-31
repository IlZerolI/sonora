@echo off
rem SONORA launcher: forwards all arguments to start.ps1 (see that file for options).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
