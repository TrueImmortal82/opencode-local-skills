#!/usr/bin/env node
"use strict";

/**
 * Prune dead models from the FreeLLMAPI catalog.
 *
 * A model is dead when:
 *   - its platform has no enabled api_keys row (the router can never route it:
 *     "No provider key is set up for any provider that has this model"), or
 *   - it lives on AI Horde and the horde status API reports zero workers.
 *
 * The disable is durable: catalog-sync applies enabled = catalog-enabled AND
 * row-enabled ("local disable wins"), so a later catalog refresh does not
 * re-enable it. Every run writes a JSON backup before touching the DB.
 *
 * Usage:
 *   node prune-dead-models.js [--dry-run] [--no-horde]
 *
 * Exit codes: 0 ok / 1 setup problem / 2 unexpected error.
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

const LOCALAPPDATA =
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const BACKUP_DIR = path.join(
  os.homedir(),
  ".config",
  "opencode",
  "freellmapi-integration",
);

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const SKIP_HORDE = args.has("--no-horde");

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
  for (const root of [
    path.join(home, "node_modules", "better-sqlite3"),
    path.join(home, "server", "node_modules", "better-sqlite3"),
  ]) {
    try {
      return require(root);
    } catch {
      /* try next */
    }
  }
  return null;
}

async function hordeLiveNames() {
  try {
    const resp = await fetch("https://aihorde.net/api/v2/status/models?type=text", {
      signal: AbortSignal.timeout(25000),
    });
    if (!resp.ok) throw new Error("status " + resp.status);
    const body = await resp.json();
    const list = Array.isArray(body) ? body : body.models || [];
    const live = new Map();
    for (const m of list) if (m && m.name && (m.count || 0) > 0) live.set(m.name, m.count);
    return live;
  } catch (e) {
    console.log("WARN: horde status unavailable (" + e.message + ") — skipping horde prune");
    return null;
  }
}

function hordeShortId(modelId) {
  // catalog ids carry the provider prefix the horde API does not use
  return modelId.replace(/^[a-z0-9-]+\//i, "");
}

async function main() {
  const baseUrl = process.env.FREELLMAPI_URL || "http://127.0.0.1:3001";

  let install = null;
  let Sqlite = null;
  for (const candidate of installCandidates()) {
    if (!fs.existsSync(dbPathFor(candidate.home))) continue;
    const mod = loadSqlite(candidate.home);
    if (!mod) continue;
    install = candidate;
    Sqlite = mod;
    break;
  }
  if (!install) {
    console.error("ERROR: no FreeLLMAPI install with better-sqlite3 found");
    process.exit(1);
  }
  console.log("install: " + install.name + " (" + install.home + ")");

  try {
    const resp = await fetch(baseUrl + "/livez", { signal: AbortSignal.timeout(3000) });
    if (!resp.ok) throw new Error("status " + resp.status);
  } catch (e) {
    console.error("ERROR: server down at " + baseUrl + " (" + e.message + ")");
    process.exit(1);
  }

  const db = new Sqlite(dbPathFor(install.home));
  db.pragma("busy_timeout = 5000");
  const keyed = new Set(
    db.prepare("SELECT DISTINCT platform FROM api_keys WHERE enabled = 1").all()
      .map((r) => r.platform),
  );
  const enabled = db.prepare("SELECT id, platform, model_id FROM models WHERE enabled = 1").all();
  const dead = enabled.filter((r) => !keyed.has(r.platform));
  const byPlatform = {};
  for (const r of dead) byPlatform[r.platform] = (byPlatform[r.platform] || 0) + 1;

  console.log("keyed platforms: " + [...keyed].sort().join(", "));
  console.log("unkeyed models: " + dead.length +
    (dead.length ? " " + JSON.stringify(byPlatform) : ""));

  const horde = SKIP_HORDE ? null : await hordeLiveNames();
  const hordeDead = [];
  if (horde) {
    for (const r of enabled) {
      if (r.platform !== "aihorde") continue;
      const short = hordeShortId(r.model_id);
      const n = horde.has(r.model_id) ? r.model_id : horde.has(short) ? short : null;
      if (!n) hordeDead.push(r);
    }
    console.log("horde models with 0 workers: " + hordeDead.length +
      (hordeDead.length ? " " + JSON.stringify(hordeDead.map((r) => r.model_id)) : ""));
  }

  const victims = [...dead, ...hordeDead];
  if (victims.length === 0) {
    console.log("OK: nothing to prune");
    db.close();
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(BACKUP_DIR, "pruned-models-" + stamp + ".json");
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.writeFileSync(
    backup,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        reason: "platform has no enabled key / aihorde reports no workers",
        keyedPlatforms: [...keyed].sort(),
        liveHordeModels: horde ? [...horde.keys()] : null,
        rows: victims.map((r) => ({ id: r.id, platform: r.platform, model_id: r.model_id })),
      },
      null,
      1,
    ),
  );
  console.log("backup: " + backup);

  if (DRY_RUN) {
    console.log("dry run — " + victims.length + " row(s) would be disabled");
    db.close();
    return;
  }

  const upd = db.prepare("UPDATE models SET enabled = 0 WHERE id = ?");
  db.transaction(() => {
    for (const r of victims) upd.run(r.id);
  })();
  db.close();
  console.log("disabled: " + victims.length);

  const db2 = new Sqlite(dbPathFor(install.home), { readonly: true, fileMustExist: true });
  const left = db2.prepare("SELECT platform, COUNT(*) n FROM models WHERE enabled = 1 GROUP BY platform ORDER BY platform").all();
  db2.close();
  console.log("enabled now: " + JSON.stringify(left));
}

main().catch((e) => {
  console.error("UNEXPECTED: " + (e && e.stack ? e.stack : e));
  process.exit(2);
});
