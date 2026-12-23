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
import { analyzeJs, ejsToInplaceJs, blankHeader, lineIndex, DYN } from './js-ast.js';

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
  'getWorldInfo',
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
  for (const c of callArgs(src, masked, 'getwi|getWorldInfo|activewi|activateWorldInfo')) {
    if (c.isDefinition || !c.args.length) continue;
    const args = c.args;
    const isObj = (a) => a?.startsWith('{');
    let titleArg;
    let bookArg = null;
    if (args.length === 1) titleArg = args[0];
    else if (c.name === 'getwi' || c.name === 'getWorldInfo') {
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
      severity: 'BLOCKER',
      line: header.decorators[0].line,
      message: `Entry dùng @@${specials.join(', @@')} nhưng thiếu @@always_enabled — Prompt Template sẽ bỏ qua âm thầm (lore tĩnh vẫn chạy nên rất khó phát hiện).`,
      suggestion: `Thêm dòng "@@always_enabled" ngay dưới "@@${specials[0]}" (không chèn dòng trống).`,
      fixable: 'always_enabled',
    });
  }
  if (decoratorNames.includes('preprocessing') && (decoratorNames.includes('generate_before') || decoratorNames.includes('generate_after'))) {
    issues.push({
      rule: 'DEC_MIX',
      severity: 'BLOCKER',
      line: header.decorators[0].line,
      message: 'Gộp @@preprocessing với @@generate_before/after trong cùng entry — @@preprocessing sẽ bị bỏ qua.',
      suggestion: 'Tách thành 2 entry riêng: một entry @@preprocessing + @@always_enabled, một entry @@generate_before + @@always_enabled.',
    });
  }
  for (const mp of header.misplaced) {
    const isSpecialish = SPECIAL_DECORATORS.includes(mp.name) || mp.name === 'always_enabled';
    issues.push({
      rule: 'DEC_PLACEMENT',
      severity: isSpecialish ? 'BLOCKER' : 'MAJOR',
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
    issues.push({ rule: '5a', severity: 'BLOCKER', line: e.line, message: e.message, suggestion: 'Đóng thẻ đúng cặp: <% … %>, <%_ … _%>, <%- … %>, <%= … %>.' });
  }

  /* ---------- Cú pháp JS + phân tích AST (vị trí trong AST = vị trí trong entry) ---------- */
  let js = null;
  let syntaxErr = null;
  if (!isInitialVars && compiled.errors.length === 0) {
    const inplace = ejsToInplaceJs(blankHeader(text, header.bodyStartLine));
    const res = analyzeJs(inplace, { sourceType: 'script', ejs: true });
    js = res.js;
    // trình biên dịch EJS thật mới là chuẩn; AST giúp chỉ đúng ký tự sai
    syntaxErr = checkJsSyntax(compiled.code, EJS_RUNTIME_NAMES);
    if (syntaxErr) {
      const spaced = findSpacedIdentifier(compiled.blocks);
      if (spaced) {
        const pos = text.indexOf(spaced.decl);
        issues.push({
          rule: '5e',
          severity: 'BLOCKER',
          line: pos >= 0 ? lineOf(text, pos) : spaced.line,
          pos: pos >= 0 ? pos : null,
          len: spaced.decl.length,
          message: `Tên biến JS có dấu cách: "${spaced.decl}" (thường do dịch tự động đè vào code) → SyntaxError, toàn bộ entry không chạy.`,
          suggestion: `Đổi thành định danh hợp lệ, ví dụ "${spaced.fixed}".`,
        });
      } else {
        const culprit = res.error ? null : locateSyntaxError(compiled.blocks);
        issues.push({
          rule: '5x',
          severity: 'BLOCKER',
          line: res.error ? lineOf(text, res.error.pos) : culprit?.line ?? null,
          pos: res.error ? res.error.pos : null,
          len: 1,
          message: `Lỗi cú pháp JavaScript trong EJS: ${res.error ? res.error.message : syntaxErr}${culprit ? ` (khối thẻ bắt đầu ở dòng ${culprit.line}: "${culprit.snippet}")` : ''}.`,
          suggestion: res.error?.atEnd ? 'Thiếu "<% } %>" đóng khối if/for, hoặc entry bị cắt cụt — thêm phần còn thiếu ở cuối.' : 'Sửa cú pháp JS trong các thẻ <% %>. Lỗi này khiến Prompt Template bỏ qua toàn bộ entry.',
        });
      }
    }
  }

  const idx = lineIndex(text);
  const at = (node, max = 160) => ({ line: idx.lineAt(node.start), pos: node.start, len: Math.min(node.end - node.start, max) });
  let varRefs = [];
  let wiRefs = [];
  let topDecls = [];

  if (js) {
    lintLogic(js, issues, at, compiled, idx);
    varRefs = js
      .varAccesses()
      .filter((a) => a.leaf)
      .map((a) => ({
        fn: a.fn,
        path: a.path.includes(DYN) ? null : `${a.prefixed ? 'stat_data.' : ''}${a.path.join('.')}`,
        segs: a.path,
        prefixed: a.prefixed,
        dynamic: a.path.includes(DYN),
        hasDefault: a.hasDefault,
        mode: a.mode,
        fallback: a.fallback,
        index: a.pos,
        line: idx.lineAt(a.pos),
      }));
    wiRefs = js.worldbookLookups().map((r) => ({ ...r, raw: r.titleNode ? js.text(r.titleNode, 60) : r.title, index: r.pos, line: idx.lineAt(r.pos) }));
    if (!decoratorNames.includes('private')) topDecls = js.topLevelDecls();
  } else {
    // code hỏng cú pháp: vẫn dò tham chiếu bằng văn bản để các mục đối chiếu khác không bị mù
    const jsBlocks = compiled.blocks.filter((b) => b.flag !== '#');
    for (const b of jsBlocks) {
      for (const r of extractVarRefs(b.js)) varRefs.push({ ...r, line: b.line + lineOf(b.js, r.index) - 1 });
      for (const r of extractWorldInfoRefs(b.js)) wiRefs.push({ ...r, line: b.line + lineOf(b.js, r.index) - 1 });
    }
  }
  // Macro trong phần chữ: {{getvar::path}} / {{format_message_variable::path}}
  for (const mm of text.matchAll(/\{\{(?:getvar|format_message_variable|format_chat_variable)::([^}]+)\}\}/g)) {
    varRefs.push({ fn: 'macro', path: mm[1].trim(), dynamic: false, hasDefault: true, line: lineOf(text, mm.index) });
  }

  return { isEjs: true, decorators: decoratorNames, issues, varRefs, wiRefs, compiled, topDecls: [...new Set(topDecls)], js };
}

