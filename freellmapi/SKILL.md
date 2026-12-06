---
name: freellmapi
description: operational runbook for the local FreeLLMAPI LLM router — the server on 127.0.0.1:3001, running from the AetherAIStudio install at %LOCALAPPDATA%\\AetherAIStudio\\freellmapi (legacy clone at ~/.config/opencode/freellmapi), that serves keyless providers (aihorde/kilo/ovh and others), supplies a unified API key (FREELLMAPI_API_KEY, freellmapi- prefix), exposes dashboard APIs for auth and key import, and provides the freellmapi/auto model to opencode. Use when starting, debugging, or extending FreeLLMAPI; when freellmapi/auto fails (401/404/429); when adding provider keys (Groq, Cerebras, Google); or when the unified key or FREEAPI_CONFIG_PATH is lost. Not for the open-code-skills repo, or generic OpenAI client config.
license: MIT
---

# freellmapi

Runbook for the local FreeLLMAPI router on this machine: how it is wired into
opencode, what runs where, the dashboard API, and the traps that cost time.
Live state verified on 2026-12-06: the process on `:3001` is the AetherAIStudio
install, not the legacy clone. If an endpoint disagrees, the source under
`%LOCALAPPDATA%\AetherAIStudio\freellmapi\server\src\` is truth.

## Layout (what lives where)

| Path | What |
| --- | --- |
| `%LOCALAPPDATA%\AetherAIStudio\freellmapi\` | **active** checkout, started by AetherAIStudio (`launcher.js` → `ensureLocalFreeLlm`) |
| `%LOCALAPPDATA%\AetherAIStudio\freellmapi\server\data\freeapi.db` | **active** SQLite state: keys, models, settings, sessions |
| `%LOCALAPPDATA%\AetherAIStudio\freellmapi\.env` | boot env: `ENCRYPTION_KEY`, `PORT=3001`, `HOST=127.0.0.1` |
| `%LOCALAPPDATA%\AetherAIStudio\freellmapi.log` | stdout/stderr of the active server |
| `%LOCALAPPDATA%\AetherAIStudio\launcher.js` | starts the active server when port 3001 is closed |
| `~/.config/opencode/freellmapi/` | legacy clone (source reference, **not** the live DB) |
| `~/.config/opencode/freellmapi/server/data/freeapi.db` | legacy DB with a different unified key — do not sync from it |
| `~/.config/opencode/freellmapi-integration/start-server.ps1` | legacy launcher; scheduled task `freellmapi-server` still points here |
| `~/.config/opencode/freellmapi-integration/bootstrap.ps1` | legacy dashboard bootstrap (setup/login, key import) |
| `~/.config/opencode/freellmapi-integration/config.json` | declarative boot config for the legacy clone only |
| `~/.config/opencode/freellmapi-integration/dashboard-creds.json` | dashboard account for the legacy instance |
| `~/.config/opencode/freellmapi-integration/aether-dashboard-creds.json` | dashboard account + session for the live Aether instance (created 2026-12-06) |
| `~/.config/opencode/opencode.jsonc` | provider entry `freellmapi` with model `auto` |
| `scripts/status.js` (this skill) | health check: liveness, key source, providers, catalog count |

The live server on `:3001` runs from the AetherAIStudio tree and reads that DB.
The legacy `freellmapi-server` task is still registered, but `start-server.ps1`
probes `/livez` first and exits when Aether already holds the port; if Aether is
down it would start the legacy clone with a different key.

Run `node "~/.config/opencode/skills/freellmapi/scripts/status.js"` to get the
whole state in a handful of lines. The script auto-detects the active Aether install and
falls back to the legacy clone. Exit 0 = healthy, 1 = server or key problem.

## How it is wired into opencode

- `opencode.jsonc` declares provider `freellmapi`:
  `npm: @ai-sdk/openai-compatible`, `baseURL: http://127.0.0.1:3001/v1`,
  `apiKey: {env:FREELLMAPI_API_KEY}`, model `auto`.
- To use it, the user selects model `freellmapi/auto` in opencode. The top-level
  `model` is intentionally NOT forced to freellmapi (user keeps their other
  providers as default).
- `FREELLMAPI_API_KEY` is a **user-level env var** (set via `setx`), and so is
  `FREEAPI_CONFIG_PATH` — but the latter only feeds the legacy clone. setx
  reaches only NEW processes; an already-running opencode keeps the old key.
  Restart opencode after changing the key.

## Keyless auto-seed (the "it pulls itself" part)

Two different seeding paths, one per install:

- **Active AetherAIStudio install** — the provider rows already live in its DB
  (7 seeded providers plus the custom VL endpoint as of 2026-12-06: aihorde,
  kilo, ovh and others). It is started
  by the Aether launcher, which does not export `FREEAPI_CONFIG_PATH`; do not
  expect that env var to describe the live instance.
- **Legacy clone** — `config.json` is applied on **every boot** via
  `FREEAPI_CONFIG_PATH` (`applyDeclarativeConfigFromEnv` in server `main()`):

