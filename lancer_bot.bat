@echo off
chcp 65001 >nul
cd /d "%~dp0"
title bot_de_con

if not exist node_modules (
  echo Installation des dependances...
  call npm install
)

node index.js

echo.
echo ==== Le bot s est arrete (code %errorlevel%) ====
pause