/* ------------------------------------------------------------------ */
/* Kiểm tra logic trên AST                                              */
/* ------------------------------------------------------------------ */

function lintLogic(js, issues, at, compiled, idx) {
  /* thiếu await */
  for (const c of js.calls) {
    if (c.type !== 'CallExpression' || c.callee.type !== 'Identifier') continue;
    const name = c.callee.name;
    if (!ASYNC_APIS.includes(name) || js.bindingOf(c.callee) || js._isAwaited(c)) continue;
    const args = js.code.slice(c.arguments[0]?.start ?? c.end - 1, c.end - 1).replace(/\s+/g, ' ').trim();
    issues.push({
      rule: '5d',
      severity: 'MAJOR',
      ...at(c),
      message: `Gọi ${name}(${args.slice(0, 50)}) không có "await" → in ra "[object Promise]" thay vì nội dung.`,
      suggestion: `Dùng "await ${name}(…)" — ví dụ print(await getwi('Tên_mục')) hoặc <%- await getwi('Tên_mục') %>.`,
    });
  }

  /* <%= escape HTML · <% getwi() %> không in kết quả */
  for (const b of compiled.blocks) {
    if (b.flag === '=' && /\b(?:getwi|getWorldInfo)\s*\(/.test(b.js)) {
      issues.push({
        rule: '5p',
        severity: 'MINOR',
        line: b.line,
        message: 'Dùng "<%=" để in nội dung getwi() — "<%=" escape HTML (< > & ") nên thẻ XML/HTML trong lore bị biến dạng.',
        suggestion: 'Đổi sang "<%- await getwi(…) %>" hoặc print(await getwi(…)).',
      });
    }
    if (b.flag === '' && /^\s*(?:await\s+)?(?:getwi|getWorldInfo)\s*\([^)]*\)\s*;?\s*$/.test(b.js)) {
      issues.push({
        rule: '5p',
        severity: 'MAJOR',
        line: b.line,
        message: `Thẻ thực thi "<% ${b.js.trim()} %>" chỉ gọi getwi() mà không in kết quả — nội dung entry đích sẽ không vào prompt.`,
        suggestion: 'Dùng thẻ xuất "<%- await getwi(…) %>" hoặc print(await getwi(…)).',
      });
    }
  }

  /* điều kiện tĩnh, gán nhầm */
  for (const n of js.nodes) {
    if (n.type !== 'IfStatement' && n.type !== 'WhileStatement' && n.type !== 'ConditionalExpression') continue;
    const test = n.test;
    const src = js.code.slice(test.start, test.end).replace(/\s+/g, ' ');
    const kw = n.type === 'WhileStatement' ? 'while' : n.type === 'IfStatement' ? 'if' : '?:';
    if (test.type === 'AssignmentExpression' && test.operator === '=' && n.type !== 'WhileStatement') {
      issues.push({
        rule: '5b',
        severity: 'MAJOR',
        ...at(test),
        message: `Điều kiện "${kw} (${src.slice(0, 60)})" dùng phép gán "=" thay vì so sánh "===" — luôn đúng/sai và còn ghi đè biến.`,
        suggestion: 'Đổi "=" thành "===" (hoặc "==").',
      });
      continue;
    }
    const lit = test.type === 'Literal' && !test.regex ? Boolean(test.value) : test.type === 'Identifier' && test.name === 'undefined' ? false : test.type === 'UnaryExpression' && test.operator === '!' && test.argument.type === 'Literal' ? !test.argument.value : null;
    if (lit === null || (n.type === 'WhileStatement' && lit)) continue;
    issues.push({
      rule: '5b',
      sub: lit ? 'always' : 'never',
      severity: lit ? 'MINOR' : 'MAJOR',
      ...at(n.type === 'IfStatement' ? { start: n.start, end: test.end + 1 } : test),
      message: lit ? `Điều kiện "${kw} (${src})" luôn đúng — khối if thừa, nội dung lúc nào cũng được in.` : `Điều kiện "${kw} (${src})" luôn sai — nội dung trong nhánh này không bao giờ vào prompt.`,
      suggestion: lit ? 'Bỏ cặp <% if (true) { %> … <% } %> cho gọn, hoặc thay bằng điều kiện thật.' : 'Thay bằng điều kiện thật dựa trên getvar(…), hoặc xóa nhánh chết.',
    });
  }

  /* đọc trước khi khai báo */
  for (const t of js.findTdz()) {
    issues.push({
      rule: '5c',
      severity: 'BLOCKER',
      line: idx.lineAt(t.pos),
      pos: t.pos,
      len: t.name.length,
      message: `Biến "${t.name}" được đọc trước khi khai báo bằng ${t.kind} (dòng ${idx.lineAt(t.declPos)}) trong cùng phạm vi → ReferenceError, entry dừng tại đây.`,
      suggestion: `Đưa khai báo "${t.kind} ${t.name} = …" lên trước lần dùng đầu tiên.`,
    });
  }

  for (const st of findStageProblems(js)) issues.push({ ...st, ...at(st.node), node: undefined });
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
/* Bộ điều khiển giai đoạn (Stage / Phase controller)                   */
/* ------------------------------------------------------------------ */

const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '===': '===', '==': '==' };