```json
{ "keys": [ { "platform": "aihorde" }, { "platform": "kilo" }, { "platform": "ovh" } ] }
```

These platforms are `keyless: true` in the provider registry, so an entry with
no `key` stores the `no-key` sentinel and the router calls them anonymously.
Verified working: `kilo-auto`, `gpt-oss-20b`, `llama-3.3-70b` all returned
200; `auto` routed to `Qwen3.5-397B-A17B` (ovh).

- `aihorde` — 32 models, crowd-sourced, **slow** (tens of seconds)
- `kilo` — 13 `:free` models, 200 req/hr per IP
- `ovh` — 13 models, anonymous mode ~2 req/min per model (expect 429s)
- `parallel` is also keyless but search-only, not a chat lane

If a keyless platform later stops working, check `status.js` provider status;
rate_limited is normal for kilo/ovh and the router falls over to the next.

## Unified key

- Format `freellmapi-<48 hex>`. Stored in the `settings` table of freeapi.db
  (`key = 'unified_api_key'`) — readable without the dashboard:
  `SELECT value FROM settings WHERE key='unified_api_key'`.
- **Each install has its own key.** The AetherAIStudio DB and the legacy clone
  DB disagree; a key copied from the wrong DB gives
  `401 {"message":"Invalid API key"}` while `/livez` still answers 200.
  Always read the key from the DB of the process that owns port 3001.
- Read over HTTP: `GET /api/settings/api-key` with a dashboard Bearer token.
- Regenerate: `POST /api/settings/api-key/regenerate` (invalidates old key and
  the env var — re-setx).
- Bootstrap writes it to user env `FREELLMAPI_API_KEY`; that is what
  opencode's `{env:FREELLMAPI_API_KEY}` resolves to. After re-setx, a running
  opencode keeps the old value — restart it.

## Dashboard auth (for script access)

The dashboard is a separate auth surface from the `/v1` unified key.

- `GET /api/auth/status` — unauth; `needsSetup`, `authenticated`, `desktop`.
- `POST /api/auth/setup` — first-run only (userCount=0), loopback exempt from
  the setup code; body `{email, password(min 8)}`; returns `{token, email}`.
- `POST /api/auth/login` — body `{email, password}`; returns `{token}`.
- `POST /api/auth/desktop-session` — **only works when the server runs with
  `FREEAPI_DESKTOP=1`** (the desktop app sets it; a plain server returns
  403). Do not rely on it here — bootstrap uses setup/login with
  `dashboard-creds.json` instead.

Admin API auth = `Authorization: Bearer <dashboard token>` (30-day sessions).

## Adding real provider keys

