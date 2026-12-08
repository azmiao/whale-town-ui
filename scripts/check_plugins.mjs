#!/usr/bin/env node
// Plugin check for public/plugins/*/ — zero dependencies.
//
// For every plugin directory:
//   - index.js parses and can be imported (it must not touch browser globals at import time;
//     DOM work belongs in setup(api));
//   - it imports nothing outside its own directory (plugins only talk to the page via `api`);
//   - the default export is { id, name, setup(api), local? } with id === directory name;
//   - README.md exists (it must say what data the plugin sends where).
//
// Usage: node scripts/check_plugins.mjs [plugins-dir]   (default: public/plugins)

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pluginsDir = resolve(process.argv[2] || join(repoRoot, 'public', 'plugins'));
const ID_RE = /^[a-z0-9-]{1,32}$/;

const dirs = existsSync(pluginsDir)
  ? readdirSync(pluginsDir).filter((d) => statSync(join(pluginsDir, d)).isDirectory()).sort()
  : [];

let failed = 0;
const fail = (id, msg) => { failed++; console.error(`FAIL  ${id}: ${msg}`); };

for (const id of dirs) {
  const before = failed;
  const dir = join(pluginsDir, id);
  const entry = join(dir, 'index.js');
  if (!ID_RE.test(id)) { fail(id, 'directory name must match ^[a-z0-9-]{1,32}$'); continue; }
  if (!existsSync(entry)) { fail(id, 'missing index.js'); continue; }
  if (!existsSync(join(dir, 'README.md'))) fail(id, 'missing README.md (document what data is sent where)');

  // Static imports / re-exports / dynamic imports must stay inside the plugin's directory.
  const src = readFileSync(entry, 'utf8');
  const specs = [...src.matchAll(/(?:^|[\s;])(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;(])import\s*\(\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]/gm)]
    .map((m) => m[1] || m[2] || m[3]);
  for (const spec of specs) {
    const target = resolve(dir, spec);
    if (!spec.startsWith('./') || !target.startsWith(dir + '/')) fail(id, `imports "${spec}"; plugins may only import files inside their own folder and must use api.* for everything else`);
  }

  let plugin;
  try {
    plugin = (await import(pathToFileURL(entry).href)).default;
  } catch (err) {
    fail(id, `import failed: ${err?.name || 'Error'}: ${err?.message || err}`);
    continue;
  }
  if (!plugin || typeof plugin !== 'object') { fail(id, 'index.js must default-export an object'); continue; }
  if (plugin.id !== id) fail(id, `default export id is ${JSON.stringify(plugin.id)}, expected "${id}"`);
  if (typeof plugin.name !== 'string' || !plugin.name.trim()) fail(id, 'default export needs a name string');
  if (typeof plugin.setup !== 'function') fail(id, 'default export needs setup(api)');
  if (plugin.local !== undefined && !(Array.isArray(plugin.local) && plugin.local.every((n) => typeof n === 'string' && ID_RE.test(n)))) {
    fail(id, 'local must be an array of /local/* alias names, e.g. ["subusers"]');
  }
  if (failed === before) console.log(`ok    ${id} (${plugin.name})`);
}

if (failed) {
  console.error(`\ncheck_plugins: ${failed} problem(s).`);
  process.exit(1);
}
console.log(`\ncheck_plugins: ${dirs.length} plugin(s) OK.`);
