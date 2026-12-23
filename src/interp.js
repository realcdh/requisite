// Requisite interpreter: evaluates requirements against a student's history.
//
// Semantics (the compiled JS module in compile_js.js must agree on every input; see the
// differential test):
//   taken      Set of course codes, or Map code -> grade letter (null = grade unknown)
//   concurrent Set of courses taken in the same term (satisfies `with` coreqs)
//   permitted  boolean: instructor permission / prose conditions (`note`) granted for this course
//   ref X            X in taken (if a grade is required and taken records A-D, the grade must be at least it)
//   ref G (group)    G's expression holds; groups in a group cycle are false
//   with X           X in taken or in concurrent
//   credit X         X in taken (transfer / exam credit placeholder)
//   permission, note permitted
//   course clause `with E`: E holds where every plain ref also accepts concurrent courses
//   N of (E1, ..., Ek)        at least N of the options hold (each option counts once)
//   N distinct of (E1, ..., Ek)  at least N of the options hold AND can be credited to different
//                              courses: an option takes one of the held courses that make it hold
//                              (a nested `K of` option takes K), no course is taken twice;
//                              permission and notes take no course
//   units N from (E1, ..., Ek) the held courses mentioned by the options that hold (groups
//                              expanded, each course once) have at least N units in total;
//                              a course without a `units` clause counts 0

import { countHead } from './printer.js';
import { referencedCourses, termKey, SEASON_INDEX, walk } from './model.js';

export const RANK = { A: 4, B: 3, C: 2, D: 1 };
const EMPTY = new Set();

export function hasGrade(taken, code, min) {
  if (!taken.has(code)) return false;
  if (!min || RANK[min] === undefined) return true;
  const g = typeof taken.get === 'function' ? taken.get(code) : undefined;
  const r = RANK[g];
  return r === undefined || r >= RANK[min];
}

/**
 * Evaluate an expression.
 * ctx: {taken, conc, permitted, co (plain refs accept concurrent), relaxed (credit counts as held), coAll (every concurrent atom holds)}
 */
export function evalReq(m, e, ctx) {
  switch (e.kind) {
    case 'and': for (const c of e.items) if (!evalReq(m, c, ctx)) return false; return true;
    case 'or': for (const c of e.items) if (evalReq(m, c, ctx)) return true; return false;
    case 'ref': {
      const g = m.groups.get(e.name);
      if (g) return m.badGroups.has(e.name) ? false : evalReq(m, g.expr, ctx);
      if (hasGrade(ctx.taken, e.name, e.grade)) return true;
      if (ctx.co) return ctx.coAll ? true : ctx.conc.has(e.name);
      return false;
    }
    case 'co': {
      const g = m.groups.get(e.name);
      if (g) return m.badGroups.has(e.name) ? false : evalReq(m, g.expr, { ...ctx, co: true });
      if (ctx.taken.has(e.name)) return true;
      return ctx.coAll ? true : ctx.conc.has(e.name);
    }
    case 'credit': return ctx.relaxed ? true : hasGrade(ctx.taken, e.name, e.grade);
    case 'permission': case 'note': return !!ctx.permitted;
    case 'nof': return countHeld(m, e, ctx) >= e.n;
    case 'units': return unitsHeld(m, e, ctx) >= e.n;
    default: throw new Error(`evalReq: unknown node ${e.kind}`);
  }
}

/** Courses that make `e` hold, or null when it does not hold; a condition without a course gets a token of its own. */
export function support(m, e, ctx) {
  if (e.kind === 'ref' || e.kind === 'co') {
    const g = m.groups.get(e.name);
    if (g) return m.badGroups.has(e.name) ? null : support(m, g.expr, e.kind === 'co' ? { ...ctx, co: true } : ctx);
  }
  if (!evalReq(m, e, ctx)) return null;
  if (e.items) return e.items.flatMap((c) => support(m, c, ctx) || []);
  return [e.name || {}];
}

/**
 * The most options that hold at once with every course credited to one option only.
 * xs: [[courses that make the option hold] | null, courses the option takes]. Self-contained:
 * the compiler copies this function's source into the generated module.
 */
