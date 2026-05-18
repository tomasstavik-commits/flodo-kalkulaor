@echo off
chcp 65001 >nul
title FLODO Release Tool

echo.
echo  FLODO Kalkulator - Release Tool
echo  ================================
echo.

:: Načti aktuální verzi pomocí PowerShell
for /f "delims=" %%v in ('powershell -NoProfile -Command "(Get-Content package.json -Raw | ConvertFrom-Json).version"') do set CURRENT_VER=%%v

echo  Aktualni verze: %CURRENT_VER%
echo.
set /p NEW_VER=Zadej novou verzi (napr. 1.0.2): 

if "%NEW_VER%"=="" (
    echo  CHYBA: Nezadal jsi verzi!
    pause
    exit /b 1
)

echo.
echo  Aktualizuji package.json: %CURRENT_VER% na %NEW_VER%

:: Použít node.js pro úpravu package.json — bezpečnější kódování
node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));p.version='%NEW_VER%';fs.writeFileSync('package.json',JSON.stringify(p,null,2),'utf8');console.log('OK');"

echo  package.json aktualizovan
echo.
echo  Spoustim build a nahravani na GitHub...
echo.

:: GH_TOKEN se načte z .env přes dotenv-cli (musí být nainstalováno: npm i -g dotenv-cli)
:: nebo přes node -r dotenv/config v package.json scriptu
for /f "tokens=2 delims==" %%t in ('findstr /B "GH_TOKEN=" .env 2^>nul') do set GH_TOKEN=%%t
if "%GH_TOKEN%"=="" (
    echo  CHYBA: GH_TOKEN nenalezen v .env souboru
    pause
    exit /b 1
)
npx electron-builder --win --x64 --publish always

echo.
if %ERRORLEVEL%==0 (
    echo  ================================
    echo  Release v%NEW_VER% uspesne nahran!
    echo  ================================
) else (
    echo  ================================
    echo  Release selhal - zkontroluj log
    echo  ================================
)

echo.
pause
