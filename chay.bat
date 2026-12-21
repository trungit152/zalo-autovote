@echo off
chcp 65001 >nul
title Zalo Auto-Vote
cd /d "%~dp0"
call setup\prepare.cmd || exit /b 1
node index.js %*
pause
