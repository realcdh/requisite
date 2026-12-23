// VS Code client for Requisite: the editor runs the same src/ as the command line, in process.
// No language server and no dependencies. Run it from a clone:
//   code --extensionDevelopmentPath="$PWD/editors/vscode" examples/tour.req
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');

exports.activate = async function activate(context) {
  const { analyze, print, parse } = await import('../../src/index.js'); // ES module from CommonJS
  const out = vscode.languages.createDiagnosticCollection('requisite');
  const timers = new Map();
  const fixes = new Map(); // document uri -> [[range, fix, diagnostic]]
  const isReq = (doc) => doc.languageId === 'requisite';
  const range = ({ start, end }) => new vscode.Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1);
  const level = { error: 0, warning: 1, info: 2 }; // vscode.DiagnosticSeverity

  // `use "…"`: an open, unsaved catalog wins over the file on disk
  const resolve = (p, from) => {
    const file = path.resolve(path.dirname(from), p);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === file);
    try { return { file, text: open ? open.getText() : fs.readFileSync(file, 'utf8') }; } catch { return null; }
  };
  const check = (doc) => {
    if (!isReq(doc)) return;
    const found = [];
    const shown = analyze(doc.getText(), doc.uri.fsPath, resolve).diagnostics.map((d) => {
      const x = new vscode.Diagnostic(range(d.span), d.hint ? `${d.message}\n${d.hint}` : d.message, level[d.severity]);
      x.code = d.code;
      x.source = 'requisite';
      if (d.fix?.replacement && d.fix.file === doc.uri.fsPath) found.push([range(d.fix.span), d.fix, x]);
      return x;
    });
    fixes.set(String(doc.uri), found);
    out.set(doc.uri, shown);
  };
  const later = (doc) => {
    clearTimeout(timers.get(String(doc.uri)));
    timers.set(String(doc.uri), setTimeout(() => check(doc), 200));
  };

  context.subscriptions.push(
    out,
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument((e) => { if (isReq(e.document)) later(e.document); }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      clearTimeout(timers.get(String(doc.uri)));
      fixes.delete(String(doc.uri));
      out.delete(doc.uri);
    }),
    vscode.languages.registerCodeActionsProvider('requisite', {
      provideCodeActions: (doc, at) => (fixes.get(String(doc.uri)) || [])
        .filter(([, , d]) => d.range.intersection(at))
        .map(([where, fix, d]) => {
          const a = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
          a.edit = new vscode.WorkspaceEdit();
          a.edit.replace(doc.uri, where, fix.replacement);
          a.diagnostics = [d];
          a.isPreferred = true;
          return a;
        }),
    }),
    vscode.languages.registerDocumentFormattingEditProvider('requisite', {
      provideDocumentFormattingEdits(doc) {
        const ast = parse(doc.getText(), doc.uri.fsPath);
        if (ast.diagnostics.length) return []; // as `req fmt`: never format a file with syntax errors
        return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), print(ast))];
      },
    }),
  );
  vscode.workspace.textDocuments.forEach(check);
};