/** Tên chủ thể so sánh: ưu tiên đường dẫn stat_data để nhận ra cùng một biến dưới nhiều tên. */
function subjectOf(js, node) {
  const v = js.valueOf(node);
  if (v?.k === 'stat') return { key: `stat_data.${v.p.join('.')}`, label: js.text(node, 60) };
  const src = js.text(node, 200).replace(/\s+/g, '');
  return { key: src, label: js.text(node, 60).replace(/\s+/g, ' ') };
}

/** a >= 10 && a < 20 → khoảng; null nếu điều kiện có gì khác. */
function condToInterval(js, test) {
  const parts = [];
  const flat = (n) => (n.type === 'LogicalExpression' && n.operator === '&&' ? (flat(n.left), flat(n.right)) : parts.push(n));
  flat(test);
  const iv = { key: null, label: '', lo: -Infinity, loInc: false, hi: Infinity, hiInc: false };
  for (const p of parts) {
    if (p.type !== 'BinaryExpression' || !FLIP[p.operator]) return null;
    const l = js.constOf(p.left);
    const r = js.constOf(p.right);
    let op = p.operator;
    let num;
    let subj;
    if (typeof r === 'number' && l === undefined) [num, subj] = [r, p.left];
    else if (typeof l === 'number' && r === undefined) [num, subj, op] = [l, p.right, FLIP[op]];
    else return null;
    const s = subjectOf(js, subj);
    if (iv.key !== null && iv.key !== s.key) return null;
    iv.key = s.key;
    iv.label = s.label;
    if (op === '<' && num <= iv.hi) [iv.hi, iv.hiInc] = [num, false];
    else if (op === '<=' && num < iv.hi) [iv.hi, iv.hiInc] = [num, true];
    else if (op === '>' && num >= iv.lo) [iv.lo, iv.loInc] = [num, false];
    else if (op === '>=' && num > iv.lo) [iv.lo, iv.loInc] = [num, true];
    else if (op === '===' || op === '==') {
      iv.lo = iv.hi = num;
      iv.loInc = iv.hiInc = true;
    }
  }
  return iv.key === null ? null : iv;
}

