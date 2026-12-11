// Requisite public API. Works in Node and in the browser (no Node built-ins here).

import { parse } from './parser.js';
import { check, CODES } from './check.js';
import { print, printExpr, stripSpans } from './printer.js';
import { canTake, reach, unlock, solvePlan, runAsk, residual, audit } from './interp.js';
import { compileJS, loadCompiled } from './compile_js.js';
import { toJSON, toDOT, planMarkdown, formatAnswer, auditReport } from './emit.js';
import { simplify } from './simplify.js';
import { buildModel } from './model.js';

export const VERSION = '0.1.0';

/**
 * Parse an entry file and every file it pulls in with `use "path"`.
 * resolve(path, fromFile) -> {file, text} | null
 */
export function load(text, file = '<input>', resolve = null) {
  const asts = [];
  const diagnostics = [];
  const seen = new Set();
  const visit = (src, name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const ast = parse(src, name);
    diagnostics.push(...ast.diagnostics);
    for (const d of ast.decls) {
      if (d.kind !== 'use') continue;
      const r = resolve ? resolve(d.path, name) : null;
      if (!r) {
        diagnostics.push({ code: 'E120', severity: 'error', file: name, span: d.span, message: `cannot load ${JSON.stringify(d.path)}` });
        continue;
      }
      visit(r.text, r.file);
    }
    asts.push(ast);
  };
  visit(text, file);
  // used files first, so the entry file's declarations come last
  return { asts, decls: asts.flatMap((a) => a.decls), diagnostics, entry: file };
}

/** Load + check. By default only diagnostics of the entry file are returned (use all: true for every file). */
export function analyze(text, file = '<input>', resolve = null, opts = {}) {
  const t0 = now();
  const prog = load(text, file, resolve);
  const t1 = now();
  const files = opts.all ? null : [file];
  const res = check(prog.decls, { files });
  const t2 = now();
  const parseDiags = opts.all ? prog.diagnostics : prog.diagnostics.filter((d) => d.file === file);
  const diagnostics = [...parseDiags, ...res.diagnostics].sort((a, b) =>
    (a.file === b.file ? 0 : a.file === file ? 1 : b.file === file ? -1 : String(a.file).localeCompare(String(b.file)))
    || a.span.start.offset - b.span.start.offset || a.code.localeCompare(b.code));
  return { ...prog, model: res.model, reach: res.reach, diagnostics, timing: { parseMs: t1 - t0, checkMs: t2 - t1 } };
}

function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); }

/** Render a diagnostic with a source line and caret, like a compiler. */
export function formatDiagnostic(d, sourceOf) {
  const src = sourceOf ? sourceOf(d.file) : null;
  const { line, col } = d.span.start;
  const head = `${d.file}:${line}:${col}: ${d.severity} ${d.code}: ${d.message}`;
  const out = [head];
  if (src != null) {
    const text = src.split('\n')[line - 1] ?? '';
    const width = d.span.end.line === line ? Math.max(1, d.span.end.col - col) : Math.max(1, text.length - col + 1);
    const gutter = String(line).length;
    out.push(`${' '.repeat(gutter)} |`);
    out.push(`${line} | ${text}`);
    out.push(`${' '.repeat(gutter)} | ${' '.repeat(Math.max(0, col - 1))}${'^'.repeat(width)}`);
  }
  if (d.hint) out.push(`  hint: ${d.hint}`);
  if (d.fix && d.fix.replacement) out.push(`  fix: ${d.fix.title}`);
  return out.join('\n');
}

export {
  parse, check, CODES, print, printExpr, stripSpans, canTake, reach, unlock, solvePlan, runAsk, residual, audit,
  compileJS, loadCompiled, toJSON, toDOT, planMarkdown, formatAnswer, auditReport, simplify, buildModel,
};
