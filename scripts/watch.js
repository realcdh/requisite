#!/usr/bin/env node
// What did a real edit break? Compares two downloads of the MIT data with `req check --baseline`.
//   node scripts/watch.js <old> <new>     each a directory with courses_all.json and reqs/*.json
// Imports both, checks every changed file against its older version, writes results/watch.json and
// keeps the four EECS lists that gained warnings in catalogs/degrees/2026-12-23/ (used by the README).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [older, newer] = process.argv.slice(2).map((d) => path.resolve(d));
if (!newer) { console.error('usage: node scripts/watch.js <old dir> <new dir>'); process.exit(2); }
const req = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'bin/req.js'), ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });
const read = (d, f) => fs.readFileSync(path.join(d, f));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'requisite-watch-'));
for (const [w, d] of [['old', older], ['new', newer]]) {
  fs.mkdirSync(path.join(tmp, w));
  req('import', 'mit', path.join(d, 'courses_all.json'), '-o', path.join(tmp, w, 'mit.req'));
}
const changes = (f) => {
  const r = req('check', path.join(tmp, 'new', f), '--baseline', path.join(tmp, 'old', f), '--info', '--json');
  if (r.status === 2) throw new Error(r.stderr);
  return JSON.parse(r.stdout).diagnostics.map(({ code, severity, subject, message }) => ({ code, severity, subject, message }));
};
const ids = (d) => new Map(JSON.parse(read(d, 'courses_all.json')).map((c) => [c.subject_id, `${c.prerequisites || ''}|${c.corequisites || ''}`]));
const a = ids(older), b = ids(newer);
const out = {
  catalog: {
    sha256: { old: sha(read(older, 'courses_all.json')), new: sha(read(newer, 'courses_all.json')) },
    subjects: { old: a.size, new: b.size },
    added: [...b.keys()].filter((k) => !a.has(k)), removed: [...a.keys()].filter((k) => !b.has(k)),
    requirementsChanged: [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k)),
    newDiagnostics: changes('mit.req'),
  },
  lists: { compared: 0, changed: {} },
};
for (const f of fs.readdirSync(path.join(newer, 'reqs')).filter((x) => /^[^_].*\.json$/.test(x)).sort()) {
  if (!fs.existsSync(path.join(older, 'reqs', f))) continue;
  out.lists.compared++;
  if (read(older, `reqs/${f}`).equals(read(newer, `reqs/${f}`))) continue;
  const g = f.replace(/json$/, 'req');
  for (const [w, d] of [['old', older], ['new', newer]]) {
    const p = path.join(tmp, w, g);
    req('import', 'fireroad-reqs', path.join(d, 'reqs', f), '-o', p);
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^use ".*"$/m, 'use "mit.req"'));
  }
  const ds = changes(g);
  const names = [...new Set(ds.filter((x) => x.code === 'W271').map((x) => x.message.match(/: (\S+) is not in the catalog/)?.[1]).filter(Boolean))];
  out.lists.changed[f.slice(0, -5)] = { errors: ds.filter((x) => x.severity === 'error').length, warnings: ds.filter((x) => x.severity === 'warning').length, newDeadNumbers: names };
  if (names.length) {
    const dir = path.join(ROOT, 'catalogs/degrees/2026-12-23');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, g), fs.readFileSync(path.join(tmp, 'new', g), 'utf8').replace('use "mit.req"', 'use "../../mit.req"'));
  }
}
fs.rmSync(tmp, { recursive: true });
fs.writeFileSync(path.join(ROOT, 'results/watch.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`catalog: ${out.catalog.added.length} subjects added, new: ${out.catalog.newDiagnostics.map((d) => `${d.code} ${d.subject || ''}`).join(', ') || 'none'}`);
for (const [k, v] of Object.entries(out.lists.changed)) console.log(k.padEnd(12), `${v.errors} errors, ${v.warnings} warnings`, v.newDeadNumbers.join(' '));