export function creditDistinct(xs) {
  const held = xs.filter(([cs, k]) => cs && cs.length >= k);
  const one = held.filter(([, k]) => k === 1), many = held.filter(([, k]) => k > 1);
  // add an option's slots to a matching (course -> option); augmenting paths, on a copy
  const add = (match, [cs, k]) => {
    const out = new Map(match);
    const place = (list, seen) => list.some((c) => {
      if (seen.has(c)) return false;
      seen.add(c);
      if (out.has(c) && !place(out.get(c), seen)) return false;
      out.set(c, list);
      return true;
    });
    for (let i = 0; i < k; i++) if (!place(cs, new Set())) return null;
    return out;
  };
  // one-course options extend greedily (transversal matroid)
  // ponytail: options that take several courses are tried in and out, 2^n in their number; the MIT lists have at most a few dozen and fail early
  let best = 0;
  const search = (i, match, n) => {
    if (n + many.length - i + one.length <= best) return;
    if (i < many.length) {
      const next = add(match, many[i]);
      if (next) search(i + 1, next, n + 1);
      search(i + 1, match, n);
      return;
    }
    for (const x of one) { const next = add(match, x); if (next) { match = next; n++; } }
    best = Math.max(best, n);
  };
  search(0, new Map(), 0);
  return best;
}

/** How many courses an option takes in `N distinct of`. */
export const slots = (c) => (c.kind === 'nof' ? c.n : 1);

/** Number of options of an `N of` that hold (`distinct`: and can be credited to different courses). */
export function countHeld(m, e, ctx) {
  if (e.distinct) return creditDistinct(e.items.map((c) => [support(m, c, ctx), slots(c)]));
  let n = 0;
  for (const c of e.items) if (evalReq(m, c, ctx)) n++;
  return n;
}

/** Courses an option mentions, as a list (memoised per node; the compiler emits the same list). */
const mentionsMemo = new WeakMap();
export function mentions(m, e) {
  let byModel = mentionsMemo.get(e);
  if (!byModel) mentionsMemo.set(e, (byModel = new WeakMap()));
  if (!byModel.has(m)) byModel.set(m, [...referencedCourses(m, e)]);
  return byModel.get(m);
}

/** Units of a `units N from`: distinct held courses mentioned by the options that hold. */
export function unitsHeld(m, e, ctx) {
  const seen = new Set();
  for (const c of e.items) {
    if (!evalReq(m, c, ctx)) continue;
    for (const code of mentions(m, c)) {
      if (ctx.taken.has(code) || (ctx.co && (ctx.coAll || ctx.conc.has(code)))) seen.add(code);
    }
  }
  let u = 0;
  for (const code of seen) { const d = m.courses.get(code); u += (d && d.units) || 0; }
  return u;
}

/** Can `code` be taken now, given history `taken` and courses `concurrent` in the same term? */
export function canTake(m, code, taken, concurrent = EMPTY, permitted = false) {
  const c = m.courses.get(code);
  if (!c) return false;
  if (c.needs && !evalReq(m, c.needs, { taken, conc: concurrent, permitted, co: false })) return false;
  if (c.with && !evalReq(m, c.with, { taken, conc: concurrent, permitted, co: true })) return false;
  return true;
}

/**
 * Least fixpoint of "takeable": all courses reachable from `initial` by taking courses term by term.
 * Coreqs are handled with a greatest fixpoint per round (a set of courses may be taken together).
 * opts.relaxed: permission, notes and credit placeholders count as granted.
 */
export function reach(m, initial = [], opts = {}) {
  const R = new Set(initial);
  const relaxed = !!opts.relaxed;
  const permitted = !!(opts.relaxed || opts.permitted);
  let pending = m.order.filter((c) => !R.has(c));
  for (;;) {
    // candidates: needs hold if every same-term atom is optimistically true
    const cand = [];
    for (const code of pending) {
      const c = m.courses.get(code);
      const ctx = { taken: R, conc: EMPTY, permitted, relaxed, co: false, coAll: true };
      if (c.needs && !evalReq(m, c.needs, ctx)) continue;
      if (c.with && !evalReq(m, c.with, { ...ctx, co: true })) continue;
      cand.push(code);
    }
    if (!cand.length) break;
    // shrink to the set that is consistent when taken together
    const S = new Set(cand);
    let changed = true;
    while (changed) {
      changed = false;
      for (const code of S) {
        const c = m.courses.get(code);
        if (!c.needs && !c.with) continue;
        const ctx = { taken: R, conc: S, permitted, relaxed, co: false };
        const ok = (!c.needs || evalReq(m, c.needs, ctx)) && (!c.with || evalReq(m, c.with, { ...ctx, co: true }));
        if (!ok) { S.delete(code); changed = true; }
      }
    }
    if (!S.size) break;
    for (const c of S) R.add(c);
    pending = pending.filter((c) => !R.has(c));
  }
  return R;
}

