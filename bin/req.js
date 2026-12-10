#!/usr/bin/env node
// Requisite command line.
//   req check <file> [--all] [--info] [--json] [--max N]
//   req fmt <file...> [--write | --check]
//   req plan <file> [--name NAME] [--json]
//   req ask <file> ["can CODE given A, B" | "unlock CODE given ..." | "path CODE given ..."]
//   req compile <file> --target js|json|dot [--focus CODE] [-o OUT]
//   req import mit <courses_all.json> [-o catalogs/mit.req]
//   req import gt <dir-with-term-json> [-o catalogs/gt.req] [--terms 202502,...]
// Exit codes: 0 success; 1 errors found (diagnostics, unsolvable plan, `ask can` answered no);
//             2 usage or I/O error.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyze, formatDiagnostic, print, parse, solvePlan, runAsk, compileJS, toJSON, toDOT,
  planMarkdown, formatAnswer, VERSION,
} from '../src/index.js';
import { importMIT } from '../importers/mit.js';
import { importGT } from '../importers/gt.js';

const USAGE = `Requisite ${VERSION} — course prerequisites as code

usage:
  req check <file> [--all] [--info] [--json] [--max N]
  req fmt <file...> [--write | --check]
  req plan <file> [--name NAME] [--json]
  req ask <file> ["can CODE given A, B"]
  req compile <file> --target js|json|dot [--focus CODE] [-o OUT]
  req import mit <courses_all.json> [-o catalogs/mit.req]
  req import gt <dir> [-o catalogs/gt.req] [--terms 202502,202508,...]`;

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') flags.o = argv[++i];
    else if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (['target', 'name', 'max', 'focus', 'terms', 'depth'].includes(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const die = (msg, code = 2) => { process.stderr.write(msg + '\n'); process.exit(code); };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { die(`req: cannot read ${f}: ${e.code || e.message}`); } };

function resolver(p, from) {
  const file = path.resolve(path.dirname(from), p);
  try { return { file: path.relative(process.cwd(), file) || file, text: fs.readFileSync(file, 'utf8') }; } catch { return null; }
}

function loadFile(file, opts = {}) {
  const text = readText(file);
  const rel = path.relative(process.cwd(), path.resolve(file)) || file;
  const r = analyze(text, rel, resolver, opts);
  r.sourceOf = (f) => (f === rel ? text : (() => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } })());
  return r;
}

function summary(diags) {
  const n = (s) => diags.filter((d) => d.severity === s).length;
  return `${n('error')} error(s), ${n('warning')} warning(s), ${n('info')} note(s)`;
}

