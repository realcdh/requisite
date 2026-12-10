import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExpression } from '../src/parser.js';
import { simplify } from '../src/simplify.js';
import { printExpr } from '../src/printer.js';
import { buildModel } from '../src/model.js';
import { evalReq } from '../src/interp.js';
import { rng, randomExpr } from '../scripts/lib/gen.js';

const s = (src) => printExpr(simplify(parseExpression(src)).expr);

test('absorption, duplicates and flattening', () => {
  assert.equal(s('A.1 or (A.1 and B.1)'), 'A.1');
  assert.equal(s('A.1 and (A.1 or B.1)'), 'A.1');
  assert.equal(s('A.1 or A.1 or B.1'), 'A.1 or B.1');
  assert.equal(s('A.1 and (B.1 and C.1)'), 'A.1 and B.1 and C.1');
  assert.equal(s('(A.1 and B.1) or (B.1 and A.1 and C.1)'), 'A.1 and B.1');
  assert.equal(s('A.1 or B.1'), 'A.1 or B.1');
});

test('findings name what was removed', () => {
  const { findings } = simplify(parseExpression('6.1 or (6.1 and 6.3) or 6.1'));
  assert.deepEqual(findings.map((f) => f.kind).sort(), ['absorbed', 'duplicate']);
});

test('property: simplification preserves meaning on 3,000 random expressions x 20 assignments', () => {
  const r = rng(3);
  const m = buildModel([]);
  const codes = ['A.1', 'A.2', 'A.3', 'B.1', 'B.2'];
  for (let i = 0; i < 3000; i++) {
    const e = randomExpr(r, 4, codes);
    const t = simplify(e).expr;
    for (let k = 0; k < 20; k++) {
      const taken = new Set(codes.filter(() => r.chance(0.5)));
      const conc = new Set(codes.filter(() => r.chance(0.2)));
      const ctx = { taken, conc, permitted: r.chance(0.5), co: false };
      assert.equal(evalReq(m, t, ctx), evalReq(m, e, ctx), printExpr(e));
    }
  }
});