function fmtInterval(iv) {
  if (iv.lo === iv.hi) return `= ${iv.lo}`;
  if (iv.lo === -Infinity) return `${iv.hiInc ? '≤' : '<'} ${iv.hi}`;
  if (iv.hi === Infinity) return `${iv.loInc ? '≥' : '>'} ${iv.lo}`;
  return `${iv.loInc ? '' : 'trên '}${iv.lo}–${iv.hiInc ? '' : 'dưới '}${iv.hi}`;
}

const isEmptyInterval = (iv) => iv.lo > iv.hi || (iv.lo === iv.hi && !(iv.loInc && iv.hiInc));
/** Biến giai đoạn là số nguyên (hảo cảm 0–100…): đổi sang biên nguyên để so sánh. */
const intLo = (iv) => (iv.lo === -Infinity ? -Infinity : iv.loInc ? Math.ceil(iv.lo) : Math.floor(iv.lo) + 1);
const intHi = (iv) => (iv.hi === Infinity ? Infinity : iv.hiInc ? Math.floor(iv.hi) : Math.ceil(iv.hi) - 1);

function coveredBy(iv, list) {
  let from = intLo(iv);
  const to = intHi(iv);
  const sorted = list.map((x) => [intLo(x), intHi(x)]).sort((a, b) => a[0] - b[0]);
  for (const [a, b] of sorted) {
    if (a > from) return false;
    if (b >= to) return true;
    from = Math.max(from, b + 1);
  }
  return false;
}

/**
 * Khoảng hở, chồng lấn và nhánh không bao giờ tới của các mốc số.
 * Xét cả chuỗi if / else-if lẫn các khối if đứng cạnh nhau (kiểu bảng màu đa giai đoạn).
 */
