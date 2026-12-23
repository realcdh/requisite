// Requisite playground. Static, no build step: imports the compiler sources from ./lib/.
import { analyze, parse, print, solvePlan, runAsk, compileJS, loadCompiled, formatAnswer, canTake } from './lib/index.js';
import { lex } from './lib/lexer.js';
import { termName } from './lib/model.js';
import { rng, randomHistories } from './lib/gen.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtMs = (ms) => (ms < 10 ? ms.toFixed(1) : Math.round(ms)) + ' ms';
const nf = new Intl.NumberFormat('en-US');

const src = $('source'), hl = $('highlight'), marks = $('marks'), gutter = $('gutter-inner');
const state = {
  file: 'examples/tour.req', text: '', lines: [''], result: null, js: '', timing: {},
  cache: new Map(), activeDiag: null, diagLimit: 300, tab: 'diagnostics', groups: new Set(),
  askHistory: [], askPos: -1, cursorLine: 1,
};

// ------------------------------------------------------------------ metrics
const LH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lh')) || 21;
const PAD = 14;
let CH = 8.4;
function measure() {
  const s = $('sizer'); s.textContent = 'x'.repeat(200);
  CH = s.getBoundingClientRect().width / 200 || CH;
}

// ------------------------------------------------------------------ files
function joinPath(from, p) {
  const parts = from.split('/').slice(0, -1).concat(p.split('/'));
  const out = [];
  for (const x of parts) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); }
  return out.join('/');
}
async function fetchText(path) {
  if (state.cache.has(path)) return state.cache.get(path);
  const res = await fetch(path);
  if (!res.ok) return null;
  const t = await res.text();
  state.cache.set(path, t);
  return t;
}
async function prefetchUses(text, from, seen = new Set()) {
  for (const m of text.matchAll(/^\s*use\s+"([^"]+)"/gm)) {
    const p = joinPath(from, m[1]);
    if (seen.has(p)) continue;
    seen.add(p);
    const t = await fetchText(p);
    if (t != null) await prefetchUses(t, p, seen);
  }
}
const resolver = (p, from) => {
  const path = joinPath(from, p);
  return state.cache.has(path) ? { file: path, text: state.cache.get(path) } : null;
};

// ------------------------------------------------------------------ highlighting
const DECL = new Set(['catalog', 'use', 'group', 'course', 'plan', 'ask', 'degree']);
const CLAUSE = new Set(['needs', 'with', 'offered', 'units', 'was', 'retired', 'start', 'have', 'want', 'by', 'load', 'terms', 'can', 'given', 'unlock', 'path', 'audit', 'require']);
const OPS = new Set(['and', 'or', 'of', 'from', 'distinct']);
const ATOMS = new Set(['permission', 'note', 'credit', 'grade', 'none']);
const SEASONS = new Set(['fall', 'spring', 'iap', 'summer']);
const lineCache = new Map();
function highlightLine(line) {
  const key = line;
  const hit = lineCache.get(key);
  if (hit !== undefined) return hit;
  const { tokens, comments } = lex(line);
  const items = [...tokens.filter((t) => t.type !== 'eof').map((t) => ({ s: t.start.offset, e: t.end.offset, t })),
    ...comments.map((c) => ({ s: c.start.offset, e: c.end.offset, c: true }))].sort((a, b) => a.s - b.s);
  let out = '', pos = 0;
  for (const it of items) {
    if (it.s > pos) out += esc(line.slice(pos, it.s));
    const text = esc(line.slice(it.s, it.e));
    let cls = '';
    if (it.c) cls = 't-com';
    else {
      const t = it.t;
      if (t.type === 'word') cls = DECL.has(t.value) ? 'k-decl' : CLAUSE.has(t.value) ? 'k-clause' : OPS.has(t.value) ? 'k-op' : ATOMS.has(t.value) ? 'k-atom' : SEASONS.has(t.value) ? 'k-season' : '';
      else if (t.type === 'code') cls = state.groups.has(t.value) ? 't-group' : 't-code';
      else if (t.type === 'number') cls = 't-num';
      else if (t.type === 'string') cls = 't-str';
    }
    out += cls ? `<span class="${cls}">${text}</span>` : text;
    pos = Math.max(pos, it.e);
  }
  if (pos < line.length) out += esc(line.slice(pos));
  if (lineCache.size > 50000) lineCache.clear();
  lineCache.set(key, out || ' ');
  return out || ' ';
}

