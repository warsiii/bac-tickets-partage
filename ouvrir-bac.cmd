@echo off
rem Double-clic : recupere la derniere version du bac, puis ouvre la page.
rem Sans reseau ou sans Git, la page s'ouvre quand meme avec la version deja la.
cd /d "%~dp0"
where git >nul 2>nul && git pull --ff-only --quiet
start "" "%~dp0bac-tickets.html"
