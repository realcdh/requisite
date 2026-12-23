#!/usr/bin/env node
// Checks real MIT degree requirements (FireRoad requirements lists) against catalogs/mit.req and
// writes results/degrees.json. No dependencies.
//   node scripts/degrees_eval.js             (expects data/raw/fireroad_reqs/, see scripts/fetch_data.sh)
//   node scripts/degrees_eval.js --lookup    also asks FireRoad's course lookup about every missing
//                                            subject number of the committed lists (1 request/s)
// The committed lists (catalogs/degrees/*.req) must be what the importer produces from the raw
// files; the script fails if they are not.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parse } from '../src/parser.js';
import { print } from '../src/printer.js';
import { check } from '../src/check.js';
import { referencedCourses, walk } from '../src/model.js';
import { importFireRoadReqs } from '../importers/fireroad_reqs.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = process.env.REQ_FIREROAD_REQS || path.join(ROOT, 'data/raw/fireroad_reqs');
const COMMITTED = ['major6-3', 'major6-4', 'major12'];
const SUBJECT = /^[0-9A-Z]+\.[0-9A-Z]+$/;
const ATTRIBUTE = /^(GIR\.|HASS|CI-)/;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const url = (key) => `https://fireroad.mit.edu/requirements/get_json/${key}/`;

if (!fs.existsSync(RAW)) { console.error('raw data missing: run scripts/fetch_data.sh (or set REQ_FIREROAD_REQS)'); process.exit(2); }
const mitText = fs.readFileSync(path.join(ROOT, 'catalogs/mit.req'), 'utf8');
const mitDecls = parse(mitText, 'catalogs/mit.req').decls;

// fetch date: recorded by the importer in each committed file's header
const fetchedOf = (text) => (/\(fetched (\d{4}-\d{2}-\d{2}), sha256 ([0-9a-f]{64})\)/.exec(text) || []).slice(1);

const lists = fs.readdirSync(RAW).filter((f) => f.endsWith('.json') && !f.startsWith('_')).sort();
const imported = lists.map((f) => {
  const buf = fs.readFileSync(path.join(RAW, f));
  return { file: f, buf, sha256: sha(buf), imp: importFireRoadReqs(JSON.parse(buf)) };
});

// one program: the MIT catalog plus every list; diagnostics are attributed by subject (degree code)
// (printed and parsed again, so every node has a source position, as in a real file)
const degreeDecls = imported.map((x) => parse(print({ decls: [x.imp.decl], comments: [] }), `${x.imp.key}.req`).decls[0]);
const res = check([...mitDecls, ...degreeDecls]);
const m = res.model;
const { strict, relaxed } = res.reach;
const DEGREE_CODES = new Set(['E270', 'W271', 'W272', 'E273', 'I274', 'E275', 'E276', 'W277', 'W230', 'W231']);

