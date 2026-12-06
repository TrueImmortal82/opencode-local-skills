#!/usr/bin/env node
"use strict";

/**
 * FreeLLMAPI status script — shows server liveness, which install owns :3001,
 * the unified key source, configured providers, and catalog model count.
 *
 * Exit codes:
 *   0 — everything OK (server up, key present and matching the live DB)
 *   1 — server or key problem
 *   2 — unexpected script error
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

const LOCALAPPDATA =
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");

function logErrorAndExit(msg, code = 1) {
  console.error(`ERROR: ${msg}`);
  process.exit(code);
}

function installCandidates() {
  const list = [];
  if (process.env.FREELLMAPI_HOME) {
    list.push({ name: "FREELLMAPI_HOME", home: process.env.FREELLMAPI_HOME });
  }
  list.push({
    name: "AetherAIStudio",
    home: path.join(LOCALAPPDATA, "AetherAIStudio", "freellmapi"),
  });
  list.push({
    name: "legacy clone",
    home: path.join(os.homedir(), ".config", "opencode", "freellmapi"),
  });
  return list;
}

function dbPathFor(home) {
  return process.env.FREEAPI_DB_PATH || path.join(home, "server", "data", "freeapi.db");
}

function loadSqlite(home) {
  const roots = [
    path.join(home, "node_modules", "better-sqlite3"),
    path.join(home, "server", "node_modules", "better-sqlite3"),
  ];
  for (const root of roots) {
    try {
      return require(root);
    } catch {
      /* try next */
    }
  }
  return null;
}

function readUnifiedKey(install) {
  const Sqlite = loadSqlite(install.home);
  if (!Sqlite) return null;
  const db = new Sqlite(dbPathFor(install.home), { readonly: true, fileMustExist: true });
  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE key='unified_api_key'")
      .get();
    return row ? row.value : null;
  } finally {
    db.close();
  }
}

async function main() {
  const baseUrl = process.env.FREELLMAPI_URL || "http://127.0.0.1:3001";

  // 0. which install is behind the port?
  let install = null;
  for (const candidate of installCandidates()) {
    try {
      if (!fs.existsSync(dbPathFor(candidate.home))) continue;
      const key = readUnifiedKey(candidate);
      if (key) {
        install = { ...candidate, dbKey: key };
        break;
      }
    } catch {
      /* unreadable DB — try next */
    }
  }

  // 1. server liveness
  let live;
  try {
    const resp = await fetch(`${baseUrl}/livez`, { signal: AbortSignal.timeout(3000) });
    if (!resp.ok) throw new Error(`status ${resp.status}`);
    live = await resp.json();
  } catch (e) {
    logErrorAndExit(`server down at ${baseUrl} (${e.message})`);
  }
  console.log(`server: UP ${live.version} uptime=${live.uptime_s}s`);

  if (!install) {
    logErrorAndExit("no install with a unified key found (AetherAIStudio or legacy clone)");
  }
  console.log(`install: ${install.name} (${install.home})`);

  // 2. unified key — the DB of the owning install is the source of truth
  const envKey = process.env.FREELLMAPI_API_KEY;
  let key = install.dbKey;
  let keyState = "env matches live DB";

  if (!envKey) {
    keyState = "FREELLMAPI_API_KEY unset — setx it from the live DB";
  } else if (envKey !== install.dbKey) {
    keyState = "FREELLMAPI_API_KEY is STALE (other install's key) — re-setx from live DB";
  }
  console.log(`key: ${key.slice(0, 12)}… (${keyState})`);

  // 3. providers
  const authHeader = { Authorization: `Bearer ${key}` };
  let providers;
  try {
    const resp = await fetch(`${baseUrl}/v1/providers`, { headers: authHeader });
    if (!resp.ok) throw new Error(`status ${resp.status}`);
    providers = await resp.json();
  } catch (e) {
    logErrorAndExit(`failed to fetch providers — ${e.message} (check the unified key)`);
  }
  console.log("providers:");
  if (providers.providers.length === 0) {
    console.log("  (none configured — import keys or seed keyless platforms)");
  } else {
    for (const p of providers.providers) {
      console.log(`  ${p.platform}\t${p.status}\tkeys=${p.keys}`);
    }
  }

  // 4. catalog model count
  let catalog;
  try {
    const resp = await fetch(`${baseUrl}/v1/models`, { headers: authHeader });
    if (!resp.ok) throw new Error(`status ${resp.status}`);
    catalog = await resp.json();
  } catch (e) {
    logErrorAndExit(`failed to fetch catalog — ${e.message}`);
  }
  console.log(`models in catalog: ${catalog.data.length}`);

  if (envKey !== install.dbKey) {
    console.log("WARN: export the key above into FREELLMAPI_API_KEY and restart opencode");
    process.exit(1);
  }
  console.log("OK: server up, key matches live DB");
}

main().catch((e) => {
  console.error(`UNEXPECTED: ${e.message}`);
  process.exit(2);
});
