@echo off
chcp 65001 >nul
title Editor do catalogo - deixe esta janela aberta
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao foi encontrado. Instale em https://nodejs.org e tente de novo.
  pause
  exit /b 1
)
if not exist "node_modules\express" (
  echo Instalando dependencias, so na primeira vez...
  call npm install
)
echo Deixe esta janela aberta enquanto usar o editor. Para encerrar, feche-a.
node catalogo\app\server.js --abrir
if errorlevel 1 pause
