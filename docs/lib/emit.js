// Emitters: JSON IR, Graphviz DOT, Markdown plan table.

import { stripSpans, printExpr, countHead } from './printer.js';
import { referencedCourses, termName } from './model.js';

export const IR_VERSION = 1;

/** JSON intermediate representation of the whole catalog. */
export function toJSON(m) {
  const courses = m.order.map((code) => {
    const c = m.courses.get(code);
    const o = { code, title: c.title };
    if (c.needs) o.needs = stripSpans(c.needs);
    if (c.with) o.with = stripSpans(c.with);
    if (c.offered) o.offered = c.offered;
    if (c.units != null) o.units = c.units;
    if (c.was.length) o.was = c.was.map((w) => w.code);
    if (c.retired) o.retired = c.retired;
    return o;
  });
  const groups = [...m.groups.values()].map((g) => ({ name: g.name, expr: stripSpans(g.expr) }));
  const out = { requisite: IR_VERSION, catalog: m.catalog, groups, courses };
  if (m.degrees && m.degrees.size) {
    out.degrees = [...m.degrees.values()].map((d) => ({ code: d.code, title: d.title, lines: d.lines.map((l) => ({ title: l.title, expr: stripSpans(l.expr) })) }));
  }
  return out;
}

const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/**
 * Graphviz DOT. Without `focus`, one node per course and an edge per referenced course.
 * With `focus`, the requirement trees of the focus course and its direct prerequisites,
 * with explicit AND/OR nodes.
 */
export function toDOT(m, opts = {}) {
  const lines = ['digraph requisite {', '  rankdir=LR;', '  node [shape=box, style="rounded", fontname="Helvetica"];'];
  if (!opts.focus) {
    for (const code of m.order) {
      const c = m.courses.get(code);
      lines.push(`  ${q(code)} [label=${q(code)}];`);
      for (const r of referencedCourses(m, c.needs)) lines.push(`  ${q(r)} -> ${q(code)};`);
      for (const r of referencedCourses(m, c.with)) lines.push(`  ${q(r)} -> ${q(code)} [style=dashed];`);
    }
    lines.push('}');
    return lines.join('\n') + '\n';
  }
  let n = 0;
  const seen = new Set();
  const emitExpr = (e, target, dashed) => {
    if (e.kind === 'and' || e.kind === 'or' || e.kind === 'nof' || e.kind === 'units') {
      const id = `op${n++}`;
      const label = e.kind === 'nof' ? countHead(e).toUpperCase() : e.kind === 'units' ? `${e.n} UNITS` : e.kind.toUpperCase();
      lines.push(`  ${id} [label=${q(label)}, shape=${e.kind === 'and' ? 'box' : 'ellipse'}, style=filled, fillcolor=${e.kind === 'and' ? '"#e8eefc"' : '"#fdf0e0"'}];`);
      lines.push(`  ${id} -> ${q(target)}${dashed ? ' [style=dashed]' : ''};`);
      for (const c of e.items) emitExpr(c, id, false);
      return;
    }
    const label = e.kind === 'ref' || e.kind === 'co' || e.kind === 'credit' ? e.name : printExpr(e);
    const id = e.kind === 'ref' || e.kind === 'co' ? e.name : `leaf${n++}`;
    const known = m.courses.has(id) || m.groups.has(id);
    lines.push(`  ${q(id)} [label=${q(label)}${known ? '' : ', color=red, fontcolor=red'}${e.kind === 'permission' || e.kind === 'note' ? ', shape=note' : ''}];`);
    lines.push(`  ${q(id)} -> ${q(target)}${dashed || e.kind === 'co' ? ' [style=dashed]' : ''};`);
  };
  const expand = (code, depth) => {
    if (seen.has(code) || depth < 0) return;
    seen.add(code);
    const c = m.courses.get(code);
    if (!c) return;
    lines.push(`  ${q(code)} [label=${q(code + (c.title ? '\\n' + c.title : ''))}, penwidth=${depth === opts.depth ? 2 : 1}];`);
    if (c.needs) emitExpr(c.needs, code, false);
    if (c.with) emitExpr(c.with, code, true);
    for (const r of referencedCourses(m, c.needs)) expand(r, depth - 1);
  };
  opts.depth = opts.depth ?? 1;
  expand(opts.focus, opts.depth);
  lines.push('}');
  return lines.join('\n') + '\n';
}

