# Mezuzah Checker - scanner helper (Windows).
# A web page cannot talk to a scanner, so this small program does it for the app, the same way the app talks to
# Ollama: it runs on this computer only (127.0.0.1:17345), and only the checker site may use it.
# It uses Windows' own scanner system (WIA), which knows Wi-Fi scanners (like HP) and USB scanners.
#   GET  /status            -> {"ok": true, "sane": true, ...}   ("sane": scanning is available)
#   GET  /scanners[?fresh=1] -> {"ok": true, "list": [{"id", "name"}]}
#   POST /scan {"device", "dpi"} -> the page as a PNG picture (grey)
# Started with the computer by the installer (a hidden window from the Startup folder). Nothing goes to the internet.
$ErrorActionPreference = 'Stop'
$Version = '1.2-win'
$Port = 17345
$Allowed = @('https://moamar2458.github.io')
$LocalRe = '^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$'
$Dpis = @(150, 200, 300, 400, 600, 1200)
$script:cache = @{ at = [datetime]::MinValue; list = @() }

function Get-Scanners([bool]$fresh) {
  if (-not $fresh -and $script:cache.list.Count -and ((Get-Date) - $script:cache.at).TotalSeconds -lt 60) { return ,$script:cache.list }
  $list = @()
  try {
    $dm = New-Object -ComObject WIA.DeviceManager
    foreach ($di in $dm.DeviceInfos) {
      if ($di.Type -ne 1) { continue } # 1 = scanner
      $name = $di.DeviceID
      try { $name = $di.Properties.Item('Name').Value } catch { }
      $list += [pscustomobject]@{ id = [string]$di.DeviceID; name = [string]$name }
    }
  } catch { }
  $script:cache = @{ at = Get-Date; list = $list }
  return ,$list
}

# how strong this computer is (for choosing the Qwen size)
function Get-Hardware {
  $ram = 0; try { $ram = [int64](Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory } catch { }
  $gpus = @()
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if ($smi) {
    try { foreach ($l in (& nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits)) { $p = $l -split ','; $gpus += @{ name = $p[0].Trim(); vram = [int64]([double]$p[1].Trim()) * 1MB } } } catch { }
  }
  if (-not $gpus.Count) {
    # the real size of the graphics memory (Win32_VideoController stops at 4 GB)
    try {
      foreach ($k in Get-ChildItem 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue) {
        $v = (Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue).'HardwareInformation.qwMemorySize'
        if ($v -and [int64]$v -gt 512MB) { $gpus += @{ name = [string](Get-ItemProperty $k.PSPath).DriverDesc; vram = [int64]$v } }
      }
    } catch { }
  }
  return @{ ok = $true; ram = $ram; cpus = [Environment]::ProcessorCount; gpus = @($gpus) }
}

function Set-WiaProp($item, [int]$id, $value) {
  foreach ($p in $item.Properties) { if ($p.PropertyID -eq $id) { try { $p.Value = $value } catch { } ; return } }
}

function Invoke-Scan([string]$device, [int]$dpi) {
  $dm = New-Object -ComObject WIA.DeviceManager
  $info = $null
  foreach ($di in $dm.DeviceInfos) { if ($di.Type -eq 1 -and (-not $device -or $di.DeviceID -eq $device)) { $info = $di; break } }
  if (-not $info) { throw 'No scanner was found' }
  $dev = $info.Connect()
  $item = $dev.Items.Item(1)
  Set-WiaProp $item 6146 2      # grey
  Set-WiaProp $item 6147 $dpi   # horizontal dpi
  Set-WiaProp $item 6148 $dpi   # vertical dpi
  $png = '{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}'
  $img = $item.Transfer($png)
  if ($img.FormatID -ne $png) {
    $ip = New-Object -ComObject WIA.ImageProcess
    $ip.Filters.Add($ip.FilterInfos.Item('Convert').FilterID)
    $ip.Filters.Item(1).Properties.Item('FormatID').Value = $png
    $img = $ip.Apply($img)
  }
  return [byte[]]$img.FileData.BinaryData
}

# ---------- a very small web server (TCP, so it needs no administrator rights) ----------
function Send-Response($stream, [int]$code, [string]$ctype, [byte[]]$body, [string]$origin) {
  $reason = @{ 200 = 'OK'; 204 = 'No Content'; 400 = 'Bad Request'; 403 = 'Forbidden'; 404 = 'Not Found'; 409 = 'Conflict'; 500 = 'Internal Server Error' }[$code]
  $h = "HTTP/1.1 $code $reason`r`nContent-Type: $ctype`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n"
  if ($origin -and (($Allowed -contains $origin) -or ($origin -match $LocalRe))) {
    $h += "Access-Control-Allow-Origin: $origin`r`nVary: Origin`r`nAccess-Control-Allow-Methods: GET, POST, OPTIONS`r`nAccess-Control-Allow-Headers: Content-Type`r`nAccess-Control-Allow-Private-Network: true`r`n"
  }
  $hb = [Text.Encoding]::ASCII.GetBytes($h + "`r`n")
  $stream.Write($hb, 0, $hb.Length)
  if ($body.Length) { $stream.Write($body, 0, $body.Length) }
  $stream.Flush()
}
function Send-Json($stream, [int]$code, $obj, [string]$origin) {
  Send-Response $stream $code 'application/json' ([Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress -Depth 4))) $origin
}

