/**
 * Lightweight JavaScript source scanner (no dependencies).
 * Skips strings, template literals, comments and regex literals so that
 * structural analysis (bracket matching, top-level splitting) is reliable
 * on real-world SillyTavern scripts and EJS blocks.
 */

const REGEX_PREV_CHARS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_PREV_WORDS = /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)\s*$/;

/**
 * Walk the code and call `onCode(i, ch)` for every character that is real code
 * (outside strings/comments/regex). Returns nothing.
 * `opts.from` / `opts.to` bound the scan.
 */
export function scanCode(code, onCode, opts = {}) {
  const src = String(code ?? '');
  const end = opts.to ?? src.length;
  let i = opts.from ?? 0;
  let lastSignificant = '';
  let lastSignificantIdx = -1;

  while (i < end) {
    const ch = src[i];
    const next = src[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      const nl = src.indexOf('\n', i + 2);
      i = nl === -1 ? end : nl;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      const close = src.indexOf('*/', i + 2);
      i = close === -1 ? end : close + 2;
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'") {
      i = skipString(src, i, ch, end);
      lastSignificant = ch;
      lastSignificantIdx = i - 1;
      continue;
    }
    if (ch === '`') {
      i = skipTemplate(src, i, end);
      lastSignificant = '`';
      lastSignificantIdx = i - 1;
      continue;
    }
    // Regex literal (heuristic)
    if (ch === '/') {
      const before = src.slice(Math.max(0, i - 12), i);
      const isRegexStart =
        lastSignificantIdx === -1 ||
        REGEX_PREV_CHARS.has(lastSignificant) ||
        REGEX_PREV_WORDS.test(before);
      if (isRegexStart) {
        const close = skipRegex(src, i, end);
        if (close !== -1) {
          i = close;
          lastSignificant = '/';
          lastSignificantIdx = i - 1;
          continue;
        }
      }
    }

    if (onCode(i, ch) === false) return;
    if (!/\s/.test(ch)) {
      lastSignificant = ch;
      lastSignificantIdx = i;
    }
    i++;
  }
}

function skipString(src, start, quote, end) {
  let i = start + 1;
  while (i < end) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    if (c === '\n') return i; // unterminated string — stop at line end
    i++;
  }
  return end;
}

function skipTemplate(src, start, end) {
  let i = start + 1;
  while (i < end) {
    const c = src[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '`') return i + 1;
    if (c === '$' && src[i + 1] === '{') {
      // find matching } of the interpolation, honoring nested code
      const close = findMatching(src, i + 1, end);
      i = close === -1 ? end : close + 1;
      continue;
    }
    i++;
  }
  return end;
}

function skipRegex(src, start, end) {
  let i = start + 1;
  let inClass = false;
  while (i < end) {
    const c = src[i];
    if (c === '\n') return -1;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      i++;
      while (i < end && /[a-z]/i.test(src[i])) i++;
      return i;
    }
    i++;
  }
  return -1;
}

const PAIRS = { '(': ')', '[': ']', '{': '}' };

/**
 * Given index of an opening bracket, return index of its matching closing bracket (or -1).
 */
export function findMatching(code, openIdx, end) {
  const src = String(code ?? '');
  const open = src[openIdx];
  if (!PAIRS[open]) return -1;
  const stack = [];
  let result = -1;
  scanCode(
    src,
    (i, ch) => {
      if (PAIRS[ch]) {
        stack.push(PAIRS[ch]);
      } else if (ch === ')' || ch === ']' || ch === '}') {
        const expected = stack.pop();
        if (expected !== ch) {
          result = -1;
          return false;
        }
        if (stack.length === 0) {
          result = i;
          return false;
        }
      }
      return true;
    },
    { from: openIdx, to: end ?? src.length }
  );
  return result;
}

/**
 * Split code by a separator character at bracket depth 0 (ignoring strings/comments).
 */
