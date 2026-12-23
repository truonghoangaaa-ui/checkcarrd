/**
 * QA — Bước 0: gom nguồn dữ liệu của card và nhận diện kiến trúc.
 *
 * Mọi đoạn code trong card (EJS trong Worldbook, script Tavern Helper, <script> trong regex / lời chào,
 * code lồng trong chuỗi) được đưa về cùng một dạng "unit" để các hạng mục QA soi như nhau:
 *   { owner, ref, index, id, name, active, container, code, js, error, sourceType, lib, nestedIn }
 * unit.at(pos, len) → { location, target, excerpt } chỉ đúng dòng, đúng ký tự trong card.
 */
import { analyzeJs, lineIndex, excerptAt } from './js-ast.js';
import { thScriptEntries, thRunnableCode, isMvuFrameworkLoader, thImports } from './th-scripts.js';
import { lintEjsEntryCached, isEjsContent, parseDecoratorHeader } from './ejs-lint.js';
import { checkJsSyntax } from './js-scan.js';

export const CJK_CLASS = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u3040-\\u30ff\\uac00-\\ud7af';
export const CJK_RE = new RegExp(`[${CJK_CLASS}]`);
export const CJK_RUN = new RegExp(`[${CJK_CLASS}]+`, 'g');
const VI_RE = /[ăâđêôơưàảãạằẳẵặầẩẫậèẻẽẹềểễệìỉĩịòỏõọồổỗộờởỡợùủũụừửữựỳỷỹỵ]/i;

/* ------------------------------------------------------------------ */
/* Vị trí                                                               */
/* ------------------------------------------------------------------ */

const quote = (s) => `"${String(s || '').replace(/\s+/g, ' ').slice(0, 80)}"`;

export function locOf(owner, ref, index, line = null) {
  const tail = line ? ` · dòng ${line}` : '';
  switch (owner) {
    case 'entry':
      return `WB id=${ref.id} ${quote(ref.comment || '(không có comment)')}${tail}`;
    case 'script':
      return `TH_SCRIPT[${index}] ${quote(ref.name || 'Không tên')}${tail}`;
    case 'regex':
      return `REGEX[${index}] ${quote(ref.scriptName || 'Không tên')}${tail}`;
    default:
      return `${ref.label || owner}${tail}`;
  }
}

export function targetOf(owner, ref, line = null, offset = null, index = null) {
  const type = owner === 'entry' ? 'entry' : owner === 'script' ? 'scripts' : owner === 'regex' ? 'regex' : 'meta';
  return { type, id: ref?.id ?? null, index, field: ref?.label ?? null, line, offset };
}

const LINES = new Map();
export function linesOf(text) {
  let li = LINES.get(text);
  if (!li) {
    li = lineIndex(text);
    if (LINES.size > 80) LINES.delete(LINES.keys().next().value);
    LINES.set(text, li);
  }
  return li;
}

/** Vị trí trong một đoạn văn bản bất kỳ của card. */
export function place(owner, ref, index, text, pos = null, len = 1) {
  if (pos === null || pos === undefined || pos < 0) return { location: locOf(owner, ref, index), target: targetOf(owner, ref, null, null, index), excerpt: null };
  const line = linesOf(text).lineAt(pos);
  return { location: locOf(owner, ref, index, line), target: targetOf(owner, ref, line, pos, index), excerpt: excerptAt(text, pos, len, line) };
}

/* ------------------------------------------------------------------ */
/* Phân tích code (có nhớ kết quả)                                      */
/* ------------------------------------------------------------------ */

const ANALYSIS = new Map();
function analyzeCached(code, sourceType) {
  const key = `${sourceType}\u0001${code}`;
  let r = ANALYSIS.get(key);
  if (r) return r;
  r = analyzeJs(code, { sourceType });
  // macro {{…}} của ST được thay trước khi chạy → thử lại với tên biến cùng độ dài
  if (r.error && /\{\{[^{}\n]+\}\}/.test(code)) {
    const alt = analyzeJs(code.replace(/\{\{[^{}\n]+\}\}/g, (m) => '_'.repeat(m.length)), { sourceType });
    if (alt.js) r = alt;
  }
  // trình duyệt là trọng tài cuối: chỉ kết luận lỗi khi cả hai bộ đọc cùng không chấp nhận
  if (r.error && !/already been declared|đã được khai báo|strict|import|export|return|await/i.test(`${r.error.raw} ${r.error.message}`)) {
    const native = sourceType === 'module' ? checkModuleSyntax(code) : checkJsSyntax(code);
    if (!native) r = { ...r, error: null, js: null };
  }
  if (ANALYSIS.size > 80) ANALYSIS.delete(ANALYSIS.keys().next().value);
  ANALYSIS.set(key, r);
  return r;
}