function summarise(x) {
  const d = x.imp.decl;
  const subjects = new Set(), groups = new Set();
  for (const l of d.lines) {
    walk(l.expr, (a) => { if (a.kind === 'ref' || a.kind === 'co') (m.groups.has(a.name) ? groups : subjects).add(a.name); });
    for (const c of referencedCourses(m, l.expr)) if (!m.groups.has(c)) subjects.add(c);
  }
  const list = [...subjects].sort();
  const known = list.filter((c) => m.courses.has(c));
  const course = (c) => m.courses.get(c);
  const diags = res.diagnostics.filter((g) => g.subject === d.code && DEGREE_CODES.has(g.code));
  const byCode = {};
  for (const g of diags) byCode[g.code] = (byCode[g.code] || 0) + 1;
  const lineCodes = (code) => [...new Set(diags.filter((g) => g.code === code).map((g) => g.line))];
  return {
    _subjects: list,
    key: x.imp.key, code: d.code, title: d.title, url: url(x.imp.key), sha256: x.sha256, bytes: x.buf.length,
    requirementLines: d.lines.length,
    countLines: { nof: d.lines.filter((l) => JSON.stringify(l.expr).includes('"nof"')).length, units: d.lines.filter((l) => JSON.stringify(l.expr).includes('"units"')).length },
    approximations: x.imp.approximations,
    readings: x.imp.readings,
    proseLeaves: x.imp.stats.proseLeaves,
    referencedSubjects: list.length,
    referencedGroups: [...groups].sort(),
    inCatalog: known.length,
    // not declared and not a former number: subject numbers, FireRoad attribute names that the
    // catalog has no group for (CI-H, HASS-A, GIR.LAB), and malformed strings (6.C01.6.S052)
    missingFromCatalog: list.filter((c) => !m.courses.has(c) && !m.was.has(c) && SUBJECT.test(c) && !ATTRIBUTE.test(c)),
    missingAttributes: list.filter((c) => !m.courses.has(c) && ATTRIBUTE.test(c)),
    malformed: list.filter((c) => !m.courses.has(c) && !m.was.has(c) && !SUBJECT.test(c) && !ATTRIBUTE.test(c)),
    renumbered: list.filter((c) => !m.courses.has(c) && m.was.has(c)).map((c) => ({ old: c, now: m.was.get(c) })),
    retired: known.filter((c) => course(c).retired).map((c) => ({ code: c, lastOffered: `${course(c).retired.season} ${course(c).retired.year}` })),
    neverOffered: known.filter((c) => !course(c).retired && course(c).offered && course(c).offered.length === 0),
    unreachable: known.filter((c) => !relaxed.has(c)),
    permissionOnly: known.filter((c) => relaxed.has(c) && !strict.has(c)),
    linesUnmeetable: { E270: lineCodes('E270'), E273: lineCodes('E273'), I274: lineCodes('I274') },
    diagnostics: byCode,
  };
}

const all = imported.map(summarise);
const committed = [];
for (const key of COMMITTED) {
  const s = all.find((x) => x.key === key);
  if (!s) { console.error(`missing raw list ${key}.json in ${RAW}`); process.exit(2); }
  const file = `catalogs/degrees/${key}.req`;
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const [fetched, recorded] = fetchedOf(text);
  if (recorded !== s.sha256) { console.error(`${file} was imported from a different download (sha256 ${recorded} vs ${s.sha256}); re-run req import fireroad-reqs`); process.exit(1); }
  const x = imported.find((y) => y.imp.key === key);
  const again = importFireRoadReqs(JSON.parse(x.buf), { fetched, sha256: recorded });
  if (text !== again.header.join('\n') + '\n' + print({ decls: [{ kind: 'use', path: '../mit.req' }, again.decl], comments: [] })) {
    console.error(`${file} differs from what the importer produces now; re-run req import fireroad-reqs`); process.exit(1);
  }
  // diagnostics exactly as `req check <file>` reports them (entry file only)
  const fileRes = check([...mitDecls, ...parse(text, file).decls], { files: [file] });
  const byCode = {};
  for (const g of fileRes.diagnostics) byCode[g.code] = (byCode[g.code] || 0) + 1;
  const { _subjects, ...rest } = s;
  committed.push({ ...rest, file, fetched, diagnostics: byCode });
}

