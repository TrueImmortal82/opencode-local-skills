param(
  [Parameter(Mandatory = $true)][string]$Model,
  [string]$OllamaExe = (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'),
  [string]$HostUrl = 'http://127.0.0.1:11434'
)
$ErrorActionPreference = 'Stop'

function Test-Ollama {
  try {
    $null = Invoke-RestMethod -Uri "$HostUrl/api/tags" -TimeoutSec 2
    return $true
  } catch {
    return $false
  }
}

if (-not (Test-Path -LiteralPath $OllamaExe)) {
  throw "Ollama not found at $OllamaExe; pass -OllamaExe explicitly."
}

if (-not (Test-Ollama)) {
  Write-Output 'Ollama is down; starting ollama serve...'
  Start-Process -FilePath $OllamaExe -ArgumentList 'serve' -WindowStyle Hidden | Out-Null
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Ollama) { $ready = $true; break }
  }
  if (-not $ready) { throw "Ollama did not become ready on $HostUrl within 15s." }
}

& $OllamaExe pull $Model
if ($LASTEXITCODE -ne 0) { throw "ollama pull $Model failed with exit code $LASTEXITCODE" }

$tags = Invoke-RestMethod -Uri "$HostUrl/api/tags" -TimeoutSec 5
$names = @($tags.models | ForEach-Object { $_.name })
$withLatest = $Model + ':latest'
if ($names -notcontains $Model -and $names -notcontains $withLatest) {
  throw "Pull finished but '$Model' is not in /api/tags. Present: $($names -join ', ')"
}
Write-Output "OK: $Model is available in Ollama at $HostUrl"