// ------------------------------------------------------------------ editor rendering (windowed)
let rafPending = false;
function scheduleRender() { if (!rafPending) { rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); } }
function diagLines() {
  const m = new Map();
  for (const d of entryDiags()) {
    const l = d.span.start.line;
    const cur = m.get(l);
    const rank = { error: 3, warning: 2, info: 1 }[d.severity];
    if (!cur || rank > cur) m.set(l, rank);
  }
  return m;
}
let diagLineMap = new Map();
function render() {
  const top = src.scrollTop, left = src.scrollLeft, h = src.clientHeight;
  const n = state.lines.length;
  const first = Math.max(0, Math.floor(top / LH) - 4);
  const last = Math.min(n, Math.ceil((top + h) / LH) + 4);
  const sel = state.activeDiag ? state.activeDiag.span.start.line : -1;
  let html = '', gl = '';
  for (let i = first; i < last; i++) {
    const ln = i + 1;
    const cls = ln === sel ? ' class="sel-line"' : ln === state.cursorLine ? ' class="cur"' : '';
    html += `<div${cls}>${highlightLine(state.lines[i])}</div>`;
    const r = diagLineMap.get(ln);
    gl += `<div class="${r === 3 ? 'err' : r === 2 ? 'warn' : ''}${ln === state.cursorLine ? ' cur' : ''}">${ln}</div>`;
  }
  hl.innerHTML = html;
  hl.style.transform = `translate(${-left}px, ${first * LH - top}px)`;
  gutter.innerHTML = gl;
  gutter.style.transform = `translateY(${first * LH - top}px)`;
  // squiggles for visible lines
  let mk = '';
  for (const d of entryDiags()) {
    const l = d.span.start.line;
    if (l <= first || l > last) continue;
    const startCol = d.span.start.col;
    const endCol = d.span.end.line === l ? d.span.end.col : (state.lines[l - 1] || '').length + 1;
    const w = Math.max(1, endCol - startCol) * CH;
    mk += `<div class="sq ${d.severity}" style="top:${l * LH - 5}px;left:${PAD + (startCol - 1) * CH}px;width:${w}px"></div>`;
  }
  marks.innerHTML = mk;
  marks.style.transform = `translate(${-left}px, ${-top}px)`;
}
function setText(text, keepScroll = false) {
  state.text = text;
  state.lines = text.split('\n');
  const st = src.scrollTop, sl = src.scrollLeft;
  src.value = text;
  if (keepScroll) { src.scrollTop = st; src.scrollLeft = sl; } else { src.scrollTop = 0; src.scrollLeft = 0; }
  scheduleRender();
}

// ------------------------------------------------------------------ check pipeline
let checkTimer = null;
function scheduleCheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(runCheck, state.text.length > 200000 ? 900 : 250);
}
const entryDiags = () => (state.result ? state.result.diagnostics.filter((d) => d.file === state.file) : []);

async function runCheck() {
  clearTimeout(checkTimer);
  await prefetchUses(state.text, state.file);
  const r = analyze(state.text, state.file, resolver);
  const t0 = performance.now();
  let js = '';
  try { js = compileJS(r.model); } catch (e) { js = `// compile failed: ${e.message}`; }
  const t1 = performance.now();
  state.result = r;
  state.js = js;
  state.timing = { parse: r.timing.parseMs, check: r.timing.checkMs, compile: t1 - t0 };
  state.groups = new Set(r.model.groups.keys());
  lineCache.clear();
  if (state.activeDiag && !r.diagnostics.includes(state.activeDiag)) state.activeDiag = null;
  diagLineMap = diagLines();
  renderStats();
  renderDiagnostics();
  refreshTab();
  updateCourseList();
  scheduleRender();
}

function renderStats() {
  const r = state.result;
  const ds = entryDiags();
  const n = (s) => ds.filter((d) => d.severity === s).length;
  const t = state.timing;
  $('stats').innerHTML = `<b>${nf.format(r.model.courses.size)}</b> courses · <b>${n('error')}</b> errors · <b>${n('warning')}</b> warnings<br>`
    + `parse ${fmtMs(t.parse)} · check ${fmtMs(t.check)} · compile ${fmtMs(t.compile)}`;
  const c = $('count-diag');
  c.textContent = n('error') + n('warning') || '✓';
  c.classList.toggle('clean', !(n('error') + n('warning')));
}

