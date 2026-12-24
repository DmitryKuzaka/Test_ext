@echo off
setlocal
cd /d "%~dp0" || exit /b 1
"%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe /reference:System.Web.Extensions.dll /out:QuizCursor.exe CursorHost.cs
if errorlevel 1 goto failed
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.quiz.cursor" /ve /t REG_SZ /d "%~dp0com.quiz.cursor.json" /f
if errorlevel 1 goto failed
echo Quiz cursor is ready.
pause
exit /b 0
:failed
echo Could not install Quiz cursor.
pause
exit /b 1
