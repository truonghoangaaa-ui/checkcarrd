/**
 * ST-Prompt-Template (EJS) compiler + static linter.
 *
 * Rules sourced from:
 *  - card/Hướng dẫn thực chiến EJS phiên bản ZOD 2026.md (API, decorators, FAQ)
 *  - card/EJS_MVU_ALWAYS_ENABLED_HOTFIX_GUIDE_2026-09-03.md (@@always_enabled hotfix)
 *  - card/QA.md (Hạng mục 4 & 5)
 *
 * Nothing in this module executes card code: syntax checking only *constructs*
 * an AsyncFunction (parse/compile), it never calls it.
 */

import { maskNonCode, findMatching, splitTopLevel, parseLiteral, checkJsSyntax, lineOf } from './js-scan.js';

export const SPECIAL_DECORATORS = [
  'initial_variables',
  'preprocessing',
  'generate_before',
  'generate_after',
  'render_before',
  'render_after',
];

export const KNOWN_DECORATORS = new Set([
  ...SPECIAL_DECORATORS,
  'always_enabled',
  'activate',
  'dont_activate',
  'only_preload',
  'dont_preload',
  'private',
  'if',
  'iframe',
  'message_formatting',
  'only_when_enabled',
]);

/** Async ST-Prompt-Template APIs that must be awaited */
export const ASYNC_APIS = [
  'getwi',
  'activewi',
  'getchar',
  'getCharData',
  'getpreset',
  'getqr',
  'evalTemplate',
  'execute',
  'getWorldInfoData',
  'getEnabledWorldInfoEntries',
  'activateWorldInfoByKeywords',
  'getSyntaxErrorInfo',
];

/** Names available inside the EJS runtime (used for syntax checks) */
export const EJS_RUNTIME_NAMES = [
  'variables',
  'stat_data',
  'getvar',
  'setvar',
  'incvar',
  'decvar',
  'delvar',
  'insvar',
  'patchVariables',
  'define',
  'getwi',
  'activewi',
  'getchar',
  'getCharData',
  'getpreset',
  'getqr',
  'evalTemplate',
  'execute',
  'parseJSON',
  'jsonPatch',
  'getChatMessage',
  'getChatMessages',
  'matchChatMessages',
  'injectPrompt',
  'getPromptsInjected',
  'hasPromptsInjected',
  'activateRegex',
  'getWorldInfoData',
  'getEnabledWorldInfoEntries',
  'activateWorldInfoByKeywords',
  'charLoreBook',
  'userLoreBook',
  'chatLoreBook',
  'runType',
  'lastMessageId',
  'is_user',
  'is_system',
  'SillyTavern',
  'YAML',
  'faker',
  '_',
  '__escape',
  '__raw',
];

/* ------------------------------------------------------------------ */
/* Decorator header                                                     */
/* ------------------------------------------------------------------ */

/**
 * Decorators must be at the very top of the content, one per line, with no blank
 * line between them. Returns { decorators, bodyStartLine, misplaced }.
 */
export function parseDecoratorHeader(content) {
  const lines = String(content ?? '').replace(/\r\n/g, '\n').split('\n');
  const decorators = [];
  let i = 0;
  // Leading blank lines are tolerated before the first decorator
  while (i < lines.length && lines[i].trim() === '' && decorators.length === 0) i++;
  while (i < lines.length) {
    const m = lines[i].match(/^\s*@@([a-z_]+)\b\s*(.*)$/i);
    if (!m) break;
    decorators.push({ name: m[1].toLowerCase(), arg: m[2].trim(), line: i + 1 });
    i++;
  }
  const bodyStartLine = i + 1;
  const misplaced = [];
  for (let j = i; j < lines.length; j++) {
    const m = lines[j].match(/^\s*@@([a-z_]+)\b/i);
    if (m && KNOWN_DECORATORS.has(m[1].toLowerCase())) {
      misplaced.push({ name: m[1].toLowerCase(), line: j + 1, afterBlank: decorators.length > 0 && j > 0 && lines.slice(i, j).every((l) => l.trim() === '' || /^\s*@@/.test(l)) });
    }
  }
  return { decorators, bodyStartLine, misplaced, bodyLines: lines.slice(i) };
}

export function isEjsContent(content) {
  const text = String(content ?? '');
  if (/<%/.test(text)) return true;
  return parseDecoratorHeader(text).decorators.length > 0;
}

/* ------------------------------------------------------------------ */
/* Compiler                                                             */
/* ------------------------------------------------------------------ */