function Handle-Client($client) {
  $client.ReceiveTimeout = 15000
  $stream = $client.GetStream()
  $buf = New-Object byte[] 65536; $got = 0; $headEnd = -1
  while ($headEnd -lt 0 -and $got -lt $buf.Length) {
    $n = $stream.Read($buf, $got, $buf.Length - $got); if ($n -le 0) { return }
    $got += $n
    $headEnd = ([Text.Encoding]::ASCII.GetString($buf, 0, $got)).IndexOf("`r`n`r`n")
  }
  if ($headEnd -lt 0) { return }
  $lines = ([Text.Encoding]::ASCII.GetString($buf, 0, $headEnd)) -split "`r`n"
  $first = $lines[0] -split ' '
  $method = $first[0]; $target = $first[1]
  $hd = @{}
  foreach ($l in $lines[1..($lines.Length - 1)]) { $i = $l.IndexOf(':'); if ($i -gt 0) { $hd[$l.Substring(0, $i).Trim().ToLower()] = $l.Substring($i + 1).Trim() } }
  $origin = $hd['origin']
  if ($origin -and -not (($Allowed -contains $origin) -or ($origin -match $LocalRe))) { Send-Json $stream 403 @{ ok = $false; error = 'not allowed' } $origin; return }
  $len = 0; if ($hd['content-length']) { $len = [Math]::Min([int]$hd['content-length'], 10000) }
  $bodyStart = $headEnd + 4
  while ($got - $bodyStart -lt $len) { $n = $stream.Read($buf, $got, $buf.Length - $got); if ($n -le 0) { break }; $got += $n }
  $body = if ($len) { [Text.Encoding]::UTF8.GetString($buf, $bodyStart, [Math]::Min($len, $got - $bodyStart)) } else { '' }
  $path = ($target -split '\?')[0]; $query = if ($target.Contains('?')) { ($target -split '\?', 2)[1] } else { '' }

  if ($method -eq 'OPTIONS') { Send-Response $stream 204 'text/plain' ([byte[]]@()) $origin; return }
  if ($method -eq 'GET' -and $path -eq '/status') {
    Send-Json $stream 200 @{ ok = $true; app = 'mezuzah-scan-helper'; version = $Version; sane = $true; busy = $false; voice = $false } $origin; return
  }
  if ($method -eq 'GET' -and $path -eq '/hw') { Send-Json $stream 200 (Get-Hardware) $origin; return }
  if ($method -eq 'GET' -and $path -eq '/scanners') {
    $list = Get-Scanners ($query -match 'fresh')
    Send-Json $stream 200 @{ ok = $true; sane = $true; list = @($list) } $origin; return
  }
  if ($method -eq 'POST' -and $path -eq '/scan') {
    try { $b = $body | ConvertFrom-Json } catch { Send-Json $stream 400 @{ ok = $false; error = 'bad request' } $origin; return }
    $dpi = 600; if ($b.dpi -and ($Dpis -contains [int]$b.dpi)) { $dpi = [int]$b.dpi }
    $device = [string]$b.device
    if ($device) {
      $known = Get-Scanners $false
      if (-not ($known | Where-Object { $_.id -eq $device })) { $known = Get-Scanners $true }
      if (-not ($known | Where-Object { $_.id -eq $device })) { Send-Json $stream 400 @{ ok = $false; error = 'Unknown scanner - look for scanners again' } $origin; return }
    }
    try { $png = Invoke-Scan $device $dpi; Send-Response $stream 200 'image/png' $png $origin }
    catch { Send-Json $stream 500 @{ ok = $false; error = $_.Exception.Message } $origin }
    return
  }
  Send-Json $stream 404 @{ ok = $false; error = 'not found' } $origin
}

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
try { $listener.Start() } catch { Write-Host "Port $Port is in use - the helper is probably already running."; exit 0 }
Write-Host "Mezuzah scanner helper on http://127.0.0.1:$Port"
while ($true) {
  $client = $null
  try { $client = $listener.AcceptTcpClient(); Handle-Client $client }
  catch { Start-Sleep -Milliseconds 200 }
  finally { if ($client) { $client.Close() } }
}
