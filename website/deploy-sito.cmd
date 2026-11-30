@echo off
REM Pubblica il sito vetrina di Agendly su Firebase Hosting (sito separato dalla web app).
REM La prima volta crea il sito con:  firebase hosting:sites:create agendly-sito
cd /d "%~dp0"
firebase deploy --only hosting
pause
