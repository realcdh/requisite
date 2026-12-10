// MIT FireRoad importer: courses_all.json (https://fireroad.mit.edu/courses/all?full=true) -> Requisite AST.
//
// FireRoad requisite strings use ',' for "and", '/' for "or", parentheses, GIR:XXX for General
// Institute Requirements, and ''double-single-quoted'' prose such as ''permission of instructor''.
// Where ',' and '/' are mixed at one level, '/' binds tighter (FireRoad convention; counted).
// Strings that do not fit this grammar are recorded in `failures` and kept in the catalog as a
// `note "..."` requirement (so nothing is silently dropped).

const CODE = /^[0-9A-Z]+\.[0-9A-Z]+$/;
const SOURCE_URL = 'https://fireroad.mit.edu/courses/all?full=true';

class Fail extends Error {}

function tokenize(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (s.startsWith("''", i)) {
      const j = s.indexOf("''", i + 2);
      if (j < 0) throw new Fail(`unterminated '' quote at ${i}`);
      toks.push({ t: 'text', v: s.slice(i + 2, j) });
      i = j + 2; continue;
    }
    if ('(),/'.includes(ch)) { toks.push({ t: ch }); i++; continue; }
    const m = /^[A-Za-z0-9.:\[\]]+/.exec(s.slice(i));
    if (!m) throw new Fail(`unexpected ${JSON.stringify(ch)} at ${i}`);
    toks.push({ t: 'word', v: m[0] });
    i += m[0].length;
  }
  // bare phrase "permission of instructor" (seen in corequisite strings) -> one token
  const out = [];
  for (let k = 0; k < toks.length; k++) {
    const a = toks[k], b = toks[k + 1], c = toks[k + 2];
    if (a.t === 'word' && /^permission$/i.test(a.v) && b && b.t === 'word' && b.v === 'of' && c && c.t === 'word' && /^instructor$/i.test(c.v)) {
      out.push({ t: 'text', v: 'permission of instructor', bare: true }); k += 2; continue;
    }
    if (a.t === 'word' && a.v === 'AND') { out.push({ t: ',' }); continue; }
    if (a.t === 'word' && a.v === 'OR') { out.push({ t: '/' }); continue; }
    out.push(a);
  }
  return out;
}

function atomFromText(text, stats) {
  const t = text.trim();
  if (/^permission of (the )?instructor$/i.test(t)) return { kind: 'permission' };
  let m = /^coreq:\s*([0-9A-Z]+\.[0-9A-Z]+)$/i.exec(t);
  if (m) { stats.inlineCoreq++; return { kind: 'co', name: m[1] }; }
  m = /^prereq:\s*([0-9A-Z]+\.[0-9A-Z]+)$/i.exec(t);
  if (m) return { kind: 'ref', name: m[1] };
  stats.notes++;
  return { kind: 'note', text: t.replace(/\s+/g, ' ') };
}

/** Parse one FireRoad requisite string into a Requisite expression. Throws Fail. */
export function parseFireRoad(s, stats = { mixed: 0, inlineCoreq: 0, notes: 0 }) {
  const toks = tokenize(s);
  let p = 0;
  const peek = () => toks[p];
  function atom() {
    const t = toks[p];
    if (!t) throw new Fail('unexpected end');
    if (t.t === '(') {
      p++;
      const e = expr();
      if (!toks[p] || toks[p].t !== ')') throw new Fail('missing )');
      p++;
      return e;
    }
    if (t.t === 'text') { p++; return atomFromText(t.v, stats); }
    if (t.t === 'word') {
      p++;
      if (t.v.startsWith('GIR:')) return { kind: 'ref', name: 'GIR.' + t.v.slice(4) };
      const code = t.v.replace(/\[J\]$/, '');
      if (!CODE.test(code)) throw new Fail(`not a subject number: ${t.v}`);
      return { kind: 'ref', name: code };
    }
    throw new Fail(`unexpected ${t.t}`);
  }
  function expr() {
    const items = [atom()];
    const ops = [];
    while (peek() && (peek().t === ',' || peek().t === '/')) { ops.push(toks[p++].t); items.push(atom()); }
    if (!ops.length) return items[0];
    const kinds = new Set(ops);
    if (kinds.size === 1) return mk(ops[0] === ',' ? 'and' : 'or', items);
    stats.mixed++;
    // mixed at one level: '/' binds tighter than ','
    const groups = [[items[0]]];
    ops.forEach((o, k) => { if (o === '/') groups[groups.length - 1].push(items[k + 1]); else groups.push([items[k + 1]]); });
    return mk('and', groups.map((g) => (g.length === 1 ? g[0] : mk('or', g))));
  }
  const e = expr();
  if (p !== toks.length) throw new Fail(`unexpected trailing text near token ${p + 1} of ${toks.length}`);
  return e;
}

