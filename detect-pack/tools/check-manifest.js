#!/usr/bin/env node
// Enforces the "one file per scenario + single JSON manifest" rule and basic schema.
const fs = require('fs'), path = require('path');
const root = path.resolve(__dirname, '..');
const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const errors = [];
if (!/^\d+\.\d+\.\d+$/.test(m.packVersion || '')) errors.push(`packVersion not semver: ${m.packVersion}`);
const ids = new Set();
const req = ['id','file','title','lane','category','phase','mechanism','requiresInteractive','cleanup','confidence','needs','expect','allowlist'];
for (const s of m.scenarios || []) {
  for (const k of req) if (!(k in s)) errors.push(`${s.id||'?'}: missing field '${k}'`);
  if (ids.has(s.id)) errors.push(`duplicate id: ${s.id}`); ids.add(s.id);
  if (!['endpoint','ai'].includes(s.lane)) errors.push(`${s.id}: bad lane '${s.lane}'`);
  const f = path.join(root, 'LabOpsDetect', s.file);
  if (!fs.existsSync(f)) errors.push(`${s.id}: scenario file missing: ${s.file}`);
  else { const src = fs.readFileSync(f,'utf8'); if (!src.includes(`Register-LabOpsScenario -Id '${s.id}'`)) errors.push(`${s.id}: file does not register this id`); }
}
// categories: a top-level list, and every scenario's category must be declared there.
const catIds = new Set((m.categories || []).map(c => c.id));
if (!Array.isArray(m.categories) || !m.categories.length) errors.push('manifest has no categories[]');
for (const c of m.categories || []) {
  for (const k of ['id','label','lane']) if (!(k in c)) errors.push(`category ${c.id||'?'}: missing '${k}'`);
  if (!['endpoint','ai'].includes(c.lane)) errors.push(`category ${c.id}: bad lane '${c.lane}'`);
}
for (const s of m.scenarios || []) if (s.category && !catIds.has(s.category)) errors.push(`${s.id}: unknown category '${s.category}'`);
// data-driven ai-apps: validate the app list exists and is well-formed (one-line adds must stay valid).
const aiScn = (m.scenarios || []).find(s => s.id === 'ai-apps');
if (aiScn) {
  const ap = path.join(root, 'LabOpsDetect', 'ai-apps.json');
  if (!fs.existsSync(ap)) errors.push('ai-apps.json missing (ai-apps scenario is data-driven)');
  else {
    try {
      const d = JSON.parse(fs.readFileSync(ap, 'utf8'));
      if (!Array.isArray(d.apps) || !d.apps.length) errors.push('ai-apps.json: apps[] empty');
      const seen = new Set();
      for (const a of d.apps || []) {
        for (const k of ['id','name','url']) if (!(k in a)) errors.push(`ai-apps.json: app ${a.id||a.name||'?'} missing '${k}'`);
        if (a.url && !/^https:\/\//.test(a.url)) errors.push(`ai-apps.json: app ${a.id} url must be https`);
        if (seen.has(a.id)) errors.push(`ai-apps.json: duplicate app id ${a.id}`); seen.add(a.id);
      }
    } catch (e) { errors.push('ai-apps.json: invalid JSON: ' + e.message); }
  }
}
// every scenario .ps1 must be in the manifest
const dir = path.join(root, 'LabOpsDetect', 'scenarios');
for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.ps1'))) {
  if (![...m.scenarios].some(s => path.basename(s.file) === f)) errors.push(`orphan scenario file not in manifest: ${f}`);
}
// attack chains: data files under chainsDir; every step must reference a real scenario (or a known
// container-lane log variant), ids unique, delays bounded. Shares the API's validator when available.
let chainCount = 0;
{
  const cdir = path.join(root, m.chainsDir || 'LabOpsDetect/chains');
  const scenarioIds = (m.scenarios || []).map(s => s.id);
  let shared = null; try { shared = require(path.join(root, '..', 'api', 'detect-pack-catalog.js')); } catch {}
  let logVariantIds; try { logVariantIds = JSON.parse(fs.readFileSync(path.join(root, '..', 'api', 'sim', 'logvariety', 'container-log-variety.json'), 'utf8')).entries.map(e => e.id); } catch {}
  const seenChains = new Set();
  if (fs.existsSync(cdir)) for (const f of fs.readdirSync(cdir).filter(x => x.endsWith('.json')).sort()) {
    let c; try { c = JSON.parse(fs.readFileSync(path.join(cdir, f), 'utf8')); } catch (e) { errors.push(`chains/${f}: invalid JSON: ${e.message}`); continue; }
    chainCount++;
    if (c.id + '.json' !== f) errors.push(`chains/${f}: file name must be <id>.json (id '${c.id}')`);
    if (seenChains.has(c.id)) errors.push(`duplicate chain id: ${c.id}`); seenChains.add(c.id);
    if (shared && shared.validateChain) errors.push(...shared.validateChain(c, { scenarioIds, logVariantIds }).map(e => 'chain ' + e));
    else for (const st of c.steps || []) if (st.scenario && !scenarioIds.includes(st.scenario)) errors.push(`chain ${c.id}: unknown scenario ${st.scenario}`);
  }
}
if (errors.length) { console.error('MANIFEST CHECK FAILED:\n - ' + errors.join('\n - ')); process.exit(1); }
console.log(`manifest OK: v${m.packVersion}, ${m.scenarios.length} scenarios, ${(m.categories||[]).length} categories, ${chainCount} chain(s), all files present and registered.`);
