import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '../src/parser.js';
import { print, stripSpans, printExpr } from '../src/printer.js';
import { rng, randomProgram, randomExpr } from '../scripts/lib/gen.js';

const EXAMPLES = ['tour', 'my_plan', 'gt_sample'].map((n) => new URL(`../examples/${n}.req`, import.meta.url));

test('fmt is idempotent and the examples are already canonical', () => {
  for (const f of EXAMPLES) {
    const src = fs.readFileSync(f, 'utf8');
    const once = print(parse(src));
    assert.equal(print(parse(once)), once, f.pathname);
    assert.equal(once, src, `${f.pathname} is not in canonical form`);
  }
});

test('comments survive formatting (leading, trailing, inside a course, at the end)', () => {
  const src = '# top\ncatalog "X"\ncourse 6.1 "a"  # trailing\n  # before needs\n  needs 6.2 and\n    6.3  # inside a wrapped expression\n  units 3\n# the end\n';
  const out = print(parse(src));
  for (const c of ['# top', '# trailing', '# before needs', '# inside a wrapped expression', '# the end']) assert.ok(out.includes(c), c);
  assert.equal(print(parse(out)), out);
});

test('canonical form parenthesises mixed operators and keeps nesting', () => {
  const src = 'group A.A = A.1 or B.1 and C.1\ngroup B.B = A.1 and (B.1 and C.1)\n';
  assert.equal(print(parse(src)), 'group A.A = A.1 or (B.1 and C.1)\ngroup B.B = A.1 and (B.1 and C.1)\n');
});

test('strings with quotes, backslashes and unicode round-trip', () => {
  const src = 'course 6.1 "He said \\"hi\\" \\\\ 한국어"\n  needs note "a \\"quoted\\" note"\n';
  const ast = parse(src);
  assert.equal(ast.decls[0].title, 'He said "hi" \\ 한국어');
  assert.equal(print(ast), src);
});

test('property: 3,000 random programs print -> parse to the same AST (seeded)', () => {
  const r = rng(7);
  for (let i = 0; i < 3000; i++) {
    const decls = randomProgram(r);
    const text = print({ decls, comments: [] });
    const back = parse(text);
    assert.equal(back.diagnostics.length, 0, `parse errors for:\n${text}\n${JSON.stringify(back.diagnostics)}`);
    assert.deepStrictEqual(stripSpans(back.decls), decls, text);
  }
});

test('property: random expressions print -> parse equal', () => {
  const r = rng(11);
  for (let i = 0; i < 2000; i++) {
    const e = randomExpr(r, 4);
    const back = parse(`group X.X = ${printExpr(e)}`);
    assert.deepStrictEqual(stripSpans(back.decls[0].expr), e);
  }
});
