param([string]$Command = "help")
$ErrorActionPreference = "Stop"

$App = Split-Path -Parent $PSScriptRoot
$Port = if ($env:PORT) { $env:PORT } else { "7777" }
$Data = Join-Path $env:LOCALAPPDATA "Reptar"
$Runner = Join-Path $Data "run.cmd"
$Log = Join-Path $Data "reptar.log"
$Server = Join-Path $App "server\index.ts"
$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$Launch = "conhost.exe --headless cmd.exe /c `"`"$Runner`"`""

function Test-Up {
  try { Invoke-WebRequest "http://127.0.0.1:$Port/api/config" -UseBasicParsing -TimeoutSec 3 | Out-Null; $true } catch { $false }
}
function Wait-Up {
  foreach ($i in 1..40) { if (Test-Up) { return $true }; Start-Sleep -Milliseconds 500 }
  $false
}
function Test-Installed { $null -ne (Get-ItemProperty $RunKey -Name Reptar -ErrorAction SilentlyContinue) }
function Get-Ours([string]$Text) {
  @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($Text) })
}
function Stop-Reptar {
  $found = $false
  foreach ($text in $Runner, $Server) {
    foreach ($p in Get-Ours $text) { $found = $true; Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  }
  $found
}
function Write-Runner {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) { throw "node not found in PATH" }
  New-Item -ItemType Directory -Force $Data | Out-Null
  $esc = { param($s) $s.Replace("%", "%%") }
  $lines = @(
    "@echo off", "chcp 65001 >nul", "set NODE_ENV=production", "cd /d `"$(& $esc $App)`"", ":run",
    "`"$(& $esc $node)`" `"$(& $esc (Join-Path $App 'node_modules\tsx\dist\cli.mjs'))`" `"$(& $esc $Server)`" >> `"$(& $esc $Log)`" 2>&1",
    "ping -n 6 127.0.0.1 >nul", "goto run"
  )
  [IO.File]::WriteAllText($Runner, ($lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding $false))
}
function Start-Reptar {
  Stop-Reptar | Out-Null
  Write-Runner
  Start-Process conhost.exe -ArgumentList "--headless cmd.exe /c `"`"$Runner`"`"" -WindowStyle Hidden
  if (-not (Wait-Up)) { throw "Reptar didn't respond. Check: scripts\reptar.cmd logs" }
}
function Invoke-Npm([string[]]$Arguments) {
  Push-Location $App
  try { & npm.cmd @Arguments; if ($LASTEXITCODE) { throw "npm $Arguments failed" } } finally { Pop-Location }
}
function Assert-Installed { if (-not (Test-Installed)) { throw "Not installed. Run: scripts\reptar.cmd install" } }

try {
  switch ($Command) {
    "install" {
      if (-not (Test-Path (Join-Path $App "node_modules"))) { Invoke-Npm install }
      if (-not (Test-Path (Join-Path $App "dist"))) { Invoke-Npm run, build }
      Start-Reptar
      if (-not (Test-Path $RunKey)) { New-Item $RunKey -Force | Out-Null }
      Set-ItemProperty $RunKey -Name Reptar -Value $Launch
      "Reptar is running at http://localhost:$Port (starts automatically when you sign in)"
    }
    "uninstall" {
      Stop-Reptar | Out-Null
      Remove-ItemProperty $RunKey -Name Reptar -ErrorAction SilentlyContinue
      Remove-Item $Runner -ErrorAction SilentlyContinue
      "Reptar no longer starts by itself (your notes and settings are untouched)."
    }
    "start" { Assert-Installed; Start-Reptar; "Running at http://localhost:$Port" }
    "restart" { Assert-Installed; Start-Reptar; "Restarted at http://localhost:$Port" }
    "stop" { if (Stop-Reptar) { "Stopped (will start again when you next sign in)." } else { "Not running." } }
    "rebuild" { Assert-Installed; Invoke-Npm run, build; Start-Reptar; "Rebuilt and restarted at http://localhost:$Port" }
    "status" {
      $ours = @(Get-Ours $Server)
      if ($ours.Count -and (Test-Up)) { "running (pid $($ours[0].ProcessId)) at http://localhost:$Port" }
      elseif ($ours.Count) { "started but not responding. See: scripts\reptar.cmd logs" }
      elseif (Test-Installed) { "stopped (installed; starts when you sign in)" }
      else { "stopped (not installed)" }
    }
    "logs" { if (Test-Path $Log) { Get-Content $Log -Tail 50 -Wait -Encoding UTF8 } else { "No log yet." } }
    default {
      "Usage: scripts\reptar.cmd <command>"
      "  install     start now and at every sign-in"
      "  uninstall   stop and remove it from sign-in"
      "  start | stop | restart"
      "  rebuild     rebuild the frontend, then restart (after pulling code changes)"
      "  status      show whether it's running"
      "  logs        follow the log ($Log)"
    }
  }
} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
