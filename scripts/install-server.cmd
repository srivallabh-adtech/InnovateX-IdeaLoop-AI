@echo off
rem Runs install-server.ps1 even where PowerShell only allows signed scripts. Run as Administrator.
rem   install-server.cmd [-LocalOnly] [-Uninstall]
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-server.ps1" %*
