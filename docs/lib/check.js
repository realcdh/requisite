// Requisite checker: name resolution and catalog diagnostics.
// Diagnostic codes are stable; ERRORS.md documents each with a real catalog example.

import { buildModel, walk, referencedCourses, isCompound } from './model.js';
import { reach, evalReq, unitsHeld, countHeld, mentions } from './interp.js';
import { simplify } from './simplify.js';
import { printExpr, countHead } from './printer.js';

export const CODES = {
  E100: 'unexpected character',
  E101: 'unterminated string',
  E110: 'syntax error',
  E120: 'cannot load used file',
  E201: 'unknown course (blocking)',
  W202: 'dead alternative (unknown course next to a live branch)',
  E203: 'renumbered course (stale number)',
  E210: 'self-requisite',
  E211: 'requisite cycle',
  E212: 'duplicate declaration',
  E221: 'unreachable course',
  I222: 'gated by permission or a prose condition',
  W230: 'redundant alternative (absorption)',
  W231: 'duplicate operand',
  W240: 'never-offered course required by others',
  W241: 'retired course required by an active course',
  E250: 'unknown course in plan or ask',
  E260: 'plan cannot be completed',
  W261: 'plan misses its deadline',
  E270: 'unknown course in a degree requirement (blocking)',
  W271: 'dead option in a degree requirement',
  W272: 'degree requires a retired or never-offered course',
  E273: 'degree requirement cannot be met from an empty history',
  I274: 'degree requirement needs permission or a prose condition',
  E275: '`N of` asks for more options than it lists',
  E276: '`units N from` cannot reach N units',
  W277: 'one course counts for several options of an `N of`',
};

/** Visit every node of an expression (compound nodes too). */
const EMPTY = new Set();
function nodes(e, fn) {
  if (!e) return;
  fn(e);
  if (isCompound(e)) for (const c of e.items) nodes(c, fn);
}

const dept = (code) => code.split(/[.\-]/)[0];

