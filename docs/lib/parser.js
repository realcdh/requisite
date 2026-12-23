// Requisite parser: hand-written recursive descent with error recovery.
//
// Grammar (EBNF, see README for the annotated version):
//   file      = { decl } ;
//   decl      = "catalog" STRING | "use" STRING | group | course | plan | ask | degree ;
//   group     = "group" CODE "=" expr ;
//   course    = "course" CODE [ STRING ] { courseClause } ;
//   courseClause = "needs" expr | "with" expr | "offered" ( season { season } | "none" )
//              | "units" NUMBER | "was" CODE { "," CODE } | "retired" season NUMBER ;
//   plan      = "plan" STRING { planClause } ;
//   planClause = "start" season NUMBER | "have" item { "," item } | "want" CODE { "," CODE } [ "by" season NUMBER ]
//              | "load" NUMBER [ "units" ] | "terms" season { season } ;
//   degree    = "degree" CODE [ STRING ] { "require" [ STRING ] expr } ;
//   ask       = "ask" ( "can" | "unlock" | "path" | "audit" ) CODE [ "given" item { "," item } ] ;
//   item      = CODE [ "grade" GRADE ] ;
//   expr      = term { "or" term } ;            (* and binds tighter than or *)
//   term      = factor { "and" factor } ;
//   factor    = "(" expr ")" | count | atom ;
//   count     = NUMBER "of" options | "units" NUMBER "from" options ;
//   options   = "(" expr { "," expr } ")" ;
//   atom      = CODE [ "grade" GRADE ] | "with" CODE | "credit" CODE [ "grade" GRADE ]
//             | "permission" | "note" STRING ;
//   season    = "fall" | "spring" | "iap" | "summer" ;

import { lex, SEASONS } from './lexer.js';

const DECL_WORDS = new Set(['catalog', 'use', 'group', 'course', 'plan', 'ask', 'degree']);
const COURSE_CLAUSES = new Set(['needs', 'with', 'offered', 'units', 'was', 'retired']);
const PLAN_CLAUSES = new Set(['start', 'have', 'want', 'load', 'terms']);
const DEGREE_CLAUSES = new Set(['require']);
export const GRADES = new Set(['A', 'B', 'C', 'D', 'S', 'T', 'U', 'V', 'P']);

class ParseError extends Error {
  constructor(message, token, hint) { super(message); this.token = token; this.hint = hint; }
}

function describe(tok) {
  if (tok.type === 'eof') return 'end of file';
  if (tok.type === 'string') return `string ${JSON.stringify(tok.value)}`;
  if (tok.type === 'code') return `course code ${tok.value}`;
  if (tok.type === 'number') return `number ${tok.value}`;
  if (tok.type === 'word') return `'${tok.value}'`;
  return `'${tok.value}'`;
}

