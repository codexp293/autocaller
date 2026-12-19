@echo off
node "%~dp0chrome-audio\launch.cjs" test
if errorlevel 1 pause
