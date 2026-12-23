// Seeded random generators shared by the tests and scripts/eval.js.

/** mulberry32: small, fast, seedable PRNG returning floats in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (n) => Math.floor(next() * n);
  next.pick = (arr) => arr[Math.floor(next() * arr.length)];
  next.chance = (p) => next() < p;
  return next;
}

const DEPTS = ['6', '18', '21G', 'CC', 'MATH', 'CS', 'GIR', 'ECE', '8'];
const GRADES = ['A', 'B', 'C', 'D', 'S', 'T', 'U', 'V', 'P'];
const TEXT_CHARS = 'abcdefghijklmnopqrstuvwxyz ABCXYZ0123456789-:,./()\'"\\#éü한';

export function randomCode(r) {
  const d = r.pick(DEPTS);
  const sep = r.chance(0.5) ? '.' : '-';
  const n = r.chance(0.8) ? String(r.int(10000)) : r.pick(['A10', '1X51', '100A', 'C01', 'THT']);
  let code = `${d}${sep}${n}`;
  if (r.chance(0.1)) code += `${sep}${r.int(9)}`;
  return code;
}

function randomText(r) {
  let s = '';
  const n = 1 + r.int(20);
  for (let i = 0; i < n; i++) s += r.pick(TEXT_CHARS);
  return s;
}

/**
 * Random requirement expression (every and/or has at least two operands).
 * counts: also generate `N of (...)` and `units N from (...)` (off by default, so the seeded
 * streams used by the original tests and results/ are unchanged).
 */
export function randomExpr(r, depth = 3, codes = null, counts = false) { // counts 'distinct': also `N distinct of`
  const code = () => (codes ? r.pick(codes) : randomCode(r));
  if (counts && depth > 0 && r.chance(0.25)) {
    const k = 1 + r.int(4);
    const items = [];
    for (let i = 0; i < k; i++) items.push(randomExpr(r, depth - 1, codes, counts));
    if (counts === 'distinct' && r.chance(0.6)) return { kind: 'nof', n: 1 + r.int(k), distinct: true, items };
    return r.chance(0.5)
      ? { kind: 'nof', n: 1 + r.int(k + 1), items } // sometimes more than k: never satisfiable
      : { kind: 'units', n: r.chance(0.1) ? 1.5 : r.int(40), items };
  }
  if (depth > 0 && r.chance(0.45)) {
    const kind = r.chance(0.5) ? 'and' : 'or';
    const n = 2 + r.int(3);
    const items = [];
    for (let i = 0; i < n; i++) items.push(randomExpr(r, depth - 1, codes, counts));
    return { kind, items };
  }
  const x = r();
  if (x < 0.62) { const e = { kind: 'ref', name: code() }; if (r.chance(0.25)) e.grade = r.pick(GRADES); return e; }
  if (x < 0.74) return { kind: 'co', name: code() };
  if (x < 0.84) { const e = { kind: 'credit', name: code() }; if (r.chance(0.3)) e.grade = r.pick(GRADES); return e; }
  if (x < 0.93) return { kind: 'permission' };
  return { kind: 'note', text: randomText(r) };
}

const SEASONS = ['fall', 'spring', 'iap', 'summer'];

/** Random degree declaration (lines use counts). */
export function randomDegree(r, codes = null, counts = true) {
  const lines = [];
  const n = 1 + r.int(4);
  for (let i = 0; i < n; i++) lines.push({ title: r.chance(0.8) ? randomText(r) : null, expr: randomExpr(r, 3, codes, counts) });
  return { kind: 'degree', code: codes ? `D.${r.int(1000)}` : randomCode(r), title: r.chance(0.8) ? randomText(r) : null, lines };
}

