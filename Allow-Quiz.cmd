@echo off
setlocal
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $origin='chrome-extension://bhhlhoabkoepfkfjkmnnmfdbjpeombkk'; $origins=[Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS','User'); if ([string]::IsNullOrWhiteSpace($origins)) { $origins=[Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS','Machine') }; if (($origins -split ',') -notcontains $origin) { $origins=(@($origins,$origin) | Where-Object { $_ }) -join ','; [Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS',$origins,'User'); }"
if errorlevel 1 exit /b 1
echo Quiz is allowed. Quit Ollama from the system tray and launch it again.
pause

