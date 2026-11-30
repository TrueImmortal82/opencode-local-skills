---
name: freellmapi-vl
description: Runbook for downloading any vision-language (VL) model with `ollama pull` and exposing it as a dedicated internal vision endpoint through the local FreeLLMAPI router on 127.0.0.1:3001, plus the opencode provider stanza that lets a model receive images. Use when the user asks to "скачать VL-модель", "запустить зрение", add a vision endpoint, register an Ollama vision model in FreeLLMAPI, or debug a VL route (401, 404, no vision support, images not sent). Not for text-only routing — use the `freellmapi` skill for the router itself.
license: MIT
---

# freellmapi-vl

Vision lane on this machine: **Ollama → FreeLLMAPI → opencode**. The user
chose FreeLLMAPI (port 3001) as the single internal endpoint, so the VL models
are registered as a dedicated *custom provider* inside the router instead of a
new listening port. Any model available through `ollama pull` can be used.

Live check on 2026-11-30: FreeLLMAPI `/livez` answered HTTP 200 (v0.4.1);
Ollama is installed at `C:\Users\User\AppData\Local\Programs\Ollama\ollama.exe`
and is **running**; `qwen2.5vl:3b` was pulled and registered in the router
(`supports_vision = 1`) and a chat completion through `:3001` returned 200.
The `freellmapi-vl` provider was added to `~/.config/opencode/opencode.jsonc`;
the config validator reports 0 errors. Restart opencode so it reloads config.
An older `drova-vl` custom endpoint (`http://192.168.0.132:11434/v1`) also
serves the same model id — leave it alone; custom models are scoped per base
URL. Facts about the router below come from the server source in
`~/.config/opencode/freellmapi/server/src/`.

## Layout

| Path | What |
| --- | --- |
| `~/.config/opencode/skills/freellmapi-vl/SKILL.md` | this runbook |
| `scripts/pull-vl-model.ps1` | starts Ollama if needed, `ollama pull <model>`, verifies `/api/tags` |
| `scripts/register-vl-endpoint.ps1` | registers the model in FreeLLMAPI (API now + declarative config on next boot) |
| `scripts/status.js` | checks Ollama, router key, catalog entry, opencode stanza |
| `config/freellmapi-config.example.json` | declarative-config example with a VL custom provider |
| `config/opencode-vl-provider.jsonc` | provider stanza to merge into `opencode.jsonc` |
| `~/.config/opencode/freellmapi-integration/config.json` | live declarative config (other keys are preserved) |
| `~/.config/opencode/freellmapi-integration/dashboard-creds.json` | email/password used by the register script to get a dashboard token |
| `~/.config/opencode/opencode.jsonc` | add the `freellmapi-vl` provider here |

## One-time setup

1. Pull a model (any Ollama vision tag works, e.g. `qwen2.5vl:3b`,
   `qwen3-vl:latest`, `gemma3:4b`):

   ```powershell
   & "$env:USERPROFILE\.config\opencode\skills\freellmapi-vl\scripts\pull-vl-model.ps1" -Model qwen2.5vl:3b
   ```

2. Register it as the dedicated vision provider in FreeLLMAPI:

   ```powershell
   & "$env:USERPROFILE\.config\opencode\skills\freellmapi-vl\scripts\register-vl-endpoint.ps1" -Model qwen2.5vl:3b
   ```

   The script does two things because the router applies `FREEAPI_CONFIG_PATH`
   only at boot: it calls `POST /api/keys/custom` for an immediate effect and
   merges a `customProviders` entry into `config.json` for the next restart.
   Existing `keys` entries (aihorde/kilo/ovh) are left intact.

3. Merge `config/opencode-vl-provider.jsonc` into
   `~/.config/opencode/opencode.jsonc` and restart opencode. Without
   `"attachment": true` the client will not send images at all.

4. Verify:

   ```powershell
   node "$env:USERPROFILE\.config\opencode\skills\freellmapi-vl\scripts\status.js"
   ```

## Naming / wire rules

