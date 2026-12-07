#!/usr/bin/env node
// ES module link check for public/js — zero dependencies.
//
// `node --check` only parses each file on its own, so it cannot see a broken
// import such as `import { renderFoo } from './bar.js'` when bar.js does not
// export `renderFoo`. In the browser that makes the whole module graph fail to
// link and the page goes blank. This script copies public/js/*.js into a temp
// directory with {"type":"module"}, then dynamically imports every module so
// Node links the full static import graph.
//
// Linking errors (SyntaxError, e.g. "does not provide an export named", or a
// missing module file) fail the check. Errors raised while *evaluating* the
// modules — mostly ReferenceError for browser globals like window / document /
// location that Node does not have — are expected and ignored.
//
// Usage: node scripts/check_modules.mjs [js-dir]   (default: public/js)

import { cpSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = resolve(process.argv[2] || join(repoRoot, 'public', 'js'));

// main.js is the page entry (index.html); importing every other file as well
// covers modules loaded directly elsewhere (e.g. gallery.html -> sprites.js).
const files = readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();
if (files.length === 0) {
  console.error(`check_modules: no .js files found in ${srcDir}`);
  process.exit(1);
}
const entries = files.includes('main.js') ? ['main.js', ...files.filter((f) => f !== 'main.js')] : files;

// realpath so error messages (which use resolved paths, e.g. /private/var on macOS) match.
const work = realpathSync(mkdtempSync(join(tmpdir(), 'wt-modcheck-')));

function isLinkError(err) {
  if (err instanceof SyntaxError) return true;
  return err?.code === 'ERR_MODULE_NOT_FOUND' || /Cannot find module/.test(String(err?.message));
}

let failed = 0;
try {
  for (const f of files) cpSync(join(srcDir, f), join(work, f));
  writeFileSync(join(work, 'package.json'), '{"type":"module"}\n');

  for (const entry of entries) {
    try {
      await import(pathToFileURL(join(work, entry)).href);
      console.log(`ok    ${entry}`);
    } catch (err) {
      const msg = String(err?.message || err).replaceAll(work, '<tmp>');
      if (isLinkError(err)) {
        failed++;
        console.error(`FAIL  ${entry}: ${err?.name || 'Error'}: ${msg}`);
      } else {
        console.log(`ok    ${entry} (linked; runtime ${err?.name || 'error'} ignored: ${msg})`);
      }
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failed) {
  console.error(`\ncheck_modules: ${failed} module(s) failed to link.`);
} else {
  console.log(`\ncheck_modules: all ${entries.length} modules in ${relative(process.cwd(), srcDir) || '.'} linked OK.`);
}
// Exit explicitly so timers a module may start at top level cannot keep Node alive.
process.exit(failed ? 1 : 0);