if (process.argv.includes('--lookup')) {
  const codes = [...new Set(committed.flatMap((c) => [...c.missingFromCatalog, ...c.malformed]))].sort();
  const lookups = {};
  for (const c of codes) {
    const r = await fetch(`https://fireroad.mit.edu/courses/lookup/${encodeURIComponent(c)}`);
    lookups[c] = r.status;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  for (const c of committed) c.fireroadLookup = { url: 'https://fireroad.mit.edu/courses/lookup/<code>', date: new Date().toLocaleDateString('sv-SE'), status: Object.fromEntries([...c.missingFromCatalog, ...c.malformed].map((x) => [x, lookups[x]])) };
}

const distinct = (f) => new Set(all.flatMap(f)).size;
const sumCodes = {};
for (const s of all) for (const [k, v] of Object.entries(s.diagnostics)) sumCodes[k] = (sumCodes[k] || 0) + v;
const listMeta = fs.existsSync(path.join(RAW, '_list_reqs.json')) ? fs.readFileSync(path.join(RAW, '_list_reqs.json')) : null;
const out = {
  catalog: { file: 'catalogs/mit.req', sha256: sha(Buffer.from(mitText)), courses: m.courses.size, note: 'generated from FireRoad courses/all (hash of that input in results/coverage.json)' },
  index: listMeta ? { url: 'https://fireroad.mit.edu/requirements/list_reqs/', sha256: sha(listMeta), lists: Object.keys(JSON.parse(listMeta)).length } : null,
  method: [
    'Each FireRoad list is imported with importers/fireroad_reqs.js; each child of the list root is one `require` line.',
    'All lists are checked together with catalogs/mit.req in one program; per-list numbers count the diagnostics whose subject is that degree.',
    'unreachable / permissionOnly use the same fixpoint as E221 / I222: not reachable from an empty history even with permission / only with permission or prose.',
    'retired = FireRoad is_historical (the catalog marks it `retired`); missingFromCatalog = not declared and not a former number of a declared course.',
  ],
  degrees: committed,
  allLists: {
    lists: all.length,
    requirementLines: all.reduce((s, x) => s + x.requirementLines, 0),
    listsWithApproximations: all.filter((x) => x.approximations.length).length,
    approximateTranslations: all.reduce((s, x) => s + x.approximations.length, 0),
    distinctReadings: all.reduce((s, x) => s + x.readings.length, 0),
    distinctSubjects: distinct((x) => x._subjects),
    missingFromCatalog: [...new Set(all.flatMap((x) => x.missingFromCatalog))].sort(),
    missingAttributes: [...new Set(all.flatMap((x) => x.missingAttributes))].sort(),
    malformed: [...new Set(all.flatMap((x) => x.malformed))].sort(),
    renumbered: [...new Set(all.flatMap((x) => x.renumbered.map((r) => `${r.old} -> ${r.now.join('/')}`)))].sort(),
    retiredDistinct: distinct((x) => x.retired.map((r) => r.code)),
    unreachable: [...new Set(all.flatMap((x) => x.unreachable))].sort(),
    permissionOnlyDistinct: distinct((x) => x.permissionOnly),
    diagnostics: sumCodes,
    perList: all.map((x) => ({ key: x.key, sha256: x.sha256, lines: x.requirementLines, approximate: x.approximations.length, missing: x.missingFromCatalog.length, renumbered: x.renumbered.length, retired: x.retired.length, unreachable: x.unreachable.length, permissionOnly: x.permissionOnly.length, diagnostics: x.diagnostics })),
  },
};
fs.writeFileSync(path.join(ROOT, 'results/degrees.json'), JSON.stringify(out, null, 1) + '\n');
console.log('wrote results/degrees.json');
for (const c of committed) {
  console.log(`${c.key}: ${c.requirementLines} lines, ${c.referencedSubjects} subjects (${c.inCatalog} in catalog), missing ${c.missingFromCatalog.length} + malformed ${c.malformed.length}, renumbered ${c.renumbered.length}, retired ${c.retired.length}, unreachable ${c.unreachable.length}, permission-only ${c.permissionOnly.length}; ${JSON.stringify(c.diagnostics)}`);
}
const A = out.allLists;
console.log(`all ${all.length} lists: ${A.requirementLines} lines (${A.approximateTranslations} approximate translations in ${A.listsWithApproximations} lists), ${A.distinctSubjects} distinct names; missing ${A.missingFromCatalog.length} subject numbers, ${A.missingAttributes.length} attribute names, ${A.malformed.length} malformed; renumbered ${A.renumbered.length}; retired ${A.retiredDistinct}; unreachable ${A.unreachable.length}; permission-only ${A.permissionOnlyDistinct}; ${JSON.stringify(sumCodes)}`);