/**
 * Compile EJS body (decorator header removed) into JS source.
 * Returns { code, blocks, errors }.
 *   blocks: [{ flag, js, line, start, end }]
 *   errors: [{ line, message }]
 */
export function compileEjs(content, { stripHeader = true } = {}) {
  let src = String(content ?? '').replace(/\r\n/g, '\n');
  let lineOffset = 0;
  if (stripHeader) {
    const header = parseDecoratorHeader(src);
    lineOffset = header.bodyStartLine - 1;
    src = header.bodyLines.join('\n');
  }

  const escaped = [];
  src = src.replace(/<#escape-ejs>([\s\S]*?)<\/#escape-ejs>/gi, (_, inner) => {
    escaped.push(inner);
    return `\u0000ESC${escaped.length - 1}\u0000`;
  });

  const blocks = [];
  const errors = [];
  const parts = ['let __out = "";\nconst print = (...a) => { __out += a.map((x) => (x === null || x === undefined ? "" : String(x))).join(""); };\n'];
  let pos = 0;
  let pendingText = '';

  const flushText = () => {
    if (pendingText) {
      parts.push(`__out += ${JSON.stringify(pendingText)};\n`);
      pendingText = '';
    }
  };

  while (pos < src.length) {
    const open = src.indexOf('<%', pos);
    if (open === -1) {
      pendingText += src.slice(pos);
      break;
    }
    if (src[open + 2] === '%') {
      // <%% → literal "<%"
      pendingText += src.slice(pos, open) + '<%';
      pos = open + 3;
      continue;
    }
    let text = src.slice(pos, open);
    const flagCh = src[open + 2];
    const flag = '_=-#'.includes(flagCh) ? flagCh : '';
    const bodyStart = open + 2 + (flag ? 1 : 0);
    const close = src.indexOf('%>', bodyStart);
    const line = lineOf(src, open) + lineOffset;
    if (close === -1) {
      errors.push({ line, message: `Thẻ "<%${flag}" ở dòng ${line} không có "%>" đóng (cắt cụt hoặc quên đóng thẻ).` });
      pendingText += text;
      break;
    }
    const nestedOpen = src.indexOf('<%', bodyStart);
    if (nestedOpen !== -1 && nestedOpen < close && src[nestedOpen + 2] !== '%') {
      errors.push({
        line,
        message: `Thẻ "<%${flag}" ở dòng ${line} chưa đóng trước khi mở thẻ mới ở dòng ${lineOf(src, nestedOpen) + lineOffset}.`,
      });
    }
    let closeFlag = '';
    let jsEnd = close;
    if (src[close - 1] === '_' || src[close - 1] === '-') {
      closeFlag = src[close - 1];
      jsEnd = close - 1;
    }
    if (flag === '_') text = text.replace(/[ \t]+$/, '');
    pendingText += text;

    const js = src.slice(bodyStart, jsEnd);
    blocks.push({ flag, js, line, start: open, end: close + 2 });

    if (flag === '#') {
      // comment
    } else if (flag === '=') {
      flushText();
      parts.push(`__out += __escape(${js.trim() || '""'});\n`);
    } else if (flag === '-') {
      flushText();
      parts.push(`__out += __raw(${js.trim() || '""'});\n`);
    } else {
      flushText();
      parts.push(`${js}\n`);
    }

    pos = close + 2;
    if (closeFlag === '_') {
      const m = src.slice(pos).match(/^[ \t]*\n?/);
      if (m) pos += m[0].length;
    } else if (closeFlag === '-') {
      const m = src.slice(pos).match(/^\n/);
      if (m) pos += 1;
    }
  }
  flushText();

  // stray closing tags in plain text
  const textOnly = src.replace(/<%[\s\S]*?%>/g, '');
  const stray = textOnly.indexOf('%>');
  if (stray !== -1 && !/<%%/.test(src)) {
    errors.push({ line: lineOf(textOnly, stray) + lineOffset, message: 'Có "%>" thừa không khớp với thẻ mở "<%" nào.' });
  }

  parts.push('return __out;');
  return { code: parts.join(''), blocks, errors, escaped };
}

/* ------------------------------------------------------------------ */
/* Reference extraction                                                 */
/* ------------------------------------------------------------------ */