/** Random declaration list (a whole program) for print -> parse round trips. */
export function randomProgram(r) {
  const decls = [];
  const n = 1 + r.int(4);
  for (let i = 0; i < n; i++) {
    const k = r();
    if (k < 0.08) decls.push({ kind: 'catalog', name: randomText(r) });
    else if (k < 0.12) decls.push({ kind: 'use', path: randomText(r) });
    else if (k < 0.3) decls.push({ kind: 'group', name: randomCode(r), expr: randomExpr(r) });
    else if (k < 0.85) {
      const d = { kind: 'course', code: randomCode(r), title: r.chance(0.8) ? randomText(r) : null, needs: null, with: null, offered: null, units: null, was: [], retired: null };
      if (r.chance(0.7)) d.needs = randomExpr(r);
      if (r.chance(0.2)) d.with = randomExpr(r, 1);
      if (r.chance(0.6)) d.offered = r.chance(0.1) ? [] : SEASONS.filter(() => r.chance(0.5)).concat(r.chance(0.5) ? [] : ['fall']).filter((s, i, a) => a.indexOf(s) === i);
      if (d.offered && d.offered.length === 0 && r.chance(0.5)) d.offered = null;
      if (r.chance(0.6)) d.units = r.chance(0.1) ? 1.5 : r.int(20);
      if (r.chance(0.2)) d.was = [{ code: randomCode(r) }, ...(r.chance(0.3) ? [{ code: randomCode(r) }] : [])];
      if (r.chance(0.1)) d.retired = { season: r.pick(SEASONS), year: 2000 + r.int(30) };
      decls.push(d);
    } else if (k < 0.93) {
      const item = () => { const it = { code: randomCode(r) }; if (r.chance(0.3)) it.grade = r.pick(GRADES); return it; };
      const p = { kind: 'plan', name: randomText(r), start: null, have: [], want: [], by: null, load: null, loadUnits: false, terms: null };
      if (r.chance(0.8)) p.start = { season: r.pick(SEASONS), year: 2020 + r.int(10) };
      if (r.chance(0.8)) p.have = [item(), ...(r.chance(0.5) ? [item()] : [])];
      if (r.chance(0.8)) { p.want = [{ code: randomCode(r) }]; if (r.chance(0.5)) p.by = { season: r.pick(SEASONS), year: 2020 + r.int(10) }; }
      if (r.chance(0.5)) { p.load = 1 + r.int(50); p.loadUnits = r.chance(0.3); }
      if (r.chance(0.3)) p.terms = [r.pick(SEASONS), r.pick(SEASONS)];
      decls.push(p);
    } else {
      const a = { kind: 'ask', op: r.pick(['can', 'unlock', 'path']), code: randomCode(r), given: [] };
      if (r.chance(0.7)) a.given = [{ code: randomCode(r) }, ...(r.chance(0.5) ? [{ code: randomCode(r), grade: 'C' }] : [])];
      decls.push(a);
    }
  }
  return decls;
}

/**
 * Random but sensible student histories over a checked catalog: mostly courses that were
 * takeable at the time they were added (random topological walks), with some noise courses,
 * random letter grades, a random same-term set and a random permission flag.
 */
export function randomHistories(m, canTake, r, count, opts = {}) {
  const codes = m.order;
  const maxSize = opts.maxSize || 40;
  const out = [];
  for (let h = 0; h < count; h++) {
    const size = r.int(maxSize + 1);
    const graded = r.chance(0.5);
    const taken = graded ? new Map() : new Set();
    const add = (c) => (graded ? taken.set(c, r.chance(0.6) ? r.pick(['A', 'B', 'C', 'D']) : null) : taken.add(c));
    let tries = 0;
    while (taken.size < size && tries < size * 60) {
      tries++;
      const c = r.pick(codes);
      if (taken.has(c)) continue;
      if (r.chance(0.08) || canTake(m, c, taken, new Set(), r.chance(0.2))) add(c);
    }
    const concurrent = new Set();
    const nc = r.int(4);
    for (let i = 0; i < nc; i++) concurrent.add(r.pick(codes));
    out.push({ taken, concurrent, permitted: r.chance(0.15) });
  }
  return out;
}
