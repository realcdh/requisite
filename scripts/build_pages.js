#!/usr/bin/env node
// Builds the static playground in docs/ (GitHub Pages). No bundler: the compiler sources are
// copied unminified into docs/lib/, examples and generated catalogs next to them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');
const copyDir = (from, to, filter) => {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(to)) if (filter(f)) fs.rmSync(path.join(to, f));
  let n = 0;
  for (const f of fs.readdirSync(from)) {
    if (!filter(f)) continue;
    fs.copyFileSync(path.join(from, f), path.join(to, f));
    n++;
  }
  return n;
};
const js = copyDir(path.join(ROOT, 'src'), path.join(DOCS, 'lib'), (f) => f.endsWith('.js'));
fs.copyFileSync(path.join(ROOT, 'scripts/lib/gen.js'), path.join(DOCS, 'lib/gen.js'));
const ex = copyDir(path.join(ROOT, 'examples'), path.join(DOCS, 'examples'), (f) => f.endsWith('.req'));
const cat = copyDir(path.join(ROOT, 'catalogs'), path.join(DOCS, 'catalogs'), (f) => f.endsWith('.req'));
fs.writeFileSync(path.join(DOCS, '.nojekyll'), '');
console.log(`docs/: ${js + 1} library files, ${ex} examples, ${cat} catalogs`);
