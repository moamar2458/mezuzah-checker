@echo off
chcp 65001 >nul
title Mezuzah Checker - local AI
rem Mezuzah Checker: one installer for everything on Windows - the scanner helper, the STaM library and the local AI (Ollama + Qwen) - and lets the app connect to them.
rem Double-click once. Running it again is safe: it only does what is missing. Everything stays on this computer.
rem Only the scanner helper: run it with the word scanner (install-ai-windows.bat scanner), or name the file install-scanner-windows.bat.
set MODEL=qwen3.5:4b
set ORIGINS=https://moamar2458.github.io
set SITE=https://moamar2458.github.io/mezuzah-checker/app
set HERE=%~dp0
set ONLY=
if /i "%~1"=="scanner" set ONLY=1
echo %~n0 | find /i "scanner" >nul && set ONLY=1
echo.
echo == The scanner helper / עוזר הסורק
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$dir = Join-Path $env:LOCALAPPDATA 'MezuzahChecker'; New-Item -ItemType Directory -Force -Path $dir | Out-Null;" ^
  "$ps1 = Join-Path $dir 'scan-helper.ps1'; $local = Join-Path $env:HERE 'scan-helper.ps1';" ^
  "if (Test-Path $local) { Copy-Item $local $ps1 -Force } else { Invoke-WebRequest ($env:SITE + '/install/scan-helper.ps1') -OutFile $ps1 -UseBasicParsing };" ^
  "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like '*scan-helper.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'Mezuzah scanner helper.vbs';" ^
  "$q = [char]34; Set-Content -Path $vbs -Encoding ASCII -Value ('CreateObject(' + $q + 'WScript.Shell' + $q + ').Run ' + $q + 'powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ' + $q + $q + $ps1 + $q + $q + $q + ', 0, False');" ^
  "Write-Host '   the scanner helper starts by itself with the computer (Startup folder)';" ^
  "Start-Process wscript.exe -ArgumentList ($q + $vbs + $q);" ^
  "$ok=$false; for ($i=0; $i -lt 20; $i++) { try { Invoke-WebRequest 'http://127.0.0.1:17345/status' -Headers @{ Origin = $env:ORIGINS } -UseBasicParsing -TimeoutSec 2 | Out-Null; $ok=$true; break } catch { Start-Sleep 1 } };" ^
  "if (-not $ok) { throw 'The scanner helper did not start' }; Write-Host '   OK: the scanner helper runs';" ^
  "try { $l = (Invoke-WebRequest 'http://127.0.0.1:17345/scanners?fresh=1' -Headers @{ Origin = $env:ORIGINS } -UseBasicParsing -TimeoutSec 60).Content | ConvertFrom-Json; if ($l.list.Count) { $l.list | ForEach-Object { Write-Host ('   scanner: ' + $_.name) } } else { Write-Host '   ! no scanner found now - check it is on and on the same Wi-Fi (you can look again in the app)' } } catch { }"