- Upstream Ollama OpenAI-compatible base URL:
  `http://127.0.0.1:11434/v1` (override with `-BaseUrl`).
- FreeLLMAPI wire id = the **bare Ollama model id**, no platform prefix:
  `qwen2.5vl:3b`. `custom/qwen2.5vl:3b` is wrong and gives 404.
- opencode ref = `freellmapi-vl/<wire id>`, e.g.
  `freellmapi-vl/qwen2.5vl:3b`.
- The unified key is the same as for the text route
  (`{env:FREELLMAPI_API_KEY}`). "Separate" here means a separate provider
  entry and a vision-only model list, not a second key or port.
- `supportsVision: true` must be set at registration. The router drops an
  image-bearing request for a model whose `supports_vision` is 0
  (`router.ts`: `requireVision && !e.supports_vision`). Re-register with the
  script if images are ignored.
- Custom model identity is per endpoint scope (base URL). The same id on a
  different base URL is a different row; do not assume text-model settings
  carry over.
- `GET /v1/models` canonicalizes ids for grouping: `qwen2.5vl:3b` is listed as
  `qwen2.5vl3b`. Both forms work in `/v1/chat/completions`; `status.js`
  compares ids with punctuation stripped, so do not treat the slug as a
  different model.
- `POST /api/keys/custom` answers with a `models` array (not
  `registered.model`); use `models[].model` when reporting what was registered.

## Minimal request through the gateway

```powershell
$key = [Environment]::GetEnvironmentVariable('FREELLMAPI_API_KEY','User')
$img = [Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\path\to\photo.jpg'))
$body = @{ model = 'qwen2.5vl:3b'; messages = @(@{ role='user'; content=@(
  @{ type='text'; text='What is in this image?' },
  @{ type='image_url'; image_url=@{ url="data:image/jpeg;base64,$img" } }
) }) } | ConvertTo-Json -Depth 8
Invoke-RestMethod -Uri 'http://127.0.0.1:3001/v1/chat/completions' -Method Post -Headers @{ Authorization="Bearer $key" } -ContentType 'application/json' -Body $body
```

## Traps already paid for

| Symptom | Cause | Fix |
| --- | --- | --- |
| `ECONNREFUSED` on `11434` | Ollama not running | `pull-vl-model.ps1` starts it; or run `ollama serve` |
| `Invalid API key` on `3001/v1/models` | bearer key missing | use `FREELLMAPI_API_KEY`, not the dashboard token, for `/v1/*` |
| model 404 "not in the catalog" | platform prefix or wrong wire id | use the bare id from `GET /v1/models` |
| catalog check says "not in catalog" but chat works | listing uses canonical slug `qwen2.5vl3b` | compare with punctuation stripped, as `status.js` does |
| register prints an empty model name | response field is `models`, not `registered.model` | read `models[].model` |
| images silently ignored | `supports_vision = 0` or opencode `attachment` false | re-register with `-Model` and set `"attachment": true` |
| config edit has no effect until reboot | declarative config is boot-only | the register script also calls `POST /api/keys/custom`; restart the router for the next boot |
| `setx` key not visible | only new processes see it | restart opencode after first bootstrap |
| node script breaks with `Invalid or unexpected token` | BOM or ESM scope | keep helpers as CJS `.js`; PowerShell writes BOM-less via `[System.IO.File]::WriteAllText` |
| dashboard 401 in register script | no/expired session | script falls back to `POST /api/auth/setup` using `dashboard-creds.json` |

## Quick recovery

```powershell
node "$env:USERPROFILE\.config\opencode\skills\freellmapi\scripts\status.js"
& "$env:USERPROFILE\.config\opencode\freellmapi-integration\start-server.ps1"
& "$env:USERPROFILE\.config\opencode\skills\freellmapi-vl\scripts\pull-vl-model.ps1" -Model qwen2.5vl:3b
& "$env:USERPROFILE\.config\opencode\skills\freellmapi-vl\scripts\register-vl-endpoint.ps1" -Model qwen2.5vl:3b
```