// ------------------------------------------------------------------ diagnostics tab
function renderDiagnostics() {
  const ds = entryDiags();
  for (const s of ['error', 'warning', 'info']) $(`n-${s}`).textContent = nf.format(ds.filter((d) => d.severity === s).length);
  const show = ds.filter((d) => $(`f-${d.severity}`).checked);
  const others = state.result.diagnostics.length - ds.length;
  $('diag-scope').textContent = state.result.asts.length > 1 ? `this file only (${nf.format(state.result.model.courses.size)} courses loaded via use)` : '';
  void others;
  const ol = $('diags');
  if (!show.length) {
    ol.innerHTML = ds.length ? '<li class="empty">Nothing with the current filter.</li>' : '<li class="empty ok">✓ No problems found.</li>';
    return;
  }
  const items = show.slice(0, state.diagLimit).map((d, i) => {
    const fix = d.fix && d.fix.replacement != null && d.fix.span
      ? `<button class="d-fix" data-fix="${i}">Quick fix: ${esc(d.fix.title || 'apply')}</button>` : '';
    return `<li class="${d.severity}${d === state.activeDiag ? ' active' : ''}" data-i="${i}">
      <div class="d-head"><span class="d-code">${d.code}</span><span class="sev ${d.severity}">${d.severity === 'info' ? 'note' : d.severity}</span><span class="d-loc">line ${d.span.start.line}:${d.span.start.col}</span></div>
      <div class="d-msg">${esc(d.message)}</div>${d.hint ? `<div class="d-hint">hint: ${esc(d.hint)}</div>` : ''}${fix}</li>`;
  });
  if (show.length > state.diagLimit) items.push(`<li class="more"><button id="more">Show ${nf.format(Math.min(300, show.length - state.diagLimit))} more of ${nf.format(show.length - state.diagLimit)}</button></li>`);
  ol.innerHTML = items.join('');
  ol.onclick = (ev) => {
    const fixBtn = ev.target.closest('[data-fix]');
    if (fixBtn) { ev.stopPropagation(); applyFix(show[+fixBtn.dataset.fix]); return; }
    if (ev.target.id === 'more') { state.diagLimit += 300; renderDiagnostics(); return; }
    const li = ev.target.closest('li[data-i]');
    if (li) jumpTo(show[+li.dataset.i]);
  };
}
function jumpTo(d) {
  state.activeDiag = d;
  src.focus();
  src.setSelectionRange(d.span.start.offset, Math.max(d.span.start.offset, d.span.end.offset));
  const line = d.span.start.line;
  src.scrollTop = Math.max(0, (line - 1) * LH - src.clientHeight / 2);
  src.scrollLeft = Math.max(0, (d.span.start.col - 1) * CH - src.clientWidth * 0.6);
  state.cursorLine = line;
  for (const li of $('diags').querySelectorAll('li.active')) li.classList.remove('active');
  scheduleRender();
  renderDiagnostics();
}
function applyFix(d) {
  const { start, end } = d.fix.span;
  const t = state.text;
  setText(t.slice(0, start.offset) + d.fix.replacement + t.slice(end.offset), true);
  state.activeDiag = null;
  runCheck();
}
function nextDiag() {
  const ds = entryDiags().filter((d) => d.severity !== 'info');
  if (!ds.length) return;
  const cur = src.selectionStart;
  const d = ds.find((x) => x.span.start.offset > cur) || ds[0];
  jumpTo(d);
}