/** Courses that become takeable when `code` is added to the history. */
export function unlock(m, code, taken = new Set()) {
  const after = taken instanceof Map ? new Map(taken).set(code, null) : new Set(taken).add(code);
  const out = [];
  for (const c of m.order) {
    if (c === code || taken.has(c)) continue;
    if (!canTake(m, c, taken) && canTake(m, c, after)) out.push(c);
  }
  return out;
}

/** Residual requirement: what is still missing (null when satisfied). */
export function residual(m, e, ctx) {
  if (!e) return null;
  if (evalReq(m, e, ctx)) return null;
  if (e.kind === 'and') {
    const items = e.items.map((c) => residual(m, c, ctx)).filter(Boolean);
    return items.length === 1 ? items[0] : { kind: 'and', items };
  }
  if (e.kind === 'or') return { kind: 'or', items: e.items.map((c) => residual(m, c, ctx) || c) };
  // still missing: (N - held) of the options that do not hold yet; units: the missing units
  if (e.kind === 'nof') {
    if (e.distinct) {
      // held options may still have to give up a course, so every option stays listed
      return { ...e, n: e.n - countHeld(m, e, ctx), items: e.items.map((c) => residual(m, c, ctx) || c) };
    }
    const open = e.items.filter((c) => !evalReq(m, c, ctx));
    return { kind: 'nof', n: e.n - (e.items.length - open.length), items: open.map((c) => residual(m, c, ctx) || c) };
  }
  if (e.kind === 'units') {
    const open = e.items.filter((c) => !evalReq(m, c, ctx));
    return { kind: 'units', n: e.n - unitsHeld(m, e, ctx), items: open.length ? open : e.items };
  }
  return e;
}

// --------------------------------------------------------------------------------------------
// Degree audit
// --------------------------------------------------------------------------------------------

/**
 * Progress of one requirement line: met, and for a top-level `N of` / `units N from` how many
 * options (subjects) or units are held against how many are needed. `missing` is the residual.
 */
export function auditLine(m, line, taken) {
  const ctx = { taken, conc: EMPTY, permitted: false, co: false };
  const e = line.expr;
  const met = evalReq(m, e, ctx);
  const out = { title: line.title, met };
  if (e.kind === 'nof') Object.assign(out, { have: countHeld(m, e, ctx), need: e.n, unit: 'subjects' });
  else if (e.kind === 'units') Object.assign(out, { have: unitsHeld(m, e, ctx), need: e.n, unit: 'units' });
  else Object.assign(out, { have: null, need: null, unit: null });
  if (!met) out.missing = residual(m, e, ctx);
  return out;
}

/** Audit a degree against a history (Set of codes or Map code -> grade). */
export function audit(m, code, taken) {
  const d = m.degrees.get(code);
  if (!d) return null;
  const lines = d.lines.map((l) => auditLine(m, l, taken));
  return { degree: code, title: d.title, met: lines.every((l) => l.met), linesMet: lines.filter((l) => l.met).length, lines };
}

// --------------------------------------------------------------------------------------------
// Plan solver
// --------------------------------------------------------------------------------------------
const BIG = 1e6, PERM_COST = 1000;

/**
 * Choose a small set of extra courses so that every wanted course becomes takeable.
 * For each OR the branch adding the fewest new courses (given what is already chosen) wins,
 * so prerequisites shared between wanted courses are counted once. Permission/notes are a
 * last resort (cost 1000), unknown courses and placeholders are impossible.
 */
