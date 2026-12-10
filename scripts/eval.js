#!/usr/bin/env node
// Reproduces every number in the README. No dependencies.
//   node scripts/eval.js            (expects raw data in data/raw/, see scripts/fetch_data.sh)
//   REQ_MIT_JSON=... REQ_GT_DIR=... node scripts/eval.js
// Writes results/*.json.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parse } from '../src/parser.js';
import { print, stripSpans, printExpr } from '../src/printer.js';
import { check } from '../src/check.js';
import { buildModel, walk } from '../src/model.js';
import { canTake, reach, evalReq } from '../src/interp.js';
import { compileJS, loadCompiled } from '../src/compile_js.js';
import { importMIT } from '../importers/mit.js';
import { importGT } from '../importers/gt.js';
import { rng, randomProgram, randomHistories } from './lib/gen.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIT_JSON = process.env.REQ_MIT_JSON || path.join(ROOT, 'data/raw/mit/courses_all.json');
const GT_DIR = process.env.REQ_GT_DIR || path.join(ROOT, 'data/raw/gt');
const GT_TERMS = ['202502', '202508', '202602', '202605', '202608', '202702'];
const OUT = path.join(ROOT, 'results');
const SEED = 20261210;
const HISTORIES = Number(process.env.REQ_HISTORIES || 200);
fs.mkdirSync(OUT, { recursive: true });

const write = (name, obj) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 1) + '\n'); console.log(`wrote results/${name}`); };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const log = (...a) => console.log(...a);

// ------------------------------------------------------------------ load raw data
if (!fs.existsSync(MIT_JSON) || !fs.existsSync(GT_DIR)) {
  console.error('raw data missing: run scripts/fetch_data.sh (or set REQ_MIT_JSON / REQ_GT_DIR)');
  process.exit(2);
}
const mitRaw = fs.readFileSync(MIT_JSON);
const gtRaw = GT_TERMS.map((t) => ({ term: t, buf: fs.readFileSync(path.join(GT_DIR, `${t}.json`)) }));
const inputs = {
  mit: { source: 'https://fireroad.mit.edu/courses/all?full=true', sha256: sha(mitRaw), bytes: mitRaw.length },
  gt: gtRaw.map(({ term, buf }) => ({ source: `https://gt-scheduler.github.io/crawler-v2/${term}.json`, sha256: sha(buf), bytes: buf.length })),
};

// ------------------------------------------------------------------ 1. import coverage
log('1. import coverage');
const mitImp = importMIT(JSON.parse(mitRaw));
const gtImp = importGT(gtRaw.map(({ term, buf }) => ({ term, courses: JSON.parse(buf).courses })));
const catalogText = (imp) => imp.header.join('\n') + '\n\n' + print({ decls: imp.decls, comments: [] });
const mitText = catalogText(mitImp), gtText = catalogText(gtImp);
const committed = {
  mit: fs.existsSync(path.join(ROOT, 'catalogs/mit.req')) && fs.readFileSync(path.join(ROOT, 'catalogs/mit.req'), 'utf8') === mitText,
  gt: fs.existsSync(path.join(ROOT, 'catalogs/gt.req')) && fs.readFileSync(path.join(ROOT, 'catalogs/gt.req'), 'utf8') === gtText,
};
const coverage = {
  inputs,
  order: [
    'Both raw formats were inspected before the grammar was written; the requirement grammar was designed against MIT FireRoad strings first.',
    'Georgia Tech was imported second as the held-out catalog. The `grade` and `credit` atoms were added for Georgia Tech while designing (its JSON carries minimum grades and 2X51-style placeholders), so GT is held out for the parser/checker, not for the atom vocabulary.',
    'The first full GT import produced 18 syntax errors: fractional credit hours (`units 1.5`). The `units` clause was extended to accept decimals; no requirement-grammar change was needed.',
  ],
  mit: {
    courses: mitImp.stats.courses,
    requisiteStrings: mitImp.stats.strings,
    prerequisiteStrings: mitImp.stats.prereqStrings,
    corequisiteStrings: mitImp.stats.coreqStrings,
    parsed: mitImp.stats.parsed,
    failed: mitImp.stats.failed,
    parsedRate: +(mitImp.stats.parsed / mitImp.stats.strings).toFixed(4),
    mixedCommaSlashLevels: mitImp.stats.mixed,
    proseNotes: mitImp.stats.notes,
    inlineCoreqs: mitImp.stats.inlineCoreq,
    oldNumbers: mitImp.stats.oldIds,
    retiredCourses: mitImp.stats.retired,
    neverOfferedCourses: mitImp.stats.neverOffered,
    failures: mitImp.failures,
    preliminaryPythonBaseline: { parsed: 4195, of: 4216, note: 'exp1_prereq.py (same day): stricter quote handling, no Coreq:/Prereq:/bare-permission/AND rules' },
    catalogBytes: Buffer.byteLength(mitText),
    committedCatalogMatchesImport: committed.mit,
  },
  gt: {
    terms: GT_TERMS,
    courses: gtImp.stats.courses,
    prerequisiteTrees: gtImp.stats.trees,
    parsed: gtImp.stats.parsed,
    failed: gtImp.stats.failed,
    singleChildOperatorsCollapsed: gtImp.stats.singletons,
    placeholderAtoms: gtImp.stats.placeholderAtoms,
    placeholderCodes: gtImp.stats.placeholderCodes,
    coursesWhoseTreeChangedAcrossTerms: gtImp.stats.changedAcrossTerms,
    failures: gtImp.failures,
    catalogBytes: Buffer.byteLength(gtText),
    committedCatalogMatchesImport: committed.gt,
  },
};
write('coverage.json', coverage);