// ------------------------------------------------------------------ plan tab
function renderPlan() {
  const m = state.result.model;
  const sel = $('plan-select');
  const names = m.plans.map((p) => p.name);
  const prev = sel.value;
  sel.innerHTML = names.map((n) => `<option>${esc(n)}</option>`).join('');
  if (names.includes(prev)) sel.value = prev;
  const out = $('plan-out');
  if (!m.plans.length) {
    out.innerHTML = '<div class="empty">No <code>plan</code> in this file. Add one, for example:<pre class="code-view" style="text-align:left;margin-top:10px">plan "me"\n  start fall 2026\n  have 6.100A, 18.01\n  want 6.1210 by spring 2028\n  load 4</pre></div>';
    $('plan-time').textContent = '';
    return;
  }
  const plan = m.plans.find((p) => p.name === sel.value) || m.plans[0];
  const t0 = performance.now();
  const r = solvePlan(m, plan);
  $('plan-time').textContent = `solved in ${fmtMs(performance.now() - t0)} · ${r.added.length} extra course(s) chosen`;
  const wants = new Set(r.wants);
  const rows = r.terms.map((t) => {
    const load = r.loadUnits ? t.courses.reduce((s, c) => s + (c.units || 0), 0) + ' units' : t.courses.length;
    const chips = t.courses.map((c) => `<span class="chip${wants.has(c.code) ? ' want' : ''}${c.permission ? ' perm' : ''}" title="${esc(c.title || '')}"><b>${esc(c.code)}</b><span>${esc(c.title || '')}</span></span>`).join('') || '<span class="muted">—</span>';
    return `<tr><td class="term">${termName(t)}</td><td>${chips}</td><td>${load}</td></tr>`;
  }).join('');
  const notes = [];
  if (plan.have.length) notes.push(`<div><b>Already taken:</b> ${plan.have.map((h) => esc(h.code)).join(', ')}</div>`);
  if (r.added.length) notes.push(`<div><b>Extra courses chosen</b> (cheapest alternatives, shared prerequisites counted once): ${r.added.map(esc).join(', ')}</div>`);
  if (r.permissionNeeded.length) notes.push(`<div><b>Needs instructor permission:</b> ${r.permissionNeeded.map(esc).join(', ')}</div>`);
  if (r.by) notes.push(`<div><b>Deadline ${termName(r.by)}:</b> <span class="pill ${r.deadlineMet ? 'ok' : 'bad'}">${r.deadlineMet ? 'met' : 'missed'}</span>${r.finish ? ` finishes ${termName(r.finish)}` : ''}</div>`);
  for (const p of r.problems) notes.push(`<div class="sev error">E260 ✗ ${esc(p.reason)}</div>`);
  out.innerHTML = `<table class="plan-table"><thead><tr><th>Term</th><th>Courses</th><th>Load</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="muted">Nothing to schedule.</td></tr>'}</tbody></table><div class="plan-notes">${notes.join('')}</div>`;
}

