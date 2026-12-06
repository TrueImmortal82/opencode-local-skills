#!/usr/bin/env node
"use strict";

// Health check for the VL lane: Ollama -> FreeLLMAPI -> opencode.
// Exit 0 = all checked layers OK, 1 = a layer failed, 2 = script error.

const path = require('path');
const fs = require('fs');

const HOME = process.env.HOME || process.env.USERPROFILE || '';
const AETHER = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'AetherAIStudio', 'freellmapi');
const REPO = process.env.FREELLMAPI_HOME || (fs.existsSync(path.join(AETHER, 'server', 'data', 'freeapi.db'))
  ? AETHER
  : path.join(HOME, '.config', 'opencode', 'freellmapi'));
const GW = process.env.FREELLMAPI_URL || 'http://127.0.0.1:3001';
const OLLAMA = process.env.VL_OLLAMA_URL || 'http://127.0.0.1:11434';
const MODELS = (process.env.VL_MODELS || 'qwen2.5vl:3b').split(',').map(s => s.trim()).filter(Boolean);
const OPENCODE_CFG = process.env.OPENCODE_CONFIG || path.join(HOME, '.config', 'opencode', 'opencode.jsonc');

function fail(msg, code = 1) { console.error('ERROR: ' + msg); process.exit(code); }

async function getJson(url, headers) {
  const r = await fetch(url, headers ? { headers } : undefined);
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: r.status, body };
}

function unifiedKey() {
  if (process.env.FREELLMAPI_API_KEY) return { key: process.env.FREELLMAPI_API_KEY, source: 'env' };
  try {
    const Db = require(path.join(REPO, 'node_modules', 'better-sqlite3'));
    const db = new Db(path.join(REPO, 'server', 'data', 'freeapi.db'), { readonly: true });
    const row = db.prepare("SELECT value FROM settings WHERE key='unified_api_key'").get();
    db.close();
    if (row && row.value) return { key: row.value, source: 'DB' };
  } catch (e) { /* reported below */ }
  return { key: null, source: 'none' };
}

async function main() {
  console.log('models expected: ' + MODELS.join(', '));

  let tags;
  try { tags = await getJson(OLLAMA + '/api/tags'); }
  catch (e) { fail('Ollama down at ' + OLLAMA + ' (' + e.message + ')'); }
  const installed = tags.status === 200 ? (tags.body.models || []).map(m => m.name) : [];
  const missingLocal = MODELS.filter(m => !installed.includes(m) && !installed.includes(m + ':latest'));
  if (missingLocal.length) fail('missing in Ollama: ' + missingLocal.join(', '));
  console.log('ollama: UP, models present');

  let live;
  try { live = await getJson(GW + '/livez'); }
  catch (e) { fail('FreeLLMAPI down at ' + GW + ' (' + e.message + ')'); }
  if (live.status !== 200) fail('FreeLLMAPI /livez status ' + live.status);
  console.log('gateway: UP ' + live.body.version);

  const k = unifiedKey();
  if (!k.key) fail('unified key unavailable (env and DB both empty)');
  console.log('key: ' + k.key.slice(0, 12) + '... (source: ' + k.source + ')');
  const cat = await getJson(GW + '/v1/models', { Authorization: 'Bearer ' + k.key });
  if (cat.status !== 200) fail('/v1/models status ' + cat.status + ' (use unified key, not dashboard token)');
  const ids = (cat.body.data || []).map(m => m.id);
  // The catalog canonicalizes ids: qwen2.5vl:3b is listed as qwen2.5-vl-3b
  // (older builds: qwen2.5vl3b). Compare with punctuation stripped.
  const wireKey = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const catalogKeys = new Set(ids.map(wireKey));
  const missingWire = MODELS.filter(m => !catalogKeys.has(wireKey(m)));
  if (missingWire.length) fail('not in gateway catalog: ' + missingWire.join(', ') + ' - run register-vl-endpoint.ps1');
  console.log('catalog: VL ids present');

  let cfgText = '';
  try { cfgText = fs.readFileSync(OPENCODE_CFG, 'utf8'); } catch (e) { fail('cannot read ' + OPENCODE_CFG); }
  if (!/"freellmapi-vl"/.test(cfgText)) fail('opencode.jsonc has no freellmapi-vl provider');
  if (!/"attachment"\s*:\s*true/.test(cfgText)) fail('freellmapi-vl models need "attachment": true');
  console.log('opencode: freellmapi-vl provider with attachment=true');
  console.log('OK: VL lane is ready');
}

main().catch(e => fail('UNEXPECTED: ' + e.message, 2));