// ------------------------------------------------------------------ 2. round trip
log('2. round trip');
function roundTrip(imp, name) {
  const text = print({ decls: imp.decls, comments: [] });
  const back = parse(text, name);
  const decls = stripSpans(back.decls);
  let declEqual = 0, exprs = 0, exprEqual = 0;
  const mismatches = [];
  imp.decls.forEach((d, i) => {
    if (isDeepStrictEqual(decls[i], d)) declEqual++;
    else if (mismatches.length < 10) mismatches.push({ decl: d.code || d.name, expected: d, got: decls[i] });
    for (const k of ['needs', 'with', 'expr']) {
      if (!d[k]) continue;
      exprs++;
      if (decls[i] && isDeepStrictEqual(decls[i][k], d[k])) exprEqual++;
    }
  });
  const idem = print(back) === text;
  return { declarations: imp.decls.length, declarationsEqual: declEqual, requirementExpressions: exprs, requirementExpressionsEqual: exprEqual, parseDiagnostics: back.diagnostics.length, fmtIdempotent: idem, mismatches };
}
const rtMit = roundTrip(mitImp, 'mit.req');
const rtGt = roundTrip(gtImp, 'gt.req');
const r = rng(SEED);
let propOk = 0, propFail = 0, propExprs = 0;
const PROP_N = 10000;
const propFailures = [];
for (let i = 0; i < PROP_N; i++) {
  const decls = randomProgram(r);
  const text = print({ decls, comments: [] });
  const back = parse(text);
  for (const d of decls) walkDecl(d, () => propExprs++);
  if (!back.diagnostics.length && isDeepStrictEqual(stripSpans(back.decls), decls)) propOk++;
  else { propFail++; if (propFailures.length < 5) propFailures.push(text); }
}
function walkDecl(d, fn) { for (const k of ['needs', 'with', 'expr']) if (d[k]) fn(d[k]); }
const exampleFiles = fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.req'));
const fmtExamples = exampleFiles.map((f) => {
  const src = fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8');
  const a = parse(src, f);
  if (a.diagnostics.length) return { file: f, parseErrors: a.diagnostics.length, idempotent: null, note: 'contains deliberate syntax errors; fmt refuses to format it' };
  const once = print(a);
  return { file: f, idempotent: print(parse(once)) === once, alreadyCanonical: once === src };
});
write('roundtrip.json', {
  mit: rtMit, gt: rtGt,
  property: { seed: SEED, programs: PROP_N, requirementExpressions: propExprs, equal: propOk, failed: propFail, failures: propFailures },
  fmtExamples,
});

// ------------------------------------------------------------------ 3. differential compiler test
log('3. differential test');
const mitAst = parse(mitText, 'mit.req');
const gtAst = parse(gtText, 'gt.req');
const mitCheck = check(mitAst.decls);
const gtCheck = check(gtAst.decls);
async function differential(m, seed) {
  const src = compileJS(m);
  const mod = await loadCompiled(src);
  const rr = rng(seed);
  const hs = randomHistories(m, canTake, rr, HISTORIES, { maxSize: 40 });
  let checks = 0, mismatches = 0, trues = 0;
  const examples = [];
  const codes = [...m.order, 'NOT.ACOURSE'];
  for (const h of hs) {
    for (const code of codes) {
      const a = canTake(m, code, h.taken, h.concurrent, h.permitted);
      const b = mod.canTake(code, h.taken, h.concurrent, h.permitted);
      checks++;
      if (a) trues++;
      if (a !== b) { mismatches++; if (examples.length < 10) examples.push({ code, interp: a, compiled: b, taken: [...h.taken.keys()] }); }
    }
  }
  const sizes = hs.map((h) => h.taken.size);
  return {
    courses: m.order.length, histories: hs.length, checks, mismatches, mismatchExamples: examples, trueDecisions: trues,
    historySize: { min: Math.min(...sizes), median: sizes.sort((x, y) => x - y)[sizes.length >> 1], max: Math.max(...sizes) },
    gradedHistories: hs.filter((h) => h.taken instanceof Map).length,
    compiledBytes: Buffer.byteLength(src), histories_: hs,
  };
}
const diffMit = await differential(mitCheck.model, SEED + 1);
const diffGt = await differential(gtCheck.model, SEED + 2);
const strip = ({ histories_, ...x }) => x;
write('differential.json', { seed: SEED, mit: strip(diffMit), gt: strip(diffGt), totalChecks: diffMit.checks + diffGt.checks, totalMismatches: diffMit.mismatches + diffGt.mismatches });