if errorlevel 1 (
  echo.
  echo !! The scanner helper could not be set up - see the message above. / עוזר הסורק לא הותקן - ראה את ההודעה למעלה.
)
if "%ONLY%"=="1" (
  echo.
  echo == All done! The checker shows "scanner connected". / הכול מוכן! בבודק יופיע "סורק מחובר".
  echo.
  pause
  exit /b
)
echo.
echo == The STaM library / ספריית סת"ם (the halachot of every letter, for Qwen's questions)
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$py = $null; foreach ($c in @('py','python')) { $g = Get-Command $c -ErrorAction SilentlyContinue; if ($g -and $g.Source -notlike '*WindowsApps*') { $py = $g.Source; break } };" ^
  "if (-not $py) { Write-Host '   installing Python (needs the internet)...'; $pi = Join-Path $env:TEMP 'python-setup.exe'; Invoke-WebRequest 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe' -OutFile $pi -UseBasicParsing; Start-Process $pi -ArgumentList '/quiet','InstallAllUsers=0','PrependPath=1','Include_launcher=1' -Wait; $py = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe' };" ^
  "if (-not (Test-Path $py)) { throw 'Python was not installed' };" ^
  "$pyw = Join-Path (Split-Path $py) 'pythonw.exe'; if (-not (Test-Path $pyw)) { $pyw = $py };" ^
  "$dir = Join-Path $env:LOCALAPPDATA 'StamLibrary'; New-Item -ItemType Directory -Force -Path $dir | Out-Null;" ^
  "$pkg = Join-Path $env:TEMP 'stam-library.tar.gz'; $local = Join-Path $env:HERE 'stam-library.tar.gz';" ^
  "if (Test-Path $local) { Copy-Item $local $pkg -Force } else { Invoke-WebRequest ($env:SITE + '/install/stam-library.tar.gz') -OutFile $pkg -UseBasicParsing };" ^
  "tar -xzf $pkg -C $dir; if ($LASTEXITCODE) { throw 'The library package could not be opened' };" ^
  "Write-Host '   downloading the books from Sefaria (once, a few minutes)...';" ^
  "& $py -I (Join-Path $dir 'app\sources.py'); if ($LASTEXITCODE) { throw 'The book download failed - run again, it continues where it stopped' };" ^
  "if (-not (Test-Path (Join-Path $dir 'data\index.sqlite'))) { Push-Location $dir; & $py -I -c 'import sys; sys.path.insert(0, ''app''); import library; print(''   index:'', library.rebuild(), ''pieces'')'; Pop-Location };" ^
  "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*StamLibrary*server.py*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'STaM library.vbs'; $q = [char]34;" ^
  "Set-Content -Path $vbs -Encoding ASCII -Value ('CreateObject(' + $q + 'WScript.Shell' + $q + ').Run ' + $q + $q + $q + $pyw + $q + $q + ' -I ' + $q + $q + (Join-Path $dir 'app\server.py') + $q + $q + $q + ', 0, False');" ^
  "Start-Process wscript.exe -ArgumentList ($q + $vbs + $q);" ^
  "$ok=$false; for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-WebRequest 'http://127.0.0.1:8770/api/status' -Headers @{ Origin = $env:ORIGINS } -UseBasicParsing -TimeoutSec 2; if ($r.Headers['Access-Control-Allow-Origin'] -eq $env:ORIGINS) { $ok=$true; break } } catch { Start-Sleep 1 } };" ^
  "if (-not $ok) { throw 'The STaM library did not start' }; Write-Host '   OK: the STaM library runs, starts by itself with the computer, and the checker site can reach it'"
if errorlevel 1 (
  echo.
  echo !! The STaM library could not be set up - see the message above. / ספריית סת"ם לא הותקנה - ראה את ההודעה למעלה.
)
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
  "$vr = 0; try { $vr = [int64](& nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | Sort-Object { [double]$_ } | Select-Object -Last 1) * 1MB } catch { }; if (-not $vr) { try { foreach ($k in Get-ChildItem 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -EA SilentlyContinue) { $q = (Get-ItemProperty $k.PSPath -EA SilentlyContinue).'HardwareInformation.qwMemorySize'; if ($q -and [int64]$q -gt $vr) { $vr = [int64]$q } } } catch { } }; $ram = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory; $vg = [math]::Floor($vr / 1GB); $rg = [math]::Floor($ram / 1GB);" ^
  "$env:MODEL = if ($vg -ge 20) { 'qwen3.5:27b' } elseif ($vg -ge 9 -or ($vg -eq 0 -and $rg -ge 48)) { 'qwen3.5:9b' } elseif ($vg -ge 4 -or $rg -ge 12) { 'qwen3.5:4b' } else { 'qwen3.5:2b' };" ^
  "Write-Host ('== 3/3 Downloading Qwen ' + $env:MODEL + ' (the size that fits this computer - this takes a while)');" ^
  "$o = if (Test-Path $exe) { $exe } else { 'ollama' }; & $o pull $env:MODEL; if ($LASTEXITCODE) { throw 'Qwen download failed' };" ^
  "Write-Host ''; Write-Host '== All done! Go back to the checker: it shows connected.  /  הכול מוכן! חזור לבודק – יופיע מחובר'"
if errorlevel 1 (
  echo.
  echo !! Something went wrong - see the message above. / משהו השתבש - ראה את ההודעה למעלה.
)
echo.
pause