/** A solved plan as a Markdown table. */
export function planMarkdown(r) {
  const out = [`### Plan "${r.name}"`, ''];
  out.push(`| Term | Courses | ${r.loadUnits ? 'Units' : 'Load'} |`);
  out.push('|---|---|---|');
  for (const t of r.terms) {
    const cs = t.courses.map((c) => `${c.code}${c.permission ? ' (permission)' : ''}${c.title ? ` — ${c.title}` : ''}`).join('<br>') || '—';
    const load = r.loadUnits ? t.courses.reduce((s, c) => s + (c.units || 0), 0) : t.courses.length;
    out.push(`| ${termName(t)} | ${cs} | ${load} |`);
  }
  out.push('');
  if (r.added.length) out.push(`Extra courses chosen: ${r.added.join(', ')}`);
  if (r.permissionNeeded.length) out.push(`Needs instructor permission: ${r.permissionNeeded.join(', ')}`);
  if (r.by) out.push(`${r.deadlineMet ? '' : 'W261 '}Deadline ${termName(r.by)}: ${r.deadlineMet ? 'met' : 'MISSED'}${r.finish ? ` (finishes ${termName(r.finish)})` : ''}`);
  for (const p of r.problems) out.push(`E260 plan cannot be completed: ${p.reason}`);
  return out.join('\n') + '\n';
}

/** Print an expression with long option lists cut to `max` entries (for reports). */
export function shortExpr(e, max = 8) {
  const cut = (x) => {
    if (!x.items) return x;
    const items = x.items.slice(0, max).map(cut);
    if (x.items.length > max) items.push({ kind: 'note', text: `${x.items.length - max} more` });
    return { ...x, items };
  };
  return printExpr(cut(e)).replace(/note "(\d+ more)"/g, '… $1');
}

/** Degree audit report: one line per requirement. */
export function auditReport(r, given = []) {
  const out = [`degree ${r.degree}${r.title ? ` "${r.title}"` : ''}${given.length ? ` given ${given.join(', ')}` : ''}`];
  r.lines.forEach((l, i) => {
    const name = l.title != null ? l.title : `line ${i + 1}`;
    const progress = l.unit ? ` (${l.have}/${l.need} ${l.unit})` : '';
    let more = '';
    if (!l.met && l.missing) {
      const x = l.missing;
      const list = (items) => items.slice(0, 8).map((c) => (c.items && c.kind !== 'nof' && c.kind !== 'units' ? `(${shortExpr(c)})` : shortExpr(c))).join(', ')
        + (items.length > 8 ? `, … ${items.length - 8} more` : '');
      more = x.kind === 'nof' ? ` — ${x.n} more${x.distinct ? ' distinct' : ''} of: ${list(x.items)}`
        : x.kind === 'units' ? ` — ${x.n} more units from: ${list(x.items)}`
          : ` — still needs ${shortExpr(x)}`;
    }
    out.push(`  [${l.met ? 'x' : ' '}] ${name}${progress}${more}`);
  });
  out.push(`${r.linesMet} of ${r.lines.length} requirement lines met${r.met ? ' — degree complete' : ''}`);
  return out.join('\n');
}

/** One-line human answer for an `ask`. */
export function formatAnswer(a, res) {
  const given = a.given.length ? ` given ${a.given.map((g) => g.grade ? `${g.code} grade ${g.grade}` : g.code).join(', ')}` : '';
  if (res.error) return `ask ${a.op} ${a.code}${given}: ${res.error}`;
  if (a.op === 'audit') return auditReport(res, a.given.map((g) => g.grade ? `${g.code} grade ${g.grade}` : g.code));
  if (a.op === 'can') {
    if (res.answer) return `can ${a.code}${given}? yes`;
    const parts = [];
    if (res.missingNeeds) parts.push(`still needs ${printExpr(res.missingNeeds)}`);
    if (res.missingWith) parts.push(`must take with ${printExpr(res.missingWith)}`);
    return `can ${a.code}${given}? no — ${parts.join('; ')}${res.permissionWouldHelp ? ' (instructor permission would suffice)' : ''}`;
  }
  if (a.op === 'unlock') return `taking ${a.code}${given} unlocks ${res.unlocks.length} course(s): ${res.unlocks.slice(0, 40).join(', ')}${res.unlocks.length > 40 ? ', …' : ''}`;
  if (a.op === 'path') {
    return `shortest path to ${a.code}${given}: ${res.courses.join(', ') || '(already takeable)'}`
      + (res.permission.length ? `; permission needed for ${res.permission.join(', ')}` : '')
      + (res.impossible.length ? `; impossible: ${res.impossible.map((x) => x.reason).join('; ')}` : '');
  }
  return JSON.stringify(res);
}
