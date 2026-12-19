@echo off
setlocal
title Speaking Frog - dedicated Chrome status
echo Keep this status window open during the check. Closing it stops monitoring only.
echo Use the newly opened Begun window without the normal Chrome tab bar.
echo Sign in there and select CABLE Output. Do not start another call if one is active.
node "%~dp0chrome-audio\launch.cjs" begun
if errorlevel 1 goto failed
node "%~dp0chrome-audio\watch.cjs"
if errorlevel 1 goto failed
exit /b 0
:failed
echo Could not confirm a dedicated Chrome window.
pause
exit /b 1
