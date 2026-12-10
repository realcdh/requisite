import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, solvePlan, runAsk, reach, unlock } from '../src/index.js';

const model = (src) => analyze(src, 'p.req').model;
const plan = (src) => { const m = model(src); return solvePlan(m, m.plans[0]); };
const termOf = (res, code) => res.terms.findIndex((t) => t.courses.some((c) => c.code === code));

const CHAIN = `
course A.1 "a"
  offered fall spring
course B.1 "b"
  needs A.1
  offered spring
course C.1 "c"
  needs B.1
  offered fall spring
`;

test('plan: prerequisites come first and offered terms are honoured', () => {
  const r = plan(CHAIN + 'plan "p"\n  start fall 2026\n  want C.1\n  load 4');
  assert.deepEqual(r.terms.map((t) => `${t.season} ${t.year}: ${t.courses.map((c) => c.code).join(' ')}`),
    ['fall 2026: A.1', 'spring 2027: B.1', 'fall 2027: C.1']);
  assert.deepEqual(r.problems, []);
});

test('plan: load cap per term (courses and units)', () => {
  const src = 'course A.1 "a"\n  units 12\ncourse A.2 "b"\n  units 12\ncourse A.3 "c"\n  units 12\ncourse Z.1 "z"\n  needs A.1 and A.2 and A.3\n';
  let r = plan(src + 'plan "p"\n  start fall 2026\n  want Z.1\n  load 2');
  assert.deepEqual(r.terms.map((t) => t.courses.length), [2, 1, 1]);
  r = plan(src + 'plan "p"\n  start fall 2026\n  want Z.1\n  load 36 units');
  assert.deepEqual(r.terms.map((t) => t.courses.length), [3, 1]);
});

test('plan: corequisites are scheduled in the same term', () => {
  const src = 'course L.1 "lecture"\n  with L.2\ncourse L.2 "lab"\n  with L.1\ncourse Z.1 "z"\n  needs L.1\n';
  const r = plan(src + 'plan "p"\n  start fall 2026\n  want Z.1\n  load 2');
  assert.equal(termOf(r, 'L.1'), 0);
  assert.equal(termOf(r, 'L.2'), 0);
  assert.equal(termOf(r, 'Z.1'), 1);
});

test('plan: cheapest OR branch, with prerequisites shared between wanted courses', () => {
  const src = `
course S.1 "shared"
course P.1 "p"
course P.2 "p2"
  needs P.1
course W.1 "w1"
  needs S.1 or P.2
course W.2 "w2"
  needs S.1
plan "p"
  start fall 2026
  want W.1, W.2
  load 4`;
  const r = plan(src);
  assert.deepEqual(r.added.sort(), ['S.1']);
});

test('plan: deadline missed and never-offered course are reported', () => {
  let r = plan(CHAIN + 'plan "p"\n  start fall 2026\n  want C.1 by spring 2027\n  load 4');
  assert.equal(r.deadlineMet, false);
  r = plan('course N.1 "never"\n  offered none\ncourse Z.1 "z"\n  needs N.1\nplan "p"\n  start fall 2026\n  want Z.1');
  assert.ok(r.problems.some((p) => /never offered/.test(p.reason)));
});

test('plan: permission is a last resort and is reported', () => {
  const r = plan('course A.1 "a"\ncourse Z.1 "z"\n  needs A.1 or permission\ncourse Y.1 "y"\n  needs permission\nplan "p"\n  start fall 2026\n  want Z.1, Y.1');
  assert.ok(r.added.includes('A.1'));
  assert.deepEqual(r.permissionNeeded, ['Y.1']);
});

test('plan: have counts, grades are checked', () => {
  const src = 'course A.1 "a"\ncourse B.1 "b"\n  needs A.1 grade C\n';
  const m = model(src + 'ask can B.1 given A.1 grade D\nask can B.1 given A.1 grade B\nask can B.1 given A.1');
  assert.deepEqual(m.asks.map((a) => runAsk(m, a).answer), [false, true, true]);
});

test('ask unlock / path, reach fixpoint', () => {
  const m = model(CHAIN);
  assert.deepEqual(unlock(m, 'A.1', new Set()), ['B.1']);
  assert.deepEqual([...reach(m, [])].sort(), ['A.1', 'B.1', 'C.1']);
  const path = runAsk(m, { op: 'path', code: 'C.1', given: [] });
  assert.deepEqual(path.courses, ['A.1', 'B.1', 'C.1']);
});