// ------------------------------------------------------------------ 4. defect census
log('4. defect census');
function census(res, decls, name) {
  const m = res.model;
  const ds = res.diagnostics;
  const retired = (code) => !!(m.courses.get(code) && m.courses.get(code).retired);
  const cls = (code, pick) => {
    const xs = ds.filter((d) => d.code === code && (!pick || pick(d)));
    const subjects = [...new Set(xs.map((d) => d.subject))];
    const targets = [...new Set(xs.map((d) => d.target).filter(Boolean))];
    return {
      occurrences: xs.length, courses: subjects.length,
      activeCourses: subjects.filter((s) => !retired(s)).length, retiredCourses: subjects.filter(retired).length,
      distinctCodes: targets.length || undefined,
      list: xs.map((d) => ({ course: d.subject, code: d.target, retired: retired(d.subject) || undefined, line: d.span.start.line, message: d.message, fix: d.fix && d.fix.replacement || undefined })),
    };
  };
  // placeholders (credit atoms)
  const ph = [];
  for (const c of m.courses.values()) for (const k of ['needs', 'with']) walk(c[k], (a) => { if (a.kind === 'credit') ph.push({ course: c.code, code: a.name }); });
  const unreachable = ds.filter((d) => d.code === 'E221');
  const byRoot = {};
  for (const d of unreachable.filter((x) => !x.retired)) byRoot[d.blocker.kind] = (byRoot[d.blocker.kind] || 0) + 1;
  const blockAtoms = {};
  for (const d of unreachable.filter((x) => !x.retired)) blockAtoms[d.blocker.code] = (blockAtoms[d.blocker.code] || 0) + 1;
  const withReq = [...m.courses.values()].filter((c) => c.needs || c.with).length;
  return {
    catalog: name, courses: m.courses.size, coursesWithRequirements: withReq,
    retiredCourses: [...m.courses.values()].filter((c) => c.retired).length,
    unknownReferences: {
      renumberedStale: cls('E203'),
      deadAlternative: cls('W202'),
      blocking: cls('E201'),
      placeholder: { occurrences: ph.length, courses: new Set(ph.map((x) => x.course)).size, distinctCodes: new Set(ph.map((x) => x.code)).size, codes: [...new Set(ph.map((x) => x.code))].sort() },
    },
    selfRequisites: cls('E210'),
    cycles: { count: ds.filter((d) => d.code === 'E211').length, list: ds.filter((d) => d.code === 'E211').map((d) => ({ course: d.subject, cycle: d.cycle, viaCorequisite: !!d.viaCoreq, message: d.message })) },
    unreachable: {
      active: unreachable.filter((d) => !d.retired).length,
      retired: unreachable.filter((d) => d.retired).length,
      activeByRootCause: byRoot,
      activeTopBlockingAtoms: Object.entries(blockAtoms).sort((a, b) => b[1] - a[1]).slice(0, 25),
      list: unreachable.map((d) => ({ course: d.subject, retired: !!d.retired, blocker: d.blocker })),
    },
    gatedByPermissionOrProse: ds.filter((d) => d.code === 'I222').length,
    redundantAlternatives: cls('W230'),
    duplicateOperands: cls('W231'),
    neverOfferedRequired: cls('W240'),
    retiredRequiredByActive: cls('W241'),
    duplicates: cls('E212'),
    diagnosticTotals: Object.fromEntries(['error', 'warning', 'info'].map((s) => [s, ds.filter((d) => d.severity === s).length])),
  };
}
const censusMit = census(mitCheck, mitAst.decls, 'MIT');
const censusGt = census(gtCheck, gtAst.decls, 'Georgia Tech');
write('census_mit.json', censusMit);
write('census_gt.json', censusGt);

