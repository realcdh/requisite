// Requirement simplifier: flatten nested same-operator nodes, drop duplicate operands and apply
// absorption:   A or (A and B)  ->  A        A and (A or B)  ->  A
// Each removal is reported, so the checker can warn about redundant alternatives (W230/W231).
// The simplified expression is logically equivalent to the input (tested on random ASTs).

import { printExpr, countHead } from './printer.js';

export function key(e) {
  if (e.kind === 'and' || e.kind === 'or') {
    return `${e.kind}(${e.items.map(key).sort().join(',')})`;
  }
  return printExpr(e);
}

function operandSet(e, op) {
  // the set of operand keys of e seen as an `op` node (an atom is a singleton)
  return e.kind === op ? new Set(e.items.map(key)) : new Set([key(e)]);
}

const isSubset = (a, b) => { for (const x of a) if (!b.has(x)) return false; return true; };

export function simplify(e, findings = []) {
  if (e && (e.kind === 'nof' || e.kind === 'units')) {
    // options are counted, so nothing is removed; a repeated option is still reported (W231)
    const items = e.items.map((c) => simplify(c, findings).expr);
    const seen = new Map();
    const op = e.kind === 'nof' ? countHead(e) : `units ${e.n} from`;
    for (const c of items) {
      const k = key(c);
      if (seen.has(k)) findings.push({ kind: 'duplicate', op, removed: c, by: seen.get(k) });
      else seen.set(k, c);
    }
    return { expr: { ...e, items }, findings };
  }
  if (!e || (e.kind !== 'and' && e.kind !== 'or')) return { expr: e, findings };
  const op = e.kind, dual = op === 'and' ? 'or' : 'and';
  // simplify children, flatten same-operator children
  let items = [];
  for (const c of e.items) {
    const s = simplify(c, findings).expr;
    if (s.kind === op) items.push(...s.items); else items.push(s);
  }
  // duplicates
  const seen = new Map();
  const unique = [];
  for (const c of items) {
    const k = key(c);
    if (seen.has(k)) { findings.push({ kind: 'duplicate', op, removed: c, by: seen.get(k) }); continue; }
    seen.set(k, c); unique.push(c);
  }
  items = unique;
  // absorption: in an OR, drop X when some other operand Y has conj(Y) a proper subset of conj(X)
  // (dually for AND with disjunct sets)
  const sets = items.map((c) => operandSet(c, dual));
  const keep = items.map(() => true);
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < items.length; j++) {
      if (i === j || !keep[j]) continue;
      if (sets[j].size < sets[i].size && isSubset(sets[j], sets[i])) {
        keep[i] = false;
        findings.push({ kind: 'absorbed', op, removed: items[i], by: items[j] });
        break;
      }
    }
  }
  items = items.filter((_, i) => keep[i]);
  const expr = items.length === 1 ? items[0] : { kind: op, items, span: e.span };
  return { expr, findings };
}
