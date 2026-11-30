@echo off
chcp 65001 >nul
title Mezuzah Checker - local AI
rem Mezuzah Checker: installs the local AI (Ollama + Qwen) on Windows and lets the app connect to it.
rem Double-click once. Running it again is safe: it only does what is missing. Everything stays on this computer.
set MODEL=qwen3.5:4b
set ORIGINS=https://moamar2458.github.io
echo.
echo == Installing the local AI for the mezuzah checker / מתקין בינה מלאכותית מקומית
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$exe = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe';" ^
  "if (-not (Test-Path $exe) -and -not (Get-Command ollama -ErrorAction SilentlyContinue)) {" ^
  "  Write-Host '== 1/3 Downloading Ollama (needs the internet)...';" ^
  "  $setup = Join-Path $env:TEMP 'OllamaSetup.exe';" ^
  "  Invoke-WebRequest 'https://ollama.com/download/OllamaSetup.exe' -OutFile $setup -UseBasicParsing;" ^
  "  Write-Host '== Installing Ollama...'; Start-Process $setup -ArgumentList '/VERYSILENT','/NORESTART','/SUPPRESSMSGBOXES' -Wait" ^
  "} else { Write-Host '== 1/3 Ollama is already installed' };" ^
  "Write-Host '== 2/3 Letting the checker site connect (OLLAMA_ORIGINS)';" ^
  "[Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', $env:ORIGINS, 'User'); $env:OLLAMA_ORIGINS = $env:ORIGINS;" ^
  "foreach ($kv in @(@('OLLAMA_MAX_LOADED_MODELS','1'),@('OLLAMA_NUM_PARALLEL','1'),@('OLLAMA_FLASH_ATTENTION','1'),@('OLLAMA_KV_CACHE_TYPE','q8_0'))) { [Environment]::SetEnvironmentVariable($kv[0], $kv[1], 'User'); Set-Item -Path ('env:' + $kv[0]) -Value $kv[1] };" ^
  "Get-Process 'ollama app','ollama' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2;" ^
  "$app = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe';" ^
  "Write-Host '== Ollama will start by itself with the computer (Startup folder)';" ^
  "$startup = [Environment]::GetFolderPath('Startup'); $lnk = Join-Path $startup 'Ollama.lnk';" ^
  "if (-not (Get-ChildItem $startup -Filter 'Ollama*.lnk' -ErrorAction SilentlyContinue)) { $sh = New-Object -ComObject WScript.Shell; $s = $sh.CreateShortcut($lnk); if (Test-Path $app) { $s.TargetPath = $app } else { $s.TargetPath = $(if (Test-Path $exe) { $exe } else { (Get-Command ollama).Source }); $s.Arguments = 'serve'; $s.WindowStyle = 7 }; $s.Save() };" ^
  "if (Test-Path $app) { Start-Process $app } else { Start-Process 'ollama' -ArgumentList 'serve' -WindowStyle Hidden };" ^
  "$ok=$false; for ($i=0; $i -lt 60; $i++) { try { Invoke-WebRequest 'http://127.0.0.1:11434/api/tags' -UseBasicParsing -TimeoutSec 2 | Out-Null; $ok=$true; break } catch { Start-Sleep 1 } };" ^
  "if (-not $ok) { throw 'Ollama did not start' };" ^
  "try { $r = Invoke-WebRequest 'http://127.0.0.1:11434/api/tags' -Headers @{ Origin = $env:ORIGINS } -UseBasicParsing -TimeoutSec 5; Write-Host '   OK: the checker site can reach Ollama' } catch { throw ('The site is still blocked (' + $_.Exception.Message + ') - OLLAMA_ORIGINS was not taken') };" ^
  "Write-Host ('== 3/3 Downloading Qwen ' + $env:MODEL + ' (about 3.4 GB - this takes a while)');" ^
  "$o = if (Test-Path $exe) { $exe } else { 'ollama' }; & $o pull $env:MODEL; if ($LASTEXITCODE) { throw 'Qwen download failed' };" ^
  "Write-Host ''; Write-Host '== All done! Go back to the checker: it shows connected.  /  הכול מוכן! חזור לבודק – יופיע מחובר'"
if errorlevel 1 (
  echo.
  echo !! Something went wrong - see the message above. / משהו השתבש - ראה את ההודעה למעלה.
)
echo.
pause