export function chooseCourses(m, have, wants) {
  const haveSet = new Set(have);
  const memo = new Map();
  // closure estimate: the courses needed to take `code`, including itself
  function closure(code, stack = new Set()) {
    if (haveSet.has(code)) return { set: new Set(), cost: 0 };
    if (memo.has(code)) return memo.get(code);
    const c = m.courses.get(code);
    if (!c || stack.has(code)) return { set: new Set([code]), cost: BIG };
    stack.add(code);
    const a = est(c.needs, stack), b = est(c.with, stack);
    stack.delete(code);
    const set = new Set([code, ...a.set, ...b.set]);
    const r = { set, cost: set.size + (a.cost - a.set.size) + (b.cost - b.set.size) };
    if (!stack.size || r.cost < BIG) memo.set(code, r);
    return r;
  }
  function est(e, stack) {
    if (!e) return { set: new Set(), cost: 0 };
    switch (e.kind) {
      case 'ref': case 'co': {
        const g = m.groups.get(e.name);
        if (g) return m.badGroups.has(e.name) ? { set: new Set(), cost: BIG } : est(g.expr, stack);
        return closure(e.name, stack);
      }
      case 'credit': return haveSet.has(e.name) ? { set: new Set(), cost: 0 } : { set: new Set(), cost: BIG };
      case 'permission': case 'note': return { set: new Set(), cost: PERM_COST };
      case 'and': {
        const set = new Set(); let extra = 0;
        for (const c of e.items) { const r = est(c, stack); for (const x of r.set) set.add(x); extra += r.cost - r.set.size; }
        return { set, cost: set.size + extra };
      }
      case 'or': {
        let best = null;
        for (const c of e.items) { const r = est(c, stack); if (!best || r.cost < best.cost) best = r; }
        return best;
      }
      case 'nof': case 'units': {
        // cheapest options first, until the count (or the units) is reached
        const rs = e.items.map((c) => ({ c, r: est(c, stack) })).sort((a, b) => a.r.cost - b.r.cost);
        const set = new Set(); let extra = 0, got = 0;
        for (const { c, r } of rs) {
          if (got >= e.n) break;
          for (const x of r.set) set.add(x); extra += r.cost - r.set.size;
          got += e.kind === 'nof' ? 1 : mentions(m, c).reduce((s, x) => s + ((m.courses.get(x) || {}).units || 0), 0);
        }
        return got >= e.n ? { set, cost: set.size + extra } : { set, cost: BIG };
      }
    }
    throw new Error(e.kind);
  }

  const chosen = new Set();
  const permissionFor = new Set();
  const impossible = [];
  const marginal = (r) => {
    let n = 0; for (const x of r.set) if (!chosen.has(x) && !haveSet.has(x)) n++;
    return n + (r.cost - r.set.size);
  };
  function commitCourse(code, why, stack = new Set()) {
    if (haveSet.has(code) || chosen.has(code)) return;
    const c = m.courses.get(code);
    if (!c) { impossible.push({ code, reason: `${code} is not in the catalog`, why }); return; }
    if (stack.has(code)) { impossible.push({ code, reason: `cycle through ${code}`, why }); return; }
    stack.add(code);
    commit(c.needs, code, stack);
    stack.delete(code);
    chosen.add(code);
    commit(c.with, code, stack); // coreq partners may refer back to this course
  }
  function commit(e, owner, stack) {
    if (!e) return;
    switch (e.kind) {
      case 'ref': case 'co': {
        const g = m.groups.get(e.name);
        if (g) { if (!m.badGroups.has(e.name)) commit(g.expr, owner, stack); else impossible.push({ code: e.name, reason: 'group cycle', why: owner }); return; }
        commitCourse(e.name, owner, stack); return;
      }
      case 'credit': if (!haveSet.has(e.name)) impossible.push({ code: e.name, reason: `needs credit ${e.name}`, why: owner }); return;
      case 'permission': case 'note': permissionFor.add(owner); return;
      case 'and': for (const c of e.items) commit(c, owner, stack); return;
      case 'or': {
        // already satisfied by have + chosen?
        const done = new Set([...haveSet, ...chosen]);
        if (evalReq(m, e, { taken: done, conc: done, permitted: false, co: false })) return;
        let best = null, bestCost = Infinity;
        for (const c of e.items) { const k = marginal(est(c, new Set())); if (k < bestCost) { best = c; bestCost = k; } }
        commit(best, owner, stack); return;
      }
      case 'nof': case 'units': {
        // commit the cheapest open options one by one until the requirement holds
        const open = [...e.items];
        for (;;) {
          const done = new Set([...haveSet, ...chosen]);
          if (evalReq(m, e, { taken: done, conc: done, permitted: false, co: false })) return;
          if (e.distinct) {
            // a different course may be needed for an option that already holds: add the cheapest course that raises the count
            const now = { taken: done, conc: done, permitted: false, co: false }, n = countHeld(m, e, now);
            const more = [...new Set(e.items.flatMap((c) => mentions(m, c)))]
              .filter((x) => !done.has(x) && m.courses.has(x) && countHeld(m, e, { ...now, taken: new Set(done).add(x) }) > n)
              .map((x) => [x, marginal(closure(x))]).sort((a, b) => a[1] - b[1])[0];
            if (more && more[1] < BIG) { commitCourse(more[0], owner, stack); if (chosen.has(more[0])) continue; }
          }
          if (!open.length) { impossible.push({ code: owner, reason: `${printCount(e)} cannot be met`, why: owner }); return; }
          let bi = 0, bestCost = Infinity;
          open.forEach((c, i) => { const k = marginal(est(c, new Set())); if (k < bestCost) { bi = i; bestCost = k; } });
          commit(open.splice(bi, 1)[0], owner, stack);
        }
      }
    }
  }
  const printCount = (e) => (e.kind === 'nof' ? `${countHead(e)} (${e.items.length} options)` : `units ${e.n} from (${e.items.length} options)`);
  for (const w of wants) commitCourse(w, null);
  return { chosen, permissionFor, impossible };
}