function mk(kind, items) { return items.length === 1 ? items[0] : { kind, items }; }

const SEASONS = [['offered_fall', 'fall'], ['offered_IAP', 'iap'], ['offered_spring', 'spring'], ['offered_summer', 'summer']];

/**
 * Convert FireRoad courses to Requisite declarations.
 * Returns {decls, failures, stats, header}.
 */
export function importMIT(courses) {
  const stats = { courses: courses.length, strings: 0, parsed: 0, failed: 0, mixed: 0, inlineCoreq: 0, notes: 0, prereqStrings: 0, coreqStrings: 0, oldIds: 0, retired: 0, neverOffered: 0 };
  const failures = [];
  const girUsed = new Set();
  const decls = [{ kind: 'catalog', name: 'MIT' }];
  const courseDecls = [];
  const sorted = [...courses];
  for (const c of sorted) {
    const d = {
      kind: 'course', code: c.subject_id, title: (c.title || '').replace(/\s+/g, ' ').trim() || null,
      needs: null, with: null, offered: null, units: null, was: [], retired: null,
    };
    for (const [field, slot] of [['prerequisites', 'needs'], ['corequisites', 'with']]) {
      const s = c[field];
      if (!s) continue;
      stats.strings++;
      stats[field === 'prerequisites' ? 'prereqStrings' : 'coreqStrings']++;
      try {
        d[slot] = parseFireRoad(s, stats);
        stats.parsed++;
      } catch (e) {
        if (!(e instanceof Fail)) throw e;
        stats.failed++;
        failures.push({ subject: c.subject_id, field, source: s, reason: e.message });
        d[slot] = { kind: 'note', text: `unparsed FireRoad ${field}: ${s.replace(/\s+/g, ' ')}` };
      }
      const walk = (e) => { if (e.items) e.items.forEach(walk); else if (e.kind === 'ref' && e.name.startsWith('GIR.')) girUsed.add(e.name); };
      walk(d[slot]);
    }
    const offered = SEASONS.filter(([f]) => c[f]).map(([, s]) => s);
    d.offered = offered;
    if (!offered.length) stats.neverOffered++;
    d.units = Number.isFinite(c.total_units) ? c.total_units : null;
    if (c.old_id) {
      for (const o of String(c.old_id).split(/[,\s]+/).filter(Boolean)) {
        if (o !== c.subject_id) { d.was.push({ code: o }); stats.oldIds++; }
      }
    }
    if (c.is_historical && c.source_semester) {
      const m = /^(fall|spring|summer|iap)-(\d{4})$/i.exec(c.source_semester);
      if (m) { d.retired = { season: m[1].toLowerCase(), year: Number(m[2]) }; stats.retired++; }
    }
    courseDecls.push(d);
  }
  // GIR groups from the gir_attribute field
  for (const g of [...girUsed].sort()) {
    const attr = g.slice(4);
    const members = courses.filter((c) => c.gir_attribute === attr).map((c) => c.subject_id).sort();
    if (!members.length) continue; // left undeclared: the checker reports it
    decls.push({ kind: 'group', name: g, expr: mk('or', members.map((x) => ({ kind: 'ref', name: x }))) });
  }
  decls.push(...courseDecls);
  const header = [
    '# MIT subject catalog, generated by `req import mit` from MIT FireRoad.',
    `# Source: ${SOURCE_URL}`,
    '# Course numbers, titles, requisites and offering flags are factual data from FireRoad.',
    '# GIR.* groups are built from FireRoad\'s gir_attribute field.',
  ];
  return { decls, failures, stats, header };
}
