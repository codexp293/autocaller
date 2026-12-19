@echo off
if exist "%ProgramFiles%\nodejs\node.exe" (
  "%ProgramFiles%\nodejs\node.exe" "%~dp0windows-audio\install.cjs"
) else (
  node "%~dp0windows-audio\install.cjs"
)
pause