function callArgs(code, masked, nameRe) {
  const out = [];
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_$.])(${nameRe})\\s*\\(`, 'gu');
  let m;
  while ((m = re.exec(masked)) !== null) {
    const nameStart = m.index + m[1].length;
    const open = m.index + m[0].length - 1;
    const close = findMatching(code, open);
    if (close === -1) continue;
    const before = masked.slice(Math.max(0, nameStart - 40), nameStart);
    out.push({
      name: m[2],
      index: nameStart,
      args: splitTopLevel(code.slice(open + 1, close)).map((p) => p.text.trim()),
      argText: code.slice(open + 1, close),
      after: masked.slice(close + 1, close + 8),
      before,
      isDefinition: /function\s*$/.test(before),
    });
  }
  return out;
}

/**
 * Extract variable reads from a JS snippet:
 *   getvar('path', opts) / setvar / incvar / decvar / insvar / delvar
 *   _.get(variables|stat_data|data, 'path')
 * Returns [{ fn, path, hasDefault, dynamic, index }]
 */
export function extractVarRefs(code) {
  const src = String(code ?? '');
  const masked = maskNonCode(src);
  const refs = [];
  for (const c of callArgs(src, masked, 'getvar|setvar|incvar|decvar|insvar|delvar|patchVariables')) {
    if (c.isDefinition || !c.args.length) continue;
    const lit = parseLiteral(c.args[0]);
    const after = c.after.trimStart();
    refs.push({
      fn: c.name,
      path: lit.ok && typeof lit.value === 'string' ? lit.value : null,
      raw: c.args[0],
      dynamic: !(lit.ok && typeof lit.value === 'string'),
      hasDefault: (c.name === 'getvar' && c.args.length >= 2 && /defaults/.test(c.args[1])) || /^(\?\?|\|\|)/.test(after),
      index: c.index,
    });
  }
  for (const c of callArgs(src, masked, '_\\.get|lodash\\.get')) {
    if (c.args.length < 2) continue;
    const target = c.args[0].replace(/\s+/g, '');
    const lit = parseLiteral(c.args[1]);
    if (!(lit.ok && typeof lit.value === 'string')) continue;
    let path = lit.value;
    if (/(^|\.)(stat_data)$/.test(target)) path = `stat_data.${path}`;
    else if (!/^(variables|data|mvuData|vars|newMvuData|oldMvuData|new_variables|old_variables|this\.variables)$/.test(target) && !path.startsWith('stat_data')) continue;
    refs.push({ fn: '_.get', path, raw: c.args[1], dynamic: false, hasDefault: c.args.length >= 3, index: c.index });
  }
  return refs;
}

/**
 * Extract getwi()/activewi() lookups from a JS snippet.
 * Returns [{ fn, title, book, kind: 'title'|'uid'|'regex'|'dynamic', awaited, index }]
 */
export function extractWorldInfoRefs(code) {
  const src = String(code ?? '');
  const masked = maskNonCode(src);
  const out = [];
  for (const c of callArgs(src, masked, 'getwi|activewi')) {
    if (c.isDefinition || !c.args.length) continue;
    const args = c.args;
    const isObj = (a) => a?.startsWith('{');
    let titleArg;
    let bookArg = null;
    if (args.length === 1) titleArg = args[0];
    else if (c.name === 'getwi') {
      if (isObj(args[1])) titleArg = args[0];
      else {
        bookArg = args[0];
        titleArg = args[1];
      }
    } else {
      // activewi(title, force) | activewi(book, title, force)
      const second = parseLiteral(args[1]);
      if (args.length === 2 && (second.ok && typeof second.value === 'boolean')) titleArg = args[0];
      else {
        bookArg = args[0];
        titleArg = args[1];
      }
    }
    const lit = parseLiteral(titleArg);
    let kind = 'dynamic';
    let title = null;
    if (lit.ok && typeof lit.value === 'string') {
      kind = 'title';
      title = lit.value;
    } else if (lit.ok && typeof lit.value === 'number') {
      kind = 'uid';
      title = lit.value;
    } else if (/^\/.*\/[a-z]*$/.test(String(titleArg || '').trim())) {
      kind = 'regex';
      title = titleArg.trim();
    }
    const bookLit = bookArg ? parseLiteral(bookArg) : null;
    out.push({
      fn: c.name,
      title,
      kind,
      raw: titleArg,
      book: bookLit?.ok ? bookLit.value : bookArg,
      awaited: /await\s*$/.test(c.before) || /^\s*\.\s*then\b/.test(c.after),
      index: c.index,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Linter                                                               */
/* ------------------------------------------------------------------ */

/**
 * Lint one worldbook entry's EJS content.
 * Returns { isEjs, decorators, issues: [{ rule, severity, message, line, suggestion }], varRefs, wiRefs, compiled }
 * rule codes map to QA.md categories:
 *   5a tags, 5b static branch, 5c TDZ, 5d await/print, 5e identifier, 5x syntax,
 *   0 truncation, DEC* decorator rules
 */
export function lintEjsEntry(content) {
  const text = String(content ?? '');
  const issues = [];
  const header = parseDecoratorHeader(text);
  const decoratorNames = header.decorators.map((d) => d.name);
  const isEjs = /<%/.test(text) || header.decorators.length > 0;
  if (!isEjs) return { isEjs: false, decorators: [], issues, varRefs: [], wiRefs: [], compiled: null, topDecls: [] };

  /* ---------- Decorators (Hotfix 2026-09-03) ---------- */
  const specials = decoratorNames.filter((n) => SPECIAL_DECORATORS.includes(n));
  const hasAlways = decoratorNames.includes('always_enabled');
  if (specials.length && !hasAlways) {
    issues.push({
      rule: 'DEC_ALWAYS',
      severity: 'CRITICAL',
      line: header.decorators[0].line,
      message: `Entry dùng @@${specials.join(', @@')} nhưng thiếu @@always_enabled — Prompt Template sẽ bỏ qua âm thầm (lore tĩnh vẫn chạy nên rất khó phát hiện).`,
      suggestion: `Thêm dòng "@@always_enabled" ngay dưới "@@${specials[0]}" (không chèn dòng trống).`,
      fixable: 'always_enabled',
    });
  }
  if (decoratorNames.includes('preprocessing') && (decoratorNames.includes('generate_before') || decoratorNames.includes('generate_after'))) {
    issues.push({
      rule: 'DEC_MIX',
      severity: 'CRITICAL',
      line: header.decorators[0].line,
      message: 'Gộp @@preprocessing với @@generate_before/after trong cùng entry — @@preprocessing sẽ bị bỏ qua.',
      suggestion: 'Tách thành 2 entry riêng: một entry @@preprocessing + @@always_enabled, một entry @@generate_before + @@always_enabled.',
    });
  }
  for (const mp of header.misplaced) {
    const isSpecialish = SPECIAL_DECORATORS.includes(mp.name) || mp.name === 'always_enabled';
    issues.push({
      rule: 'DEC_PLACEMENT',
      severity: isSpecialish ? 'CRITICAL' : 'MAJOR',
      line: mp.line,
      message: `Decorator "@@${mp.name}" ở dòng ${mp.line} nằm ngoài khối decorator đầu entry (có dòng trống hoặc nội dung chen giữa) — sẽ không có tác dụng và bị in ra như văn bản.`,
      suggestion: 'Đưa toàn bộ decorator lên đầu entry, mỗi dòng một decorator, không có dòng trống giữa chúng.',
    });
  }
  for (const d of header.decorators) {
    if (!KNOWN_DECORATORS.has(d.name)) {
      issues.push({
        rule: 'DEC_UNKNOWN',
        severity: 'MINOR',
        line: d.line,
        message: `Decorator lạ "@@${d.name}" (không có trong danh sách decorator của ST-Prompt-Template) — kiểm tra lỗi chính tả.`,
      });
    }
  }

  /* ---------- Compile & tag pairing (QA 5a / QA 0) ---------- */
  const isInitialVars = decoratorNames.includes('initial_variables');
  const compiled = compileEjs(text);
  for (const e of compiled.errors) {
    issues.push({ rule: '5a', severity: 'CRITICAL', line: e.line, message: e.message, suggestion: 'Đóng thẻ đúng cặp: <% … %>, <%_ … _%>, <%- … %>, <%= … %>.' });
  }

  /* ---------- JS syntax (QA 5e / 6d) ---------- */
  if (!isInitialVars && compiled.errors.length === 0) {
    const syntaxErr = checkJsSyntax(compiled.code, EJS_RUNTIME_NAMES);
    if (syntaxErr) {
      const culprit = locateSyntaxError(compiled.blocks);
      const spaced = findSpacedIdentifier(compiled.blocks);
      if (spaced) {
        issues.push({
          rule: '5e',
          severity: 'CRITICAL',
          line: spaced.line,
          message: `Tên biến JS có dấu cách: "${spaced.decl}" (thường do dịch tự động đè vào code) → SyntaxError, toàn bộ entry không chạy.`,
          suggestion: `Đổi thành định danh hợp lệ, ví dụ "${spaced.fixed}".`,
        });
      } else {
        issues.push({
          rule: '5x',
          severity: 'CRITICAL',
          line: culprit?.line ?? null,
          message: `Lỗi cú pháp JavaScript trong EJS: ${syntaxErr}${culprit ? ` (khối thẻ bắt đầu ở dòng ${culprit.line}: "${culprit.snippet}")` : ''}.`,
          suggestion: 'Sửa cú pháp JS trong các thẻ <% %>. Lỗi này khiến Prompt Template bỏ qua toàn bộ entry.',
        });
      }
    }
  }

  const jsBlocks = compiled.blocks.filter((b) => b.flag !== '#');
  const jsJoined = jsBlocks.map((b) => b.js).join('\n;\n');
  // Map an index in jsJoined back to the source line (precomputed, O(log n) per lookup)
  const lineTable = [];
  {
    let acc = 0;
    for (const b of jsBlocks) {
      let line = b.line;
      lineTable.push([acc, line]);
      for (let i = 0; i < b.js.length; i++) {
        if (b.js.charCodeAt(i) === 10) lineTable.push([acc + i + 1, ++line]);
      }
      acc += b.js.length + 3;
    }
  }
  const blockLineAt = (idx) => {
    let lo = 0;
    let hi = lineTable.length - 1;
    if (hi < 0) return null;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineTable[mid][0] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lineTable[lo][1];
  };
  const masked = maskNonCode(jsJoined);

  /* ---------- await for async APIs (QA 5d) ---------- */
  const asyncRe = ASYNC_APIS.join('|');
  for (const c of callArgs(jsJoined, masked, asyncRe)) {
    if (c.isDefinition) continue;
    const awaited = /await\s*(\(\s*)?$/.test(c.before) || /^\s*\.\s*then\b/.test(c.after);
    if (!awaited) {
      issues.push({
        rule: '5d',
        severity: c.name === 'getwi' || c.name === 'activewi' ? 'CRITICAL' : 'MAJOR',
        line: blockLineAt(c.index),
        message: `Gọi ${c.name}(${c.argText.slice(0, 50)}) không có "await" → in ra "[object Promise]" thay vì nội dung.`,
        suggestion: `Dùng "await ${c.name}(…)" — ví dụ print(await getwi('Tên_mục')) hoặc <%- await getwi('Tên_mục') %>.`,
      });
    }
  }

  /* ---------- <%= await getwi(...) %> escapes HTML ---------- */
  for (const b of compiled.blocks) {
    if (b.flag === '=' && /\bgetwi\s*\(/.test(b.js)) {
      issues.push({
        rule: '5d',
        severity: 'MINOR',
        line: b.line,
        message: 'Dùng "<%=" để in nội dung getwi() — "<%=" escape HTML (< > & ") nên thẻ XML/HTML trong lore bị biến dạng.',
        suggestion: 'Đổi sang "<%- await getwi(…) %>" hoặc print(await getwi(…)).',
      });
    }
    if (b.flag === '' && /^\s*(?:await\s+)?getwi\s*\([^)]*\)\s*;?\s*$/.test(b.js)) {
      issues.push({
        rule: '5d',
        severity: 'MAJOR',
        line: b.line,
        message: `Thẻ thực thi "<% ${b.js.trim()} %>" chỉ gọi getwi() mà không in kết quả — nội dung entry đích sẽ không vào prompt.`,
        suggestion: 'Dùng thẻ xuất "<%- await getwi(…) %>" hoặc print(await getwi(…)).',
      });
    }
  }

  /* ---------- Static branches (QA 5b) ---------- */
  const condRe = /(^|[^\p{L}\p{N}_$.])(if|while)\s*\(/gu;
  let cm;
  while ((cm = condRe.exec(masked)) !== null) {
    const open = cm.index + cm[0].length - 1;
    const close = findMatching(jsJoined, open);
    if (close === -1) continue;
    const cond = jsJoined.slice(open + 1, close).trim();
    if (/^(true|false|0|1|null|undefined|''|""|!0|!1)$/.test(cond)) {
      issues.push({
        rule: '5b',
        severity: 'MAJOR',
        line: blockLineAt(cm.index),
        message: `Điều kiện tĩnh "${cm[2]} (${cond})" — nhánh luôn ${/^(true|1|!0)$/.test(cond) ? 'chạy' : 'bị bỏ qua'}.`,
        suggestion: 'Thay bằng điều kiện thật dựa trên getvar(...) hoặc xóa nhánh chết.',
      });
    } else {
      const assign = hasTopLevelAssignment(cond);
      if (assign) {
        issues.push({
          rule: '5b',
          severity: 'CRITICAL',
          line: blockLineAt(cm.index),
          message: `Điều kiện "${cm[2]} (${cond.slice(0, 60)})" dùng phép gán "=" thay vì so sánh "===" — luôn đúng/sai và còn ghi đè biến.`,
          suggestion: 'Đổi "=" thành "===" (hoặc "==").',
        });
      }
    }
  }

  /* ---------- TDZ: let/const read before declaration in the SAME block (QA 5c) ---------- */
  const blockOf = innermostBlockIndex(masked);
  const declRe = /(^|[^\p{L}\p{N}_$.])(let|const)\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*=/gu;
  // index every identifier occurrence once (not property access, not object key)
  const occurrences = new Map();
  for (const om of masked.matchAll(/(^|[^\p{L}\p{N}_$.])([\p{L}_$][\p{L}\p{N}_$]*)(?![\p{L}\p{N}_$])/gu)) {
    const at = om.index + om[1].length;
    if (/^\s*:(?!:)/.test(masked.slice(at + om[2].length, at + om[2].length + 3))) continue;
    if (!occurrences.has(om[2])) occurrences.set(om[2], []);
    occurrences.get(om[2]).push(at);
  }
  let dm;
  while ((dm = declRe.exec(masked)) !== null) {
    const name = dm[3];
    const declIdx = dm.index + dm[1].length;
    const scope = blockOf[declIdx];
    // for (let i …) binds inside the loop header — not comparable with uses before the loop
    if (/for\s*\(\s*$/.test(masked.slice(Math.max(0, declIdx - 12), declIdx))) continue;
    for (const useIdx of occurrences.get(name) || []) {
      if (useIdx >= declIdx) break;
      if (useIdx <= scope || blockOf[useIdx] !== scope) continue;
      if (/typeof\s*$/.test(masked.slice(Math.max(0, useIdx - 12), useIdx))) continue;
      issues.push({
        rule: '5c',
        severity: 'CRITICAL',
        line: blockLineAt(useIdx),
        message: `Biến "${name}" được đọc trước khi khai báo bằng ${dm[2]} (dòng ${blockLineAt(declIdx)}) trong cùng khối → ReferenceError (TDZ).`,
        suggestion: `Đưa khai báo "${dm[2]} ${name} = …" lên trước lần dùng đầu tiên.`,
      });
      break;
    }
  }

  /* ---------- Top-level let/const/class (cross-entry duplicates are checked in qa-engine) ---------- */
  const topDecls = [];
  if (!decoratorNames.includes('private')) {
    const depthAt = new Int32Array(masked.length + 1);
    let depth = 0;
    for (let i = 0; i < masked.length; i++) {
      const ch = masked[i];
      if (ch === '{' || ch === '(' || ch === '[') depth++;
      else if (ch === '}' || ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      depthAt[i + 1] = depth;
    }
    for (const x of masked.matchAll(/(^|[^\p{L}\p{N}_$.])(let|const|class)\s+([\p{L}_$][\p{L}\p{N}_$]*)/gu)) {
      if (depthAt[x.index + x[1].length] === 0) topDecls.push(x[3]);
    }
  }

  const varRefs = extractVarRefs(jsJoined).map((r) => ({ ...r, line: blockLineAt(r.index) }));
  // Macros in plain text: {{getvar::path}} / {{format_message_variable::path}}
  for (const mm of text.matchAll(/\{\{(?:getvar|format_message_variable|format_chat_variable)::([^}]+)\}\}/g)) {
    varRefs.push({ fn: 'macro', path: mm[1].trim(), dynamic: false, hasDefault: true, line: lineOf(text, mm.index) });
  }
  const wiRefs = extractWorldInfoRefs(jsJoined).map((r) => ({ ...r, line: blockLineAt(r.index) }));

  /* ---------- Stage controller gaps/overlaps (QA 7c) ---------- */
  for (const st of findStageChainProblems(compiled.code)) issues.push(st);

  return { isEjs: true, decorators: decoratorNames, issues, varRefs, wiRefs, compiled, topDecls: [...new Set(topDecls)] };
}

const LINT_CACHE = new Map();
const LINT_CACHE_LIMIT = 3000;

/** Memoized lintEjsEntry — QA re-runs on every edit, most entries are unchanged. */
export function lintEjsEntryCached(content) {
  const key = String(content ?? '');
  const hit = LINT_CACHE.get(key);
  if (hit) return hit;
  const res = lintEjsEntry(key);
  if (LINT_CACHE.size >= LINT_CACHE_LIMIT) LINT_CACHE.delete(LINT_CACHE.keys().next().value);
  LINT_CACHE.set(key, res);
  return res;
}

/** For each index, the index of the innermost enclosing "{" block or -1. Input must be masked code. */
function innermostBlockIndex(masked) {
  const out = new Int32Array(masked.length + 1);
  const stack = [];
  for (let i = 0; i < masked.length; i++) {
    out[i] = stack.length ? stack[stack.length - 1] : -1;
    const ch = masked[i];
    if (ch === '{') stack.push(i);
    else if (ch === '}') stack.pop();
  }
  out[masked.length] = stack.length ? stack[stack.length - 1] : -1;
  return out;
}

/** True when an assignment "=" appears at bracket depth 0 of a condition (if (x = 5)). */
function hasTopLevelAssignment(cond) {
  const m = maskNonCode(cond);
  let depth = 0;
  for (let i = 0; i < m.length; i++) {
    const ch = m[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '=' && depth === 0) {
      const prev = m[i - 1] || '';
      const next = m[i + 1] || '';
      if (next === '=' || next === '>' || '=!<>+-*/%&|^?'.includes(prev)) {
        if (next === '=') i++;
        continue;
      }
      return true;
    }
  }
  return false;
}

function locateSyntaxError(blocks) {
  let acc = 'const print=()=>{};let __out="";\n';
  for (const b of blocks) {
    if (b.flag === '#') continue;
    acc += b.flag === '=' || b.flag === '-' ? `__out += (${b.js.trim() || '""'});\n` : `${b.js}\n`;
    const err = checkJsSyntax(acc, EJS_RUNTIME_NAMES);
    if (err && !/end of input|missing \) after|Unexpected end/i.test(err)) {
      return { line: b.line, snippet: b.js.trim().replace(/\s+/g, ' ').slice(0, 60) };
    }
  }
  return null;
}

function findSpacedIdentifier(blocks) {
  for (const b of blocks) {
    const m = b.js.match(/\b(let|const|var)\s+([\p{L}_$][\p{L}\p{N}_$]*(?:\s+[\p{L}\p{N}_$]+)+)\s*=/u);
    if (m) {
      return { line: b.line, decl: `${m[1]} ${m[2]}`, fixed: `${m[1]} ${m[2].trim().replace(/\s+/g, '_')}` };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Stage controller analysis                                            */
/* ------------------------------------------------------------------ */

function parseComparison(expr) {
  // SUBJ op NUM  |  NUM op SUBJ
  const t = expr.trim().replace(/^\(+|\)+$/g, '').trim();
  const num = '(-?\\d+(?:\\.\\d+)?)';
  let m = t.match(new RegExp(`^(.+?)\\s*(<=|>=|<|>|===|==)\\s*${num}$`));
  if (m) return { subj: m[1].replace(/\s+/g, ''), op: m[2], n: Number(m[3]) };
  m = t.match(new RegExp(`^${num}\\s*(<=|>=|<|>|===|==)\\s*(.+)$`));
  if (m) {
    const flip = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '===': '===', '==': '==' }[m[2]];
    return { subj: m[3].replace(/\s+/g, ''), op: flip, n: Number(m[1]) };
  }
  return null;
}

function condToInterval(cond) {
  const parts = splitTopLevel(cond.replace(/&&/g, '\u0001'), '\u0001');
  let subj = null;
  let lo = -Infinity;
  let loInc = false;
  let hi = Infinity;
  let hiInc = false;
  for (const p of parts) {
    const c = parseComparison(p.text);
    if (!c) return null;
    if (subj && subj !== c.subj) return null;
    subj = c.subj;
    if (c.op === '<') [hi, hiInc] = c.n < hi || (c.n === hi && !hiInc) ? [c.n, false] : [hi, hiInc];
    else if (c.op === '<=') [hi, hiInc] = c.n < hi ? [c.n, true] : [hi, hiInc];
    else if (c.op === '>') [lo, loInc] = c.n > lo || (c.n === lo && loInc) ? [c.n, false] : [lo, loInc];
    else if (c.op === '>=') [lo, loInc] = c.n > lo ? [c.n, true] : [lo, loInc];
    else {
      lo = hi = c.n;
      loInc = hiInc = true;
    }
  }
  return subj ? { subj, lo, loInc, hi, hiInc } : null;
}

function fmtInterval(iv) {
  const l = iv.lo === -Infinity ? '(-∞' : `${iv.loInc ? '[' : '('}${iv.lo}`;
  const h = iv.hi === Infinity ? '+∞)' : `${iv.hi}${iv.hiInc ? ']' : ')'}`;
  return `${l}, ${h}`;
}

/**
 * Smallest integer x left uncovered between prev's upper bound (a, aInc) and next's lower bound (b, bInc),
 * or null when the gap contains no integer (values are assumed to be integers, e.g. Hảo cảm 0..100).
 */
function hasIntegerBetween(a, aInc, b, bInc) {
  const start = aInc ? Math.floor(a) + 1 : Math.ceil(a);
  const end = bInc ? Math.ceil(b) - 1 : Math.floor(b);
  return start <= end ? start : null;
}

/**
 * Find if/else-if chains comparing the same numeric subject and report gaps/overlaps
 * between explicit ranges (QA 7c).
 */
export function findStageChainProblems(code) {
  const problems = [];
  const masked = maskNonCode(code);
  const ifRe = /(^|[^\p{L}\p{N}_$.])if\s*\(/gu;
  const consumed = new Set();
  let m;
  while ((m = ifRe.exec(masked)) !== null) {
    const ifIdx = m.index + m[1].length;
    if (consumed.has(ifIdx)) continue;
    if (/else\s*$/.test(masked.slice(Math.max(0, ifIdx - 10), ifIdx))) continue;
    const chain = [];
    let cursor = ifIdx;
    let hasElse = false;
    for (let guard = 0; guard < 50; guard++) {
      const open = masked.indexOf('(', cursor);
      const close = findMatching(code, open);
      if (close === -1) break;
      const cond = code.slice(open + 1, close);
      chain.push(cond);
      consumed.add(cursor);
      const afterCond = masked.slice(close + 1);
      const bo = afterCond.match(/^\s*\{/);
      if (!bo) break;
      const braceIdx = close + 1 + bo[0].length - 1;
      const braceClose = findMatching(code, braceIdx);
      if (braceClose === -1) break;
      const tail = masked.slice(braceClose + 1);
      const elseIf = tail.match(/^\s*else\s+if\s*\(/);
      if (elseIf) {
        cursor = braceClose + 1 + elseIf[0].indexOf('if');
        continue;
      }
      if (/^\s*else\b/.test(tail)) hasElse = true;
      break;
    }
    if (chain.length < 2) continue;
    const intervals = chain.map(condToInterval);
    if (intervals.some((iv) => !iv)) continue;
    const subj = intervals[0].subj;
    if (intervals.some((iv) => iv.subj !== subj)) continue;
    if (intervals.every((iv) => iv.lo === iv.hi)) continue; // equality switch-like chain
    const explicitRanges = intervals.filter((iv) => iv.lo !== -Infinity && iv.hi !== Infinity).length;
    if (explicitRanges === 0) continue; // pure "x < a / x < b" ladders cannot gap

    const sorted = [...intervals].sort((a, b) => a.lo - b.lo || (b.loInc ? 1 : 0) - (a.loInc ? 1 : 0));
    const subjShort = subj.length > 60 ? `${subj.slice(0, 57)}…` : subj;
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (cur.lo > prev.hi || (cur.lo === prev.hi && !cur.loInc && !prev.hiInc)) {
        const gapInt = hasIntegerBetween(prev.hi, prev.hiInc, cur.lo, cur.loInc);
        if (gapInt !== null) {
          problems.push({
            rule: '7c',
            severity: hasElse ? 'MINOR' : 'MAJOR',
            line: lineOf(code, ifIdx),
            message: `Bộ điều khiển giai đoạn theo "${subjShort}" có khoảng hở giữa ${fmtInterval(prev)} và ${fmtInterval(cur)} (ví dụ giá trị ${gapInt} không rơi vào nhánh nào${hasElse ? ', sẽ rơi xuống nhánh else' : ''}).`,
            suggestion: `Nối liền biên: nhánh sau nên bắt đầu bằng "${prev.hiInc ? '>' : '>='} ${prev.hi}".`,
          });
        }
      } else if (cur.lo < prev.hi || (cur.lo === prev.hi && cur.loInc && prev.hiInc)) {
        problems.push({
          rule: '7c',
          severity: 'MINOR',
          line: lineOf(code, ifIdx),
          message: `Bộ điều khiển giai đoạn theo "${subjShort}" có khoảng chồng lấn giữa ${fmtInterval(prev)} và ${fmtInterval(cur)} — với else-if, nhánh sau sẽ không bao giờ nhận các giá trị bị trùng.`,
          suggestion: 'Chỉnh biên để các khoảng nối tiếp nhau không trùng (ví dụ "< 30" rồi ">= 30").',
        });
      }
    }
  }
  return problems;
}