/** Kiểm cú pháp một ES module bằng trình biên dịch thật (không chạy code). */
export function checkModuleSyntax(code) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  const src = String(code)
    .replace(/^\s*import\s+[\s\S]*?\s+from\s+['"][^'"]+['"]\s*;?/gm, blank)
    .replace(/^\s*import\s+['"][^'"]+['"]\s*;?/gm, blank)
    .replace(/^(\s*)export\s+default\s+/gm, '$1void ')
    .replace(/^(\s*)export\s+(?=(?:const|let|var|function|class|async)\b)/gm, '$1')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?/gm, blank);
  const err = checkJsSyntax(src);
  if (!err || /import|export/.test(err)) return null; // cú pháp module lạ → không đoán
  return err;
}

const JS_TYPES = /^(?:|module|text\/javascript|application\/javascript|text\/ecmascript)$/i;

/** Các <script> chạy được trong một đoạn HTML: [{ code, base, module }] */
export function htmlScripts(html) {
  const out = [];
  const s = String(html || '');
  if (!/<script/i.test(s)) return out;
  for (const m of s.matchAll(/<script([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = m[1].match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1] || '';
    if (/\bsrc\s*=/.test(m[1]) || !JS_TYPES.test(type) || !m[2].trim()) continue;
    out.push({ code: m[2], base: m.index + m[0].indexOf('>') + 1, module: /module/i.test(type) });
  }
  return out;
}

function makeUnit(base) {
  const u = {
    lib: false,
    nestedIn: null,
    ...base,
    /** vị trí trong code của unit → vị trí trong card */
    at(pos, len = 1) {
      if (this.owner === 'entry') return place('entry', this.ref, this.index, this.container, pos, len);
      if (this.offset !== null) return place(this.owner, this.ref, this.index, this.container, this.offset + (pos ?? 0), len);
      // code lồng trong chuỗi có ký tự thoát: trỏ tới dòng chứa chuỗi, trích dẫn lấy từ code bên trong
      const p = place(this.owner, this.ref, this.index, this.container, this.anchor, 1);
      const inner = linesOf(this.code).lineAt(pos ?? 0);
      return { ...p, location: `${p.location} (trong chuỗi ${this.nestedIn || 'code'}, dòng ${inner})`, excerpt: excerptAt(this.code, pos ?? 0, len, inner) };
    },
  };
  return u;
}

const MAX_NEST = 3;

function pushCodeUnits(units, meta, code, offset, sourceType, depth = 0, extra = {}) {
  const r = analyzeCached(code, sourceType);
  const u = makeUnit({ ...meta, code, offset, anchor: offset, sourceType, js: r.js, error: r.error, depth, ...extra });
  u.lib = Boolean(r.js?.isMinified());
  units.push(u);
  if (!r.js || u.lib || depth >= MAX_NEST) return;
  for (const n of r.js.nestedCode()) {
    const raw = code.slice(n.node.start + 1, n.node.end - 1);
    const mapped = u.offset !== null && raw === n.code;
    pushCodeUnits(units, meta, n.code, mapped ? u.offset + n.node.start + 1 : null, n.sourceType, depth + 1, {
      nestedIn: n.name || 'code',
      anchor: u.offset !== null ? u.offset + n.node.start : u.anchor,
    });
  }
}

/* ------------------------------------------------------------------ */
/* Ngữ cảnh                                                             */
/* ------------------------------------------------------------------ */

export function buildContext(cardState) {
  const data = cardState?.data || {};
  const book = data.character_book || { entries: [] };
  const entries = book.entries || [];
  const regexes = data.extensions?.regex_scripts || [];
  const thTree = data.extensions?.tavern_helper?.scripts || [];
  const thEntries = thScriptEntries(thTree);
  const scripts = thEntries.map((e, index) => ({ ...e, index, code: thRunnableCode(e.script.content), loader: isLoader(e.script.content) }));

  const fields = [
    ['data.description', data.description],
    ['data.personality', data.personality],
    ['data.scenario', data.scenario],
    ['data.first_mes', data.first_mes],
    ['data.mes_example', data.mes_example],
    ['data.system_prompt', data.system_prompt],
    ['data.post_history_instructions', data.post_history_instructions],
    ...(data.alternate_greetings || []).map((g, i) => [`data.alternate_greetings[${i}]`, g]),
    ['data.extensions.depth_prompt.prompt', data.extensions?.depth_prompt?.prompt],
  ]
    .filter(([, t]) => typeof t === 'string' && t.trim())
    .map(([label, text]) => ({ label, text }));
  const greetings = fields.filter((f) => /first_mes|alternate_greetings/.test(f.label));

  const lints = new Map();
  const units = [];
  entries.forEach((e, index) => {
    if (!isEjsContent(e.content)) return;
    const lint = lintEjsEntryCached(e.content);
    lints.set(e, lint);
    if (lint.js) units.push(makeUnit({ owner: 'entry', ref: e, index, active: true, container: e.content, code: e.content, offset: 0, sourceType: 'script', js: lint.js, error: null, depth: 0 }));
  });
  for (const s of scripts) {
    if (!s.code.trim()) continue;
    const container = String(s.script.content || '');
    const offset = container.indexOf(s.code);
    pushCodeUnits(units, { owner: 'script', ref: s.script, index: s.index, active: s.active, container, loader: s.loader }, s.code, Math.max(0, offset), 'module');
  }
  regexes.forEach((r, index) => {
    const container = String(r.replaceString || '');
    for (const h of htmlScripts(container)) pushCodeUnits(units, { owner: 'regex', ref: r, index, active: !r.disabled, container }, h.code, h.base, h.module ? 'module' : 'script');
  });
  greetings.forEach((g, index) => {
    for (const h of htmlScripts(g.text)) pushCodeUnits(units, { owner: 'greeting', ref: g, index, active: true, container: g.text }, h.code, h.base, h.module ? 'module' : 'script');
  });

  const byComment = new Map();
  for (const e of entries) {
    const c = e.comment || '';
    if (!byComment.has(c)) byComment.set(c, []);
    byComment.get(c).push(e);
  }

  const ctx = { cardState, data, book, entries, regexes, thTree, scripts, fields, greetings, lints, units, byComment };
  ctx.entryIndex = new Map(entries.map((e, i) => [e, i]));
  ctx.arch = detectArchitecture(ctx);
  return ctx;
}

/** Script chỉ nạp code từ ngoài (mvu, thư viện…): tên nút / data do code ngoài đọc. */
function isLoader(content) {
  const code = thRunnableCode(content);
  if (isMvuFrameworkLoader(code)) return true;
  const rest = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\bimport\s*(?:[^'"`;]*from\s*)?['"][^'"]+['"]\s*;?|\bimport\s*\([^)]*\)\s*;?/g, '');
  return thImports(code).length > 0 && rest.trim().length < 400;
}

/* ------------------------------------------------------------------ */
/* Nhận diện kiến trúc                                                  */
/* ------------------------------------------------------------------ */

function letterStats(texts) {
  let cjk = 0;
  let latin = 0;
  let vi = 0;
  let kana = 0;
  let hangul = 0;
  for (const t of texts) {
    const s = t.length > 200000 ? t.slice(0, 200000) : t;
    for (const ch of s) {
      const c = ch.codePointAt(0);
      if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) cjk++;
      else if (c >= 0x3040 && c <= 0x30ff) kana++;
      else if (c >= 0xac00 && c <= 0xd7af) hangul++;
      else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) latin++;
      else if (c >= 0xc0 && c <= 0x1ef9) {
        latin++;
        if (VI_RE.test(ch)) vi++;
      }
    }
  }
  return { cjk, latin, vi, kana, hangul };
}

export function detectArchitecture(ctx) {
  const { entries, scripts, regexes, units, greetings, lints, fields } = ctx;
  const prose = [
    ...fields.filter((f) => !/<script|<html/i.test(f.text)).map((f) => f.text),
    ...entries.map((e) => (lints.has(e) ? String(e.content).replace(/<%[\s\S]*?%>/g, ' ') : String(e.content || ''))),
  ];
  const st = letterStats(prose);
  const east = st.cjk + st.kana + st.hangul;
  const total = east + st.latin || 1;
  let main = 'en';
  if (east / total > 0.4) main = st.hangul > st.cjk ? 'ko' : st.kana > st.cjk * 0.15 ? 'ja' : 'zh';
  else if (st.vi / (st.latin || 1) > 0.08) main = 'vi';
  // card dịch: ngôn ngữ chính không phải Trung/Nhật/Hàn nhưng còn dấu vết ở keys, comment, tên, code
  const traces = {
    keys: entries.filter((e) => (e.keys || []).some((k) => CJK_RE.test(k))).length,
    content: entries.filter((e) => CJK_RE.test(e.content || '')).length + fields.filter((f) => CJK_RE.test(f.text)).length,
    comments: entries.filter((e) => CJK_RE.test(e.comment || '')).length,
    scripts: scripts.filter((s) => !s.loader && CJK_RE.test(s.code)).length,
    regex: regexes.filter((r) => CJK_RE.test(`${r.findRegex || ''}${r.scriptName || ''}`) || /\\u[4-9][0-9a-f]{3}/i.test(r.findRegex || '')).length,
  };
  const translated = !['zh', 'ja', 'ko'].includes(main) && (traces.keys > 0 || traces.content > 0 || traces.comments > 0 || traces.scripts > 0 || traces.regex > 0);

  const hasZod = scripts.some((s) => /registerMvuSchema\s*\(|\bz\s*\.\s*object\s*\(/.test(s.code));
  const hasInitvar = entries.some((e) => String(e.comment || '').toLowerCase().includes('[initvar]')) || greetings.some((g) => /<initvar>/i.test(g.text));
  const ejs = [...lints.keys()].length;
  const getwi = units.some((u) => u.owner === 'entry' && u.js.worldbookLookups().length > 0);
  const thWorldbook = units.some((u) => u.owner === 'script' && /getWorldbook|updateWorldbookWith|getLorebookEntries|setLorebookEntries|replaceWorldbook|setWorldbookEntries/.test(u.code));
  const keyed = entries.filter((e) => e.enabled && !e.constant && (e.keys || []).some((k) => String(k).trim())).length;
  const constant = entries.filter((e) => e.enabled && e.constant).length;
  const uiRegex = regexes.filter((r) => !r.disabled && /<(?:div|script|style|html|body|section|details)\b/i.test(r.replaceString || '')).length;
  const uiScripts = scripts.filter((s) => s.active && !s.loader && /createElement|\.append\(|innerHTML|insertAdjacent|\$\(\s*['"`]</.test(s.code)).length;
  const buttons = scripts.reduce((n, s) => n + (s.script.button?.buttons || []).filter((b) => b?.name).length, 0);

  return {
    variables: hasZod && hasInitvar ? 'both' : hasZod ? 'zod' : hasInitvar ? 'initvar' : 'none',
    dispatch: { ejs, getwi, thWorldbook, keyed, constant },
    ui: { regex: uiRegex, scripts: uiScripts, buttons, greetingHtml: greetings.some((g) => /<(?:div|html|script)\b/i.test(g.text)) },
    language: { main, translated, traces },
  };
}

const LANG = { vi: 'tiếng Việt', en: 'tiếng Anh', zh: 'tiếng Trung', ja: 'tiếng Nhật', ko: 'tiếng Hàn' };

/** Kiến trúc card bằng lời, để hiện ở trang Tổng quan và đầu báo cáo. */
export function describeArchitecture(arch) {
  const d = arch.dispatch;
  const dispatch = [d.getwi && 'EJS gọi mục bằng getwi()', !d.getwi && d.ejs && `EJS trong ${d.ejs} mục`, d.thWorldbook && 'script Tavern Helper bật/tắt mục', d.keyed && `từ khóa (${d.keyed} mục)`, d.constant && `luôn bật (${d.constant} mục)`].filter(Boolean);
  const u = arch.ui;
  const ui = [u.regex && `regex HTML (${u.regex})`, u.scripts && `script Tavern Helper (${u.scripts})`, u.greetingHtml && 'HTML trong lời chào'].filter(Boolean);
  return [
    { key: 'variables', label: 'Hệ thống biến', value: { both: 'Zod Schema + [initvar]', zod: 'Zod Schema', initvar: '[initvar] YAML', none: 'Không dùng biến MVU' }[arch.variables] },
    { key: 'dispatch', label: 'Điều phối Worldbook', value: dispatch.join(' · ') || 'Không có Worldbook' },
    { key: 'ui', label: 'Giao diện', value: ui.join(' · ') || 'Văn bản thuần' },
    { key: 'language', label: 'Ngôn ngữ', value: `${LANG[arch.language.main] || arch.language.main}${arch.language.translated ? ' · card dịch' : ''}` },
  ];
}

export { parseDecoratorHeader };
