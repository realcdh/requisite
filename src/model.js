// Builds the semantic model (symbol tables) from one or more parsed files.

export function buildModel(decls) {
  const m = {
    catalog: null,
    courses: new Map(), // code -> course decl
    groups: new Map(), // name -> group decl
    was: new Map(), // old code -> [current codes]
    plans: [],
    asks: [],
    degrees: new Map(), // code -> degree decl
    duplicates: [], // {decl, first}
    badGroups: new Set(), // groups that take part in a group cycle (evaluate to false)
    order: [], // course codes in declaration order
  };
  for (const d of decls) {
    switch (d.kind) {
      case 'catalog': if (!m.catalog) m.catalog = d.name; break;
      case 'course': {
        const first = m.courses.get(d.code) || m.groups.get(d.code);
        if (first) { m.duplicates.push({ decl: d, first }); break; }
        m.courses.set(d.code, d); m.order.push(d.code);
        break;
      }
      case 'group': {
        const first = m.groups.get(d.name) || m.courses.get(d.name);
        if (first) { m.duplicates.push({ decl: d, first }); break; }
        m.groups.set(d.name, d);
        break;
      }
      case 'degree': {
        const first = m.degrees.get(d.code);
        if (first) { m.duplicates.push({ decl: d, first }); break; }
        m.degrees.set(d.code, d);
        break;
      }
      case 'plan': m.plans.push(d); break;
      case 'ask': m.asks.push(d); break;
      default: break;
    }
  }
  for (const c of m.courses.values()) {
    for (const w of c.was) {
      if (m.courses.has(w.code)) continue; // an old number reused by a live course is not a rename target
      if (!m.was.has(w.code)) m.was.set(w.code, []);
      m.was.get(w.code).push(c.code);
    }
  }
  // group cycles
  const state = new Map();
  const visit = (name, stack) => {
    if (state.get(name) === 2) return;
    if (state.get(name) === 1) {
      const i = stack.indexOf(name);
      for (const g of stack.slice(i)) m.badGroups.add(g);
      return;
    }
    state.set(name, 1); stack.push(name);
    walk(m.groups.get(name).expr, (a) => {
      if ((a.kind === 'ref' || a.kind === 'co') && m.groups.has(a.name)) visit(a.name, stack);
    });
    stack.pop(); state.set(name, 2);
  };
  for (const g of m.groups.keys()) visit(g, []);
  return m;
}

/** Node kinds with child expressions: and, or, `N of (...)` (nof) and `units N from (...)` (units). */
export const isCompound = (e) => e.kind === 'and' || e.kind === 'or' || e.kind === 'nof' || e.kind === 'units';

/** Visit every atom (leaf) of an expression. */
export function walk(e, fn) {
  if (!e) return;
  if (isCompound(e)) { for (const c of e.items) walk(c, fn); return; }
  fn(e);
}

/** Course codes an expression mentions (groups expanded once, recursively; guards cycles). */
export function referencedCourses(m, e, out = new Set(), seenGroups = new Set()) {
  walk(e, (a) => {
    if (a.kind !== 'ref' && a.kind !== 'co') return;
    if (m.groups.has(a.name)) {
      if (seenGroups.has(a.name)) return;
      seenGroups.add(a.name);
      referencedCourses(m, m.groups.get(a.name).expr, out, seenGroups);
    } else out.add(a.name);
  });
  return out;
}

export const SEASON_INDEX = { iap: 0, spring: 1, summer: 2, fall: 3 };
export const termKey = (t) => t.year * 4 + SEASON_INDEX[t.season];
export const termName = (t) => `${t.season[0].toUpperCase()}${t.season.slice(1)} ${t.year}`.replace('Iap', 'IAP');