function* termsFrom(start, seasons) {
  let year = start.year, idx = SEASON_INDEX[start.season];
  const allowed = new Set(seasons);
  const names = ['iap', 'spring', 'summer', 'fall'];
  for (let k = 0; k < 400; k++) {
    if (allowed.has(names[idx])) yield { season: names[idx], year };
    idx++; if (idx === 4) { idx = 0; year++; }
  }
}

/** Solve a plan declaration: which courses, in which term. */
export function solvePlan(m, plan, opts = {}) {
  const have = plan.have.map((h) => h.code);
  const haveMap = new Map(plan.have.map((h) => [h.code, h.grade || null]));
  const wants = plan.want.map((w) => w.code);
  const seasons = plan.terms || ['fall', 'spring'];
  const start = plan.start || { season: seasons[0], year: new Date().getFullYear() };
  const load = plan.load || (plan.loadUnits ? 48 : 4);
  const maxTerms = opts.maxTerms || 16;
  const problems = [];
  for (const w of wants) if (!m.courses.has(w)) problems.push({ code: w, reason: `wanted course ${w} is not in the catalog` });
  const { chosen, permissionFor, impossible } = chooseCourses(m, have, wants.filter((w) => m.courses.has(w)));
  for (const x of impossible) problems.push(x);
  // downstream depth (priority): longest chain from a course to anything that depends on it in the plan
  const deps = new Map([...chosen].map((c) => [c, []]));
  for (const c of chosen) {
    const d = m.courses.get(c);
    for (const r of referencedCourses(m, d.needs)) if (deps.has(r)) deps.get(r).push(c);
    for (const r of referencedCourses(m, d.with)) if (deps.has(r)) deps.get(r).push(c);
  }
  const depth = new Map();
  const depthOf = (c, seen = new Set()) => {
    if (depth.has(c)) return depth.get(c);
    if (seen.has(c)) return 0;
    seen.add(c);
    let best = 0; for (const n of deps.get(c)) best = Math.max(best, 1 + depthOf(n, seen));
    depth.set(c, best); return best;
  };
  const done = new Map(haveMap);
  const left = new Set(chosen);
  const terms = [];
  const unitsOf = (c) => (m.courses.get(c).units ?? 0);
  const offeredIn = (c, season) => { const o = m.courses.get(c).offered; return o == null || o.includes(season); };
  for (const t of termsFrom(start, seasons)) {
    if (!left.size || terms.length >= maxTerms) break;
    const elig = [...left].filter((c) => offeredIn(c, t.season))
      .sort((a, b) => depthOf(b) - depthOf(a) || (wants.includes(a) ? 1 : 0) - (wants.includes(b) ? 1 : 0) || a.localeCompare(b));
    const term = [];
    let used = 0;
    const cost = (c) => (plan.loadUnits ? unitsOf(c) : 1);
    const fits = (cs) => used + cs.reduce((s, c) => s + cost(c), 0) <= load;
    const ok = (c, conc) => canTake(m, c, done, conc, permissionFor.has(c));
    for (const c of elig) {
      if (term.includes(c)) continue;
      const conc = new Set(term);
      if (ok(c, conc)) { if (fits([c])) { term.push(c); used += cost(c); } continue; }
      // try pulling in same-term partners (coreqs) that are themselves takeable now
      const partners = elig.filter((x) => x !== c && !term.includes(x) && ok(x, new Set([...term, c])));
      for (let k = 1; k <= Math.min(2, partners.length); k++) {
        const ps = partners.slice(0, k);
        const all = new Set([...term, c, ...ps]);
        if (ok(c, all) && ps.every((x) => ok(x, all)) && fits([c, ...ps])) {
          for (const x of [c, ...ps]) { term.push(x); used += cost(x); }
          break;
        }
      }
    }
    // final consistency pass (coreqs that were satisfied only by a later-dropped partner)
    let changed = true;
    while (changed) {
      changed = false;
      for (const c of [...term]) if (!ok(c, new Set(term))) { term.splice(term.indexOf(c), 1); changed = true; }
    }
    for (const c of term) { done.set(c, null); left.delete(c); }
    terms.push({ ...t, courses: term.map((c) => ({ code: c, title: m.courses.get(c).title, units: m.courses.get(c).units ?? null, permission: permissionFor.has(c) })) });
  }
  // trim trailing empty terms
  while (terms.length && !terms[terms.length - 1].courses.length) terms.pop();
  for (const c of left) {
    const d = m.courses.get(c);
    let reason = 'could not be scheduled within the term limit';
    if (d.offered && d.offered.length === 0) reason = `${c} is never offered`;
    else if (d.offered && !d.offered.some((s) => seasons.includes(s))) reason = `${c} is only offered in ${d.offered.join('/')}, which the plan does not use`;
    problems.push({ code: c, reason });
  }
  const finish = terms.length ? terms[terms.length - 1] : null;
  let deadlineMet = null;
  if (plan.by) {
    const wantDone = wants.every((w) => done.has(w));
    deadlineMet = wantDone && (!finish || termKey(finish) <= termKey(plan.by));
  }
  return {
    name: plan.name, start, load, loadUnits: !!plan.loadUnits, seasons, terms,
    added: [...chosen].filter((c) => !wants.includes(c)), wants,
    permissionNeeded: [...permissionFor].filter((c) => chosen.has(c)),
    problems, by: plan.by, deadlineMet, finish: finish ? { season: finish.season, year: finish.year } : null,
  };
}

