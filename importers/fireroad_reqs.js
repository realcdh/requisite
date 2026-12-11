// MIT FireRoad requirements importer: one requirements list
// (https://fireroad.mit.edu/requirements/get_json/<key>/) -> a Requisite `degree` declaration.
//
// FireRoad lists are trees. A leaf is a subject number (or a FireRoad requisite string, or prose
// marked plain-string); an inner node has connection-type all/any and an optional threshold
// {cutoff, criterion: subjects|units, type: GTE|GT|LTE} and distinct-threshold (categories).
// Each child of the root becomes one `require` line. Translation:
//   all / any, no threshold                 -> and / or
//   >= N subjects over plain options        -> N of (options)                       exact
//   >= N units                              -> units N from (options)               exact
//   >= N subjects over nested categories    -> N of (every subject below), and: all -> every
//                                              child; any with distinct threshold D > 1 ->
//                                              D of (children); "N from one category" where
//                                              every category asks for N -> or      approximate
//   at most N (LTE)                         -> the upper bound is dropped           approximate
//   a count over prose options              -> the count is dropped                 approximate
// Approximate lines are listed in `approximations` and in the file header.

import { parseFireRoad } from './mit.js';

const CODE_SHAPE = /^[A-Za-z0-9]+(?:[.\-][A-Za-z0-9]+)+$/; // what the Requisite lexer reads as one code
const mk = (kind, items) => (items.length === 1 && (kind === 'and' || kind === 'or') ? items[0] : { kind, items });

export function importFireRoadReqs(list, meta = {}) {
  const key = (list['list-id'] || meta.key || 'unknown').replace(/\.reql$/, '');
  const stats = { lines: 0, leaves: 0, subjectLeaves: 0, proseLeaves: 0, malformedCodes: [], approximate: 0 };
  const approximations = [];

  // a leaf: a FireRoad requisite string ("6.1200", "GIR:CAL1", "(6.1, 6.2)/6.3"), a code-shaped
  // string FireRoad itself mistyped (kept as a reference so the checker reports it), or prose
  function leafExpr(n) {
    const r = String(n.req).trim();
    if (!n['plain-string']) {
      try { return parseFireRoad(r); } catch { /* not a requisite string */ }
      if (CODE_SHAPE.test(r)) return { kind: 'ref', name: r, malformed: true };
    }
    return { kind: 'note', text: r.replace(/\s+/g, ' ') };
  }
  function leaf(n) {
    const e = leafExpr(n);
    stats.leaves++;
    if (e.kind === 'note') stats.proseLeaves++; else stats.subjectLeaves++;
    if (e.malformed) { stats.malformedCodes.push(e.name); delete e.malformed; }
    return e;
  }
  const leavesBelow = (n, out = []) => {
    if (n.req !== undefined && !n.reqs) {
      const e = leafExpr(n);
      delete e.malformed;
      if (e.kind === 'ref' && !out.some((x) => x.name === e.name)) out.push(e);
      return out;
    }
    for (const c of n.reqs || []) leavesBelow(c, out);
    return out;
  };

  function node(n, path) {
    if (n.req !== undefined && !n.reqs) return leaf(n);
    const kids = (n.reqs || []).map((c, i) => node(c, `${path} > ${c.title || i + 1}`));
    const any = n['connection-type'] === 'any';
    const t = n.threshold, dt = n['distinct-threshold'];
    const note = (why) => { stats.approximate++; approximations.push({ path, why }); };
    if (!t || (t.type === 'GTE' && t.criterion === 'subjects' && t.cutoff <= 1 && !dt)) return mk(any ? 'or' : 'and', kids);
    if (t.type === 'LTE') { note(`"at most ${t.cutoff} ${t.criterion}" not expressible; bound dropped`); return mk(any ? 'or' : 'and', kids); }
    const cutoff = t.type === 'GT' ? t.cutoff + 1 : t.cutoff;
    // a prose option ("3 writing subjects", "78 units") stands for several subjects or units
    const prose = (x) => !!x['plain-string'] || (x.reqs || []).some(prose);
    if ((n.reqs || []).some(prose)) {
      note(`count of ${cutoff} ${t.criterion} over prose options dropped`);
      return mk(any ? 'or' : 'and', kids);
    }
    if (t.criterion === 'units') {
      const u = { kind: 'units', n: cutoff, items: kids };
      return any ? u : mk('and', [...kids, u]);
    }
    const plain = (n.reqs || []).every((c) => !c.title && !c.threshold && !c['distinct-threshold']);
    if (plain && !dt) return { kind: 'nof', n: cutoff, items: kids };
    const d = dt ? dt.cutoff : 1;
    // "N subjects from one category" where every category itself asks for >= N: one category
    if (any && d <= 1 && kids.every((k) => k.kind === 'nof' && k.n >= cutoff)) {
      note(`read as "all ${cutoff} subjects from one of the ${kids.length} categories"`);
      return mk('or', kids);
    }
    const count = { kind: 'nof', n: cutoff, items: leavesBelow(n) };
    note(`${cutoff} subjects counted over all ${count.items.length} subjects below` + (any && d <= 1 ? '' : any ? `, from ${d} categories` : ', and every category'));
    if (any && d <= 1) return count;
    return mk('and', [count, any ? { kind: 'nof', n: d, items: kids } : mk('and', kids)]);
  }

  const lines = (list.reqs || []).map((c, i) => {
    stats.lines++;
    return { title: c.title || c['threshold-desc'] || null, expr: node(c, c.title || `line ${i + 1}`) };
  });
  const code = `MIT.${key}`;
  const decl = { kind: 'degree', code, title: list.title || null, lines };
  const header = [
    `# MIT requirements list ${key}, generated by \`req import fireroad-reqs\` from MIT FireRoad.`,
    `# Source: https://fireroad.mit.edu/requirements/get_json/${key}/${meta.fetched ? ` (fetched ${meta.fetched}` : ''}${meta.sha256 ? `, sha256 ${meta.sha256}` : ''}${meta.fetched ? ')' : ''}`,
    '# Subject numbers and structure are factual data from FireRoad; titles are FireRoad\'s.',
    ...(approximations.length
      ? ['# Approximate translations (see importers/fireroad_reqs.js):', ...approximations.map((a) => `#   ${a.path}: ${a.why}`)]
      : ['# Every line is an exact translation.']),
  ];
  return { key, code, decl, header, stats, approximations };
}
