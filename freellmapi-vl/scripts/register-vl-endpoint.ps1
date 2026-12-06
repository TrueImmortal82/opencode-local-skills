param(
  [Parameter(Mandatory = $true)][string[]]$Model,
  [string]$BaseUrl = 'http://127.0.0.1:11434/v1',
  [string]$Label = 'ollama-vl',
  [string]$GatewayUrl = 'http://127.0.0.1:3001',
  [string]$ConfigPath = (Join-Path $env:USERPROFILE '.config\opencode\freellmapi-integration\config.json'),
  [string]$CredsPath = $(if (Test-Path (Join-Path $env:USERPROFILE '.config\opencode\freellmapi-integration\aether-dashboard-creds.json')) { Join-Path $env:USERPROFILE '.config\opencode\freellmapi-integration\aether-dashboard-creds.json' } else { Join-Path $env:USERPROFILE '.config\opencode\freellmapi-integration\dashboard-creds.json' })
)
$ErrorActionPreference = 'Stop'

function Save-BomlessJson([object]$Object) {
  $json = $Object | ConvertTo-Json -Depth 12
  [System.IO.File]::WriteAllText($ConfigPath, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-DashboardToken {
  $creds = Get-Content -LiteralPath $CredsPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $payload = @{ email = $creds.email; password = $creds.password } | ConvertTo-Json -Compress
  try {
    $login = Invoke-RestMethod -Uri "$GatewayUrl/api/auth/login" -Method Post -ContentType 'application/json' -Body $payload
    return $login.token
  } catch {
    $setup = Invoke-RestMethod -Uri "$GatewayUrl/api/auth/setup" -Method Post -ContentType 'application/json' -Body $payload
    return $setup.token
  }
}

# 1. Merge into the legacy declarative config. The live Aether instance ignores
# this file; step 2 (the dashboard API) is what registers the endpoint there.
if (Test-Path -LiteralPath $ConfigPath) {
  $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
} else {
  $cfg = [pscustomobject]@{ keys = @() }
}
if (-not $cfg.PSObject.Properties['customProviders']) {
  $cfg | Add-Member -NotePropertyName customProviders -NotePropertyValue @()
}
$models = @($Model | ForEach-Object {
  [pscustomobject]@{ model = $_; displayName = $_; supportsVision = $true; supportsTools = $false }
})
$entry = [pscustomobject]@{ baseUrl = $BaseUrl; label = $Label; models = $models }
$kept = @($cfg.customProviders | Where-Object { $_.baseUrl -ne $BaseUrl })
$cfg.customProviders = @($kept + $entry)
Save-BomlessJson $cfg
Write-Output "Declarative config updated: $ConfigPath"

# 2. Register immediately through the dashboard API (config edit is boot-only).
$token = Get-DashboardToken
$headers = @{ Authorization = "Bearer $token" }
$body = @{
  baseUrl = $BaseUrl
  label = $Label
  supportsVision = $true
  supportsTools = $false
  models = @($Model | ForEach-Object {
    @{ model = $_; displayName = $_; supportsVision = $true; supportsTools = $false }
  })
}
$result = Invoke-RestMethod -Uri "$GatewayUrl/api/keys/custom" -Method Post -Headers $headers -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 10)
$registered = @($result.models | ForEach-Object { $_.model })
Write-Output "Registered at FreeLLMAPI: $($registered -join ', ')"

$apiKey = [Environment]::GetEnvironmentVariable('FREELLMAPI_API_KEY', 'User')
Write-Output "Gateway: $GatewayUrl/v1"
if ($apiKey) { Write-Output 'Key env: FREELLMAPI_API_KEY set' } else { Write-Output 'Key env: MISSING - run bootstrap.ps1' }
Write-Output "Wire ids: $($Model -join ', ')"
Write-Output 'Add provider "freellmapi-vl" from config/opencode-vl-provider.jsonc, then restart opencode.'