/** Run an `ask` declaration. */
export function runAsk(m, ask) {
  const taken = new Map(ask.given.map((g) => [g.code, g.grade || null]));
  if (ask.op === 'audit') {
    const r = audit(m, ask.code, taken);
    return r ? { op: 'audit', code: ask.code, answer: r.met, ...r } : { op: 'audit', code: ask.code, error: `degree ${ask.code} is not declared` };
  }
  const course = m.courses.get(ask.code);
  if (!course) return { op: ask.op, code: ask.code, error: `${ask.code} is not in the catalog` };
  if (ask.op === 'can') {
    const yes = canTake(m, ask.code, taken);
    const res = { op: 'can', code: ask.code, answer: yes };
    if (!yes) {
      const ctx = { taken, conc: taken, permitted: false, co: false };
      res.missingNeeds = residual(m, course.needs, ctx);
      res.missingWith = residual(m, course.with, { ...ctx, co: true });
      res.permissionWouldHelp = canTake(m, ask.code, taken, new Set(), true);
    }
    return res;
  }
  if (ask.op === 'unlock') return { op: 'unlock', code: ask.code, unlocks: unlock(m, ask.code, taken) };
  if (ask.op === 'path') {
    const r = chooseCourses(m, [...taken.keys()], [ask.code]);
    return { op: 'path', code: ask.code, courses: [...r.chosen], permission: [...r.permissionFor], impossible: r.impossible };
  }
  return { op: ask.op, error: 'unknown ask' };
}

export { walk };
