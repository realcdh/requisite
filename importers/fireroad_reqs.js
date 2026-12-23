// MIT FireRoad requirements importer: one requirements list
// (https://fireroad.mit.edu/requirements/get_json/<key>/) -> a Requisite `degree` declaration.
//
// FireRoad lists are trees. A leaf is a subject number (or a FireRoad requisite string, or prose
// marked plain-string); an inner node has connection-type all/any and an optional threshold
// {cutoff, criterion: subjects|units, type: GTE|GT|LTE} and distinct-threshold (categories).
// Each child of the root becomes one `require` line. Translation:
//   all / any, no threshold                 -> and / or
//   >= N subjects over plain options        -> N of (options)                       exact
//   "optional - select any" (>= 0)          -> 0 of (options)                       exact
//   >= N units                              -> units N from (options)               exact
//   >= N subjects over nested categories    -> N of (every option below); with categories that must
//                                              be covered, D distinct of (categories) as well, or
//                                              alone when the categories already ask for N  exact
//   options of >= D categories, no count    -> D of (categories)                    exact
//   (type GT asks for one more than its cutoff, for subjects and for categories)
//   options that share a subject             -> `N distinct of`: "N subjects" is read as N different
//                                              subjects (each such line is listed in `readings`)
//   at most 1 subject of a category, inside a subject count -> the category is one option  exact
//   "N from one category" where every category asks for N   -> or                    approximate
//   any other at most N (LTE)               -> the upper bound is dropped           approximate
//   a count over prose options              -> the count is dropped                 approximate
// Approximate lines are listed in `approximations` and in the file header.

import { parseFireRoad } from './mit.js';
import { printExpr } from '../src/printer.js';
import { walk } from '../src/model.js';

const CODE_SHAPE = /^[A-Za-z0-9]+(?:[.\-][A-Za-z0-9]+)+$/; // what the Requisite lexer reads as one code
const mk = (kind, items) => (items.length === 1 && (kind === 'and' || kind === 'or') ? items[0] : { kind, items });

export function importFireRoadReqs(list, meta = {}) {
  const key = (list['list-id'] || meta.key || 'unknown').replace(/\.reql$/, '');
  const stats = { lines: 0, leaves: 0, subjectLeaves: 0, proseLeaves: 0, malformedCodes: [], approximate: 0 };
  const approximations = [], readings = [];
  let quiet = false; // translating a node a second time: record nothing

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
    if (quiet) { delete e.malformed; return e; }
    stats.leaves++;
    if (e.kind === 'note') stats.proseLeaves++; else stats.subjectLeaves++;
    if (e.malformed) { stats.malformedCodes.push(e.name); delete e.malformed; }
    return e;
  }
  const atMostOne = (n) => !!n.reqs && n['connection-type'] === 'any' && n.threshold?.type === 'LTE' && n.threshold.cutoff === 1 && n.threshold.criterion === 'subjects';
  // the options a subject count ranges over: an `any` category contributes each of its options; an
  // `all` category counts as one subject (as in FireRoad's requirements/progress.py), and so does
  // an "at most 1" category
  const optionsBelow = (n, path, out = new Map()) => {
    for (const c of n.reqs) {
      if (c.reqs && c['connection-type'] === 'any' && !atMostOne(c)) optionsBelow(c, path, out);
      else { const e = node(c, path, 'count'); out.set(printExpr(e), e); }
    }
    return [...out.values()];
  };
  // `N of`, or `N distinct of` when two options share a subject
  function count(n, items, path) {
    const seen = new Set();
    let shared = false;
    for (const e of items) {
      const own = new Set();
      walk(e, (a) => { if (a.name) own.add(a.name); });
      for (const x of own) { if (seen.has(x)) shared = true; seen.add(x); }
    }
    if (shared && !quiet && !readings.includes(path)) readings.push(path);
    return { kind: 'nof', n, ...(shared ? { distinct: true } : {}), items };
  }

  // "optional - select any" (at least 0), as a line or a part of an `all`
  const optional = (n) => n.threshold?.type === 'GTE' && n.threshold.cutoff === 0;

  // where: 'count' when n is a category of a subject count ("at most 1" needs no approximation
  // there, and "at least 0" means the category need not be covered), 'any' or 'all' otherwise
  function node(n, path, where = 'all') {
    if (n.req !== undefined && !n.reqs) {
      const e = leaf(n);
      return where === 'all' && optional(n) && e.kind !== 'note' ? { kind: 'nof', n: 0, items: [e] } : e;
    }
    const capped = where === 'count';
    const any = n['connection-type'] === 'any';
    const t = n.threshold, dt = n['distinct-threshold'];
    const least = (x) => (x.type === 'GT' ? x.cutoff + 1 : x.cutoff);
    const d = dt ? least(dt) : 1; // categories to cover
    // a prose option ("3 writing subjects", "78 units") stands for several subjects or units
    const prose = (x) => !!x['plain-string'] || (x.reqs || []).some(prose);
    const hasProse = n.reqs.some(prose);
    const counts = t && t.criterion === 'subjects' && (t.type === 'GTE' || t.type === 'GT') && !hasProse;
    const kids = n.reqs.map((c, i) => node(c, `${path} > ${c.title || i + 1}`, counts ? 'count' : any || t?.criterion === 'units' ? 'any' : 'all'));
    const note = (why) => { if (quiet) return; stats.approximate++; approximations.push({ path, why }); };
    if (where === 'all' && optional(n) && !dt) return { kind: 'nof', n: 0, items: kids };
    // "select any from at least D categories" without a subject count: D of the categories
    if (!t && any && d > 1 && !hasProse) return count(d, kids, path);
    if (!t || (t.type === 'GTE' && t.criterion === 'subjects' && t.cutoff <= 1 && !dt)) return mk(any ? 'or' : 'and', kids);
    if (t.type === 'LTE') { if (!(capped && atMostOne(n))) note(`"at most ${t.cutoff} ${t.criterion}" not expressible; bound dropped`); return mk(any ? 'or' : 'and', kids); }
    const cutoff = least(t);
    if (hasProse) {
      note(`count of ${cutoff} ${t.criterion} over prose options dropped`);
      return mk(any ? 'or' : 'and', kids);
    }
    if (t.criterion === 'units') {
      const u = { kind: 'units', n: cutoff, items: kids };
      const must = any ? [] : kids.filter((_, i) => !optional(n.reqs[i]));
      return mk('and', [...must, u]);
    }
    // "N subjects from one category" where every category itself asks for >= N: one category
    if (any && d <= 1 && kids.every((k) => k.kind === 'nof' && k.n >= cutoff)) {
      note(`read as "all ${cutoff} subjects from one of the ${kids.length} categories"`);
      return mk('or', kids);
    }
    const was = quiet; quiet = true;
    const options = optionsBelow(n, path);
    quiet = was;
    // categories to cover: D of them (any) or all that are not optional, each credited with its own subject(s)
    const cats = any ? kids : kids.filter((_, i) => !optional(n.reqs[i]));
    if ((any && d <= 1) || !cats.length) return count(cutoff, options, path);
    const cover = count(any ? d : cats.length, cats, path);
    const asks = cats.map((k) => (k.kind === 'nof' ? k.n : 1)).sort((a, b) => a - b).slice(0, cover.n).reduce((a, b) => a + b, 0);
    return asks >= cutoff ? cover : mk('and', [count(cutoff, options, path), cover]);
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
    ...(readings.length ? ['# Options share a subject; the count is read as different subjects (N distinct of):', ...readings.map((r) => `#   ${r}`)] : []),
  ];
  return { key, code, decl, header, stats, approximations, readings };
}
