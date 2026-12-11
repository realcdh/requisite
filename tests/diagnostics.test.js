// Golden tests: every diagnostic code is produced by a tiny .req program.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, CODES } from '../src/index.js';

const files = { 'cat.req': 'course 1.1 "one"\n' };
const resolve = (p) => (files[p] ? { file: p, text: files[p] } : null);
const codesOf = (src) => analyze(src, 'main.req', resolve).diagnostics.map((d) => d.code);
const diag = (src, code) => analyze(src, 'main.req', resolve).diagnostics.find((d) => d.code === code);

const GOLDEN = {
  E100: 'course 6.1 "a"\n  units 3 @',
  E101: 'course 6.1 "abc',
  E110: 'course 6.1 "a"\n  needs 6.2 and',
  E120: 'use "nope.req"',
  E201: 'course 6.1 "a"\ncourse 6.2 "b"\n  needs 6.1 and 6.9',
  W202: 'course 6.1 "a"\ncourse 6.2 "b"\n  needs 6.1 or 6.9',
  E203: 'course 6.100A "a"\n  was 6.0001\ncourse 6.2 "b"\n  needs 6.0001',
  E210: 'course 21G.451 "German I"\n  needs 21G.451 or permission',
  E211: 'course 9.A "a"\n  needs 9.B\ncourse 9.B "b"\n  needs 9.A',
  E212: 'course 6.1 "a"\ncourse 6.1 "again"',
  E221: 'course 6.2 "b"\n  needs 6.9',
  I222: 'course 6.2 "b"\n  needs permission',
  W230: 'course 6.1 "a"\ncourse 6.3 "c"\ncourse 6.2 "b"\n  needs 6.1 or (6.1 and 6.3)',
  W231: 'course 6.1 "a"\ncourse 6.2 "b"\n  needs 6.1 or 6.1',
  W240: 'course 6.1 "a"\n  offered none\ncourse 6.2 "b"\n  needs 6.1',
  W241: 'course 6.1 "a"\n  retired spring 2019\ncourse 6.2 "b"\n  needs 6.1',
  E250: 'course 6.1 "a"\nplan "p"\n  want 6.9',
  E270: 'course 6.1 "a"\ndegree D-1\n  require 6.1 and 6.9',
  W271: 'course 6.1 "a"\ndegree D-1\n  require 1 of (6.1, 6.9)',
  W272: 'course 6.1 "a"\n  retired spring 2024\ndegree D-1\n  require 6.1',
  E273: 'course 6.1 "a"\n  needs 6.0\ndegree D-1\n  require 6.1',
  I274: 'course 6.1 "a"\n  needs permission\ndegree D-1\n  require 6.1',
  E275: 'course 6.1 "a"\ncourse 6.2 "b"\ndegree D-1\n  require 3 of (6.1, 6.2)',
  E276: 'course 6.1 "a"\n  units 12\ncourse 6.2 "b"\n  units 6\ndegree D-1\n  require units 24 from (6.1, 6.2)',
  W277: 'course 6.1 "a"\ncourse 6.2 "b"\ncourse 6.3 "c"\ndegree D-1\n  require 2 of ((6.1 or 6.2), (6.1 or 6.3))',
};

test('every documented code has a golden test', () => {
  const runtime = new Set(['E260', 'W261']); // produced by the plan solver, tested in plan.test.js
  for (const code of Object.keys(CODES)) if (!runtime.has(code)) assert.ok(GOLDEN[code], `missing golden test for ${code}`);
});

for (const [code, src] of Object.entries(GOLDEN)) {
  test(`golden ${code}: ${CODES[code]}`, () => {
    assert.ok(codesOf(src).includes(code), `expected ${code}, got ${codesOf(src).join(', ')}`);
  });
}

test('clean program has no diagnostics', () => {
  assert.deepEqual(codesOf('course 6.1 "a"\ncourse 6.2 "b"\n  needs 6.1\n  offered fall'), []);
});

test('E203 hint and quick fix name the new number', () => {
  const d = diag(GOLDEN.E203, 'E203');
  assert.match(d.message, /renumbered — did you mean 6\.100A \(was 6\.0001\)\?/);
  assert.equal(d.fix.replacement, '6.100A');
  assert.equal(d.severity, 'error');
});

test('E203 inside an OR with a live branch is only a warning', () => {
  const d = diag('course 6.100A "a"\n  was 6.0001\ncourse 6.3 "c"\ncourse 6.2 "b"\n  needs 6.0001 or 6.3', 'E203');
  assert.equal(d.severity, 'warning');
});

test('E201 suggests the nearest code in the same department', () => {
  const d = diag('course 6.1200 "a"\ncourse 6.2 "b"\n  needs 6.1201', 'E201');
  assert.match(d.hint, /6\.1200/);
});

test('W202 vs E201: an unknown code next to permission is blocking, not dead', () => {
  const codes = codesOf('course 6.2 "b"\n  needs 6.9 or permission');
  assert.ok(codes.includes('E201'));
  assert.ok(!codes.includes('W202'));
});

test('E211 prints the cycle path, including prerequisite/corequisite contradictions', () => {
  assert.match(diag(GOLDEN.E211, 'E211').message, /9\.A needs 9\.B; 9\.B needs 9\.A/);
  const d = diag('course 6.C01 "x"\n  with 1.C01\ncourse 1.C01 "y"\n  needs 6.C01', 'E211');
  assert.match(d.message, /1\.C01 needs 6\.C01; 6\.C01 with 1\.C01/);
  // corequisites alone may point at each other
  assert.ok(!codesOf('course 6.1 "x"\n  with 6.2\ncourse 6.2 "y"\n  with 6.1').includes('E211'));
});

test('E221 names the blocking atom through a chain', () => {
  const d = diag('course 6.1 "a"\n  needs 6.0\ncourse 6.2 "b"\n  needs 6.1', 'E221');
  assert.ok(d);
  const e = analyze('course 6.1 "a"\n  needs 6.0\ncourse 6.2 "b"\n  needs 6.1', 'main.req').diagnostics.filter((x) => x.code === 'E221');
  const second = e.find((x) => x.subject === '6.2');
  assert.match(second.message, /6\.2 needs 6\.1 needs 6\.0 — 6\.0 is not in the catalog/);
  assert.deepEqual(second.blocker.chain, ['6.1']);
});

test('diagnostics in a retired course are downgraded to notes', () => {
  const d = diag('course 6.2 "b"\n  needs 6.9\n  retired fall 2020', 'E201');
  assert.equal(d.severity, 'info');
  assert.match(d.message, /retired course 6\.2/);
});

test('diagnostics from used files are hidden unless asked for', () => {
  const src = 'use "cat.req"\ncourse 6.2 "b"\n  needs 1.1';
  assert.deepEqual(codesOf(src), []);
  const r = analyze(src, 'main.req', resolve);
  assert.equal(r.model.courses.size, 2);
});