// ------------------------------------------------------------------ graph tab
function updateCourseList() {
  const m = state.result.model;
  const entry = m.order.filter((c) => m.courses.get(c).file === state.file);
  const list = entry.length ? entry : m.order;
  $('course-list').innerHTML = list.slice(0, 3000).map((c) => `<option value="${esc(c)}">`).join('');
  const input = $('graph-course');
  if (!m.courses.has(input.value)) {
    const want = m.plans[0] && m.plans[0].want.find((w) => m.courses.has(w.code));
    const withNeeds = list.find((c) => m.courses.get(c).needs);
    input.value = want ? want.code : withNeeds || list[0] || '';
  }
}
function buildTree(m, code, depth) {
  let count = 0;
  const strict = state.result.reach.strict, relaxed = state.result.reach.relaxed;
  const course = (c, d, extra = {}) => {
    count++;
    const decl = m.courses.get(c);
    const node = { t: 'course', code: c, title: decl ? decl.title : 'not in the catalog', children: [], ...extra };
    node.bad = !decl || ((decl.needs || decl.with) && !relaxed.has(c));
    node.gated = decl && !node.bad && (decl.needs || decl.with) && !strict.has(c);
    node.retired = decl && decl.retired;
    if (decl && d > 0 && count < 160) {
      if (decl.needs) node.children.push(expr(decl.needs, d));
      if (decl.with) node.children.push({ ...expr(decl.with, d), co: true });
    }
    return node;
  };
  const expr = (e, d) => {
    switch (e.kind) {
      case 'and': case 'or': return { t: e.kind, children: e.items.map((x) => expr(x, d)) };
      case 'ref': case 'co': {
        if (m.groups.has(e.name)) {
          const g = { t: 'group', code: e.name, children: [], co: e.kind === 'co' };
          if (d > 2 && count < 160) g.children.push(expr(m.groups.get(e.name).expr, d - 2));
          return g;
        }
        return course(e.name, d - 1, { co: e.kind === 'co', grade: e.grade });
      }
      case 'credit': return { t: 'leaf', label: `credit ${e.name}`, children: [] };
      case 'permission': return { t: 'leaf', label: 'instructor permission', children: [] };
      case 'note': return { t: 'leaf', label: e.text.length > 30 ? e.text.slice(0, 29) + '…' : e.text, children: [] };
      default: return { t: 'leaf', label: '?', children: [] };
    }
  };
  return course(code, depth, { root: true });
}
const SIZE = { course: [138, 38], and: [40, 20], or: [40, 20], leaf: [150, 26], group: [98, 26] };
function renderGraph() {
  const m = state.result.model;
  const code = $('graph-course').value.trim();
  const box = $('graph');
  if (!code || !m.courses.has(code)) { box.innerHTML = `<div class="empty">Type a course code from this program${code ? ` (${esc(code)} is not declared)` : ''}.</div>`; return; }
  const tree = buildTree(m, code, +$('graph-depth').value);
  // layout: leaves stacked top to bottom, levels right (target) to left (prerequisites)
  const ROW = 46, GAP = 24;
  let leaf = 0, maxLevel = 0;
  const levelW = [];
  const place = (n, level) => {
    n.level = level; maxLevel = Math.max(maxLevel, level);
    levelW[level] = Math.max(levelW[level] || 0, SIZE[n.t][0]);
    if (!n.children.length) { n.y = leaf++ * ROW; return; }
    n.children.forEach((c) => place(c, level + 1));
    n.y = (n.children[0].y + n.children[n.children.length - 1].y) / 2;
  };
  place(tree, 0);
  // x offset of each level: the root (level 0) is the rightmost column
  const levelX = [];
  let acc = 20;
  for (let l = maxLevel; l >= 0; l--) { levelX[l] = acc; acc += levelW[l] + GAP; }
  const W = acc - GAP + 20, H = Math.max(1, leaf) * ROW + 30;
  const X = (n) => levelX[n.level] + (levelW[n.level] - SIZE[n.t][0]) / 2;
  const Y = (n) => 20 + n.y + ROW / 2 - 4;
  let edges = '', nodes = '';
  const draw = (n) => {
    const [w, h] = SIZE[n.t];
    const x = X(n), y = Y(n) - h / 2;
    for (const c of n.children) {
      draw(c);
      const [cw] = SIZE[c.t];
      const x1 = X(c) + cw, y1 = Y(c), x2 = x, y2 = Y(n), mx = (x1 + x2) / 2;
      edges += `<path class="g-edge${c.co ? ' co' : ''}" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/>`;
    }
    if (n.t === 'course') {
      const cls = ['g-course', n.root ? 'root' : '', n.bad ? 'bad' : '', n.gated ? 'gated' : '', n.retired ? 'retired' : ''].join(' ');
      const title = (n.title || '').length > 21 ? n.title.slice(0, 20) + '…' : (n.title || '');
      nodes += `<g class="${cls}" data-code="${esc(n.code)}"><title>${esc(n.code)} ${esc(n.title || '')}${n.co ? ' (same term allowed)' : ''}${n.grade ? ` (grade ${n.grade})` : ''}</title><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7"/>`
        + `<text class="code" x="${x + 8}" y="${y + 15}">${esc(n.code)}${n.grade ? ` ≥${n.grade}` : ''}${n.co ? ' (with)' : ''}</text><text class="title" x="${x + 8}" y="${y + 30}">${esc(title)}</text></g>`;
    } else if (n.t === 'and' || n.t === 'or') {
      nodes += `<g class="g-op ${n.t}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${n.t === 'or' ? 11 : 4}"/><text x="${x + w / 2}" y="${y + 14}">${n.t.toUpperCase()}</text></g>`;
    } else if (n.t === 'group') {
      nodes += `<g class="g-group"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/><text x="${x + 8}" y="${y + 17}">${esc(n.code)}</text></g>`;
    } else {
      nodes += `<g class="g-leaf"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6"/><text x="${x + 8}" y="${y + 17}">${esc(n.label)}</text></g>`;
    }
  };
  draw(tree);
  // fit the width of the panel (scale down, never up); very deep graphs keep a minimum scale and scroll
  const avail = Math.max(300, box.clientWidth - 4);
  const scale = Math.min(1, Math.max(0.82, avail / W));
  box.innerHTML = `<svg width="${Math.round(W * scale)}" height="${Math.round(H * scale)}" viewBox="0 0 ${W} ${H}" role="img" aria-label="requirement graph of ${esc(code)}">${edges}${nodes}</svg>`;
  box.scrollLeft = box.scrollWidth;
  box.onclick = (ev) => {
    const g = ev.target.closest('[data-code]');
    if (g && g.dataset.code !== code && m.courses.has(g.dataset.code)) { $('graph-course').value = g.dataset.code; renderGraph(); }
  };
}