// ------------------------------------------------------------------ 6. baselines
log('6. baselines');
function flatten(e, op) {
  const atoms = [];
  walk(e, (a) => atoms.push(a));
  return atoms.length === 1 ? atoms[0] : { kind: op, items: atoms };
}
function baselineModel(decls, op) {
  const ds = decls.map((d) => (d.kind === 'course' ? { ...d, needs: d.needs && flatten(d.needs, op), with: d.with && flatten(d.with, op) } : d));
  return buildModel(ds);
}
function compareBaseline(res, decls, hs, op) {
  const m = res.model;
  const b = baselineModel(decls, op);
  const treeReach = reach(m, []);
  const baseReach = reach(b, []);
  const withReq = m.order.filter((c) => m.courses.get(c).needs || m.courses.get(c).with);
  const differ = withReq.filter((c) => treeReach.has(c) !== baseReach.has(c));
  const structural = withReq.filter((c) => { const n = m.courses.get(c).needs; let k = 0; walk(n, () => k++); return k > 1; });
  let checks = 0, disagree = 0;
  for (const h of hs) {
    for (const code of withReq) {
      checks++;
      if (canTake(m, code, h.taken, h.concurrent, h.permitted) !== canTake(b, code, h.taken, h.concurrent, h.permitted)) disagree++;
    }
  }
  return {
    coursesWithRequirements: withReq.length, coursesWithMultiAtomRequirements: structural.length,
    reachableFromEmpty: { tree: withReq.filter((c) => treeReach.has(c)).length, baseline: withReq.filter((c) => baseReach.has(c)).length },
    reachabilityDisagreements: differ.length,
    reachabilityDisagreementRate: +(differ.length / withReq.length).toFixed(4),
    examples: differ.slice(0, 12).map((c) => ({ course: c, tree: treeReach.has(c), baseline: baseReach.has(c), needs: m.courses.get(c).needs ? printExpr(m.courses.get(c).needs) : null })),
    historyChecks: checks, historyDisagreements: disagree, historyDisagreementRate: +(disagree / checks).toFixed(4),
  };
}
write('baselines.json', {
  note: 'Baseline A reads every listed atom of a requirement as required (all-AND); baseline B as alternatives (all-OR). Same catalogs, same semantics otherwise (groups, permission = false). History checks reuse the differential-test histories.',
  mit: { allAnd: compareBaseline(mitCheck, mitAst.decls, diffMit.histories_, 'and'), allOr: compareBaseline(mitCheck, mitAst.decls, diffMit.histories_, 'or') },
  gt: { allAnd: compareBaseline(gtCheck, gtAst.decls, diffGt.histories_, 'and'), allOr: compareBaseline(gtCheck, gtAst.decls, diffGt.histories_, 'or') },
  preliminaryPythonExperiment: { mit: { allAndDiffers: 1365, allOrDiffers: 123, of: 4012, note: 'exp1_prereq.py treated GIR as always satisfied and coreqs as separate; not directly comparable' } },
});

// ------------------------------------------------------------------ 7. timing
log('7. timing');
function timeIt(text, name) {
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const ast = parse(text, name);
    const t1 = performance.now();
    const res = check(ast.decls);
    const t2 = performance.now();
    const js = compileJS(res.model);
    const t3 = performance.now();
    runs.push({ parse: t1 - t0, check: t2 - t1, compile: t3 - t2, total: t3 - t0, jsBytes: js.length });
  }
  const med = (k) => +runs.map((x) => x[k]).sort((a, b) => a - b)[2].toFixed(1);
  return { runs: 5, medianMs: { parse: med('parse'), check: med('check'), compile: med('compile'), total: med('total') }, sourceBytes: Buffer.byteLength(text), allRunsMs: runs.map((x) => +x.total.toFixed(1)) };
}
write('timing.json', {
  machine: { node: process.version, platform: process.platform, arch: process.arch, note: 'author laptop (Apple Silicon); single process, warm JIT after the first run' },
  mit: timeIt(mitText, 'mit.req'),
  gt: timeIt(gtText, 'gt.req'),
});

// ------------------------------------------------------------------ summary
const summary = {
  coverage: { mit: `${coverage.mit.parsed}/${coverage.mit.requisiteStrings}`, gt: `${coverage.gt.parsed}/${coverage.gt.prerequisiteTrees}` },
  roundTrip: {
    mit: `${rtMit.requirementExpressionsEqual}/${rtMit.requirementExpressions} expressions, ${rtMit.declarationsEqual}/${rtMit.declarations} declarations`,
    gt: `${rtGt.requirementExpressionsEqual}/${rtGt.requirementExpressions} expressions, ${rtGt.declarationsEqual}/${rtGt.declarations} declarations`,
    property: `${propOk}/${PROP_N} random programs`,
  },
  differential: { checks: diffMit.checks + diffGt.checks, mismatches: diffMit.mismatches + diffGt.mismatches },
};
write('summary.json', summary);
console.log(JSON.stringify(summary, null, 1));
