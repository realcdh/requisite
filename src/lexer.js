// Requisite lexer: turns source text into tokens with precise spans.
// Every token carries {start, end} positions: {offset, line, col} (line/col are 1-based).

export const KEYWORDS = new Set([
  // declarations
  'catalog', 'use', 'group', 'course', 'plan', 'ask', 'degree',
  // degree clauses
  'require',
  // course clauses
  'needs', 'with', 'offered', 'units', 'was', 'retired',
  // plan clauses
  'start', 'have', 'want', 'by', 'load', 'terms',
  // ask verbs
  'can', 'given', 'unlock', 'path', 'audit',
  // expression words
  'and', 'or', 'permission', 'note', 'credit', 'grade', 'none', 'of', 'from', 'distinct',
  // seasons
  'fall', 'spring', 'iap', 'summer',
]);

export const SEASONS = ['iap', 'spring', 'summer', 'fall'];

const CODE_RE = /[A-Za-z0-9]+(?:[.\-][A-Za-z0-9]+)+/y;
const NUMBER_RE = /[0-9]+/y;
const WORD_RE = /[A-Za-z_][A-Za-z0-9_]*/y;

export class Token {
  constructor(type, value, start, end) {
    this.type = type; // 'code' | 'number' | 'word' | 'string' | 'punct' | 'eof'
    this.value = value;
    this.start = start;
    this.end = end;
  }
}

/**
 * Tokenize Requisite source.
 * @returns {{tokens: Token[], comments: {text:string,start:object,end:object}[], diagnostics: object[]}}
 */
export function lex(src, file = '<input>') {
  const tokens = [];
  const comments = [];
  const diagnostics = [];
  let i = 0, line = 1, col = 1;
  const pos = () => ({ offset: i, line, col });
  const advance = (n) => {
    for (let k = 0; k < n; k++) {
      if (src.charCodeAt(i) === 10) { line++; col = 1; } else { col++; }
      i++;
    }
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(1); continue; }
    if (ch === '#') {
      const start = pos();
      let j = i;
      while (j < src.length && src[j] !== '\n') j++;
      const text = src.slice(i, j).replace(/\s+$/, '');
      advance(j - i);
      comments.push({ text, start, end: pos() });
      continue;
    }
    if (ch === '"') {
      const start = pos();
      let j = i + 1, value = '', closed = false;
      while (j < src.length) {
        const c = src[j];
        if (c === '\\' && j + 1 < src.length) { value += src[j + 1]; j += 2; continue; }
        if (c === '"') { closed = true; j++; break; }
        if (c === '\n') break;
        value += c; j++;
      }
      advance(j - i);
      if (!closed) {
        diagnostics.push({
          code: 'E101', severity: 'error', file,
          message: 'unterminated string: a string must end with " on the same line',
          span: { start, end: pos() },
        });
      }
      tokens.push(new Token('string', value, start, pos()));
      continue;
    }
    if ('(),='.includes(ch)) {
      const start = pos(); advance(1);
      tokens.push(new Token('punct', ch, start, pos()));
      continue;
    }
    if (/[A-Za-z0-9]/.test(ch)) {
      const start = pos();
      CODE_RE.lastIndex = i;
      let m = CODE_RE.exec(src);
      if (m) { advance(m[0].length); tokens.push(new Token('code', m[0], start, pos())); continue; }
      NUMBER_RE.lastIndex = i;
      m = NUMBER_RE.exec(src);
      if (m && !/[A-Za-z_]/.test(src[i + m[0].length] || '')) {
        advance(m[0].length); tokens.push(new Token('number', m[0], start, pos())); continue;
      }
      WORD_RE.lastIndex = i;
      m = WORD_RE.exec(src);
      if (m) { advance(m[0].length); tokens.push(new Token('word', m[0], start, pos())); continue; }
      // a digit-leading word like 12abc: consume alnum run as a word
      let j = i; while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      advance(j - i);
      tokens.push(new Token('word', src.slice(start.offset, i), start, pos()));
      continue;
    }
    // unknown character: report and skip
    const start = pos(); advance(1);
    diagnostics.push({
      code: 'E100', severity: 'error', file,
      message: `unexpected character ${JSON.stringify(ch)}`,
      span: { start, end: pos() },
    });
  }
  tokens.push(new Token('eof', null, pos(), pos()));
  return { tokens, comments, diagnostics };
}
