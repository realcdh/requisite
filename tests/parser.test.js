import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lex } from '../src/lexer.js';
import { parse, parseExpression } from '../src/parser.js';
import { stripSpans } from '../src/printer.js';

test('lexer: codes, numbers, words, strings, comments with spans', () => {
  const { tokens, comments, diagnostics } = lex('course 6.100A "Intro \\"Py\\""  # hi\n  units 12\n  needs MATH-2552');
  assert.equal(diagnostics.length, 0);
  assert.deepEqual(tokens.map((t) => [t.type, t.value]), [
    ['word', 'course'], ['code', '6.100A'], ['string', 'Intro "Py"'], ['word', 'units'], ['number', '12'],
    ['word', 'needs'], ['code', 'MATH-2552'], ['eof', null],
  ]);
  assert.deepEqual(tokens[1].start, { offset: 7, line: 1, col: 8 });
  assert.deepEqual(tokens[4].start, { offset: 43, line: 2, col: 9 });
  assert.equal(comments.length, 1);
  assert.equal(comments[0].text, '# hi');
});

test('lexer: odd MIT and GT codes are single tokens', () => {
  for (const c of ['21G.451', 'CC.A10', '18.C06', '10.UAR', 'GIR.PHY1', 'MATH-15X1', 'CS-1301R', '6.100A']) {
    const { tokens } = lex(c);
    assert.equal(tokens[0].type, 'code', c);
    assert.equal(tokens[0].value, c);
  }
});

test('lexer: bad character and unterminated string are reported, lexing continues', () => {
  const { tokens, diagnostics } = lex('course 6.1 "abc\n@ units 3');
  assert.deepEqual(diagnostics.map((d) => d.code), ['E101', 'E100']);
  assert.ok(tokens.some((t) => t.value === 'units'));
});

test('parser: and binds tighter than or; parentheses override', () => {
  const e = stripSpans(parseExpression('A.1 or B.1 and C.1'));
  assert.deepEqual(e, { kind: 'or', items: [{ kind: 'ref', name: 'A.1' }, { kind: 'and', items: [{ kind: 'ref', name: 'B.1' }, { kind: 'ref', name: 'C.1' }] }] });
  const f = stripSpans(parseExpression('(A.1 or B.1) and C.1'));
  assert.equal(f.kind, 'and');
  assert.equal(f.items[0].kind, 'or');
});

test('parser: n-ary operators, nesting is preserved', () => {
  const e = stripSpans(parseExpression('A.1 and (B.1 and C.1) and D.1'));
  assert.equal(e.items.length, 3);
  assert.equal(e.items[1].kind, 'and');
});

test('parser: atoms — grade, inline with, credit, permission, note', () => {
  const e = stripSpans(parseExpression('MATH-1551 grade C or with 6.1200 or credit MATH-1X51 grade T or permission or note "one philosophy subject"'));
  assert.deepEqual(e.items, [
    { kind: 'ref', name: 'MATH-1551', grade: 'C' },
    { kind: 'co', name: '6.1200' },
    { kind: 'credit', name: 'MATH-1X51', grade: 'T' },
    { kind: 'permission' },
    { kind: 'note', text: 'one philosophy subject' },
  ]);
});

test('parser: full course, plan and ask declarations', () => {
  const ast = parse(`catalog "MIT"
group GIR.PHY1 = 8.01 or 8.011
course 6.1210 "Algorithms"
  needs 6.100A and (6.1200 or 6.120A)
  with 6.1200
  offered fall spring
  units 12
  was 6.006, 6.0060
  retired spring 2030
plan "me"
  start fall 2026
  have 6.100A, 18.01 grade B
  want 6.1210 by spring 2028
  load 48 units
  terms fall spring summer
ask can 6.1210 given 6.100A`);
  assert.equal(ast.diagnostics.length, 0);
  const [cat, grp, course, plan, ask] = stripSpans(ast.decls);
  assert.equal(cat.name, 'MIT');
  assert.equal(grp.expr.kind, 'or');
  assert.deepEqual(course.offered, ['fall', 'spring']);
  assert.equal(course.units, 12);
  assert.deepEqual(course.was, [{ code: '6.006' }, { code: '6.0060' }]);
  assert.deepEqual(course.retired, { season: 'spring', year: 2030 });
  assert.equal(plan.load, 48); assert.equal(plan.loadUnits, true);
  assert.deepEqual(plan.terms, ['fall', 'spring', 'summer']);
  assert.deepEqual(plan.have[1], { code: '18.01', grade: 'B' });
  assert.deepEqual(plan.by, { season: 'spring', year: 2028 });
  assert.equal(ask.op, 'can');
});

test('parser: fractional units (Georgia Tech 1.5-credit courses)', () => {
  const ast = parse('course CHEM-1100 "x"\n  units 1.5');
  assert.equal(ast.diagnostics.length, 0);
  assert.equal(ast.decls[0].units, 1.5);
});

test('parser: error recovery reports several errors in one file', () => {
  const ast = parse(`course 6.1 "x"
  needs 6.2 and and 6.3
  offered fall winter
course 6.4 "y"
  needs (6.1 or 6.2
course MATH 2552
group G = A.1
course 6.5 "z"
  needs 6.1 6.2
course 6.6 "ok"
  needs 6.5`);
  const lines = ast.diagnostics.map((d) => d.span.start.line);
  assert.deepEqual(lines, [2, 3, 5, 6, 7, 9]);
  // the declarations after the errors are still parsed
  assert.ok(ast.decls.some((d) => d.code === '6.6' && d.needs && d.needs.name === '6.5'));
  // hints
  const byLine = Object.fromEntries(ast.diagnostics.map((d) => [d.span.start.line, d]));
  assert.match(byLine[3].hint, /not a term/);
  assert.match(ast.diagnostics.find((d) => d.span.start.line === 6).hint, /MATH-2552/);
  assert.match(byLine[9].hint, /'and' or 'or'/);
});

test('parser: missing ) is reported at the right place', () => {
  const ast = parse('course 6.4 "y"\n  needs (6.1 or 6.2\ncourse 6.5 "z"');
  assert.equal(ast.diagnostics.length, 1);
  assert.match(ast.diagnostics[0].message, /expected '\)' to close the '\(' at line 2:9/);
  assert.equal(ast.decls.length, 2);
});

test('parser: duplicate clause and uppercase operators', () => {
  let ast = parse('course 6.4 "y"\n  needs 6.1\n  needs 6.2');
  assert.match(ast.diagnostics[0].message, /duplicate 'needs' clause/);
  ast = parse('course 6.4 "y"\n  needs 6.1 AND 6.2');
  assert.ok(ast.diagnostics.length >= 1);
});