// ------------------------------------------------------------------ compiled tab
function renderCompiled() {
  const js = state.js;
  const lines = js.split('\n');
  const LIMIT = 400;
  const shown = lines.slice(0, LIMIT).map((l) => {
    const e = esc(l);
    return /^\s*(\/\/|\/\*\*)/.test(l) ? `<span class="t-com">${e}</span>` : e.replace(/(&quot;|")([^"]*?)("|&quot;)/g, '<span class="t-str">$1$2$3</span>');
  }).join('\n');
  $('compiled').innerHTML = shown + (lines.length > LIMIT ? `\n<span class="t-com">// … ${nf.format(lines.length - LIMIT)} more lines (download the module to see all)</span>` : '');
  const n = (js.match(/^\s+\[".*", \(t, k, p\) =>/gm) || []).length;
  $('compile-info').textContent = `${nf.format(js.length)} bytes · ${nf.format(n)} requirement functions · compiled in ${fmtMs(state.timing.compile)}`;
  const a = $('download-js');
  if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
  a.href = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  a.download = (state.file.split('/').pop() || 'catalog').replace(/\.req$/, '') + '.js';
}
async function verifyCompiled() {
  const out = $('verify-out');
  const m = state.result.model;
  out.textContent = 'running…';
  await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now();
  const mod = await loadCompiled(state.js);
  const hs = randomHistories(m, canTake, rng(1), 200, { maxSize: 40 });
  let checks = 0, bad = 0;
  for (const h of hs) for (const c of m.order) { checks++; if (canTake(m, c, h.taken, h.concurrent, h.permitted) !== mod.canTake(c, h.taken, h.concurrent, h.permitted)) bad++; }
  out.innerHTML = `<span class="pill ${bad ? 'bad' : 'ok'}">${bad ? `${bad} mismatches` : '0 mismatches'}</span> compiled module vs interpreter: ${nf.format(checks)} decisions (${m.order.length} courses × 200 random histories) in ${fmtMs(performance.now() - t0)}`;
}

// ------------------------------------------------------------------ ask tab
function ask(q) {
  const repl = $('repl');
  const ast = parse(`ask ${q}`, '<ask>');
  let answer, cls = '';
  if (ast.diagnostics.length || !ast.decls.length) answer = `syntax: ${ast.diagnostics[0] ? ast.diagnostics[0].message : 'empty'}`;
  else {
    const a = ast.decls[0];
    const res = runAsk(state.result.model, a);
    answer = formatAnswer(a, res);
    cls = res.answer === true ? 'yes' : res.answer === false || res.error ? 'no' : '';
  }
  repl.insertAdjacentHTML('beforeend', `<div class="q">${esc(q)}</div><div class="a ${cls}">${esc(answer)}</div>`);
  repl.scrollTop = repl.scrollHeight;
}
function renderAskFromFile() {
  const repl = $('repl');
  repl.innerHTML = '';
  const asks = state.result.model.asks.filter((a) => a.file === state.file);
  for (const a of asks) {
    const q = `${a.op} ${a.code}${a.given.length ? ' given ' + a.given.map((g) => g.grade ? `${g.code} grade ${g.grade}` : g.code).join(', ') : ''}`;
    ask(q);
  }
  if (!asks.length) repl.innerHTML = '<div class="muted">No ask statements in this file yet — type one below.</div>';
}

// ------------------------------------------------------------------ tabs
function refreshTab() {
  if (!state.result) return;
  if (state.tab === 'plan') renderPlan();
  else if (state.tab === 'graph') renderGraph();
  else if (state.tab === 'compiled') renderCompiled();
  else if (state.tab === 'ask') renderAskFromFile();
}
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    for (const x of document.querySelectorAll('.tabs button')) x.classList.toggle('active', x === b);
    for (const x of document.querySelectorAll('.tab-body')) x.classList.toggle('active', x.id === `tab-${state.tab}`);
    refreshTab();
  });
}

