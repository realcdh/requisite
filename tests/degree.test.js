// Degree requirements: `degree` declarations, `N of`, `units N from`, audit (interpreter and
// compiled module), the checker's E27x codes, printing, and the imported FireRoad lists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse, analyze, print, printExpr, stripSpans, audit, runAsk, canTake, compileJS, loadCompiled, formatAnswer } from '../src/index.js';
import { creditDistinct } from '../src/interp.js';
import { importFireRoadReqs } from '../importers/fireroad_reqs.js';
import { check } from '../src/check.js';
import { rng, randomExpr, randomDegree, randomProgram } from '../scripts/lib/gen.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CAT = `
course 6.1 "a"
  units 12
course 6.2 "b"
  needs 6.1
  units 12
course 6.3 "c"
  units 6
course 6.4 "d"
  needs 2 of (6.1, 6.2, 6.3)
  units 12
group G.X = 6.2 or 6.3
degree D-1 "Demo"
  require "Core" 6.1
  require "Two" 2 of (6.2, 6.3, G.X, 6.4)
  require "Units" units 24 from (6.1, 6.3, (6.2 and 6.4))
`;
const model = (src) => analyze(src, 'd.req').model;
const codes = (src) => analyze(src, 'd.req').diagnostics.map((d) => d.code);

test('parse: degree lines with titles, N of and units N from (also inside needs)', () => {
  const ast = parse(CAT);
  assert.deepEqual(ast.diagnostics, []);
  const d = ast.decls.find((x) => x.kind === 'degree');
  assert.equal(d.code, 'D-1');
  assert.deepEqual(d.lines.map((l) => [l.title, l.expr.kind]), [['Core', 'ref'], ['Two', 'nof'], ['Units', 'units']]);
  assert.equal(d.lines[2].expr.n, 24);
  assert.deepEqual(stripSpans(ast.decls[3].needs), { kind: 'nof', n: 2, items: [{ kind: 'ref', name: '6.1' }, { kind: 'ref', name: '6.2' }, { kind: 'ref', name: '6.3' }] });
  assert.equal(parse('degree X-1\n  require units 1.5 from (6.1)').decls[0].lines[0].expr.n, 1.5);
});

test('parse: errors in counts are E110 with a useful message', () => {
  const msg = (src) => parse(src).diagnostics.map((d) => d.message + (d.hint ? ` | ${d.hint}` : '')).join('\n');
  assert.match(msg('degree X-1\n  require 2 (6.1, 6.2)'), /count needs 'of'/);
  assert.match(msg('degree X-1\n  require units 12 (6.1)'), /expected 'from'/);
  assert.match(msg('degree X-1\n  require 2 of (6.1 6.2)'), /expected ',' or '\)'.*separate options with ','/s);
  assert.match(msg('degree X-1\n  require 2 of 6.1, 6.2'), /expected '\(' and a list of options/);
  // recovery: the next line is still parsed
  const r = parse('degree X-1\n  require 2 of (6.1\n  require 6.2\ncourse 6.1 "a"');
  assert.equal(r.diagnostics.length, 1);
  assert.equal(r.decls.length, 2);
  assert.equal(r.decls[0].lines.length, 1);
});

test('print: canonical form round-trips and long lines wrap only between options', () => {
  const src = fs.readFileSync(path.join(ROOT, 'examples/degree.req'), 'utf8');
  assert.equal(print(parse(src)), src);
  const items = Array.from({ length: 40 }, (_, i) => ({ kind: 'ref', name: `6.${1000 + i}` }));
  const decl = { kind: 'degree', code: 'X-1', title: 'note "a, b"', lines: [{ title: null, expr: { kind: 'nof', n: 3, items: [...items, { kind: 'note', text: 'a, b, c' }] } }] };
  const text = print({ decls: [decl], comments: [] });
  assert.ok(text.split('\n').every((l) => l.length <= 100), text);
  assert.ok(text.includes('note "a, b, c"'));
  assert.deepStrictEqual(stripSpans(parse(text).decls), [decl]);
});

test('property: 2,000 random degrees and count expressions print -> parse to the same AST (seeded)', () => {
  const r = rng(2026);
  for (let i = 0; i < 2000; i++) {
    const decls = [...randomProgram(r), randomDegree(r, null, 'distinct')];
    const text = print({ decls, comments: [] });
    const back = parse(text);
    assert.equal(back.diagnostics.length, 0, `parse errors for:\n${text}`);
    assert.deepStrictEqual(stripSpans(back.decls), decls, text);
    assert.equal(print(back), text);
    const e = randomExpr(r, 4, null, 'distinct');
    assert.deepStrictEqual(stripSpans(parse(`group X.X = ${printExpr(e)}`).decls[0].expr), e);
  }
});

test('audit: met lines, subject and unit progress, what is still missing', () => {
  const m = model(CAT);
  const a = audit(m, 'D-1', new Set(['6.1', '6.3']));
  assert.equal(a.linesMet, 2);
  // 6.3 and G.X (= 6.2 or 6.3) are separate options: both count
  assert.deepEqual(a.lines.map((l) => [l.met, l.have, l.need, l.unit]), [[true, null, null, null], [true, 2, 2, 'subjects'], [false, 18, 24, 'units']]);
  assert.equal(printExpr(a.lines[2].missing), 'units 6 from ((6.2 and 6.4))');
  const b = audit(m, 'D-1', new Set(['6.1']));
  assert.equal(printExpr(b.lines[1].missing), '2 of (6.2, 6.3, G.X, 6.4)');
  assert.equal(printExpr(audit(m, 'D-1', new Set(['6.4'])).lines[1].missing), '1 of (6.2, 6.3, G.X)');
  const done = audit(m, 'D-1', new Set(['6.1', '6.2', '6.4']));
  assert.ok(done.met);
  assert.equal(done.lines[2].have, 36); // 6.1 + 6.2 + 6.4, each counted once
  assert.equal(audit(m, 'NOPE', new Set()), null);
});

test('N of inside needs: interpreter, planner and ask', () => {
  const m = model(CAT);
  assert.equal(canTake(m, '6.4', new Set(['6.1'])), false);
  assert.equal(canTake(m, '6.4', new Set(['6.1', '6.3'])), true);
  const ask = parse('ask can 6.4 given 6.3').decls[0];
  assert.match(formatAnswer(ask, runAsk(m, ask)), /still needs 1 of \(6\.1, 6\.2\)/);
  const p = runAsk(m, parse('ask path 6.4').decls[0]);
  assert.equal(p.courses.length, 3); // two of the three options, then 6.4
  assert.ok(canTake(m, '6.4', new Set(p.courses.filter((c) => c !== '6.4'))));
});

test('ask audit: report and E250 for an undeclared degree', () => {
  const m = model(CAT + 'ask audit D-1 given 6.1\n');
  const res = runAsk(m, m.asks[0]);
  assert.equal(res.answer, false);
  const text = formatAnswer(m.asks[0], res);
  assert.match(text, /\[x\] Core/);
  assert.match(text, /\[ \] Two \(0\/2 subjects\) — 2 more of: 6\.2, 6\.3, G\.X, 6\.4/);
  assert.match(text, /1 of 3 requirement lines met/);
  assert.ok(codes(CAT + 'ask audit D-9\n').includes('E250'));
});

test('checker: E270 blocking vs W271 dead option, renumbered hint, E273 vs I274', () => {
  assert.ok(codes('course 6.1 "a"\ndegree D-1\n  require 2 of (6.1, 6.9)').includes('E270'));
  assert.ok(!codes('course 6.1 "a"\ncourse 6.2 "b"\ndegree D-1\n  require 2 of (6.1, 6.2, 6.9)').includes('E270'));
  const d = analyze('course 6.100A "a"\n  was 6.0001\ndegree D-1\n  require 6.0001', 'd.req').diagnostics.find((x) => x.code === 'E270');
  assert.match(d.message, /renumbered: did you mean 6\.100A/);
  assert.equal(d.fix.replacement, '6.100A');
  // a line blocked by an unknown course is not also reported as unreachable
  assert.ok(!codes('degree D-1\n  require 6.9').includes('E273'));
  const e273 = analyze('course 6.1 "a"\n  needs 6.0\ncourse 6.2 "b"\ndegree D-1\n  require 2 of (6.1, 6.2)', 'd.req').diagnostics.find((x) => x.code === 'E273');
  assert.deepEqual(e273.blockers, ['6.1']);
  assert.ok(!codes('course 6.1 "a"\n  needs 6.0\ncourse 6.2 "b"\ndegree D-1\n  require 1 of (6.1, 6.2)').includes('E273'));
});

test('checker: counts are checked in needs too; clean degree has no diagnostics', () => {
  assert.ok(codes('course 6.1 "a"\ncourse 6.2 "b"\n  needs 2 of (6.1)').includes('E275'));
  assert.ok(codes('course 6.1 "a"\ncourse 6.2 "b"\n  needs units 6 from (6.1)').includes('E276'));
  assert.ok(codes('course 6.1 "a"\ncourse 6.2 "b"\ndegree D-1\n  require 2 of (6.1, 6.1, 6.2)').includes('W231'));
  assert.deepEqual(codes(CAT.replace('2 of (6.2, 6.3, G.X, 6.4)', '2 of (6.2, 6.3, 6.4)')), []);
});

// ---------------------------------------------------------------- compiled module vs interpreter
async function differential(m, histories) {
  const mod = await loadCompiled(compileJS(m));
  let checks = 0;
  for (const h of histories) {
    for (const code of [...m.degrees.keys(), 'NO.DEGREE']) {
      const a = audit(m, code, h.taken);
      const b = mod.audit(code, h.taken);
      if (a) for (const l of a.lines) delete l.missing;
      assert.deepEqual(b, a, `${code} with ${JSON.stringify([...h.taken])}`);
      checks++;
    }
    for (const code of m.order) {
      assert.equal(mod.canTake(code, h.taken, h.concurrent, h.permitted), canTake(m, code, h.taken, h.concurrent, h.permitted));
      checks++;
    }
  }
  return checks;
}

function randomHistory(r, pool) {
  const graded = r.chance(0.5);
  const taken = graded ? new Map() : new Set();
  for (const c of pool) if (r.chance(0.4)) graded ? taken.set(c, r.chance(0.6) ? r.pick(['A', 'B', 'C', 'D']) : null) : taken.add(c);
  const concurrent = new Set(pool.filter(() => r.chance(0.1)));
  return { taken, concurrent, permitted: r.chance(0.2) };
}

test('differential: random catalogs with counts in needs, with and degree lines x histories (seed 20261212)', async () => {
  const r = rng(20261212);
  let checks = 0;
  for (let k = 0; k < 80; k++) {
    const counts = k < 40 ? true : 'distinct';
    const codes = Array.from({ length: 10 }, (_, i) => `C.${i}`);
    const pool = [...codes, 'G.A', 'X.9'];
    const decls = [{ kind: 'group', name: 'G.A', expr: randomExpr(r, 2, codes, counts) }];
    for (const c of codes) {
      decls.push({ kind: 'course', code: c, title: null, needs: r.chance(0.6) ? randomExpr(r, 3, pool, counts) : null, with: r.chance(0.2) ? randomExpr(r, 2, pool, counts) : null, offered: null, units: r.chance(0.8) ? r.pick([3, 6, 9, 12, 1.5]) : null, was: [], retired: null });
    }
    decls.push(randomDegree(r, pool, counts), randomDegree(r, pool, counts));
    const m = analyze(print({ decls, comments: [] }), 'rand.req').model;
    const hs = Array.from({ length: 60 }, () => randomHistory(r, [...codes, 'X.9']));
    checks += await differential(m, hs);
  }
  assert.ok(checks > 40000, String(checks));
});

test('differential: examples/degree.req and the imported MIT lists x 100 histories', async () => {
  const r = rng(20261212);
  for (const f of ['examples/degree.req', 'catalogs/degrees/major6-3.req', 'catalogs/degrees/major6-4.req', 'catalogs/degrees/major12.req']) {
    const file = path.join(ROOT, f);
    const resolve = (p, from) => { const x = path.resolve(path.dirname(from), p); return { file: x, text: fs.readFileSync(x, 'utf8') }; };
    const m = analyze(fs.readFileSync(file, 'utf8'), file, resolve).model;
    const pool = [...new Set(m.degrees.values().next().value.lines.flatMap((l) => JSON.stringify(stripSpans(l.expr)).match(/"name":"[^"]+"/g) || []).map((s) => s.slice(8, -1)))];
    const hs = Array.from({ length: 100 }, () => randomHistory(r, pool));
    const mod = await loadCompiled(compileJS(m));
    for (const h of hs) {
      for (const code of m.degrees.keys()) {
        const a = audit(m, code, h.taken);
        for (const l of a.lines) delete l.missing;
        assert.deepEqual(mod.audit(code, h.taken), a);
      }
    }
  }
});

// ---------------------------------------------------------------- importer and real data
test('FireRoad requirements importer: exact and approximate translations', () => {
  const list = {
    'list-id': 'majorX.reql', title: 'Test',
    reqs: [
      { title: 'All', 'connection-type': 'all', reqs: [{ req: '6.1' }, { 'connection-type': 'any', reqs: [{ req: '6.2' }, { req: '6.3' }] }] },
      { title: 'Two', 'connection-type': 'any', threshold: { cutoff: 2, criterion: 'subjects', type: 'GTE' }, reqs: [{ req: '6.1' }, { req: '6.2' }, { req: '6.3' }] },
      { title: 'Units', 'connection-type': 'any', threshold: { cutoff: 24, criterion: 'units', type: 'GTE' }, reqs: [{ req: '6.1' }, { req: 'GIR:CAL1' }] },
      { title: 'Prose', req: 'One subject of at least 6 units', 'plain-string': true },
      { title: 'Typo', req: '6.C01.6.S052' },
      { title: 'Cats', 'connection-type': 'any', threshold: { cutoff: 2, criterion: 'subjects', type: 'GTE' }, 'distinct-threshold': { cutoff: 2, criterion: 'subjects', type: 'GTE' },
        reqs: [{ title: 'A', 'connection-type': 'any', reqs: [{ req: '6.1' }, { req: '6.2' }] }, { title: 'B', 'connection-type': 'any', reqs: [{ req: '6.2' }, { req: '6.3' }] }] },
    ],
  };
  const r = importFireRoadReqs(list);
  assert.equal(r.code, 'MIT.majorX');
  assert.deepEqual(r.decl.lines.map((l) => printExpr(l.expr)), [
    '6.1 and (6.2 or 6.3)', '2 of (6.1, 6.2, 6.3)', 'units 24 from (6.1, GIR.CAL1)', 'note "One subject of at least 6 units"', '6.C01.6.S052',
    '2 distinct of ((6.1 or 6.2), (6.2 or 6.3))',
  ]);
  assert.deepEqual(r.stats.malformedCodes, ['6.C01.6.S052']);
  assert.equal(r.approximations.length, 0);
  assert.deepEqual(r.readings, ['Cats']);
});

test('FireRoad requirements importer: optional parts, capped categories, nested categories', () => {
  const at = (type, cutoff) => ({ cutoff, criterion: 'subjects', type });
  const any = (threshold, ...reqs) => ({ 'connection-type': 'any', threshold, reqs: reqs.map((x) => (typeof x === 'string' ? { req: x } : x)) });
  const all = (threshold, ...reqs) => ({ ...any(threshold, ...reqs), 'connection-type': 'all' });
  const tr = (n) => { const r = importFireRoadReqs({ reqs: [n] }); return [printExpr(r.decl.lines[0].expr), r.approximations.length]; };
  assert.deepEqual(tr(any(at('GTE', 0), '6.1', '6.2')), ['0 of (6.1, 6.2)', 0]);
  assert.deepEqual(tr(all(undefined, '6.1', any(at('GTE', 0), '6.2', '6.3'))), ['6.1 and 0 of (6.2, 6.3)', 0]);
  assert.deepEqual(tr(all(at('GTE', 2), any(at('GTE', 1), '6.1', '6.2'), any(at('GTE', 0), '6.3', '6.4'))), ['2 of (6.1, 6.2, 6.3, 6.4) and 1 of ((6.1 or 6.2))', 0]);
  assert.deepEqual(tr(any(at('GTE', 2), '6.1', any(at('LTE', 1), '6.2', '6.3'))), ['2 of (6.1, (6.2 or 6.3))', 0]);
  assert.deepEqual(tr(any(at('LTE', 2), '6.1', '6.2', '6.3')), ['6.1 or 6.2 or 6.3', 1]);
  // "select any from at least 2 categories": GT 1, and no subject count of its own
  const cats = any(undefined, any(undefined, '6.1', '6.2'), any(undefined, '6.3', '6.4'), '6.5');
  assert.deepEqual(tr({ ...cats, 'distinct-threshold': at('GT', 1) }), ['2 of ((6.1 or 6.2), (6.3 or 6.4), 6.5)', 0]);
});

test('results/fireroad_diff*.json: exact lines agree with FireRoad read as worded', () => {
  for (const f of ['fireroad_diff.json', 'fireroad_diff_2026-12-23.json'])
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'results', f), 'utf8')).runs.asWorded.kinds.exact.differ, 0, f);
});

// ---------------------------------------------------------------- N distinct of
test('N distinct of: one course fills one option; audit, planner, checker', () => {
  const src = (e) => `course 6.1 "a"\ncourse 6.2 "b"\ncourse 6.3 "c"\ncourse 6.4 "d"\ndegree D-1\n  require ${e}\n`;
  const met = (e, ...taken) => audit(model(src(e)), 'D-1', new Set(taken)).met;
  const two = '((6.1 or 6.2), (6.1 or 6.3))';
  assert.equal(met(`2 of ${two}`, '6.1'), true);
  assert.equal(met(`2 distinct of ${two}`, '6.1'), false);
  assert.equal(met(`2 distinct of ${two}`, '6.1', '6.3'), true);
  assert.equal(met('2 distinct of (2 of (6.1, 6.2), (6.2 or 6.3))', '6.1', '6.2'), false, 'a nested count takes its own courses');
  assert.equal(met('2 distinct of (2 of (6.1, 6.2), (6.2 or 6.3))', '6.1', '6.2', '6.3'), true);
  const m = analyze(`${src(`2 distinct of ${two}`)}course 6.9 "z"\n  needs 2 distinct of ${two}\n`, 'd.req').model;
  assert.equal(runAsk(m, parse('ask path 6.9').decls[0]).courses.length, 3, 'two different courses, then 6.9');
  const aud = parse('ask audit D-1 given 6.1').decls[0];
  assert.match(formatAnswer(aud, runAsk(m, aud)), /1 more distinct of/);
  assert.deepEqual(codes(src(`3 distinct of ((6.1 or 6.2), (6.2 or 6.1), 6.1)`)).includes('E275'), true);
  assert.deepEqual(codes(src(`2 distinct of ${two}`)), []);
  assert.deepEqual(codes(src(`0 of ${two}`)), [], 'nothing to count twice');
  const d = analyze(src(`2 of ${two}`), 'd.req').diagnostics.find((x) => x.code === 'W277');
  const fixed = src(`2 of ${two}`).split('');
  fixed.splice(d.fix.span.start.offset, d.fix.span.end.offset - d.fix.span.start.offset, d.fix.replacement);
  assert.equal(fixed.join(''), src(`2 distinct of ${two}`), 'the quick fix writes valid source');
});

test('property: creditDistinct equals brute force on 3,000 random instances (seeded)', () => {
  const r = rng(20261223);
  const brute = ([x, ...rest], used = new Set()) => {
    if (!x) return 0;
    let best = brute(rest, used);
    const [cs, k] = x;
    const pick = (i, left, u) => {
      if (!left) { best = Math.max(best, 1 + brute(rest, u)); return; }
      for (; cs && i < cs.length; i++) if (!u.has(cs[i])) pick(i + 1, left - 1, new Set(u).add(cs[i]));
    };
    pick(0, k, used);
    return best;
  };
  for (let i = 0; i < 3000; i++) {
    const xs = Array.from({ length: 1 + r.int(5) }, () => [r.chance(0.1) ? null : ['a', 'b', 'c', 'd', 'e', 'f'].filter(() => r.chance(0.45)), r.chance(0.7) ? 1 : 2]);
    assert.equal(creditDistinct(xs), brute(xs), JSON.stringify(xs));
  }
});

test('imported MIT lists are canonical and check with the recorded counts', () => {
  const res = JSON.parse(fs.readFileSync(path.join(ROOT, 'results/degrees.json'), 'utf8'));
  for (const d of res.degrees) {
    const f = path.join(ROOT, d.file);
    const src = fs.readFileSync(f, 'utf8');
    assert.equal(print(parse(src)), src, d.file);
    const resolve = (p, from) => { const x = path.resolve(path.dirname(from), p); return { file: x, text: fs.readFileSync(x, 'utf8') }; };
    const diags = analyze(src, f, resolve).diagnostics;
    const byCode = {};
    for (const x of diags) byCode[x.code] = (byCode[x.code] || 0) + 1;
    assert.deepEqual(byCode, d.diagnostics, d.file);
  }
});

test('CLI: req audit prints a report and exits 1 while the degree is incomplete', () => {
  const run = (args) => { try { return { out: execFileSync('node', ['bin/req.js', ...args], { cwd: ROOT, encoding: 'utf8' }), code: 0 }; } catch (e) { return { out: e.stdout, code: e.status }; } };
  const a = run(['audit', 'examples/degree.req', '--given', '6.100A,6.1903,6.1200,18.06']);
  assert.equal(a.code, 1);
  assert.match(a.out, /\[ \] Communication-Intensive \(0\/2 subjects\)/);
  assert.match(a.out, /3 of 6 requirement lines met/);
  const all = '6.100A,6.1903,6.1200,18.06,6.1010,6.1210,6.1910,6.1800,6.1850,6.1020,6.1040,6.1060';
  const b = run(['audit', 'examples/degree.req', '--degree', '6-3', '--given', all, '--json']);
  assert.equal(b.code, 0);
  assert.equal(JSON.parse(b.out).met, true);
});

test('an unknown number that is equally close to several courses gets no replacement', () => {
  const src = (n) => `course 6.5310\ncourse 6.5350\ncourse 21G.401\ndegree X-1\n  require "L" 1 of (6.5310, ${n})\n`;
  const fixOf = (n) => check(parse(src(n), 't.req').decls).diagnostics.find((d) => d.code === 'W271').fix;
  assert.equal(fixOf('6.5370'), undefined);
  assert.equal(fixOf('21G.411').replacement, '21G.401');
});
