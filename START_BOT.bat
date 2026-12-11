@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
 echo [ERROR] Ban chua cai Node.js 22.13 tro len.
 pause
 exit /b 1
)
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=13)?0:1)"
if errorlevel 1 (
 echo [ERROR] Node.js can phien ban 22.13 tro len de su dung SQLite.
 node --version
 pause
 exit /b 1
)
if not exist .env (
 copy .env.example .env >nul
 echo [INFO] Da tao .env. Hay dien DISCORD_TOKEN va GUILD_ID roi chay lai.
 pause
 exit /b 1
)
if not exist node_modules\discord-player (
 echo [INFO] Dang cai dependencies...
 call npm install
 if errorlevel 1 (
 echo [ERROR] Khong cai duoc dependencies. Kiem tra mang Internet.
 pause
 exit /b 1
 )
)
echo [INFO] Khoi dong After Hours Bot 4.0 (Music)...
npm start
pause