export function editDistance(a, b, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** The one nearest declared course in the same department (edit distance <= 2), or null.
 *  A tie means the guess is noise: 6.5370 is one digit away from several real subjects. */
const nearestMemo = new WeakMap();
export function nearest(m, code) {
  if (!nearestMemo.has(m)) nearestMemo.set(m, new Map());
  const memo = nearestMemo.get(m);
  if (!memo.has(code)) memo.set(code, nearestUncached(m, code));
  return memo.get(code);
}
function nearestUncached(m, code) {
  let best = null, bestD = 3, tie = false;
  const d0 = dept(code);
  for (const c of m.order) {
    if (dept(c) !== d0) continue;
    const d = editDistance(code, c, 2);
    if (d < bestD) { best = c; bestD = d; tie = false; } else if (d === bestD) tie = true;
  }
  return tie ? null : best;
}

/**
 * Check a program (all declarations of the entry file and the files it uses).
 * opts.files: restrict reported diagnostics to these files (others are still analysed).
 */
export function check(decls, opts = {}) {
  const m = buildModel(decls);
  const diags = [];
  const add = (d) => diags.push(d);

  // ---- duplicates ----
  for (const { decl, first } of m.duplicates) {
    const name = decl.code || decl.name;
    add({
      code: 'E212', severity: 'error', file: decl.file, span: decl.codeSpan || decl.nameSpan || decl.span,
      message: `${name} is declared twice (first at line ${(first.codeSpan || first.nameSpan || first.span).start.line})`,
      hint: first.kind !== decl.kind ? 'a name is either a course or a group, not both' : 'merge the two declarations',
      related: [{ file: first.file, span: first.codeSpan || first.nameSpan || first.span, message: 'first declaration' }],
      subject: name,
    });
  }

  // ---- references ----
  // "live" assignment: every declared course held, nothing else (permission, notes, credit, unknown = false)
  const allCourses = new Set(m.order);
  const liveCtx = { taken: allCourses, conc: allCourses, permitted: false, co: false };
  const exprsOf = (d) => d.kind === 'course' ? [['needs', d.needs], ['with', d.with]].filter((x) => x[1]) : [['group', d.expr]];
  const owners = [...m.courses.values(), ...m.groups.values()];
  const referencedBy = new Map(); // course code -> Set(owner)
  for (const d of owners) {
    const owner = d.code || d.name;
    for (const [clause, e] of exprsOf(d)) {
      walk(e, (a) => {
        if (a.kind !== 'ref' && a.kind !== 'co') return;
        if (m.courses.has(a.name)) {
          if (!referencedBy.has(a.name)) referencedBy.set(a.name, new Set());
          referencedBy.get(a.name).add(owner);
          if (a.name === owner && d.kind === 'course') {
            add({
              code: 'E210', severity: 'error', file: d.file, span: a.span, subject: owner,
              message: `${owner} lists itself as a ${clause === 'with' ? 'corequisite' : 'prerequisite'}`,
              hint: 'remove the self-reference; nobody can take a course before taking it',
              fix: dropFix(e, a),
            });
          }
          return;
        }
        if (m.groups.has(a.name)) return;
        // unknown name: renumbered? dead alternative? blocking?
        const holds = (val) => evalReq(m, substitute(e, a, val), liveCtx);
        const blocking = !holds(false); // false: still satisfiable without it -> dead alternative
        const renamed = m.was.get(a.name);
        if (renamed) {
          const to = renamed[0];
          add({
            code: 'E203', severity: blocking ? 'error' : 'warning', file: d.file, span: a.span, subject: owner, target: a.name,
            message: `${a.name} no longer exists: renumbered — did you mean ${to} (was ${a.name})?`
              + (blocking ? '' : ' (another alternative still works)'),
            hint: renamed.length > 1 ? `several courses were ${a.name}: ${renamed.join(', ')}` : undefined,
            fix: { file: d.file, span: nameSpan(a), replacement: to, title: `Replace ${a.name} with ${to}` },
            blocking,
          });
          return;
        }
        const near = nearest(m, a.name);
        if (!blocking) {
          add({
            code: 'W202', severity: 'warning', file: d.file, span: a.span, subject: owner, target: a.name,
            message: `${a.name} is not in the catalog; this alternative is dead (the requirement is still satisfiable without it)`,
            hint: near ? `did you mean ${near}? otherwise delete the dead alternative` : 'delete the dead alternative',
            fix: dropFix(e, a),
          });
        } else {
          add({
            code: 'E201', severity: 'error', file: d.file, span: a.span, subject: owner, target: a.name,
            message: `unknown course ${a.name}` + (d.kind === 'course' ? `: ${owner} cannot be satisfied without it` : ''),
            hint: near ? `did you mean ${near}?` : 'declare the course, or fix the number',
            fix: near ? { file: d.file, span: nameSpan(a), replacement: near, title: `Replace ${a.name} with ${near}` } : undefined,
          });
        }
      });
    }
  }

  // ---- cycles ----
  // Graph over courses with prerequisite edges (needs) and corequisite edges (with), groups
  // expanded. A strongly connected component is a defect when it contains a prerequisite edge:
  // corequisites alone may legitimately point at each other (taken together), but "A before B"
  // inside a cycle can never be satisfied. Self-loops are reported as E210.
  const pre = new Map(), all = new Map();
  for (const c of m.courses.values()) {
    const p = [...referencedCourses(m, c.needs)].filter((r) => m.courses.has(r) && r !== c.code);
    const w = [...referencedCourses(m, c.with)].filter((r) => m.courses.has(r) && r !== c.code);
    pre.set(c.code, new Set(p));
    all.set(c.code, [...new Set([...p, ...w])]);
  }
  for (const comp of tarjan(all)) {
    const inComp = new Set(comp);
    let edge = null;
    for (const a of [...comp].sort()) {
      const b = [...pre.get(a)].sort().find((x) => inComp.has(x));
      if (b) { edge = [a, b]; break; }
    }
    if (!edge) continue; // corequisites only: fine
    const back = shortestPath(all, edge[1], edge[0], inComp) || [edge[1], edge[0]];
    const path = [edge[0], ...back.slice(0, -1)];
    const steps = path.map((x, i) => {
      const y = path[(i + 1) % path.length];
      return `${x} ${pre.get(x).has(y) ? 'needs' : 'with'} ${y}`;
    });
    const viaCoreq = steps.some((s) => s.includes(' with '));
    const first = m.courses.get(edge[0]);
    add({
      code: 'E211', severity: 'error', file: first.file, span: first.codeSpan, subject: edge[0],
      message: `requisite cycle: ${steps.join('; ')}` + (viaCoreq ? ' (a prerequisite and a corequisite point at each other)' : ''),
      hint: viaCoreq ? `if these are meant to be taken together, make ${edge[1]} a corequisite of ${edge[0]} (with ${edge[1]})` : 'one of these prerequisites must be removed or turned into a corequisite (with)',
      related: path.slice(1).map((c) => ({ file: m.courses.get(c).file, span: m.courses.get(c).codeSpan, message: `${c} is part of the cycle` })),
      cycle: path, viaCoreq,
    });
  }
  for (const g of m.badGroups) {
    const gd = m.groups.get(g);
    add({ code: 'E211', severity: 'error', file: gd.file, span: gd.nameSpan, subject: g, message: `group ${g} is defined in terms of itself`, cycle: [g] });
  }

  // ---- reachability ----
  const strict = reach(m, [], {});
  const relaxed = reach(m, [], { relaxed: true });
  const explainMemo = new Map();
  const explainCourse = (code, stack) => {
    if (explainMemo.has(code)) return explainMemo.get(code);
    if (stack.has(code)) return { kind: 'cycle', code };
    stack.add(code);
    const c = m.courses.get(code);
    const ctx = { taken: relaxed, conc: relaxed, permitted: true, relaxed: true, co: false };
    let r = null;
    if (c.needs && !evalReq(m, c.needs, ctx)) r = explainExpr(c.needs, code, ctx, stack, 'needs');
    else if (c.with) r = explainExpr(c.with, code, { ...ctx, co: true }, stack, 'with');
    stack.delete(code);
    r = r || { kind: 'unknown-cause', code };
    explainMemo.set(code, r);
    return r;
  };
  const explainExpr = (e, owner, ctx, stack, rel) => {
    if (evalReq(m, e, ctx)) return null;
    switch (e.kind) {
      case 'and': for (const x of e.items) { const r = explainExpr(x, owner, ctx, stack, rel); if (r) return r; } return null;
      case 'or': {
        // prefer a root cause that is a real defect (unknown > self > cycle > via)
        const rs = e.items.map((x) => explainExpr(x, owner, ctx, stack, rel)).filter(Boolean);
        const rank = (r) => ({ unknown: 0, self: 1, cycle: 2, 'group-cycle': 2 }[root(r).kind] ?? 3);
        rs.sort((a, b) => rank(a) - rank(b));
        return rs[0] ? { ...rs[0], alternatives: rs.length } : null;
      }
      case 'ref': case 'co': {
        if (m.groups.has(e.name)) {
          if (m.badGroups.has(e.name)) return { kind: 'group-cycle', code: e.name, span: e.span };
          return explainExpr(m.groups.get(e.name).expr, owner, ctx, stack, rel);
        }
        if (!m.courses.has(e.name)) return { kind: 'unknown', code: e.name, span: e.span, rel };
        if (e.name === owner) return { kind: 'self', code: e.name, span: e.span, rel };
        return { kind: 'via', code: e.name, span: e.span, rel, cause: explainCourse(e.name, stack) };
      }
      case 'nof': case 'units': {
        for (const x of e.items) { const r = explainExpr(x, owner, ctx, stack, rel); if (r) return r; }
        return { kind: 'other', span: e.span };
      }
      default: return { kind: 'other', span: e.span };
    }
  };
  for (const code of m.order) {
    const c = m.courses.get(code);
    if (!c.needs && !c.with) continue;
    if (relaxed.has(code)) {
      if (!strict.has(code)) {
        add({
          code: 'I222', severity: 'info', file: c.file, span: c.codeSpan, subject: code,
          message: `${code} can only be taken with instructor permission, a prose condition or placeholder credit`,
        });
      }
      continue;
    }
    const why = explainCourse(code, new Set());
    const r = root(why);
    const chain = chainOf(why);
    // e.g. "1.C01 needs 6.C01 with 1.C01 (cycle)"
    let path = code;
    for (let x = why; x; x = x.kind === 'via' ? x.cause : null) {
      if (x.kind === 'via') path += ` ${x.rel || 'needs'} ${x.code}`;
      else if (x.kind === 'cycle') break;
      else if (x.code) path += ` ${x.rel || 'needs'} ${x.code}`;
    }
    const describe = {
      unknown: `${r.code} is not in the catalog`,
      self: `${r.code} requires itself`,
      cycle: `cycle back to ${r.code}`,
      'group-cycle': `group ${r.code} is cyclic`,
    }[r.kind] || 'no satisfiable alternative';
    add({
      code: 'E221', severity: 'error', file: c.file, span: c.codeSpan, subject: code,
      message: `${code} is unreachable (no permission-free path from an empty history): ${path} — ${describe}`,
      blocker: { kind: r.kind, code: r.code, chain },
    });
  }

  // ---- simplification: redundant alternatives ----
  const lineExprs = (d) => d.lines.map((l) => ['require', l.expr]);
  for (const d of [...owners, ...m.degrees.values()]) {
    for (const [, e] of (d.kind === 'degree' ? lineExprs(d) : exprsOf(d))) {
      const { findings } = simplify(e);
      for (const f of findings) {
        // long elective lists would bury the message, so anything past 120 characters is cut
        const cut = (t) => (t.length > 120 ? `${t.slice(0, 110).replace(/\S*$/, '')}… (${t.length} characters)` : t);
        const show = (x) => cut(x.kind === 'and' || x.kind === 'or' ? `(${printExpr(x)})` : printExpr(x));
        const removed = show(f.removed), by = show(f.by);
        if (f.kind === 'duplicate') {
          add({ code: 'W231', severity: 'warning', file: d.file, span: f.removed.span || d.span, subject: d.code || d.name,
            message: `${removed} appears twice in the same '${f.op}'`, hint: 'delete the repeated operand' });
        } else {
          add({ code: 'W230', severity: 'warning', file: d.file, span: f.removed.span || d.span, subject: d.code || d.name,
            message: f.op === 'or'
              ? `redundant alternative: ${removed} is absorbed by ${by} (A or (A and B) = A)`
              : `redundant requirement: ${removed} is implied by ${by} (A and (A or B) = A)`,
            hint: `simplifies to ${cut(printExpr(simplify(e).expr))}` });
        }
      }
    }
  }

  // ---- offering ----
  for (const [code, refs] of referencedBy) {
    const c = m.courses.get(code);
    if (c.offered && c.offered.length === 0) {
      add({ code: 'W240', severity: 'warning', file: c.file, span: c.codeSpan, subject: code,
        message: `${code} is never offered, but ${refs.size} course${refs.size > 1 ? 's' : ''} require${refs.size > 1 ? '' : 's'} it (${[...refs].slice(0, 5).join(', ')}${refs.size > 5 ? ', …' : ''})`,
        dependents: [...refs] });
    }
  }
  for (const d of m.courses.values()) {
    if (d.retired) continue;
    for (const [, e] of exprsOf(d)) {
      walk(e, (a) => {
        if ((a.kind === 'ref' || a.kind === 'co') && m.courses.has(a.name) && m.courses.get(a.name).retired) {
          const r = m.courses.get(a.name).retired;
          add({ code: 'W241', severity: 'warning', file: d.file, span: a.span, subject: d.code, target: a.name,
            message: `${d.code} requires ${a.name}, which was last offered ${r.season} ${r.year}` });
        }
      });
    }
  }

  // ---- counts: `N of` and `units N from`, anywhere ----
  const everything = { taken: allCourses, conc: allCourses, permitted: true, relaxed: true, co: true, coAll: true };
  for (const d of [...owners, ...m.degrees.values()]) {
    const subject = d.code || d.name;
    for (const [, e] of (d.kind === 'degree' ? lineExprs(d) : exprsOf(d))) {
      nodes(e, (x) => {
        if (x.kind === 'nof' && x.n > x.items.length) {
          add({ code: 'E275', severity: 'error', file: d.file, span: x.span, subject,
            message: `'${countHead(x)}' lists only ${x.items.length} option${x.items.length > 1 ? 's' : ''}; it can never be met`,
            hint: `lower the count to at most ${x.items.length}, or add the missing options` });
        } else if (x.distinct) {
          const max = countHeld(m, x, everything);
          if (max < x.n) add({ code: 'E275', severity: 'error', file: d.file, span: x.span, subject,
            message: `'${countHead(x)}' can credit at most ${max} option${max === 1 ? '' : 's'} to different courses; it can never be met`,
            hint: 'lower the count, or add options with other courses' });
        }
        // a prose option (no course in it) has unknown units: no bound
        if (x.kind === 'units' && x.items.every((c) => mentions(m, c).length)) {
          const max = unitsHeld(m, x, everything);
          if (max < x.n) {
            const noUnits = new Set();
            for (const c of x.items) for (const code of mentions(m, c)) if (!m.courses.has(code) || !m.courses.get(code).units) noUnits.add(code);
            add({ code: 'E276', severity: 'error', file: d.file, span: x.span, subject,
              message: `'units ${x.n} from' can reach at most ${max} units, even taking every option`
                + (noUnits.size ? ` (${noUnits.size} option course${noUnits.size > 1 ? 's have' : ' has'} no units or no declaration: ${[...noUnits].slice(0, 5).join(', ')}${noUnits.size > 5 ? ', …' : ''})` : ''),
              hint: 'lower the units, or add options' });
          }
        }
        if (x.kind === 'nof' && !x.distinct && x.n > 1) {
          const count = new Map(); // course -> number of distinct options that mention it
          const seenOpt = new Set();
          for (const c of x.items) {
            const k = printExpr(c);
            if (seenOpt.has(k)) continue; // an exact repeat is W231
            seenOpt.add(k);
            for (const code of mentions(m, c)) count.set(code, (count.get(code) || 0) + 1);
          }
          const shared = [...count].filter(([, n]) => n > 1).map(([c]) => c);
          if (shared.length) {
            add({ code: 'W277', severity: 'warning', file: d.file, span: x.span, subject, shared,
              message: `${shared.length} course${shared.length > 1 ? 's' : ''} appear${shared.length > 1 ? '' : 's'} in more than one option of '${x.n} of' (${shared.slice(0, 5).join(', ')}${shared.length > 5 ? ', …' : ''}); one course can count for each of those options`,
              hint: `if a course may count only once, write '${x.n} distinct of'`,
              fix: { file: d.file, span: { start: x.span.start, end: x.items[0].span.start }, replacement: `${x.n} distinct of (`, title: `Write '${x.n} distinct of'` } });
          }
        }
      });
    }
  }

  // ---- degrees ----
  // live check for degree lines: every catalog course held; prose conditions (note) count as met,
  // since a person judges them (e.g. FireRoad's "One subject of at least 6 units in Course 10")
  const degreeLive = { ...liveCtx, permitted: true };
  for (const d of m.degrees.values()) {
    d.lines.forEach((l, i) => {
      const label = l.title != null ? `"${l.title}"` : `line ${i + 1}`;
      walk(l.expr, (a) => {
        if (a.kind !== 'ref' && a.kind !== 'co') return;
        if (m.groups.has(a.name)) return;
        const c = m.courses.get(a.name);
        if (c) {
          const why = c.retired ? `was last offered ${c.retired.season} ${c.retired.year}` : c.offered && c.offered.length === 0 ? 'is never offered' : null;
          if (why) add({ code: 'W272', severity: 'warning', file: d.file, span: a.span, subject: d.code, target: a.name,
            message: `${d.code} ${label} lists ${a.name}, which ${why}`, line: label });
          return;
        }
        const blocking = !evalReq(m, substitute(l.expr, a, false), degreeLive);
        const renamed = m.was.get(a.name);
        const near = renamed ? renamed[0] : nearest(m, a.name);
        add({
          code: blocking ? 'E270' : 'W271', severity: blocking ? 'error' : 'warning', file: d.file, span: a.span, subject: d.code, target: a.name,
          message: `${d.code} ${label}: ${a.name} is not in the catalog`
            + (renamed ? ` (renumbered: did you mean ${near} (was ${a.name})?)` : '')
            + (blocking ? '; the requirement cannot be met without it' : '; the other options can still meet the requirement'),
          hint: near && !renamed ? `did you mean ${near}?` : undefined,
          fix: near ? { file: d.file, span: nameSpan(a), replacement: near, title: `Replace ${a.name} with ${near}` } : undefined,
          renamed: !!renamed, blocking, line: label,
        });
      });
      // reachability: the line holds if every catalog course were taken (else E270 already explains why);
      // does it hold with only the courses reachable from an empty history?
      if (!evalReq(m, l.expr, degreeLive)) return;
      const strictCtx = { taken: strict, conc: EMPTY, permitted: false, co: false };
      if (evalReq(m, l.expr, strictCtx)) return;
      const viaPermission = evalReq(m, l.expr, { taken: relaxed, conc: EMPTY, permitted: true, relaxed: true, co: false });
      const listed = [...referencedCourses(m, l.expr)].filter((x) => m.courses.has(x));
      const blockers = listed.filter((x) => !(viaPermission ? strict : relaxed).has(x));
      const show = `${blockers.slice(0, 5).join(', ')}${blockers.length > 5 ? ', …' : ''}`;
      add({
        code: viaPermission ? 'I274' : 'E273', severity: viaPermission ? 'info' : 'error', file: d.file, span: l.span, subject: d.code,
        message: `${d.code} ${label} ` + (viaPermission
          ? `can only be met with instructor permission, a prose condition or placeholder credit (permission-gated: ${show})`
          : `cannot be met from an empty history, even with permission (unreachable, see E221: ${show})`),
        blockers, line: label,
      });
    });
  }

  // ---- plans and asks ----
  const unknownIn = (code, span, file, what) => {
    if (m.courses.has(code)) return;
    const renamed = m.was.get(code);
    const near = renamed ? renamed[0] : nearest(m, code);
    add({ code: 'E250', severity: 'error', file, span, subject: code,
      message: `${what} ${code} is not in the catalog` + (renamed ? ` (renumbered: did you mean ${near} (was ${code})?)` : ''),
      hint: near && !renamed ? `did you mean ${near}?` : undefined,
      fix: near ? { file, span, replacement: near, title: `Replace ${code} with ${near}` } : undefined });
  };
  for (const p of m.plans) {
    for (const h of p.have) unknownIn(h.code, h.span, p.file, 'course');
    for (const w of p.want) unknownIn(w.code, w.span, p.file, 'wanted course');
  }
  for (const a of m.asks) {
    if (a.op === 'audit') {
      if (!m.degrees.has(a.code)) add({ code: 'E250', severity: 'error', file: a.file, span: a.codeSpan, subject: a.code, message: `degree ${a.code} is not declared` });
    } else unknownIn(a.code, a.codeSpan, a.file, 'course');
    for (const g of a.given) unknownIn(g.code, g.span, a.file, 'course');
  }

  // Diagnostics about a retired course (FireRoad `is_historical`) are kept but downgraded to notes:
  // the entry is history, not a requirement anyone can hit today.
  for (const d of diags) {
    const c = d.subject && m.courses.get(d.subject);
    if (c && c.retired && d.severity !== 'info') {
      d.severity = 'info';
      d.retired = true;
      d.message += ` [in retired course ${c.code}, last offered ${c.retired.season} ${c.retired.year}]`;
    }
  }

  const files = opts.files ? new Set(opts.files) : null;
  const out = files ? diags.filter((d) => files.has(d.file)) : diags;
  out.sort((a, b) => (a.file || '').localeCompare(b.file || '') || a.span.start.offset - b.span.start.offset || a.code.localeCompare(b.code));
  return { model: m, diagnostics: out, reach: { strict, relaxed } };
}

function root(r) { let x = r; while (x && x.kind === 'via') x = x.cause; return x || {}; }
function chainOf(r) { const c = []; let x = r; while (x && x.kind === 'via') { c.push(x.code); x = x.cause; } return c; }
function nameSpan(a) {
  // the code inside an atom such as `with 6.1200` or `6.1200 grade C`
  const s = a.span;
  if (a.kind === 'co') { const len = a.name.length; return { start: { ...s.end, offset: s.end.offset - len, col: s.end.col - len }, end: s.end }; }
  return { start: s.start, end: { ...s.start, offset: s.start.offset + a.name.length, col: s.start.col + a.name.length } };
}

/** Replace one atom (by identity) with a constant true/false leaf. */
function substitute(e, atom, val) {
  if (e === atom) return val ? { kind: 'and', items: [] } : { kind: 'or', items: [] };
  if (isCompound(e)) return { ...e, items: e.items.map((c) => substitute(c, atom, val)) };
  return e;
}

/** Quick fix that removes an atom from its enclosing OR (only offered when it is an OR operand). */
function dropFix(e, atom) {
  const parent = findParent(e, atom);
  if (!parent || parent.kind !== 'or') return undefined;
  const i = parent.items.indexOf(atom);
  const neighbour = i > 0 ? parent.items[i - 1] : parent.items[i + 1];
  if (!neighbour || !neighbour.span || !atom.span) return undefined;
  const span = i > 0 ? { start: neighbour.span.end, end: atom.span.end } : { start: atom.span.start, end: neighbour.span.start };
  return { span, replacement: '', title: `Delete ${printExpr(atom)}` };
}
function findParent(e, atom) {
  if (!isCompound(e)) return null;
  if (e.items.includes(atom)) return e;
  for (const c of e.items) { const r = findParent(c, atom); if (r) return r; }
  return null;
}

/** Iterative Tarjan SCC; returns components with more than one node. */
export function tarjan(graph) {
  let index = 0;
  const idx = new Map(), low = new Map(), onStack = new Set(), stack = [], out = [];
  for (const v0 of graph.keys()) {
    if (idx.has(v0)) continue;
    const work = [[v0, 0]];
    idx.set(v0, index); low.set(v0, index); index++; stack.push(v0); onStack.add(v0);
    while (work.length) {
      const top = work[work.length - 1];
      const [v, i] = top;
      const edges = graph.get(v) || [];
      if (i < edges.length) {
        top[1]++;
        const w = edges[i];
        if (!graph.has(w)) continue;
        if (!idx.has(w)) {
          idx.set(w, index); low.set(w, index); index++; stack.push(w); onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      } else {
        work.pop();
        if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u), low.get(v))); }
        if (low.get(v) === idx.get(v)) {
          const comp = [];
          let w;
          do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
          if (comp.length > 1) out.push(comp);
        }
      }
    }
  }
  return out;
}

/** Shortest path from a to b using only nodes in `allowed` (BFS); returns [a, ..., b] or null. */
function shortestPath(graph, a, b, allowed) {
  const prev = new Map([[a, null]]);
  const queue = [a];
  while (queue.length) {
    const v = queue.shift();
    if (v === b) { const path = []; for (let x = b; x !== null; x = prev.get(x)) path.push(x); return path.reverse(); }
    for (const w of graph.get(v) || []) if (allowed.has(w) && !prev.has(w)) { prev.set(w, v); queue.push(w); }
  }
  return null;
}
