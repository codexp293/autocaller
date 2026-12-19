@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Speaking Frog Setup
cd /d "%~dp0" || exit /b 1
set "CHECK="
if /i "%~1"=="--check" set "CHECK=1"
echo Speaking Frog - Chrome setup for Windows x64
echo Keep this extracted folder in its permanent location.
echo.
if not exist "frog-caller-chrome\manifest.json" goto incomplete
if not exist "windows-audio\TabHost.cs" goto incomplete
if not exist "windows-audio\local-tabs.cjs" goto incomplete
if not exist "windows-audio\AudioHost.cs" goto incomplete
if not exist "windows-audio\install.cjs" goto incomplete
if not exist "windows-audio\setup-check.cjs" goto incomplete
if not exist "%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" (
  echo The Windows .NET Framework 4.x compiler is missing. Repair .NET Framework and retry.
  goto failed
)
set "MSI=%~dp0prerequisites\node-v24.24.0-x64.msi"
echo [1/3] Checking Node.js 22 or newer...
call :findnode
if defined NODE_EXE goto ready
echo No compatible Node.js found. Checking the bundled Node.js installer...
call :verify
if errorlevel 1 goto failed
if defined CHECK (
  echo The Node.js installer is ready. Run setup without --check to install.
  exit /b 2
)
echo Complete the Node.js wizard using the default installation folder.
echo You can skip optional build tools.
"%SystemRoot%\System32\msiexec.exe" /i "%MSI%" /norestart
set "RESULT=%ERRORLEVEL%"
if "%RESULT%"=="3010" echo Restart Windows after setup.
if not "%RESULT%"=="0" if not "%RESULT%"=="3010" (
  echo Node.js installation cancelled or failed with code %RESULT%.
  goto failed
)
call :findnode
if not defined NODE_EXE (
  echo Close this window and run setup again after restarting Windows.
  goto failed
)
:ready
"%NODE_EXE%" --version
if defined CHECK goto check
echo [2/3] Registering the Windows audio helper for your account...
"%NODE_EXE%" "windows-audio\install.cjs"
if errorlevel 1 goto failed
echo [3/3] Checking Windows playback without playing sound...
"%NODE_EXE%" "windows-audio\setup-check.cjs"
if errorlevel 1 goto failed
echo.
echo Clicking Frog now starts the local helper automatically.
echo Open chrome://extensions in the ChatGPT profile.
echo Existing installation: Reload Speaking Frog and refresh ChatGPT.
echo New installation: Enable Developer mode, click Load unpacked and select
echo "%~dp0frog-caller-chrome"
echo Allow ChatGPT access and click the frog on your conversation.
pause
exit /b 0

:check
if exist "%MSI%" (
  call :verify
  if errorlevel 1 exit /b 1
)
"%NODE_EXE%" "windows-audio\install.cjs" --build
if errorlevel 1 exit /b 1
"%NODE_EXE%" "windows-audio\setup-check.cjs" --build
if errorlevel 1 exit /b 1
exit /b 0

:findnode
set "NODE_EXE="
if exist "%ProgramFiles%\nodejs\node.exe" (
  "%ProgramFiles%\nodejs\node.exe" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
  if not errorlevel 1 set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
)
if defined NODE_EXE exit /b 0
for /f "delims=" %%N in ('%SystemRoot%\System32\where.exe "$PATH:node.exe" 2^>nul') do (
  if not defined NODE_EXE (
    "%%N" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
    if not errorlevel 1 set "NODE_EXE=%%N"
  )
)
exit /b 0

:verify
if not exist "%MSI%" goto incomplete
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; if ((Get-FileHash -LiteralPath $env:MSI -Algorithm SHA256).Hash -ne '50f26ad6f4edf20c2e85800d344addc9c8173b174c2920cb926d4514282622c6') {throw 'Node.js installer checksum mismatch. Extract a fresh copy.'}; Write-Host 'Node.js installer checksum verified.'"
exit /b %ERRORLEVEL%

:incomplete
echo Missing setup files. Extract the complete Windows setup ZIP first.
:failed
echo Setup did not finish. Check the message above.
if not defined CHECK pause
exit /b 1
