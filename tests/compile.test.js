// Differential test (small N): compiled JS module vs interpreter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { analyze, compileJS, loadCompiled, canTake } from '../src/index.js';
import { buildModel } from '../src/model.js';
import { rng, randomExpr, randomHistories } from '../scripts/lib/gen.js';

async function differential(m, r, histories) {
  const mod = await loadCompiled(compileJS(m));
  let checks = 0;
  for (const h of histories) {
    for (const code of [...m.order, 'NOT.ACOURSE']) {
      const a = canTake(m, code, h.taken, h.concurrent, h.permitted);
      const b = mod.canTake(code, h.taken, h.concurrent, h.permitted);
      assert.equal(b, a, `${code} with ${JSON.stringify([...h.taken])}`);
      checks++;
    }
  }
  return checks;
}

test('compiled module is standalone source (no imports, no eval)', () => {
  const r = analyze(fs.readFileSync(new URL('../examples/tour.req', import.meta.url), 'utf8'), 'tour.req');
  const js = compileJS(r.model);
  assert.ok(!/\bimport\b/.test(js));
  assert.ok(!/\beval\b|new Function/.test(js));
  assert.match(js, /export function canTake/);
});

test('differential: examples x 200 seeded histories', async () => {
  for (const n of ['tour', 'gt_sample', 'errors_demo']) {
    const src = fs.readFileSync(new URL(`../examples/${n}.req`, import.meta.url), 'utf8');
    const { model } = analyze(src, `${n}.req`);
    const r = rng(42);
    const checks = await differential(model, r, randomHistories(model, canTake, r, 200, { maxSize: 12 }));
    assert.ok(checks > 1000);
  }
});

test('differential: random catalogs with groups (including a cyclic group) x histories', async () => {
  const r = rng(5);
  for (let k = 0; k < 30; k++) {
    const codes = Array.from({ length: 12 }, (_, i) => `C.${i}`);
    const decls = [
      { kind: 'group', name: 'G.A', expr: randomExpr(r, 2, codes) },
      { kind: 'group', name: 'G.B', expr: { kind: 'or', items: [{ kind: 'ref', name: 'G.C' }, { kind: 'ref', name: 'C.1' }] } },
      { kind: 'group', name: 'G.C', expr: { kind: 'and', items: [{ kind: 'ref', name: 'G.B' }, { kind: 'ref', name: 'C.2' }] } },
    ];
    const pool = [...codes, 'G.A', 'G.B', 'X.9'];
    for (const c of codes) {
      decls.push({ kind: 'course', code: c, title: null, needs: r.chance(0.8) ? randomExpr(r, 3, pool) : null, with: r.chance(0.2) ? randomExpr(r, 1, pool) : null, offered: null, units: null, was: [], retired: null });
    }
    const m = buildModel(decls);
    assert.ok(m.badGroups.has('G.B'));
    await differential(m, r, randomHistories(m, canTake, r, 40, { maxSize: 8 }));
  }
});
