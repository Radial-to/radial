@echo off
setlocal
set "RADIAL_CLI_APP=%~dp0..\..\Radial.exe"
set "RADIAL_CLI_FLAVOR=packaged"
set "RADIAL_CLI_SHIM=%~f0"
set "ELECTRON_RUN_AS_NODE=1"
"%RADIAL_CLI_APP%" "%~dp0..\app.asar\out\main\cli.js" %*
exit /b %errorlevel%
