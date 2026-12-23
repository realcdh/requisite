// Requisite canonical printer (the `fmt` command).
// Prints an AST back to source in one canonical layout. Comments are kept: each comment is
// attached to the nearest declaration or clause (leading, or trailing on the same line).
// Invariants (tested): parse(print(ast)) equals ast modulo spans; print is idempotent.

import { isCompound } from './model.js';

export function quote(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export function printExpr(e) {
  switch (e.kind) {
    case 'ref': return e.grade ? `${e.name} grade ${e.grade}` : e.name;
    case 'co': return `with ${e.name}`;
    case 'credit': return e.grade ? `credit ${e.name} grade ${e.grade}` : `credit ${e.name}`;
    case 'permission': return 'permission';
    case 'note': return `note ${quote(e.text)}`;
    case 'and': return e.items.map((c) => (c.kind === 'and' || c.kind === 'or') ? `(${printExpr(c)})` : printExpr(c)).join(' and ');
    // mixed and/or is always parenthesised: canonical form never relies on precedence
    case 'or': return e.items.map((c) => (c.kind === 'or' || c.kind === 'and') ? `(${printExpr(c)})` : printExpr(c)).join(' or ');
    // option lists are self-delimiting; compound options are parenthesised for readability
    case 'nof': return `${countHead(e)} (${e.items.map(option).join(', ')})`;
    case 'units': return `units ${e.n} from (${e.items.map(option).join(', ')})`;
    default: throw new Error(`printExpr: unknown node kind ${e.kind}`);
  }
}

/** `3 of` or `3 distinct of`. */
export const countHead = (e) => `${e.n}${e.distinct ? ' distinct' : ''} of`;

function option(c) { return (c.kind === 'and' || c.kind === 'or') ? `(${printExpr(c)})` : printExpr(c); }

/**
 * printExpr, wrapped to `width` columns for long degree lines: breaks only between the operands
 * of and/or and between options, continuation lines indented to `ind`. Strings are never split,
 * so the output always parses back to the same expression.
 */
export function printWrapped(e, col, ind, width = 100) {
  const flat = printExpr(e);
  if (col + flat.length <= width || !isCompound(e)) return flat;
  const paren = (c) => c.kind === 'and' || c.kind === 'or';
  let head = '', sep = ` ${e.kind}`, tail = '';
  if (e.kind === 'nof') { head = `${countHead(e)} (`; sep = ','; tail = ')'; }
  if (e.kind === 'units') { head = `units ${e.n} from (`; sep = ','; tail = ')'; }
  let out = head, cur = col + head.length;
  const after = (text, from) => (text.includes('\n') ? text.length - text.lastIndexOf('\n') - 1 : from + text.length);
  e.items.forEach((c, i) => {
    const end = i === e.items.length - 1 ? tail : sep;
    const lead = i === 0 ? '' : ' ';
    const flatPiece = (paren(c) ? `(${printExpr(c)})` : printExpr(c)) + end;
    if (cur + lead.length + flatPiece.length <= width) { out += lead + flatPiece; cur += lead.length + flatPiece.length; return; }
    if (i > 0 || head) { out += '\n' + ' '.repeat(ind); cur = ind; }
    const body = paren(c) ? `(${printWrapped(c, cur + 1, ind + 2, width)})` : printWrapped(c, cur, ind + 2, width);
    out += body + end;
    cur = after(body + end, cur);
  });
  return out;
}

const item = (it) => it.grade ? `${it.code} grade ${it.grade}` : it.code;
const when = (w) => `${w.season} ${w.year}`;

// --- comment attachment -------------------------------------------------------------------
function attachComments(ast) {
  const anchors = []; // {decl, sub, start, startLine, endLine}
  for (const d of (ast.comments && ast.comments.length ? ast.decls : [])) {
    const head = d.headSpan || d.span;
    if (!head) continue;
    anchors.push({ decl: d, sub: '', start: head.start.offset, startLine: head.start.line, endLine: head.end.line });
    for (const c of d.clauses || []) {
      if (c.broken || !c.span) continue;
      anchors.push({ decl: d, sub: c.name, start: c.span.start.offset, startLine: c.span.start.line, endLine: c.span.end.line });
    }
  }
  anchors.sort((a, b) => a.start - b.start);
  const leading = new Map(), trailing = new Map(), tail = [];
  const push = (m, a, text) => {
    if (!m.has(a.decl)) m.set(a.decl, new Map());
    const mm = m.get(a.decl);
    if (!mm.has(a.sub)) mm.set(a.sub, []);
    mm.get(a.sub).push(text);
  };
  let k = 0;
  for (const c of ast.comments || []) {
    while (k < anchors.length && anchors[k].start < c.start.offset) k++;
    const prev = anchors[k - 1], nextA = anchors[k];
    if (prev && prev.startLine <= c.start.line && c.start.line <= prev.endLine) push(trailing, prev, c.text);
    else if (nextA) push(leading, nextA, c.text);
    else tail.push(c.text);
  }
  const get = (m, decl, sub) => (m.get(decl) && m.get(decl).get(sub)) || [];
  return { leading: (d, s) => get(leading, d, s), trailing: (d, s) => get(trailing, d, s), tail };
}

export function print(ast) {
  const cm = attachComments(ast);
  const out = [];
  let prevKind = null;
  const line = (indent, text, trailing) => {
    out.push(' '.repeat(indent) + text + (trailing && trailing.length ? '  ' + trailing.join(' ') : ''));
  };
  const leadingLines = (indent, list) => { for (const t of list) out.push(' '.repeat(indent) + t); };

  for (const d of ast.decls) {
    const blank = prevKind !== null && (d.kind === 'course' || d.kind === 'plan' || d.kind === 'degree' || d.kind !== prevKind);
    if (blank) out.push('');
    prevKind = d.kind;
    leadingLines(0, cm.leading(d, ''));
    const tr = (sub = '') => cm.trailing(d, sub);
    const ld = (sub) => cm.leading(d, sub);
    switch (d.kind) {
      case 'catalog': line(0, `catalog ${quote(d.name)}`, tr()); break;
      case 'use': line(0, `use ${quote(d.path)}`, tr()); break;
      case 'group': line(0, `group ${d.name} = ${printExpr(d.expr)}`, tr()); break;
      case 'ask': {
        const given = d.given.length ? ` given ${d.given.map(item).join(', ')}` : '';
        line(0, `ask ${d.op} ${d.code}${given}`, tr());
        break;
      }
      case 'course': {
        line(0, `course ${d.code}${d.title != null ? ' ' + quote(d.title) : ''}`, tr());
        const clause = (name, text) => { leadingLines(2, ld(name)); line(2, text, tr(name)); };
        if (d.needs) clause('needs', `needs ${printExpr(d.needs)}`);
        if (d.with) clause('with', `with ${printExpr(d.with)}`);
        if (d.offered) clause('offered', d.offered.length ? `offered ${d.offered.join(' ')}` : 'offered none');
        if (d.units != null) clause('units', `units ${d.units}`);
        if (d.was.length) clause('was', `was ${d.was.map((w) => w.code).join(', ')}`);
        if (d.retired) clause('retired', `retired ${when(d.retired)}`);
        // comments attached to clauses we did not print (should not happen) are kept
        break;
      }
      case 'degree': {
        line(0, `degree ${d.code}${d.title != null ? ' ' + quote(d.title) : ''}`, tr());
        d.lines.forEach((l, i) => {
          const name = `require#${i}`;
          const head = `require ${l.title != null ? quote(l.title) + ' ' : ''}`;
          leadingLines(2, ld(name));
          line(2, head + printWrapped(l.expr, 2 + head.length, 6), tr(name));
        });
        break;
      }
      case 'plan': {
        line(0, `plan ${quote(d.name)}`, tr());
        const clause = (name, text) => { leadingLines(2, ld(name)); line(2, text, tr(name)); };
        if (d.start) clause('start', `start ${when(d.start)}`);
        if (d.have.length) clause('have', `have ${d.have.map(item).join(', ')}`);
        if (d.want.length) clause('want', `want ${d.want.map((w) => w.code).join(', ')}${d.by ? ' by ' + when(d.by) : ''}`);
        if (d.load != null) clause('load', `load ${d.load}${d.loadUnits ? ' units' : ''}`);
        if (d.terms) clause('terms', `terms ${d.terms.join(' ')}`);
        break;
      }
      default: throw new Error(`print: unknown declaration ${d.kind}`);
    }
  }
  if (cm.tail.length) { if (out.length) out.push(''); out.push(...cm.tail); }
  return out.join('\n') + '\n';
}

/** Remove spans, files and other position data so two ASTs can be compared structurally. */
export function stripSpans(node) {
  if (Array.isArray(node)) return node.map(stripSpans);
  if (node && typeof node === 'object') {
    const o = {};
    for (const k of Object.keys(node)) {
      if (k === 'span' || k === 'codeSpan' || k === 'nameSpan' || k === 'headSpan' || k === 'file' || k === 'clauses' || k === 'comments' || k === 'diagnostics') continue;
      o[k] = stripSpans(node[k]);
    }
    return o;
  }
  return node;
}