1. Put lines in `freellmapi-integration/provider-keys.env`
   (`GROQ_API_KEY=gsk_...`, `CEREBRAS_API_KEY=csk-...`, `GOOGLE_API_KEY=AIza...` —
   prefix detects the platform, parsed by the server's own key-parser).
2. Run `bootstrap.ps1` — it starts the server if needed, auths, and does
   `POST /api/keys/import` (multipart field `file`, so use `curl.exe -F
   "file=@..."` from PowerShell; Invoke-WebRequest has no `-Form` in 5.1).
3. Re-run is idempotent: existing (platform,label) rows are updated in place.

`bootstrap.ps1` belongs to the **legacy** clone. To add keys to the active
AetherAIStudio instance, call the same `POST /api/keys/import` (or
`POST /api/keys`) against `http://127.0.0.1:3001` with a dashboard Bearer
token from **that** instance; its dashboard credentials are separate and not
in `dashboard-creds.json`.

Free key sources: Groq console.groq.com/keys, Cerebras cloud.cerebras.ai,
Google AI Studio, Mistral console, Cohere dashboard, NVIDIA build.nvidia.com.

## Auto-start

The live server is started by AetherAIStudio: `launcher.js` calls
`ensureLocalFreeLlm` and spawns
`runtime\\node\\node.exe freellmapi\\server\\dist\\index.js` when port 3001
is closed. Its stdout goes to `freellmapi.log` in the Aether root.

The scheduled task `freellmapi-server` (registered 2026-10-17, RunLevel
limited) still runs the legacy `start-server.ps1` at logon. That script is
idempotent: if `/livez` answers it exits 0 immediately, so it normally yields
to Aether. If Aether is not running, the task starts the **legacy** clone with
a different DB and key — check the process path before trusting a 401.

Identify the live process:

```powershell
(Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess |
  ForEach-Object { (Get-CimInstance Win32_Process -Filter "ProcessId=$_").CommandLine }
```

## Wire model IDs vs opencode refs

Two different naming systems — mixing them gives 404 "not in the catalog":

- **opencode** refs use `provider/model`: `freellmapi/auto`.
- **the /v1 API** uses bare catalog ids, NO platform prefix: `auto`,
  `kilo-auto`, `gpt-oss-20b`, `llama-3.3-70b`, `Qwen3.5-397B-A17B`.
- The DB `models` table stores `(platform, model_id)` separately — that split
  is internal, never wire-facing.

## Catalog hygiene (dead models / dead providers)

The catalog ships ~330 entries for ~46 platforms; only the platforms with an
enabled `api_keys` row can actually route. Everything else answers
`503 no_providers_configured` and only clutters `/v1/models` and the picker.

```powershell
# audit + disable: unkeyed platforms and AI Horde models with 0 workers
node "$env:USERPROFILE\.config\opencode\skills\freellmapi\scripts\prune-dead-models.js" --dry-run
node "$env:USERPROFILE\.config\opencode\skills\freellmapi\scripts\prune-dead-models.js"
```

- A disable is **durable**: catalog sync computes `enabled = catalog-enabled
  AND row-enabled`, so a 12-hourly catalog refresh does not resurrect the row.
- The routing chain (`fallback_config`) keeps its own switch, but both chain
  queries filter `models.enabled = 1`, so the row switch is enough.
- Every run writes `~/.config/opencode/freellmapi-integration/pruned-models-*.json`
  first; re-enable rows with `UPDATE models SET enabled = 1 WHERE id IN (...)`.
- Verify the effective list with `GET /v1/models?available=1` (slug ids) —
  bare `GET /v1/models` returns the full catalog, disabled rows included.
- AI Horde is keyless and its models come and go with volunteer workers; prune
  with `--no-horde` if you want to keep them all.
- A model missing from the catalog always answers `404 "not in the catalog"`.
  Check every static id in `opencode.jsonc` against the DB before shipping it.

## Traps (paid for in the 2026-10-17 setup session)

| Symptom | Cause | Fix |
| --- | --- | --- |
| `401 {"message":"Invalid API key"}` on `/v1/models` while `/livez` is 200 | `FREELLMAPI_API_KEY` holds the key from the other install's DB (legacy clone vs AetherAIStudio) | read `unified_api_key` from the DB of the process owning :3001, re-setx it, restart opencode |
| edits to `config.json` have no effect on the live server | the live server is the Aether install; it never reads `FREEAPI_CONFIG_PATH` | register through the dashboard API on :3001, or edit the Aether DB |
| `desktop_signin_forbidden` 403 on `/api/auth/desktop-session` | server lacks `FREEAPI_DESKTOP=1` env | use setup/login flow; do not start plain server with that flag just to reuse the desktop path |
| model 404 "not in the catalog" with `kilo/kilo-auto` | wire ids have no platform prefix | use `kilo-auto`; list live ids from `GET /v1/models` |
| `$env:FREELLMAPI_API_KEY` empty right after `setx` | setx writes to the registry; current process tree never sees it | restart the consumer (opencode), or set the session var explicitly |
| `status.js` says the env key matches, opencode still answers `401 Invalid API key` | the app inherited the env at launch; a later `setx` does not reach it | fully quit and relaunch the desktop app; confirm with a request from the new process tree |
| harness reports `ChildProcess.kill` when a script Start-Process's the server | the redirected-output handles keep the child tree "alive" from the harness's view; the server itself survives detached | run launcher scripts and tolerate the kill message; verify with `/livez`, not with the exit code |
| `Invalid or unexpected token` on `.mjs` with `require` in it | the skills tree resolves as ESM (nearest package scope); `require` is undefined, TS `as` is a syntax error | status script is `status.js` (CJS); keep skill scripts CJS or add a `package.json` with `"type":"commonjs"` |
| `Out-File -Encoding UTF8` produces a BOM that breaks `node` | PowerShell 5.1 UTF8 always writes BOM | write BOM-less via `[System.IO.File]::WriteAllText($p,$s,(New-Object System.Text.UTF8Encoding($false)))` |
| nested `powershell -File` from the bash tool gets killed | same child-tree issue as above | invoke with the call operator `& script.ps1` from the session shell instead |
| `/v1/providers` empty after a fresh start | no key rows at all — the legacy baseline does NOT seed keyless sentinels | the declarative config is what creates them; check `FREEAPI_CONFIG_PATH` is set for the server process |

## Quick recovery

```powershell
# is anything alive, and does the env key match the live DB?
node "$env:USERPROFILE\.config\opencode\skills\freellmapi\scripts\status.js"

# who owns :3001? (Aether install vs legacy clone)
(Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess |
  ForEach-Object { (Get-CimInstance Win32_Process -Filter "ProcessId=$_").CommandLine }

# start the active server the way the desktop app does
node "$env:LOCALAPPDATA\AetherAIStudio\launcher.js"
```

If the env key and the live DB disagree, re-set it from the active DB and
restart opencode:

```powershell
$db = "$env:LOCALAPPDATA\AetherAIStudio\freellmapi\server\data\freeapi.db"
$key = node -e "const D=require('$env:LOCALAPPDATA/AetherAIStudio/freellmapi/node_modules/better-sqlite3');const d=new D(process.argv[1],{readonly:true});console.log(d.prepare(\"SELECT value FROM settings WHERE key='unified_api_key'\").get().value)" $db
[Environment]::SetEnvironmentVariable('FREELLMAPI_API_KEY', $key, 'User')
```
