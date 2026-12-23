// `req check --baseline/--github`, the GitHub Action's own script, and the VS Code client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KEYWORDS } from '../src/lexer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OLD = 'course 6.1 "a"\n  was 6.0\n\ncourse 6.2 "b"\n  needs 6.0\n';
const NEW = `# a comment moves every line\n${OLD}\ncourse 6.3 "c"\n  needs 6.3\n`;
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'req-')));
const run = (cmd, args, opts) => { const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts }); return { code: r.status, out: r.stdout + r.stderr }; };

test('CLI: --baseline reports only defects that are new, and counts known and fixed ones', () => {
  const dir = tmp();
  fs.writeFileSync(`${dir}/old.req`, OLD);
  fs.writeFileSync(`${dir}/new.req`, NEW);
  const req = (...a) => run('node', [`${ROOT}/bin/req.js`, 'check', ...a], { cwd: dir });
  const a = req('new.req', '--baseline', 'old.req');
  assert.equal(a.code, 1);
  assert.match(a.out, /E210/);
  assert.doesNotMatch(a.out, /E203/);
  assert.match(a.out, /new since old\.req \(\d+ known, 0 fixed\)/);
  const same = req('old.req', '--baseline', 'old.req');
  assert.equal(same.code, 0, 'an old error does not fail the build');
  assert.match(req('old.req', '--baseline', 'new.req').out, /\([1-9]\d* known, [1-9]\d* fixed\)/);
  assert.equal(req('new.req', '--baseline', 'missing.req').code, 2);
  assert.equal(req('new.req', '--baseline').code, 2);
  assert.match(req('new.req', '--github').out, /^::error file=new\.req,line=6,endLine=6,col=9,title=E203 6\.2::.*%0AReplace 6\.0 with 6\.1$/m);
});

test('GitHub Action: the script in action.yml, run in a repository with a base commit', () => {
  const yml = fs.readFileSync(`${ROOT}/action.yml`, 'utf8');
  const script = yml.split('run: |\n')[1].replace(/^ {8}/gm, '');
  const dir = tmp(), temp = tmp();
  const git = (...a) => { const r = run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir }); assert.equal(r.code, 0, r.out); return r.out.trim(); };
  git('init', '-q');
  fs.writeFileSync(`${dir}/cat.req`, OLD);
  git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  fs.writeFileSync(`${dir}/cat.req`, NEW);
  const action = (BASE) => run('bash', ['-e', '-c', script], { cwd: dir, env: { ...process.env, FILE: 'cat.req', BASE, RUNNER_TEMP: temp, GITHUB_ACTION_PATH: ROOT } });
  const pr = action(base);
  assert.equal(pr.code, 1, pr.out);
  assert.match(pr.out, /^::error file=cat\.req,line=9,.*title=E210 6\.3::/m);
  assert.doesNotMatch(pr.out, /E203/);
  assert.match(action('').out, /E203/, 'without a baseline every defect is reported');
});

test('VS Code client: grammar covers every keyword; diagnostics, quick fix and formatting (mocked API)', async () => {
  const grammar = JSON.parse(fs.readFileSync(`${ROOT}/editors/vscode/syntaxes/requisite.tmLanguage.json`, 'utf8'));
  const words = grammar.patterns.flatMap((p) => (p.match?.match(/^\\b\(\?:([a-z|]+)\)\\b$/)?.[1] || '').split('|')).filter(Boolean);
  assert.deepEqual(words.sort(), [...KEYWORDS].sort());

  class Range { constructor(...a) { Object.assign(this, a.length === 4 ? { a: [a[0], a[1]], b: [a[2], a[3]] } : { a: a[0], b: a[1] }); } intersection() { return this; } }
  const seen = { providers: {} };
  const text = 'use "cat.req"\ncourse 6.2 "b"\n  needs   6.0\n';
  const dir = tmp();
  fs.writeFileSync(`${dir}/cat.req`, 'course 6.1 "a"\n  was 6.0\n');
  const doc = { languageId: 'requisite', uri: { fsPath: `${dir}/main.req`, toString: () => 'main' }, getText: () => text, positionAt: (n) => n };
  const on = () => ({ dispose() {} });
  const vscode = {
    Range, Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
    CodeAction: class { constructor(title) { this.title = title; } }, CodeActionKind: { QuickFix: 'quickfix' },
    WorkspaceEdit: class { replace(...a) { this.args = a; } }, TextEdit: { replace: (range, s) => s },
    languages: {
      createDiagnosticCollection: () => ({ set: (uri, list) => { seen.list = list; }, delete() {}, dispose() {} }),
      registerCodeActionsProvider: (_, p) => { seen.providers.fix = p; return on(); },
      registerDocumentFormattingEditProvider: (_, p) => { seen.providers.fmt = p; return on(); },
    },
    workspace: { textDocuments: [doc], onDidOpenTextDocument: on, onDidChangeTextDocument: on, onDidCloseTextDocument: on },
  };
  const load = Module._load;
  Module._load = (id, ...rest) => (id === 'vscode' ? vscode : load(id, ...rest));
  try { await createRequire(import.meta.url)('../editors/vscode/extension.js').activate({ subscriptions: [] }); } finally { Module._load = load; }
  const d = seen.list.find((x) => x.code === 'E203');
  assert.deepEqual([d.range.a, d.range.b, d.severity], [[2, 10], [2, 13], 0]);
  const [fix] = seen.providers.fix.provideCodeActions(doc, d.range);
  assert.deepEqual([fix.title, fix.edit.args[2]], ['Replace 6.0 with 6.1', '6.1']);
  assert.equal(seen.providers.fmt.provideDocumentFormattingEdits(doc)[0], 'use "cat.req"\n\ncourse 6.2 "b"\n  needs 6.0\n');
});
