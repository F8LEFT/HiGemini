# Optional convenience launcher: start Antigravity with CDP debugging enabled on port 19222 (Mode A).
param(
  [int]$Port = 19222
)

$candidates = @(
  "$env:LOCALAPPDATA\Programs\Antigravity\Antigravity.exe",
  "$env:ProgramFiles\Antigravity\Antigravity.exe"
)

$exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) {
  Write-Error "Antigravity.exe not found. Please launch Antigravity with --remote-debugging-port=$Port manually."
  exit 1
}

Start-Process -FilePath $exe -ArgumentList "--remote-debugging-port=$Port", "--remote-debugging-address=127.0.0.1"
Write-Host "Launched Antigravity with --remote-debugging-port=$Port (Mode A)."
