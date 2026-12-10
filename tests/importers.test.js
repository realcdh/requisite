import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFireRoad, importMIT } from '../importers/mit.js';
import { importGT } from '../importers/gt.js';
import { printExpr } from '../src/printer.js';

const fr = (s) => printExpr(parseFireRoad(s));

test('FireRoad: , is and, / is or, parentheses, GIR', () => {
  assert.equal(fr('GIR:CAL1, ((6.100A, 6.100B)/(6.100L, 16.C20))'), 'GIR.CAL1 and ((6.100A and 6.100B) or (6.100L and 16.C20))');
  assert.equal(fr("7.03/7.05/''permission of instructor''"), '7.03 or 7.05 or permission');
});

test('FireRoad: mixed , and / at one level — / binds tighter', () => {
  assert.equal(fr('6.1, 6.2/6.3'), '6.1 and (6.2 or 6.3)');
});

test('FireRoad: prose, Coreq:, Prereq:, uppercase AND, bare permission', () => {
  assert.equal(fr("1.101, (GIR:PHY2/''Coreq: 1.060'')"), '1.101 and (GIR.PHY2 or with 1.060)');
  assert.equal(fr("''Prereq: 10.213''/10.40/(5.601 AND 5.602)"), '10.213 or 10.40 or (5.601 and 5.602)');
  assert.equal(fr('15.401, permission of instructor'), '15.401 and permission');
  assert.equal(fr("''One philosophy subject''"), 'note "One philosophy subject"');
});

test('FireRoad: unparseable strings fail (and are kept as notes by importMIT)', () => {
  assert.throws(() => parseFireRoad('8.044 recommended but not necessary'));
  const r = importMIT([{ subject_id: '8.593', title: 't', prerequisites: '8.044 recommended but not necessary', offered_fall: true, total_units: 12 }]);
  assert.equal(r.failures.length, 1);
  assert.equal(r.decls[1].needs.kind, 'note');
});

test('importMIT: old_id -> was, historical -> retired, offered flags, GIR groups', () => {
  const r = importMIT([
    { subject_id: '6.100A', title: 'Py', old_id: '6.0001', offered_fall: true, total_units: 6 },
    { subject_id: '18.01', title: 'Calc', gir_attribute: 'CAL1', offered_fall: true, offered_spring: true, total_units: 12 },
    { subject_id: '6.402', title: 'Old', prerequisites: 'GIR:CAL1, 6.0001', is_historical: true, source_semester: 'fall-2021', total_units: 6 },
  ]);
  const byCode = Object.fromEntries(r.decls.filter((d) => d.kind === 'course').map((d) => [d.code, d]));
  assert.deepEqual(byCode['6.100A'].was, [{ code: '6.0001' }]);
  assert.deepEqual(byCode['6.402'].retired, { season: 'fall', year: 2021 });
  assert.deepEqual(byCode['6.402'].offered, []);
  assert.deepEqual(byCode['18.01'].offered, ['fall', 'spring']);
  assert.ok(r.decls.some((d) => d.kind === 'group' && d.name === 'GIR.CAL1'));
});

test('importGT: trees, grades, placeholders, union of terms, offered seasons, units', () => {
  const sec = (h) => ({ A: ['1', [], h, 0, 0, [], -1, 't', []] });
  const r = importGT([
    { term: '202508', courses: { 'MATH 1552': ['Integral', sec(4), ['or', { id: 'MATH 1551', grade: 'D' }, { id: 'MATH 1X51', grade: 'T' }]] } },
    { term: '202602', courses: {
      'MATH 1552': ['Integral Calculus', sec(4), ['or', { id: 'MATH 1551', grade: 'D' }, { id: 'MATH 1X51', grade: 'T' }]],
      'CS 3510': ['Algorithms', sec(3), ['and', ['or', { id: 'CS 2050', grade: 'C' }], { id: 'CS 1332' }]],
      'CHEM 1100': ['Lab', sec(1.5), []],
    } },
  ]);
  const byCode = Object.fromEntries(r.decls.filter((d) => d.kind === 'course').map((d) => [d.code, d]));
  assert.equal(printExpr(byCode['MATH-1552'].needs), 'MATH-1551 grade D or credit MATH-1X51 grade T');
  assert.equal(byCode['MATH-1552'].title, 'Integral Calculus');
  assert.deepEqual(byCode['MATH-1552'].offered, ['fall', 'spring']);
  assert.equal(printExpr(byCode['CS-3510'].needs), 'CS-2050 grade C and CS-1332');
  assert.equal(byCode['CHEM-1100'].units, 1.5);
  assert.equal(r.stats.placeholderCodes, 1);
});