const commands = {
  check({ pos, flags }) {
    if (!pos.length) die(USAGE);
    let errors = 0;
    for (const f of pos) {
      const r = loadFile(f, { all: !!flags.all });
      const shown = r.diagnostics.filter((d) => flags.info || d.severity !== 'info');
      errors += r.diagnostics.filter((d) => d.severity === 'error').length;
      if (flags.json) {
        process.stdout.write(JSON.stringify({ file: f, diagnostics: r.diagnostics.map(({ fix, ...d }) => ({ ...d, fix: fix && { ...fix } })) }, null, 1) + '\n');
        continue;
      }
      const max = flags.max ? Number(flags.max) : Infinity;
      shown.slice(0, max).forEach((d) => process.stdout.write(formatDiagnostic(d, r.sourceOf) + '\n\n'));
      if (shown.length > max) process.stdout.write(`… ${shown.length - max} more (use --max)\n`);
      const courses = r.model.courses.size;
      process.stdout.write(`${f}: ${courses} courses, ${summary(r.diagnostics)}; parse ${r.timing.parseMs.toFixed(0)} ms, check ${r.timing.checkMs.toFixed(0)} ms\n`);
    }
    process.exitCode = errors ? 1 : 0;
  },

  fmt({ pos, flags }) {
    if (!pos.length) die(USAGE);
    let bad = 0;
    for (const f of pos) {
      const text = readText(f);
      const ast = parse(text, f);
      if (ast.diagnostics.length) {
        for (const d of ast.diagnostics) process.stderr.write(formatDiagnostic(d, () => text) + '\n');
        die(`req fmt: ${f} has syntax errors; not formatted`, 1);
      }
      const out = print(ast);
      if (flags.check) { if (out !== text) { process.stdout.write(`${f}: not formatted\n`); bad++; } continue; }
      if (flags.write) { if (out !== text) fs.writeFileSync(f, out); continue; }
      process.stdout.write(out);
    }
    process.exitCode = bad ? 1 : 0;
  },

  plan({ pos, flags }) {
    if (!pos.length) die(USAGE);
    const r = loadFile(pos[0]);
    const errs = r.diagnostics.filter((d) => d.severity === 'error');
    if (errs.length) { errs.slice(0, 20).forEach((d) => process.stderr.write(formatDiagnostic(d, r.sourceOf) + '\n')); }
    const plans = r.model.plans.filter((p) => !flags.name || p.name === flags.name);
    if (!plans.length) die(`req plan: no plan${flags.name ? ` named ${flags.name}` : ''} in ${pos[0]}`);
    let failed = 0;
    for (const p of plans) {
      const res = solvePlan(r.model, p);
      if (res.problems.length || res.deadlineMet === false) failed++;
      process.stdout.write(flags.json ? JSON.stringify(res, null, 1) + '\n' : planMarkdown(res) + '\n');
    }
    process.exitCode = failed ? 1 : 0;
  },

  ask({ pos, flags }) {
    if (!pos.length) die(USAGE);
    const r = loadFile(pos[0]);
    let asks = r.model.asks;
    if (pos[1]) {
      const q = parse(`ask ${pos.slice(1).join(' ')}`, '<query>');
      if (q.diagnostics.length) die(formatDiagnostic(q.diagnostics[0], () => `ask ${pos.slice(1).join(' ')}`));
      asks = q.decls;
    }
    if (!asks.length) die('req ask: nothing to ask (add `ask can CODE given ...` to the file or pass a query)');
    let no = 0;
    for (const a of asks) {
      const res = runAsk(r.model, a);
      if (flags.json) { process.stdout.write(JSON.stringify(res) + '\n'); continue; }
      process.stdout.write(formatAnswer(a, res) + '\n');
      if (res.error || res.answer === false) no++;
    }
    process.exitCode = no ? 1 : 0;
  },

  async compile({ pos, flags }) {
    if (!pos.length || !flags.target) die(USAGE);
    const r = loadFile(pos[0], { all: true });
    const errs = r.diagnostics.filter((d) => d.code.startsWith('E1'));
    if (errs.length) { errs.slice(0, 20).forEach((d) => process.stderr.write(formatDiagnostic(d, r.sourceOf) + '\n')); die('req compile: syntax errors', 1); }
    let out;
    if (flags.target === 'js') out = compileJS(r.model);
    else if (flags.target === 'json') out = JSON.stringify(toJSON(r.model), null, 1) + '\n';
    else if (flags.target === 'dot') out = toDOT(r.model, { focus: flags.focus, depth: flags.depth ? Number(flags.depth) : 1 });
    else die(`req compile: unknown target ${flags.target} (js, json or dot)`);
    if (flags.o) fs.writeFileSync(flags.o, out); else process.stdout.write(out);
  },

  import({ pos, flags }) {
    const [kind, src] = pos;
    if (!kind || !src) die(USAGE);
    let res, outFile;
    if (kind === 'mit') {
      let data; try { data = JSON.parse(readText(src)); } catch (e) { die(`req import: ${src} is not JSON (${e.message})`); }
      res = importMIT(data); outFile = flags.o || 'catalogs/mit.req';
    } else if (kind === 'gt') {
      const terms = flags.terms ? String(flags.terms).split(',') : fs.readdirSync(src).filter((f) => /^\d{6}\.json$/.test(f)).map((f) => f.slice(0, 6)).sort();
      const loaded = terms.map((t) => ({ term: t, courses: JSON.parse(readText(path.join(src, `${t}.json`))).courses }));
      res = importGT(loaded); outFile = flags.o || 'catalogs/gt.req';
    } else die(`req import: unknown source ${kind} (mit or gt)`);
    const text = res.header.join('\n') + '\n\n' + print({ decls: res.decls, comments: [] });
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, text);
    const failFile = outFile.replace(/\.req$/, '.failures.json');
    fs.writeFileSync(failFile, JSON.stringify(res.failures, null, 1) + '\n');
    process.stdout.write(`${outFile}: ${res.decls.filter((d) => d.kind === 'course').length} courses; ${JSON.stringify(res.stats)}\n${failFile}: ${res.failures.length} unparsed source strings\n`);
  },
};

const isMain = process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { process.stdout.write(USAGE + '\n'); process.exit(cmd ? 0 : 2); }
  if (cmd === '--version') { process.stdout.write(VERSION + '\n'); process.exit(0); }
  const fn = commands[cmd];
  if (!fn) die(`req: unknown command ${cmd}\n\n${USAGE}`);
  await fn(parseArgs(rest));
}