function findStageProblems(js) {
  const problems = [];
  const push = (node, sub, severity, message, suggestion) => problems.push({ rule: '7c', sub, severity, message, suggestion, node });
  const chained = new Set();

  for (const n of js.nodes) {
    if (n.type !== 'IfStatement' || chained.has(n)) continue;
    const chain = [];
    let cur = n;
    while (cur?.type === 'IfStatement') {
      chained.add(cur);
      chain.push(cur);
      cur = cur.alternate;
    }
    const hasElse = Boolean(cur);
    const ivs = chain.map((c) => condToInterval(js, c.test));

    // điều kiện tự mâu thuẫn: x < 10 && x > 20
    ivs.forEach((iv, i) => {
      if (iv && isEmptyInterval(iv)) push(chain[i].test, 'never', 'MAJOR', `Điều kiện "${js.text(chain[i].test, 70)}" không bao giờ đúng — hai mốc loại trừ nhau.`, 'Kiểm tra lại dấu so sánh và mốc số (thường là đảo ngược < và >).');
    });
    if (chain.length < 2) continue;

    // nhánh else-if trùng điều kiện
    const seenCond = new Map();
    for (const c of chain) {
      const src = js.code.slice(c.test.start, c.test.end).replace(/\s+/g, '');
      if (seenCond.has(src)) push(c.test, 'dead', 'MAJOR', `Nhánh else-if lặp lại điều kiện "${js.text(c.test, 70)}" — nhánh sau không bao giờ chạy.`, 'Sửa điều kiện của nhánh sau, hoặc gộp hai nhánh.');
      seenCond.set(src, c);
    }

    if (ivs.some((iv) => !iv || isEmptyInterval(iv))) continue;
    if (ivs.some((iv) => iv.key !== ivs[0].key)) continue;
    const label = ivs[0].label;
    let dead = false;
    for (let i = 1; i < ivs.length; i++) {
      if (coveredBy(ivs[i], ivs.slice(0, i))) {
        dead = true;
        push(chain[i].test, 'dead', 'MAJOR', `Giai đoạn "${label} ${fmtInterval(ivs[i])}" không bao giờ tới lượt — các nhánh phía trên (${ivs.slice(0, i).map(fmtInterval).join(', ')}) đã bắt hết giá trị này.`, 'Đảo thứ tự: với "≥" xét mốc cao trước, với "<" xét mốc thấp trước; hoặc ghi rõ cả hai đầu khoảng.');
      }
    }
    if (dead || ivs.every((iv) => iv.lo === iv.hi)) continue;
    checkCoverage(ivs, label, chain[0], hasElse, true, push);
  }

  // các khối if liền kề cùng cấp: <% if (gw<250) {%>…<%}%> <% if (gw>=250 && gw<500) {%>…
  for (const block of js.nodes) {
    const body = block.type === 'Program' || block.type === 'BlockStatement' ? block.body : null;
    if (!body) continue;
    let group = [];
    const flush = () => {
      if (group.length >= 2) {
        const ivs = group.map((g) => g.iv);
        const sorted = [...ivs].sort((a, b) => intLo(a) - intLo(b));
        const overlapsBig = sorted.some((iv, i) => i > 0 && intHi(sorted[i - 1]) > intLo(iv)); // tích lũy có chủ đích: ≥100, ≥200…
        if (!overlapsBig && !ivs.every((iv) => iv.lo === iv.hi)) checkCoverage(ivs, ivs[0].label, group[0].node, false, false, push);
      }
      group = [];
    };
    for (const st of body) {
      if (st.type === 'EmptyStatement') continue;
      if (st.type === 'IfStatement' && !st.alternate) {
        const iv = condToInterval(js, st.test);
        if (iv && !isEmptyInterval(iv)) {
          if (group.length && group[0].iv.key !== iv.key) flush();
          group.push({ iv, node: st });
          continue;
        }
      }
      flush();
    }
    flush();
  }
  return problems;
}

function checkCoverage(ivs, label, node, hasElse, isChain, push) {
  // chuỗi "x < a / else if x < b" tự nối nhau, không thể hở
  if (isChain && !ivs.some((iv) => iv.lo !== -Infinity && iv.hi !== Infinity)) {
    const los = ivs.filter((iv) => iv.lo !== -Infinity).length;
    if (los === 0 || los === ivs.length) return;
  }
  const sorted = [...ivs].sort((a, b) => intLo(a) - intLo(b) || intHi(a) - intHi(b));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const end = intHi(prev);
    const start = intLo(cur);
    if (start > end + 1) {
      if (hasElse) continue; // giá trị hở rơi vào else — hợp lệ
      const ex = end + 1;
      push(node, 'gap', 'MAJOR', `Mốc giai đoạn theo "${label}" bị hở giữa "${fmtInterval(prev)}" và "${fmtInterval(cur)}": khi giá trị là ${ex}${start - 1 > ex ? `–${start - 1}` : ''} thì không giai đoạn nào được chọn.`, `Nối liền biên: giai đoạn sau nên bắt đầu bằng "${prev.hiInc ? '>' : '>='} ${prev.hi}".`);
    } else if (start <= end && !(isChain && (cur.lo === -Infinity || prev.hi === Infinity))) {
      push(node, 'overlap', 'MINOR', `Mốc giai đoạn theo "${label}" bị chồng giữa "${fmtInterval(prev)}" và "${fmtInterval(cur)}" (giá trị ${start}${end > start && end !== Infinity ? `–${end}` : ''}) — ${isChain ? 'nhánh đứng sau không nhận được giá trị này' : 'cả hai giai đoạn cùng được in ra'}.`, 'Chỉnh biên để các khoảng nối tiếp nhau (ví dụ "< 30" rồi ">= 30").');
    }
  }
}
