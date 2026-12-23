#!/usr/bin/env node
// Differential test against FireRoad's own progress code: every requirements list, random
// histories, one yes/no per requirement line. Writes results/fireroad_diff.json (or [out]).
// REQ_FIREROAD_REQS names another download of the lists.
//   node scripts/fireroad_diff.js <dir with FireRoad's reqlist.py and progress.py> [histories] [out]
// Each subject or attribute named by a list is one opaque course here (GIR.CAL1 is taken or not).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyze, audit, print } from '../src/index.js';
import { importFireRoadReqs } from '../importers/fireroad_reqs.js';
import { rng } from './lib/gen.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = process.env.REQ_FIREROAD_REQS || path.join(ROOT, 'data/raw/fireroad_reqs');
const [oracle, H = '300', OUT = path.join(ROOT, 'results/fireroad_diff.json')] = process.argv.slice(2);
if (!oracle) { console.error('usage: node scripts/fireroad_diff.js <fireroad-server/requirements> [histories] [out]'); process.exit(2); }

const r = rng(20261223);
const leaves = (n, out = []) => { if (n.reqs) n.reqs.forEach((c) => leaves(c, out)); else out.push(n); return out; };
const jobs = [];
for (const f of fs.readdirSync(RAW).filter((x) => x.endsWith('.json') && !x.startsWith('_')).sort()) {
  const list = JSON.parse(fs.readFileSync(path.join(RAW, f)));
  const imp = importFireRoadReqs(list);
  // a leaf that is itself an expression ("(6.1, 6.2)/6.3") or prose has no one-course reading
  const simple = (n) => leaves(n).every((l) => !l['plain-string'] && /^[A-Za-z0-9.:\-]+$/.test(l.req));
  const keep = list.reqs.map((c, i) => i).filter((i) => simple(list.reqs[i]));
  const pool = [...new Set(keep.flatMap((i) => leaves(list.reqs[i]).map((l) => l.req)))];
  const units = Object.fromEntries(pool.map((c) => [c, r.pick([6, 9, 12, 12, 12, 15])]));
  const histories = Array.from({ length: +H }, () => { const p = r.pick([0.05, 0.15, 0.3, 0.6]); return pool.filter(() => r.chance(p)); });
  jobs.push({ key: imp.key, keep, imp, units, histories, reqs: keep.map((i) => list.reqs[i]), skipped: list.reqs.length - keep.length });
}
const input = JSON.stringify(jobs.map(({ reqs, units, histories }) => ({ reqs, units, histories })));
const ask = (patches) => JSON.parse(execFileSync('python3', ['-I', path.join(ROOT, 'scripts/fireroad_oracle.py'), oracle, ...(patches.length ? ['--patch', patches.join(',')] : [])], { input, maxBuffer: 1 << 28, encoding: 'utf8' }));

// our answers and the kind of every line (once)
const name = (s) => s.replace(':', '.');
for (const j of jobs) {
  const decls = [...Object.entries(j.units).map(([c, u]) => ({ kind: 'course', code: name(c), title: null, needs: null, with: null, offered: null, units: u, was: [], retired: null })), j.imp.decl];
  const m = analyze(print({ decls, comments: [] }), `${j.key}.req`).model;
  const title = (i) => j.imp.decl.lines[i].title;
  j.kinds = j.keep.map((i) => {
    const under = (p) => p === title(i) || p.startsWith(`${title(i)} > `);
    return j.imp.approximations.some((a) => under(a.path)) ? 'approximate' : j.imp.readings.some(under) ? 'distinct' : 'exact';
  });
  j.titles = j.keep.map(title);
  j.ours = j.histories.map((h) => { const a = audit(m, j.imp.decl.code, new Set(h.map(name))).lines; return j.keep.map((i) => a[i].met); });
}
function compare(theirs) {
  const kinds = {}, examples = {};
  jobs.forEach((j, k) => {
    for (const x of j.kinds) (kinds[x] ||= { lines: 0, checks: 0, differ: 0, onlyRequisiteAccepts: 0 }).lines++;
    j.histories.forEach((h, hi) => j.keep.forEach((_, c) => {
      const K = kinds[j.kinds[c]], a = j.ours[hi][c], b = theirs[k][hi][c];
      K.checks++;
      if (a === b) return;
      K.differ++;
      if (a) K.onlyRequisiteAccepts++;
      const id = `${j.key} > ${j.titles[c]}`;
      if (!examples[id] || examples[id].taken.length > h.length) examples[id] = { line: id, kind: j.kinds[c], requisite: a, fireroad: b, taken: h };
    }));
  });
  return { kinds, examples: Object.values(examples) };
}
const CAUSES = ['every-category', 'whole-options', 'at-most', 'optional', 'once'];
const runs = { asPublished: compare(ask([])) };
for (const c of CAUSES) runs[`without ${c}`] = compare(ask(CAUSES.filter((x) => x !== c)));
runs.asWorded = compare(ask(CAUSES));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(oracle, f))).digest('hex');
const out = {
  oracle: { source: 'https://github.com/sipb/fireroad-server/tree/master/requirements', sha256: { 'reqlist.py': sha('reqlist.py'), 'progress.py': sha('progress.py') } },
  lists: jobs.length, historiesPerList: +H, seed: 20261223, linesSkipped: jobs.reduce((s, j) => s + j.skipped, 0),
  skippedNote: 'lines with a prose leaf or a leaf that is itself an expression', runs,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
for (const [n, x] of Object.entries(runs)) console.log(n.padEnd(24), Object.entries(x.kinds).map(([k, v]) => `${k}: ${v.differ}/${v.checks} differ (${v.lines} lines)`).join('; '));
for (const e of runs.asWorded.examples) console.log('left:', e.kind, e.line, '| requisite', e.requisite, '| FireRoad', e.fireroad, '|', e.taken.length, 'subjects');
