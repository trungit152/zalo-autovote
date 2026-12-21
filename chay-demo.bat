@echo off
chcp 65001 >nul
title Zalo Auto-Vote (demo)
cd /d "%~dp0"
if not exist node_modules call npm install --no-fund --no-audit
node index.js --demo
pause
