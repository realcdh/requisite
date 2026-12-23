// Requisite -> JavaScript compiler.
// Emits a standalone, dependency-free ES module that exports
//   canTake(code, taken, concurrent?, permitted?) -> boolean
//   audit(degreeCode, taken) -> {degree, title, met, linesMet, lines: [{title, met, have, need, unit}]} | null
// with exactly the interpreter's semantics (src/interp.js). Every requirement becomes a
// straight-line boolean expression over `taken.has(...)`; groups become shared functions;
// `N of` becomes a sum of 0/1 terms, `N distinct of` a call to a small matching helper, `units N from` a call to a small helper over a units table.

import { mentions, creditDistinct, slots } from './interp.js';

const J = JSON.stringify;
const GRADED = new Set(['A', 'B', 'C', 'D']);

export function compileJS(m, opts = {}) {
  const groupIds = new Map();
  [...m.groups.keys()].forEach((g, i) => groupIds.set(g, i));
  const usedGroups = new Set(); // `${id}` or `${id}c`
  const unitCodes = new Set(); // courses whose units a `units N from` needs
  let usesDistinct = false, usesUnits = false;
  const countSum = (e, co) => (e.distinct ? distinctCall(e, co) : '(' + e.items.map((c) => `(${gen(c, co)} ? 1 : 0)`).join(' + ') + ')');
  const distinctCall = (e, co) => {
    usesDistinct = true;
    return `creditDistinct([${e.items.map((c) => `[${sup(c, co)}, ${slots(c)}]`).join(', ')}])`;
  };
  // sup(e, co): JS source for the courses that make e hold, or null (interp.js `support`)
  function sup(e, co) {
    if ((e.kind === 'ref' || e.kind === 'co') && m.groups.has(e.name)) {
      return m.badGroups.has(e.name) ? 'null' : sup(m.groups.get(e.name).expr, co || e.kind === 'co');
    }
    if (e.items) return `(${gen(e, co)} ? [${e.items.map((c) => `...(${sup(c, co)} || [])`).join(', ')}] : null)`;
    return `(${gen(e, co)} ? [${e.name ? J(e.name) : '{}'}] : null)`;
  }
  const unitsCall = (e, co) => {
    const xs = e.items.map((c) => {
      const cs = mentions(m, c);
      for (const x of cs) unitCodes.add(x);
      return `[${gen(c, co)}, ${J(cs)}]`;
    });
    usesUnits = true;
    return `uu(t, k, ${co}, [${xs.join(', ')}])`;
  };

  // gen(e, co): JS source for expression e. Variables: t = taken, k = concurrent, p = permitted.
  function gen(e, co) {
    switch (e.kind) {
      case 'and': return '(' + e.items.map((c) => gen(c, co)).join(' && ') + ')';
      case 'or': return '(' + e.items.map((c) => gen(c, co)).join(' || ') + ')';
      case 'ref': {
        if (m.groups.has(e.name)) return groupCall(e.name, co);
        const held = e.grade && GRADED.has(e.grade) ? `hg(t, ${J(e.name)}, ${J(e.grade)})` : `t.has(${J(e.name)})`;
        return co ? `(${held} || k.has(${J(e.name)}))` : held;
      }
      case 'co': {
        if (m.groups.has(e.name)) return groupCall(e.name, true);
        return `(t.has(${J(e.name)}) || k.has(${J(e.name)}))`;
      }
      case 'credit': return e.grade && GRADED.has(e.grade) ? `hg(t, ${J(e.name)}, ${J(e.grade)})` : `t.has(${J(e.name)})`;
      case 'permission': case 'note': return 'p';
      case 'nof': return `(${countSum(e, co)} >= ${e.n})`;
      case 'units': return `(${unitsCall(e, co)} >= ${e.n})`;
      default: throw new Error(`compileJS: unknown node ${e.kind}`);
    }
  }
  function groupCall(name, co) {
    if (m.badGroups.has(name)) return 'false /* group cycle: ' + name.replace(/\*\//g, '') + ' */';
    const id = groupIds.get(name) + (co ? 'c' : '');
    usedGroups.add(id);
    return `g${id}(t, k, p)`;
  }

  const lines = [];
  const entries = [];
  const free = [];
  for (const code of m.order) {
    const c = m.courses.get(code);
    if (!c.needs && !c.with) { free.push(code); continue; }
    const parts = [];
    if (c.needs) parts.push(gen(c.needs, false));
    if (c.with) parts.push(gen(c.with, true));
    entries.push(`  [${J(code)}, (t, k, p) => ${parts.join(' && ')}],`);
  }
  // degrees: one function per requirement line returning [met, have]
  const degreeEntries = [];
  for (const d of m.degrees ? m.degrees.values() : []) {
    const ls = d.lines.map((l) => {
      const e = l.expr;
      let body, need = null, unit = null;
      if (e.kind === 'nof') { body = `{ const c = ${countSum(e, false)}; return [c >= ${e.n}, c]; }`; need = e.n; unit = 'subjects'; }
      else if (e.kind === 'units') { body = `{ const u = ${unitsCall(e, false)}; return [u >= ${e.n}, u]; }`; need = e.n; unit = 'units'; }
      else body = `[${gen(e, false)}, null]`;
      return `    [${J(l.title)}, (t, k, p) => ${body}, ${J(need)}, ${J(unit)}],`;
    });
    degreeEntries.push(`  [${J(d.code)}, { title: ${J(d.title)}, lines: [\n${ls.join('\n')}\n  ] }],`);
  }
  // groups (generated after courses so we know which variants are used; may reference each other)
  const groupFns = [];
  const pending = [...usedGroups];
  const emitted = new Set();
  while (pending.length) {
    const id = pending.shift();
    if (emitted.has(id)) continue;
    emitted.add(id);
    const co = id.endsWith('c');
    const name = [...groupIds].find(([, i]) => `${i}` === (co ? id.slice(0, -1) : id))[0];
    const before = new Set(usedGroups);
    const body = gen(m.groups.get(name).expr, co);
    for (const u of usedGroups) if (!before.has(u)) pending.push(u);
    groupFns.push(`/** group ${name}${co ? ' (same-term)' : ''} */\nfunction g${id}(t, k, p) { return ${body}; }`);
  }

  lines.push(`// Generated by Requisite${m.catalog ? ` from catalog ${J(m.catalog)}` : ''}. Do not edit.`);
  lines.push('// Standalone ES module, no dependencies.');
  lines.push('//   canTake(code, taken, concurrent = new Set(), permitted = false)');
  lines.push('//   taken: Set of course codes, or Map code -> grade letter (null when unknown)');
  lines.push('');
  lines.push('const RANK = { A: 4, B: 3, C: 2, D: 1 };');
  lines.push('const EMPTY = new Set();');
  lines.push('function hg(t, c, m) {');
  lines.push('  if (!t.has(c)) return false;');
  lines.push('  const g = typeof t.get === "function" ? t.get(c) : undefined;');
  lines.push('  const r = RANK[g];');
  lines.push('  return r === undefined || r >= RANK[m];');
  lines.push('}');
  if (usesUnits) lines.push(`const UNITS = new Map(${J([...unitCodes].filter((c) => m.courses.has(c) && m.courses.get(c).units).map((c) => [c, m.courses.get(c).units]))});`);
  if (usesDistinct) lines.push(creditDistinct.toString().replace(/^export /, ''));
  if (usesUnits) lines.push(
    'function uu(t, k, co, xs) {',
    '  const s = new Set();',
    '  for (const [ok, cs] of xs) if (ok) for (const c of cs) if (t.has(c) || (co && k.has(c))) s.add(c);',
    '  let u = 0;',
    '  for (const c of s) u += UNITS.get(c) || 0;',
    '  return u;',
    '}');
  lines.push('');
  lines.push(...groupFns);
  lines.push('');
  lines.push('const REQUIREMENTS = new Map([');
  lines.push(...entries);
  lines.push(']);');
  lines.push(`const FREE = new Set(${J(free)});`);
  lines.push('');
  lines.push(`export const catalog = ${J(m.catalog || null)};`);
  lines.push('export const courseCount = REQUIREMENTS.size + FREE.size;');
  lines.push('export function canTake(code, taken, concurrent = EMPTY, permitted = false) {');
  lines.push('  const f = REQUIREMENTS.get(code);');
  lines.push('  if (f) return f(taken, concurrent, permitted);');
  lines.push('  return FREE.has(code);');
  lines.push('}');
  // ponytail: degree tables only when the program declares degrees, so a plain catalog compiles to the same module as before
  if (degreeEntries.length) {
  lines.push('const DEGREES = new Map([');
  lines.push(...degreeEntries);
  lines.push(']);');
  lines.push('export const degrees = [...DEGREES.keys()];');
  lines.push('export function audit(code, taken) {');
  lines.push('  const d = DEGREES.get(code);');
  lines.push('  if (!d) return null;');
  lines.push('  const lines = d.lines.map(([title, f, need, unit]) => { const [met, have] = f(taken, EMPTY, false); return { title, met, have, need, unit }; });');
  lines.push('  return { degree: code, title: d.title, met: lines.every((l) => l.met), linesMet: lines.filter((l) => l.met).length, lines };');
  lines.push('}');
  }
  lines.push('export default canTake;');
  return lines.join('\n') + '\n';
}

/** Load compiled source as a real ES module (Node or browser). */
export async function loadCompiled(source) {
  if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof window !== 'undefined') {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try { return await import(/* @vite-ignore */ url); } finally { URL.revokeObjectURL(url); }
  }
  const b64 = typeof Buffer !== 'undefined' ? Buffer.from(source, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(source)));
  return import(`data:text/javascript;base64,${b64}`);
}
