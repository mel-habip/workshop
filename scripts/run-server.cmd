@echo off
rem Started at boot by the MelsWorkshop scheduled task (runs as SYSTEM).
cd /d "%~dp0.."
if not exist data mkdir data
set "NODE_EXE=node"
if exist "data\node-path.txt" set /p NODE_EXE=<"data\node-path.txt"
echo [%date% %time%] starting server >> "data\server.log"
"%NODE_EXE%" server\index.js >> "data\server.log" 2>&1
set "CODE=%errorlevel%"
echo [%date% %time%] server exited with code %CODE% >> "data\server.log"
exit /b %CODE%
