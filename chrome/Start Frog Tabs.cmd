@echo off
setlocal
title Speaking Frog - local tab sharing
node "%~dp0windows-audio\local-tabs.cjs"
if errorlevel 1 pause
