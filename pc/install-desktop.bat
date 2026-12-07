@echo off
chcp 65001 >nul
rem Mezuzah Checker - puts the icon on the desktop and in the Start menu (Windows). Double-click once.
rem One click on the icon: the checker opens in its own window with everything it needs; closing the window closes it all.
set HERE=%~dp0
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$sh = New-Object -ComObject WScript.Shell;" ^
  "foreach ($dir in @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('Programs')) ''))) {" ^
  "  $s = $sh.CreateShortcut((Join-Path $dir 'Mezuzah Checker.lnk'));" ^
  "  $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"' + (Join-Path $env:HERE 'mezuzah-checker.vbs') + '\"';" ^
  "  $s.IconLocation = (Join-Path $env:HERE 'icon.ico'); $s.WorkingDirectory = $env:HERE; $s.Description = 'Mezuzah Checker'; $s.Save() };" ^
  "Write-Host 'OK: the icon Mezuzah Checker is on the desktop and in the Start menu.'"
pause