// ------------------------------------------------------------------ events
src.addEventListener('input', () => {
  state.text = src.value;
  state.lines = state.text.split('\n');
  state.activeDiag = null;
  scheduleRender();
  scheduleCheck();
});
src.addEventListener('scroll', scheduleRender);
const updateCursor = () => {
  const before = src.value.slice(0, src.selectionStart);
  const line = before.split('\n').length;
  const col = src.selectionStart - before.lastIndexOf('\n');
  $('cursor').textContent = `Ln ${line}, Col ${col}`;
  if (line !== state.cursorLine) { state.cursorLine = line; scheduleRender(); }
};
for (const ev of ['keyup', 'click', 'select', 'focus']) src.addEventListener(ev, updateCursor);
function formatSource() {
  const ast = parse(state.text, state.file);
  if (ast.diagnostics.length) { $('stats').innerHTML = `<span class="sev error">Format needs a file without syntax errors (${ast.diagnostics.length}).</span>`; return; }
  setText(print(ast), true);
  runCheck();
}
src.addEventListener('keydown', (ev) => {
  const mod = ev.metaKey || ev.ctrlKey;
  if (mod && ev.key === 'Enter') { ev.preventDefault(); runCheck(); return; }
  if (ev.key === 'F8') { ev.preventDefault(); nextDiag(); return; }
  if (ev.shiftKey && ev.altKey && (ev.key === 'F' || ev.key === 'f' || ev.code === 'KeyF')) { ev.preventDefault(); formatSource(); return; }
  if (ev.key === 'Tab' && !mod) {
    ev.preventDefault();
    const s = src.selectionStart, e = src.selectionEnd;
    src.setRangeText('  ', s, e, 'end');
    src.dispatchEvent(new Event('input'));
  }
});
document.addEventListener('keydown', (ev) => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter' && document.activeElement !== src) { ev.preventDefault(); runCheck(); }
  if (ev.key === 'F8' && document.activeElement !== src) { ev.preventDefault(); nextDiag(); }
});
$('run').addEventListener('click', runCheck);
$('format').addEventListener('click', formatSource);
for (const s of ['error', 'warning', 'info']) $(`f-${s}`).addEventListener('change', () => { state.diagLimit = 300; renderDiagnostics(); });
$('plan-select').addEventListener('change', renderPlan);
$('graph-course').addEventListener('change', renderGraph);
$('graph-course').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') renderGraph(); });
$('graph-depth').addEventListener('change', renderGraph);
$('verify').addEventListener('click', verifyCompiled);
$('ask-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const q = $('ask-input').value.trim();
  if (!q || !state.result) return;
  state.askHistory.push(q); state.askPos = state.askHistory.length;
  if ($('repl').querySelector('.muted')) $('repl').innerHTML = '';
  ask(q);
});
$('ask-input').addEventListener('keydown', (ev) => {
  if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
  ev.preventDefault();
  state.askPos = Math.max(0, Math.min(state.askHistory.length, state.askPos + (ev.key === 'ArrowUp' ? -1 : 1)));
  $('ask-input').value = state.askHistory[state.askPos] || '';
});
$('example').addEventListener('change', () => loadExample($('example').value));
window.addEventListener('resize', scheduleRender);

async function loadExample(path) {
  $('stats').textContent = `loading ${path}…`;
  const text = await fetchText(path);
  if (text == null) { $('stats').textContent = `could not load ${path}`; return; }
  state.file = path;
  state.activeDiag = null;
  state.diagLimit = 300;
  $('filename').textContent = path;
  $('graph-course').value = '';
  setText(text);
  await runCheck();
}

measure();
const initial = new URLSearchParams(location.search).get('example');
if (initial && [...$('example').options].some((o) => o.value === initial)) $('example').value = initial;
loadExample($('example').value);
window.__requisite = { state, runCheck, ask, renderGraph, verifyCompiled, loadExample };