export function parse(src, file = '<input>') {
  const { tokens, comments, diagnostics } = lex(src, file);
  let p = 0;
  const peek = (k = 0) => tokens[Math.min(p + k, tokens.length - 1)];
  const next = () => tokens[p < tokens.length - 1 ? p++ : p];
  const isWord = (t, w) => t.type === 'word' && t.value === w;
  const atWord = (w) => isWord(peek(), w);
  // first token on its line? (used for recovery: `with` inside an expression is not a clause start)
  const firstOnLine = (idx) => idx === 0 || tokens[idx - 1].end.line < tokens[idx].start.line;

  const span = (a, b) => ({ start: a.start ?? a, end: b.end ?? b });
  const err = (message, token, hint) => new ParseError(message, token, hint);

  function report(e) {
    const t = e.token;
    const i = tokens.indexOf(t);
    const prev = i > 0 ? tokens[i - 1] : null;
    let span = { start: t.start, end: t.type === 'eof' ? t.start : t.end };
    let message = e.message;
    // something is missing at the end of a line: point at the end of that line, not the next one
    if (prev && (t.type === 'eof' || t.start.line > prev.end.line) && /^expected /.test(message)) {
      span = { start: prev.end, end: { ...prev.end, offset: prev.end.offset + 1, col: prev.end.col + 1 } };
      if (t.type !== 'eof') message += ` on line ${t.start.line}`;
    }
    diagnostics.push({ code: 'E110', severity: 'error', file, message, span, hint: e.hint });
  }

  function expectWord(w) {
    const t = peek();
    if (!isWord(t, w)) throw err(`expected '${w}', found ${describe(t)}`, t);
    return next();
  }
  function expectCode(what = 'a course code') {
    const t = peek();
    if (t.type !== 'code') {
      let hint;
      if (t.type === 'word' && /^[A-Z]{2,5}$/.test(t.value) && peek(1).type === 'number') {
        hint = `course codes are one token: write ${t.value}-${peek(1).value}`;
      } else if (t.type === 'number') {
        hint = 'a course code needs a department part, e.g. 6.100A or CS-1301';
      }
      throw err(`expected ${what}, found ${describe(t)}`, t, hint);
    }
    return next();
  }
  function expectString(what = 'a quoted string') {
    const t = peek();
    if (t.type !== 'string') throw err(`expected ${what}, found ${describe(t)}`, t);
    return next();
  }
  function expectNumber(what = 'a number') {
    const t = peek();
    if (t.type !== 'number') throw err(`expected ${what}, found ${describe(t)}`, t);
    return next();
  }
  function expectSeason() {
    const t = peek();
    if (t.type !== 'word' || !SEASONS.includes(t.value)) {
      throw err(`expected a term (fall, spring, iap or summer), found ${describe(t)}`, t);
    }
    return next();
  }
  function optGrade(node) {
    if (atWord('grade')) {
      next();
      const g = peek();
      if (g.type !== 'word' || !GRADES.has(g.value)) {
        throw err(`expected a grade letter (A, B, C, D, S, T, U, V, P), found ${describe(g)}`, g);
      }
      next();
      node.grade = g.value;
      node.span = span(node.span, g);
    }
    return node;
  }

  // ---------------- expressions ----------------
  function parseExpr() {
    const first = parseTerm();
    if (!atWord('or')) return first;
    const items = [first];
    while (atWord('or')) { next(); items.push(parseTerm()); }
    return { kind: 'or', items, span: span(items[0].span, items[items.length - 1].span) };
  }
  function parseTerm() {
    const first = parseFactor();
    if (!atWord('and')) return first;
    const items = [first];
    while (atWord('and')) { next(); items.push(parseFactor()); }
    return { kind: 'and', items, span: span(items[0].span, items[items.length - 1].span) };
  }
  // options = "(" expr { "," expr } ")"  (used by `N of` and `units N from`)
  function parseOptions(what) {
    const o = peek();
    if (!(o.type === 'punct' && o.value === '(')) throw err(`expected '(' and a list of options after ${what}, found ${describe(o)}`, o);
    next();
    const items = [parseExpr()];
    while (peek().type === 'punct' && peek().value === ',') { next(); items.push(parseExpr()); }
    const c = peek();
    if (!(c.type === 'punct' && c.value === ')')) {
      throw err(`expected ',' or ')' in the option list opened at line ${o.start.line}:${o.start.col}, found ${describe(c)}`, c,
        c.type === 'code' ? "separate options with ','" : undefined);
    }
    next();
    return { items, close: c };
  }
  function parseFactor() {
    const t = peek();
    // `N of (...)` counts options; `N distinct of (...)` counts options credited to different courses
    if (t.type === 'number' && (isWord(peek(1), 'of') || (isWord(peek(1), 'distinct') && isWord(peek(2), 'of')))) {
      next();
      const distinct = isWord(peek(), 'distinct');
      if (distinct) next();
      next();
      const { items, close } = parseOptions(`'${t.value}${distinct ? ' distinct' : ''} of'`);
      return { kind: 'nof', n: Number(t.value), ...(distinct ? { distinct } : {}), items, span: span(t, close) };
    }
    if (isWord(t, 'units')) {
      next();
      const u = peek();
      // fractional units lex like a code (1.5), as in the course `units` clause
      const nTok = u.type === 'code' && /^\d+\.\d+$/.test(u.value) ? next() : expectNumber('a number of units after `units`');
      expectWord('from');
      const { items, close } = parseOptions(`'units ${nTok.value} from'`);
      return { kind: 'units', n: Number(nTok.value), items, span: span(t, close) };
    }
    if (t.type === 'punct' && t.value === '(') {
      next();
      const e = parseExpr();
      const c = peek();
      if (!(c.type === 'punct' && c.value === ')')) {
        throw err(`expected ')' to close the '(' at line ${t.start.line}:${t.start.col}, found ${describe(c)}`, c);
      }
      next();
      e.parens = true; // remembered only for spans; printer decides parentheses itself
      e.span = span(t, c);
      delete e.parens;
      return e;
    }
    if (t.type === 'code') {
      next();
      return optGrade({ kind: 'ref', name: t.value, span: span(t, t) });
    }
    if (t.type === 'word') {
      switch (t.value) {
        case 'with': {
          next();
          const c = expectCode('a course code after inline `with`');
          return { kind: 'co', name: c.value, span: span(t, c) };
        }
        case 'credit': {
          next();
          const c = expectCode('a placeholder code after `credit`');
          return optGrade({ kind: 'credit', name: c.value, span: span(t, c) });
        }
        case 'permission': next(); return { kind: 'permission', span: span(t, t) };
        case 'note': {
          next();
          const s = expectString('a quoted description after `note`');
          return { kind: 'note', text: s.value, span: span(t, s) };
        }
        case 'AND': case 'OR':
          throw err(`operators are lowercase: write '${t.value.toLowerCase()}'`, t);
        default: break;
      }
    }
    let hint;
    if (t.type === 'word' && /^[A-Z]{2,5}$/.test(t.value) && peek(1).type === 'number') {
      hint = `course codes are one token: write ${t.value}-${peek(1).value}`;
    } else if (t.type === 'punct' && t.value === ',') {
      hint = "use 'and' / 'or' between requirements, not ','";
    }
    else if (t.type === 'number') {
      hint = `a count needs 'of' and a list: ${t.value} of (A, B, C)`;
    }
    throw err(`expected a requirement (course code, group, permission, note, credit, 'N of', 'units N from' or '('), found ${describe(t)}`, t, hint);
  }

  // ---------------- recovery ----------------
  function syncTo(clauseWords) {
    // skip to the next declaration keyword, or a clause keyword that starts a line
    while (peek().type !== 'eof') {
      const t = peek();
      if (t.type === 'word' && firstOnLine(p)) {
        if (DECL_WORDS.has(t.value)) return;
        if (clauseWords && clauseWords.has(t.value)) return;
      }
      next();
    }
  }
  function clauseTerminated(owner) {
    // after a clause, the next token must start a new clause/decl, or be eof
    const t = peek();
    if (t.type === 'eof') return;
    if (t.type === 'word' && (DECL_WORDS.has(t.value) || (owner && owner.has(t.value)))) return;
    let hint;
    const prevTok = tokens[p - 1];
    if (t.type === 'code' && prevTok && (prevTok.type === 'code' || (prevTok.type === 'punct' && prevTok.value === ')'))) {
      hint = "join requirements with 'and' or 'or'";
    } else if (t.type === 'word' && prevTok && prevTok.type === 'word' && SEASONS.includes(prevTok.value)) {
      hint = `'${t.value}' is not a term; terms are fall, spring, iap and summer`;
    } else if (t.type === 'punct' && t.value === ',') {
      hint = "use 'and' / 'or' between requirements, not ','";
    }
    throw err(`unexpected ${describe(t)} here`, t, hint);
  }

  // ---------------- declarations ----------------
  const decls = [];

  function parseCourse(kw) {
    const code = expectCode('a course code after `course`');
    const node = {
      kind: 'course', code: code.value, title: null, needs: null, with: null,
      offered: null, units: null, was: [], retired: null,
      codeSpan: span(code, code), span: span(kw, code), clauses: [], file,
    };
    if (peek().type === 'string') { const s = next(); node.title = s.value; node.span = span(kw, s); }
    node.headSpan = node.span;
    try { clauseTerminated(COURSE_CLAUSES); } catch (e) { report(e); syncTo(COURSE_CLAUSES); }
    while (peek().type === 'word' && COURSE_CLAUSES.has(peek().value)) {
      const ck = next();
      const seen = node.clauses.find((c) => c.name === ck.value);
      try {
        if (seen && ck.value !== 'was') {
          throw err(`duplicate '${ck.value}' clause in course ${node.code} (first at line ${seen.span.start.line})`, ck,
            ck.value === 'needs' ? "combine both requirements with 'and'" : undefined);
        }
        let last = ck;
        switch (ck.value) {
          case 'needs': node.needs = parseExpr(); last = node.needs.span; break;
          case 'with': node.with = parseExpr(); last = node.with.span; break;
          case 'offered': {
            if (atWord('none')) { last = next(); node.offered = []; break; }
            const ss = [expectSeason()];
            while (peek().type === 'word' && SEASONS.includes(peek().value)) ss.push(next());
            node.offered = ss.map((s) => s.value); last = ss[ss.length - 1];
            break;
          }
          case 'units': {
            // units may be fractional (Georgia Tech lists 1.5-credit courses); 1.5 lexes like a code
            const t = peek();
            if (t.type === 'code' && /^\d+\.\d+$/.test(t.value)) last = next();
            else last = expectNumber('a number of units');
            node.units = Number(last.value);
            break;
          }
          case 'was': {
            const cs = [expectCode('a former course code after `was`')];
            while (peek().type === 'punct' && peek().value === ',') { next(); cs.push(expectCode()); }
            for (const c of cs) node.was.push({ code: c.value, span: span(c, c) });
            last = cs[cs.length - 1];
            break;
          }
          case 'retired': {
            const s = expectSeason(); last = expectNumber('a year');
            node.retired = { season: s.value, year: Number(last.value) };
            break;
          }
        }
        const cl = { name: ck.value, span: span(ck, last) };
        node.clauses.push(cl);
        node.span = span(node.span, cl.span);
        clauseTerminated(COURSE_CLAUSES);
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        report(e);
        node.clauses.push({ name: ck.value, span: span(ck, ck), broken: true });
        syncTo(COURSE_CLAUSES);
      }
    }
    return node;
  }

  function parseHaveItems() {
    const items = [];
    const one = () => {
      const c = expectCode('a course code');
      return optGrade({ code: c.value, span: span(c, c) });
    };
    items.push(one());
    while (peek().type === 'punct' && peek().value === ',') { next(); items.push(one()); }
    return items;
  }

  function parsePlan(kw) {
    const name = expectString('a plan name in quotes');
    const node = {
      kind: 'plan', name: name.value, start: null, have: [], want: [], by: null,
      load: null, loadUnits: false, terms: null, span: span(kw, name), clauses: [], file,
    };
    node.headSpan = node.span;
    try { clauseTerminated(PLAN_CLAUSES); } catch (e) { report(e); syncTo(PLAN_CLAUSES); }
    while (peek().type === 'word' && PLAN_CLAUSES.has(peek().value)) {
      const ck = next();
      try {
        let last = ck;
        switch (ck.value) {
          case 'start': { const s = expectSeason(); last = expectNumber('a year'); node.start = { season: s.value, year: Number(last.value) }; break; }
          case 'have': { const its = parseHaveItems(); node.have.push(...its); last = its[its.length - 1].span; break; }
          case 'want': {
            const cs = [expectCode()];
            while (peek().type === 'punct' && peek().value === ',') { next(); cs.push(expectCode()); }
            node.want.push(...cs.map((c) => ({ code: c.value, span: span(c, c) })));
            last = cs[cs.length - 1];
            if (atWord('by')) { next(); const s = expectSeason(); last = expectNumber('a year'); node.by = { season: s.value, year: Number(last.value) }; }
            break;
          }
          case 'load': {
            last = expectNumber('a number of courses (or units) per term');
            node.load = Number(last.value);
            if (atWord('units')) { last = next(); node.loadUnits = true; }
            break;
          }
          case 'terms': {
            const ss = [expectSeason()];
            while (peek().type === 'word' && ['fall', 'spring', 'iap', 'summer'].includes(peek().value)) ss.push(next());
            node.terms = ss.map((s) => s.value); last = ss[ss.length - 1];
            break;
          }
        }
        const cl = { name: ck.value, span: span(ck, last) };
        node.clauses.push(cl);
        node.span = span(node.span, cl.span);
        clauseTerminated(PLAN_CLAUSES);
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        report(e);
        syncTo(PLAN_CLAUSES);
      }
    }
    return node;
  }

  function parseDegree(kw) {
    const code = expectCode('a degree code after `degree`, e.g. 6-3');
    const node = { kind: 'degree', code: code.value, title: null, lines: [], codeSpan: span(code, code), span: span(kw, code), clauses: [], file };
    if (peek().type === 'string') { const s = next(); node.title = s.value; node.span = span(kw, s); }
    node.headSpan = node.span;
    try { clauseTerminated(DEGREE_CLAUSES); } catch (e) { report(e); syncTo(DEGREE_CLAUSES); }
    while (atWord('require')) {
      const ck = next();
      try {
        const title = peek().type === 'string' ? next().value : null;
        const expr = parseExpr();
        const cl = { name: `require#${node.lines.length}`, span: span(ck, expr.span) };
        node.lines.push({ title, expr, span: cl.span });
        node.clauses.push(cl);
        node.span = span(node.span, cl.span);
        clauseTerminated(DEGREE_CLAUSES);
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        report(e);
        node.clauses.push({ name: 'require', span: span(ck, ck), broken: true });
        syncTo(DEGREE_CLAUSES);
      }
    }
    return node;
  }

  function parseAsk(kw) {
    const verb = peek();
    if (!(verb.type === 'word' && ['can', 'unlock', 'path', 'audit'].includes(verb.value))) {
      throw err(`expected 'can', 'unlock', 'path' or 'audit' after 'ask', found ${describe(verb)}`, verb);
    }
    next();
    const code = expectCode(verb.value === 'audit' ? 'a degree code' : 'a course code');
    const node = { kind: 'ask', op: verb.value, code: code.value, codeSpan: span(code, code), given: [], span: span(kw, code), file };
    if (atWord('given')) {
      const g = next();
      if (peek().type === 'code') {
        node.given = parseHaveItems();
        node.span = span(kw, node.given[node.given.length - 1].span);
      } else node.span = span(kw, g);
    }
    clauseTerminated(null);
    return node;
  }

  while (peek().type !== 'eof') {
    const t = peek();
    try {
      if (t.type !== 'word' || !DECL_WORDS.has(t.value)) {
        let hint;
        if (t.type === 'word' && (COURSE_CLAUSES.has(t.value) || PLAN_CLAUSES.has(t.value))) {
          hint = `'${t.value}' must follow a 'course' (or 'plan') header`;
        } else if (t.type === 'word' && DEGREE_CLAUSES.has(t.value)) {
          hint = `'${t.value}' must follow a 'degree' header`;
        }
        throw err(`expected a declaration (catalog, use, group, course, plan, degree or ask), found ${describe(t)}`, t, hint);
      }
      next();
      switch (t.value) {
        case 'catalog': { const s = expectString('a catalog name in quotes'); decls.push({ kind: 'catalog', name: s.value, span: span(t, s), file }); clauseTerminated(null); break; }
        case 'use': { const s = expectString('a file path in quotes'); decls.push({ kind: 'use', path: s.value, span: span(t, s), file }); clauseTerminated(null); break; }
        case 'group': {
          if (peek().type === 'word' && !DECL_WORDS.has(peek().value)) {
            throw err(`expected a group name, found ${describe(peek())}`, peek(), `group names are dotted like course codes, e.g. GIR.PHY1 or MY.${peek().value.toUpperCase()}`);
          }
          const name = expectCode('a group name such as GIR.PHY1');
          const eq = peek();
          if (!(eq.type === 'punct' && eq.value === '=')) throw err(`expected '=' after group name, found ${describe(eq)}`, eq);
          next();
          const expr = parseExpr();
          decls.push({ kind: 'group', name: name.value, nameSpan: span(name, name), expr, span: span(t, expr.span), file });
          clauseTerminated(null);
          break;
        }
        case 'course': decls.push(parseCourse(t)); break;
        case 'plan': decls.push(parsePlan(t)); break;
        case 'ask': decls.push(parseAsk(t)); break;
        case 'degree': decls.push(parseDegree(t)); break;
      }
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      report(e);
      if (p === tokens.indexOf(t)) next(); // always make progress
      syncTo(null);
    }
  }
  return { kind: 'file', file, decls, comments, diagnostics };
}

/** Parse a single requirement expression (used by importers, tests and the REPL). */
export function parseExpression(src) {
  const r = parse(`group X.X = ${src}`);
  if (r.diagnostics.length) {
    const d = r.diagnostics[0];
    const e = new Error(d.message); e.diagnostic = d; throw e;
  }
  return r.decls[0].expr;
}
