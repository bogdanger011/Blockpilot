@echo off
rem BlockPilot 24/7 on Windows: keep this window open (or add it to Task Scheduler "At log on").
where node >nul 2>nul || (echo Node.js 20+ is needed: https://nodejs.org & pause & exit /b 1)
node "%~dp0blockpilot-server.cjs" %*
pause