export function splitTopLevel(code, sep = ',') {
  const src = String(code ?? '');
  const parts = [];
  let depth = 0;
  let last = 0;
  scanCode(src, (i, ch) => {
    if (PAIRS[ch]) depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === sep && depth === 0) {
      parts.push({ text: src.slice(last, i), start: last });
      last = i + 1;
    }
    return true;
  });
  parts.push({ text: src.slice(last), start: last });
  return parts.filter((p) => p.text.trim() !== '');
}

/**
 * Return a copy of code where strings/comments/regex are replaced by spaces
 * (string quotes kept) so regexes can be run over "pure code" safely.
 */
export function maskNonCode(code) {
  const src = String(code ?? '');
  const out = src.split('').map((c) => (c === '\n' ? '\n' : ' '));
  scanCode(src, (i, ch) => {
    out[i] = ch;
    return true;
  });
  return out.join('');
}

/**
 * Extract all string literal values (single/double quoted, and template literals without ${})
 * with their start index.
 */
export function extractStringLiterals(code) {
  const src = String(code ?? '');
  const out = [];
  const masked = maskNonCode(src);
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if ((ch === '"' || ch === "'" || ch === '`') && masked[i] === ' ') {
      // start of a string literal (masked region begins here)
      const endIdx = ch === '`' ? skipTemplate(src, i, src.length) : skipString(src, i, ch, src.length);
      const raw = src.slice(i + 1, Math.max(i + 1, endIdx - 1));
      out.push({ value: unescapeJs(raw), raw, quote: ch, index: i, dynamic: ch === '`' && raw.includes('${') });
      i = endIdx;
      continue;
    }
    i++;
  }
  return out;
}

function unescapeJs(s) {
  return s.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, g) => {
    if (g[0] === 'u') {
      const hex = g[1] === '{' ? g.slice(2, -1) : g.slice(1);
      return String.fromCodePoint(parseInt(hex, 16));
    }
    if (g[0] === 'x') return String.fromCharCode(parseInt(g.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', '0': '\0' }[g] ?? g;
  });
}

/**
 * Parse a simple JS literal expression (string / number / bool / null / array of literals).
 * Returns { ok, value }.
 */
export function parseLiteral(expr) {
  const t = String(expr ?? '').trim();
  if (!t) return { ok: false };
  if (/^(['"])(?:\\.|(?!\1)[^\\\n])*\1$/s.test(t)) return { ok: true, value: unescapeJs(t.slice(1, -1)) };
  if (/^`[^`$]*`$/.test(t)) return { ok: true, value: t.slice(1, -1) };
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return { ok: true, value: Number(t) };
  if (t === 'true') return { ok: true, value: true };
  if (t === 'false') return { ok: true, value: false };
  if (t === 'null') return { ok: true, value: null };
  if (t.startsWith('[') && t.endsWith(']')) {
    const items = splitTopLevel(t.slice(1, -1));
    const vals = [];
    for (const it of items) {
      const lit = parseLiteral(it.text);
      if (!lit.ok) return { ok: false };
      vals.push(lit.value);
    }
    return { ok: true, value: vals };
  }
  return { ok: false };
}

/**
 * 1-based line number of an index in text.
 */
export function lineOf(text, index) {
  let n = 1;
  const s = String(text ?? '');
  for (let i = 0; i < index && i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

/**
 * Try to compile JS without running it. Returns null if OK or an error message.
 * Uses AsyncFunction so top-level `await` is valid.
 */
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
export function checkJsSyntax(code, argNames = []) {
  try {
    // Constructing the function only parses/compiles the body — nothing is executed.
    // eslint-disable-next-line no-new
    new AsyncFunction(...argNames, code);
    return null;
  } catch (err) {
    return `${err.name}: ${err.message}`;
  }
}

/**
 * Normalize a key for fuzzy comparison (case, diacritics, spaces/underscores).
 */
export function fuzzyKey(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[\s_\-·・"'`]/g, '');
}
