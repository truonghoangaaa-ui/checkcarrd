/**
 * Kiểm định kỹ thuật card SillyTavern — theo chuẩn docs QA_Prompt (Bước 0 + hạng mục 0–7).
 *
 * Quy tắc cứng:
 *  - Chỉ báo lỗi xác minh được từ dữ liệu; nghi vấn / góp ý luôn là INFO và không ảnh hưởng kết luận.
 *  - Nhận diện kiến trúc trước, bỏ qua hạng mục mà card không dùng.
 *  - Mỗi lỗi chỉ đúng nguồn, đúng dòng, trích đúng đoạn sai và nói cách sửa.
 *
 * Mức độ: BLOCKER (chết script/UI/EJS, không mở được màn đầu, hỏng cấu trúc) · MAJOR (sai logic, lệch
 * khóa/enum/lookup, sót ngôn ngữ trên giao diện) · MINOR (nhỏ, không gãy tính năng) · INFO (gợi ý).
 *
 * Mỗi lỗi: { id, category, severity, code, title, detail, location, target, excerpt, suggestion,
 *            occurrences: [{ location, target, excerpt, fix }], fix }
 */
import { analyzeThScripts, thScriptsSignature } from './th-scripts.js';
import { initializeVariablesFromCard, buildFourWayReconciliation } from './variable-engine.js';
import { SPECIAL_DECORATORS, parseDecoratorHeader } from './ejs-lint.js';
import { resolveSchemaPath } from './schema-parser.js';
import { readSchemaScript } from './schema-ast.js';
import { analyzeJs, DYN } from './js-ast.js';
import { fuzzyKey } from './js-scan.js';
import { estimateTokens, parseSTRegex, splitPath } from './utils.js';
import { buildContext, describeArchitecture, checkModuleSyntax, place, locOf, targetOf, CJK_RE, CJK_RUN } from './qa-context.js';
import { findEncodingDamage, findTruncation, findForeignText, findForeignHtml, foreignStrings } from './qa-language.js';
import { lintWriting } from './writing-lint.js';

export const QA_CATEGORIES = [
  { id: 0, short: 'Cấu trúc', title: 'Hạng mục 0 — Toàn vẹn cấu trúc, mã hóa & cắt xén', hint: 'JSON/YAML hỏng, ký tự lỗi mã hóa, nội dung bị cắt giữa chừng' },
  { id: 1, short: 'Cú pháp', title: 'Hạng mục 1 — Cú pháp thực thi (JS / EJS / Regex)', hint: 'Lỗi khiến code không chạy được' },
  { id: 2, short: 'Liên kết UI', title: 'Hạng mục 2 — Liên kết giao diện, trigger & metadata', hint: 'Màn mở đầu, nút bấm, cấu hình script, regex' },
  { id: 3, short: 'Tên biến', title: 'Hạng mục 3 — Đối chiếu tên biến', hint: 'Khóa biến phải giống hệt nhau ở mọi nơi' },
  { id: 4, short: 'Giá trị enum', title: 'Hạng mục 4 — Giá trị enum & định dạng parser', hint: 'Giá trị phải nằm trong danh sách hợp lệ' },
  { id: 5, short: 'Gọi Worldbook', title: 'Hạng mục 5 — Tham chiếu Worldbook', hint: 'Tên mục được gọi phải có thật' },
  { id: 6, short: 'Logic chạy', title: 'Hạng mục 6 — Logic runtime (EJS & JavaScript)', hint: 'Code chạy được nhưng cho kết quả sai' },
  { id: 7, short: 'Sót dịch', title: 'Hạng mục 7 — Ngôn ngữ & Việt hóa sót', hint: 'Chỉ áp dụng cho card dịch' },
  { id: 'X', short: 'Bổ sung', title: 'Bổ sung — Thiết lập card, hiệu năng, kích hoạt', hint: 'Ngoài chuẩn QA, vẫn nên xem' },
  { id: 'W', short: 'Văn phong', title: 'Góp ý văn phong — cách viết thẻ nhân vật', hint: 'Gợi ý viết hay hơn, không tính là lỗi' },
];

export const SEVERITIES = ['BLOCKER', 'MAJOR', 'MINOR', 'INFO'];
export const SEVERITY_INFO = {
  BLOCKER: { label: 'Hỏng', hint: 'Phải sửa: tính năng chết hoặc màn mở đầu không hiện' },
  MAJOR: { label: 'Lỗi', hint: 'Nên sửa: chạy được nhưng sai' },
  MINOR: { label: 'Nhỏ', hint: 'Sửa khi rảnh: không gãy tính năng' },
  INFO: { label: 'Gợi ý', hint: 'Tham khảo, không tính là lỗi' },
};
const SEV_RANK = { BLOCKER: 0, MAJOR: 1, MINOR: 2, INFO: 3 };

const show = (segs) => segs.map((s) => (s === DYN ? '*' : s)).join('.');
const CJK_RUN_G = new RegExp(CJK_RUN.source, 'gu');
const list = (arr, max = 8) => `${arr.slice(0, max).map((v) => `"${v}"`).join(', ')}${arr.length > max ? `, … (${arr.length} giá trị)` : ''}`;

/* ================================================================== */
/* Điểm vào                                                             */
/* ================================================================== */

export function runFullQaAudit(cardState, liveStatData) {
  const ctx = buildContext(cardState);
  const report = createReport();
  ctx.report = report.add;
  ctx.stats = { entries: ctx.entries.length, ejsEntries: ctx.lints.size, scripts: ctx.scripts.length, regex: ctx.regexes.length, getwiCalls: 0, varRefs: 0, dynamicLookups: 0 };

  ctx.init = initializeVariablesFromCard(cardState);
  ctx.recon = buildFourWayReconciliation(cardState, ctx.init.statData);
  ctx.truth = buildTruth(ctx);

  checkStructure(ctx);
  checkSyntax(ctx);
  checkLinks(ctx);
  checkVariables(ctx);
  checkEnums(ctx);
  checkLookups(ctx);
  checkRuntime(ctx);
  checkLanguage(ctx);
  checkExtras(ctx);
  for (const w of lintWriting(ctx)) ctx.report('W', 'INFO', w.code, w.title, w.detail, w);

  return report.finish(ctx, liveStatData);
}

function createReport() {
  const issues = [];
  const groups = new Map();

  /**
   * @param {{ at?: {location,target,excerpt}, suggestion?, fix?, group? }} opt
   * Cùng `group` (và cùng mã lỗi) → gộp thành một lỗi nhiều vị trí.
   */
  const add = (category, severity, code, title, detail, { at = null, suggestion = null, fix = null, group = null } = {}) => {
    const where = { location: at?.location ?? null, target: at?.target ?? null, excerpt: at?.excerpt ?? null, fix };
    const key = `${code}|${group ?? `${title}|${detail}|${where.location}`}`;
    const old = groups.get(key);
    if (old) {
      if (!old.occurrences.some((o) => o.location === where.location && o.excerpt?.hit === where.excerpt?.hit)) old.occurrences.push(where);
      if (SEV_RANK[severity] < SEV_RANK[old.severity]) old.severity = severity;
      return old;
    }
    const issue = { id: null, category, severity, code, title, detail, suggestion, ...where, occurrences: [where], key };
    groups.set(key, issue);
    issues.push(issue);
    return issue;
  };

  const finish = (ctx, liveStatData) => {
    const catRank = new Map(QA_CATEGORIES.map((c, i) => [c.id, i]));
    issues.sort((a, b) => catRank.get(a.category) - catRank.get(b.category) || SEV_RANK[a.severity] - SEV_RANK[b.severity]);
    const byCategory = {};
    for (const c of QA_CATEGORIES) byCategory[c.id] = [];
    const counts = { BLOCKER: 0, MAJOR: 0, MINOR: 0, INFO: 0 };
    const ids = new Set();
    for (const i of issues) {
      // không tính số dòng: sửa chỗ khác trong mục thì lỗi đã "bỏ qua" vẫn giữ nguyên trạng thái
      const base = hash(`${i.code}|${i.title}|${i.key}`.replace(/ · dòng \d+/g, ''));
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
      ids.add(id);
      i.id = id;
      delete i.key;
      i.categoryLabel = QA_CATEGORIES.find((c) => c.id === i.category)?.short || String(i.category);
      i.fixable = i.occurrences.some((o) => o.fix);
      i.safeFix = i.fixable && i.occurrences.every((o) => !o.fix || o.fix.safe !== false);
      counts[i.severity]++;
      byCategory[i.category].push(i);
    }
    const { truth, stats } = ctx;
    stats.schema = truth.kind === 'schema' ? 'tree' : ctx.recon.schemaInfo.hasSchema ? 'unreadable' : 'none';
    stats.schemaRuntime = Boolean(ctx.recon.schemaInfo.runtime);
    stats.schemaPaths = ctx.recon.rows.length;
    stats.fixable = issues.filter((i) => i.fixable).length;
    stats.safeFixable = issues.filter((i) => i.safeFix).length;
    return {
      issues,
      counts,
      byCategory,
      stats,
      passed: counts.BLOCKER === 0 && counts.MAJOR === 0,
      statData: liveStatData && Object.keys(liveStatData).length ? liveStatData : ctx.init.statData,
      arch: ctx.arch,
      archText: describeArchitecture(ctx.arch),
    };
  };
  return { add, finish };
}

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/* ------------------------------------------------------------------ */
/* Tiện ích chung                                                       */
/* ------------------------------------------------------------------ */

const entryAt = (ctx, e, pos = null, len = 1) => place('entry', e, ctx.entryIndex.get(e), String(e.content || ''), pos, len);
const regexAt = (ctx, r, pos = null, len = 1) => place('regex', r, ctx.regexes.indexOf(r), String(r.replaceString || ''), pos, len);
const scriptAt = (ctx, s) => place('script', s, ctx.scripts.findIndex((x) => x.script === s), '', null);
const fieldAt = (f, pos = null, len = 1) => place('field', f, null, f.text, pos, len);
const metaAt = (label) => ({ location: label, target: { type: 'meta', id: null, field: label }, excerpt: null });
/** Script/regex đang tắt: vẫn nói cho biết nhưng không coi là lỗi đang chạy. */
const soften = (sev, active) => (active ? sev : sev === 'BLOCKER' || sev === 'MAJOR' ? 'MINOR' : 'INFO');
const offNote = (active) => (active ? '' : ' (mục này đang tắt)');

const replaceFix = (unit, pos, expect, text, safe) =>
  unit.offset === null ? null : { kind: 'replace', safe, owner: unit.owner, id: unit.ref.id ?? null, index: unit.index, field: unit.ref.label ?? null, offset: unit.offset + pos, expect, text };

function similarity(a, b) {
  const x = fuzzyKey(a);
  const y = fuzzyKey(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const n = x.length;
  const m = y.length;
  if (Math.abs(n - m) / Math.max(n, m) > 0.5) return 0;
  let prev = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}

/** Ứng viên giống nhất (≥ ngưỡng), hoặc null. */
function closest(value, options, min = 0.6) {
  let best = null;
  let score = min;
  for (const o of options || []) {
    const s = similarity(value, o);
    if (s >= score && String(o) !== String(value)) [best, score] = [o, s];
  }
  return best;
}

/** Giá trị enum gần nghĩa nhất: tính cả số từ trùng ("Phá hủy hoàn toàn" ~ "Phá hủy triệt để"). */
function closestValue(value, options, taken = new Set()) {
  const words = (x) => String(x).toLowerCase().split(/[\s·,/-]+/).filter(Boolean);
  const a = words(value);
  let best = null;
  let score = 0.45;
  for (const o of options) {
    if (taken.has(o)) continue;
    const b = words(o);
    const overlap = b.length > 1 ? b.filter((w) => a.includes(w)).length / Math.max(a.length, b.length) : 0;
    const v = Math.max(similarity(value, o), overlap + (a[0] === b[0] && overlap ? 0.1 : 0));
    if (v > score) [best, score] = [o, v];
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Chuẩn tên biến: Schema, nếu không có thì [initvar]                   */
/* ------------------------------------------------------------------ */

function treeFromData(v, depth = 0) {
  if (depth > 30) return { kind: 'unknown' };
  if (Array.isArray(v)) {
    const objs = v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)).map((x) => treeFromData(x, depth + 1));
    const children = new Map();
    for (const o of objs) if (o.kind === 'object') for (const [k, c] of o.children) children.set(k, c);
    return { kind: 'array', element: children.size ? { kind: 'object', children } : { kind: 'unknown' } };
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    return keys.length ? { kind: 'object', children: new Map(keys.map((k) => [k, treeFromData(v[k], depth + 1)])) } : { kind: 'unknown' };
  }
  return { kind: 'leaf', type: 'any' };
}

function buildTruth(ctx) {
  const info = ctx.recon.schemaInfo;
  const schemaScript = ctx.scripts.find((s) => s.script.id === info.rootScriptId || /registerMvuSchema\s*\(/.test(s.code));
  const aliases = schemaScript ? schemaAliases(schemaScript.code) : { has: () => false };
  if (info.treeConfident) return { kind: 'schema', tree: info.tree, label: 'Schema', aliases, scriptId: schemaScript?.script.id ?? null };
  const hasData = Object.keys(ctx.init.statData || {}).length > 0;
  return { kind: hasData ? 'initvar' : 'none', tree: hasData ? treeFromData(ctx.init.statData) : null, label: '[initvar]', aliases, unreadableSchema: info.hasSchema, scriptId: schemaScript?.script.id ?? null };
}

/**
 * Giá trị / khóa cũ mà script Schema tự quy đổi: bảng { 'cũ': 'mới' }, so sánh v === 'cũ', regex nhận dạng.
 * Danh sách enum thuần thì không tính.
 */
function schemaAliases(code) {
  const { js } = readSchemaScript(code);
  const known = new Set();
  const regexes = [];
  if (js) {
    for (const n of js.nodes) {
      if (n.type === 'Property' && !n.computed) {
        const v = n.value;
        const scalar = v.type === 'Literal' || v.type === 'TemplateLiteral' || v.type === 'Identifier' || v.type === 'ArrayExpression' || v.type === 'UnaryExpression';
        if (scalar) known.add(String(n.key.name ?? n.key.value));
      } else if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator)) {
        for (const x of [n.left, n.right]) if (x.type === 'Literal' && typeof x.value === 'string') known.add(x.value);
      } else if (n.type === 'SwitchCase' && n.test?.type === 'Literal') known.add(String(n.test.value));
      else if (n.type === 'MemberExpression') {
        const k = js.keyOf(n);
        if (k && k !== DYN) known.add(`.${k}`); // đọc raw['Khóa cũ'] để chuyển đổi
      } else if (n.type === 'Literal' && n.regex && (n.regex.pattern.match(/\p{L}/gu) || []).length >= 4) {
        try {
          regexes.push(new RegExp(n.regex.pattern, n.regex.flags.replace(/[gy]/g, '')));
        } catch {
          /* bỏ qua */
        }
      }
    }
  }
  return {
    has: (v) => known.has(v) || regexes.some((r) => r.test(v)),
    hasKey: (k) => known.has(`.${k}`),
  };
}

/* ================================================================== */
/* 0 — Cấu trúc, mã hóa, cắt xén                                        */
/* ================================================================== */

function checkStructure(ctx) {
  const { report, entries, fields, scripts, regexes, lints } = ctx;

  const damage = (text, at, label) => {
    const d = findEncodingDamage(text);
    if (!d) return;
    if (d.kind === 'replacement') report(0, 'MAJOR', 'ENCODING', `Ký tự hỏng mã hóa trong ${label}`, `Có ${d.count} ký tự "\ufffd" — chữ gốc tại đây đã mất, thường do lưu file sai bảng mã hoặc cắt giữa một ký tự.`, { at: at(d.pos, 1), suggestion: 'Mở bản gốc, chép lại đoạn bị hỏng và lưu file bằng UTF-8.' });
    else report(0, 'MAJOR', 'MOJIBAKE', `Chữ bị vỡ do đọc sai bảng mã trong ${label}`, `Khoảng ${d.count} chỗ kiểu "Ã¡", "áº£", "Æ°" — file UTF-8 từng bị mở bằng bảng mã khác.`, { at: at(d.pos, d.len), suggestion: 'Khôi phục từ bản gốc, hoặc chuyển lại từ Windows-1252 sang UTF-8.' });
  };
  for (const f of fields) damage(f.text, (p, l) => fieldAt(f, p, l), f.label);
  for (const e of entries) {
    damage(e.content, (p, l) => entryAt(ctx, e, p, l), `mục "${e.comment}"`);
    damage(e.comment, () => entryAt(ctx, e), `tên mục id=${e.id}`);
  }
  for (const s of scripts) damage(s.script.content, (p, l) => place('script', s.script, s.index, String(s.script.content), p, l), `script "${s.script.name}"`);
  regexes.forEach((r) => {
    damage(r.replaceString, (p, l) => regexAt(ctx, r, p, l), `regex "${r.scriptName}"`);
    damage(r.findRegex, () => regexAt(ctx, r), `findRegex của "${r.scriptName}"`);
  });

  const closers = entries.map((e) => String(e.content || ''));
  const closedElsewhere = (tag) => closers.some((c) => c.includes(`</${tag}>`));
  const consumed = (tag) => regexes.some((r) => String(r.findRegex || '').includes(tag)) || scripts.some((s) => s.code.includes(`<${tag}`));
  for (const f of fields) {
    if (/<html|<script/i.test(f.text)) continue;
    for (const t of findTruncation(f.text, { closedElsewhere, consumed })) report(0, t.code === 'SENTENCE' ? 'MAJOR' : 'MINOR', 'TRUNC_FIELD', `${f.label} bị cắt giữa chừng`, t.message, { at: fieldAt(f, t.pos, t.len), suggestion: t.suggestion });
  }
  for (const e of entries) {
    const lint = lints.get(e);
    for (const t of findTruncation(e.content, { ejs: Boolean(lint), closedElsewhere, consumed })) {
      const at = entryAt(ctx, e, t.pos, t.len);
      if (t.code === 'TAG_TYPO') {
        report(0, 'MINOR', 'TAG_TYPO', 'Thẻ đóng cuối mục viết nhầm thành thẻ mở', t.message, {
          at,
          suggestion: t.suggestion,
          group: 'typo',
          fix: { kind: 'replace', safe: true, owner: 'entry', id: e.id, index: ctx.entryIndex.get(e), offset: t.pos, expect: String(e.content).slice(t.pos, t.pos + t.len), text: t.replacement },
        });
      } else report(0, t.code === 'TAG' ? 'MINOR' : 'MAJOR', 'TRUNC_ENTRY', `Mục "${e.comment}" bị cắt giữa chừng`, t.message, { at, suggestion: t.suggestion });
    }
    for (const li of lint?.issues || []) {
      if (li.rule === '5a' && /không có "%>" đóng/.test(li.message)) report(0, 'BLOCKER', 'TRUNC_EJS', `Khối EJS bị cắt trong "${e.comment}"`, li.message, { at: entryAt(ctx, e, li.pos ?? null, li.len || 2), suggestion: li.suggestion });
    }
    const header = parseDecoratorHeader(e.content);
    if (header.decorators.some((d) => d.name === 'initial_variables')) {
      const body = header.bodyLines.join('\n').trim();
      if (/^[{[]/.test(body)) {
        try {
          JSON.parse(body);
        } catch (err) {
          report(0, 'BLOCKER', 'INITIAL_VARS_JSON', `@@initial_variables trong "${e.comment}" không phải JSON hợp lệ`, err.message, { at: entryAt(ctx, e), suggestion: 'Sửa JSON: đóng đủ ngoặc, bỏ dấu phẩy thừa ở cuối.' });
        }
      }
    }
  }

  // [initvar] YAML
  const byId = new Map(entries.map((e) => [String(e.id), e]));
  const initAt = (x) => {
    const e = x.entryId !== null && x.entryId !== undefined ? byId.get(String(x.entryId)) : null;
    if (!e) return { location: '[INITVAR]', target: { type: 'variables', id: null }, excerpt: null };
    const base = entryAt(ctx, e, x.line ? yamlLinePos(e.content, x.line) : null, 80);
    return base;
  };
  for (const w of ctx.init.warnings) {
    const at = initAt(w);
    if (w.type === 'YAML_COLON_TRAP') report(0, 'BLOCKER', w.type, 'Dấu hai chấm chưa bọc nháy làm vỡ YAML [initvar]', w.message, { at, suggestion: 'Bọc giá trị trong nháy kép: Khóa: "giá trị: có dấu hai chấm".' });
    else if (w.type === 'YAML_TAB_INDENT') report(0, 'BLOCKER', w.type, 'YAML [initvar] thụt lề bằng phím Tab', w.message, { at, group: 'tab', suggestion: 'Thay mỗi Tab bằng 2 dấu cách. YAML cấm Tab nên MVU sẽ không đọc được cả khối.' });
    else if (w.type === 'INITVAR_EMPTY') report(0, 'MAJOR', w.type, 'Mục [initvar] rỗng', w.message, { at, suggestion: 'Điền biến khởi tạo, hoặc xóa mục nếu không dùng biến.' });
    else if (w.type === 'INITVAR_NOT_DETECTED') report(3, 'BLOCKER', w.type, 'Biến khởi tạo không được MVU nhận', w.message, { at, suggestion: 'Đổi tên mục thành "[initvar]…" và tắt mục đó.' });
    else if (w.type === 'INITVAR_STAT_DATA_WRAPPER') report(3, 'MAJOR', w.type, 'Bọc thừa "stat_data:" trong [initvar]', w.message, { at, suggestion: 'Xóa dòng "stat_data:" và lùi các dòng bên dưới ra một cấp.' });
    else if (w.type === 'INITVAR_ENABLED') {
      report('X', 'MAJOR', w.type, 'Mục [initvar] đang bật', w.message, { at, suggestion: 'Tắt mục này. MVU vẫn đọc được khi mục đang tắt.', fix: { kind: 'initvar_disable', safe: true, entryId: w.entryId } });
    }
  }
  for (const err of ctx.init.errors) report(0, 'BLOCKER', 'YAML_PARSE', 'YAML [initvar] không đọc được', err.message, { at: initAt(err), suggestion: 'Sửa cú pháp YAML: thụt lề 2 dấu cách, bọc nháy chuỗi có ký tự đặc biệt (: # [ {).' });

  const ids = new Map();
  for (const e of entries) ids.set(String(e.id), (ids.get(String(e.id)) || 0) + 1);
  const dup = [...ids].filter(([, n]) => n > 1).map(([id]) => id);
  if (dup.length) {
    const first = entries.find((e) => String(e.id) === dup[0]);
    report(0, 'MAJOR', 'DUP_ID', `Trùng id giữa các mục Worldbook: ${dup.slice(0, 10).join(', ')}`, 'Nhiều mục dùng chung id — SillyTavern có thể ghi đè lẫn nhau khi nhập card.', { at: entryAt(ctx, first), suggestion: 'Đánh lại id để mỗi mục có một số riêng.' });
  }
}

/** Dòng thứ n của phần YAML (sau <initvar> / ```yaml) → vị trí trong nội dung mục. */
function yamlLinePos(content, line) {
  const s = String(content || '');
  let start = 0;
  const tag = s.match(/<initvar>\s*/i);
  if (tag) start = tag.index + tag[0].length;
  const fence = s.slice(start).match(/```(?:ya?ml|json)?\s*\n\s*/i);
  if (fence) start += fence.index + fence[0].length;
  if (!tag && !fence) start = s.length - s.trimStart().length;
  let pos = start;
  for (let i = 1; i < line; i++) {
    const nl = s.indexOf('\n', pos);
    if (nl < 0) break;
    pos = nl + 1;
  }
  return pos;
}

/* ================================================================== */
/* 1 — Cú pháp                                                          */
/* ================================================================== */

const EJS_TITLES = {
  '5a': 'Thẻ EJS không khớp cặp',
  '5e': 'Tên biến JS có dấu cách (do dịch)',
  '5x': 'Lỗi cú pháp JavaScript trong EJS',
  '5b': 'Điều kiện EJS bất thường',
  '5c': 'Đọc biến trước khi khai báo',
  '5d': 'Thiếu await',
  '5p': 'Dùng nhầm thẻ in của EJS',
  '7c': 'Mốc giai đoạn hở hoặc chồng nhau',
  DEC_ALWAYS: 'Thiếu @@always_enabled',
  DEC_MIX: 'Gộp sai decorator',
  DEC_PLACEMENT: 'Decorator đặt sai chỗ',
  DEC_UNKNOWN: 'Decorator lạ',
};

function checkSyntax(ctx) {
  const { report, entries, regexes, units, lints } = ctx;

  for (const u of units) {
    if (u.owner === 'entry') continue;
    if (u.error) {
      const where = u.owner === 'script' ? `script "${u.ref.name}"` : u.owner === 'regex' ? `<script> của regex "${u.ref.scriptName}"` : `<script> trong ${u.ref.label}`;
      const inner = u.nestedIn ? ` (code lồng trong chuỗi ${u.nestedIn})` : '';
      const atEnd = u.error.atEnd;
      report(atEnd ? 0 : 1, soften('BLOCKER', u.active), atEnd ? 'TRUNC_SCRIPT' : 'SCRIPT_SYNTAX', `${atEnd ? 'Code bị cắt cụt' : 'Lỗi cú pháp JavaScript'} trong ${where}`, `${u.error.message}${inner}.${offNote(u.active)}`, {
        at: u.at(u.error.pos, 1),
        group: `${u.code.length}|${u.error.pos}|${u.error.raw}`,
        suggestion: atEnd ? 'Code kết thúc giữa chừng — khôi phục phần bị mất từ bản gốc.' : 'Sửa đúng chỗ được đánh dấu. Khi còn lỗi này, toàn bộ script không chạy (schema, nút bấm, giao diện đều chết).',
      });
    }
    if (u.js && !u.lib) {
      for (const b of u.js.brokenOperators()) {
        report(1, soften('MAJOR', u.active), 'BROKEN_OPERATOR', `Toán tử JS bị dịch gộp vào tên khóa: ${b.text}`, `"${b.text}" đọc một khóa tên lạ nên luôn là undefined — đúng ra là phép toán ${b.fixed}.`, {
          at: u.at(b.pos, b.len),
          group: b.text,
          suggestion: `Đổi thành ${b.fixed}.`,
          fix: replaceFix(u, b.start, b.text, b.fixed, true),
        });
      }
    }
  }
  for (const u of units) {
    if (u.owner !== 'entry') continue;
    for (const b of u.js.brokenOperators()) {
      report(1, 'MAJOR', 'BROKEN_OPERATOR', `Toán tử JS bị dịch gộp vào tên khóa: ${b.text}`, `"${b.text}" đọc một khóa tên lạ nên luôn là undefined — đúng ra là ${b.fixed}.`, { at: u.at(b.pos, b.len), group: b.text, suggestion: `Đổi thành ${b.fixed}.`, fix: replaceFix(u, b.start, b.text, b.fixed, true) });
    }
  }

  for (const [e, lint] of lints) {
    for (const li of lint.issues) {
      if (!['5a', '5e', '5x'].includes(li.rule) || (li.rule === '5a' && /không có "%>" đóng/.test(li.message))) continue;
      report(1, li.severity, `EJS_${li.rule}`, `${EJS_TITLES[li.rule]} — "${e.comment}"`, li.message, { at: ejsAt(ctx, e, li), suggestion: li.suggestion });
    }
  }
  for (const e of entries) {
    const n = unclosedMacro(e.content);
    if (n) report(1, 'MAJOR', 'MACRO_BALANCE', `Macro {{…}} chưa đóng trong "${e.comment}"`, `Có ${n.count} chỗ mở "{{" mà không có "}}" — macro in nguyên văn hoặc nuốt phần chữ phía sau.`, { at: entryAt(ctx, e, n.pos, 12), suggestion: 'Thêm "}}" còn thiếu.' });
  }
  for (const r of regexes) {
    try {
      parseSTRegex(r.findRegex);
    } catch (err) {
      const at = regexAt(ctx, r);
      report(1, soften('BLOCKER', !r.disabled), 'REGEX_INVALID', `Regex "${r.scriptName}" sai cú pháp`, `findRegex không biên dịch được: ${err.message}.${offNote(!r.disabled)}`, { at: { ...at, excerpt: { line: 1, pre: '', hit: String(r.findRegex || '').slice(0, 160), post: '' } }, suggestion: 'Thoát ký tự đặc biệt bằng "\\" và cân lại các ngoặc.' });
    }
  }
}

function ejsAt(ctx, e, li) {
  if (li.pos !== null && li.pos !== undefined) return entryAt(ctx, e, li.pos, li.len || 1);
  if (!li.line) return entryAt(ctx, e);
  const s = String(e.content || '');
  let pos = 0;
  for (let i = 1; i < li.line; i++) pos = s.indexOf('\n', pos) + 1;
  const end = s.indexOf('\n', pos);
  const lineText = s.slice(pos, end < 0 ? undefined : end);
  return entryAt(ctx, e, pos + (lineText.length - lineText.trimStart().length), Math.min(lineText.trim().length || 1, 120));
}

function unclosedMacro(content) {
  // chỉ "{{" không đóng mới là lỗi; "}}" thừa gần như luôn là JSON lồng
  const s = String(content || '').replace(/<%[\s\S]*?%>/g, (m) => ' '.repeat(m.length));
  let count = 0;
  let pos = null;
  for (const m of s.matchAll(/\{\{[\s\S]*?(\}\}|$|(?=\{\{))/g)) {
    if (m[1] === '}}') continue;
    if (!/^\{\{\s*[\p{L}/!.$]/u.test(m[0])) continue; // "{{" của CSS/JSON
    count++;
    pos ??= m.index;
  }
  return count ? { count, pos } : null;
}

/* ================================================================== */
/* 2 — Liên kết giao diện, trigger, metadata                            */
/* ================================================================== */

function checkLinks(ctx) {
  checkGreetings(ctx);
  checkScriptMetadata(ctx);
  checkRegexSetup(ctx);
}

/** Mọi chuỗi (đã giải mã \uXXXX) trong code của một script, kể cả code lồng. */
function stringsOfScript(ctx, script) {
  const set = new Set();
  for (const u of ctx.units) if (u.owner === 'script' && u.ref === script && u.js) for (const s of u.js.strings()) set.add(s.value);
  return set;
}

const TOKEN_RE = /^\s*([[【<〈「『{(（]{1,2})\s*([^\n[\]【】<>「」『』{}]{1,80}?)\s*\/?\s*([\]】>〉」』})）]{1,2})\s*$/;

function checkGreetings(ctx) {
  const { report, greetings, regexes, units } = ctx;
  const compiled = regexes.map((r) => {
    try {
      return { r, re: parseSTRegex(r.findRegex) };
    } catch {
      return { r, re: null };
    }
  });
  const scriptUnits = units.filter((u) => u.owner === 'script' && u.js && u.active);
  const inScripts = (token, core) =>
    scriptUnits.some((u) => u.js.strings().some((s) => s.value.includes(token) || (core.length >= 3 && s.value.includes(core))) || u.js.nodes.some((n) => n.type === 'Literal' && n.regex && safeTest(n.regex, token)));

  for (const g of greetings) {
    if (/<script|<html|<!doctype/i.test(g.text)) continue;
    const lines = g.text.split('\n');
    const whole = g.text.trim();
    const candidates = whole.length <= 90 && !whole.includes('\n') ? [whole] : lines.map((l) => l.trim()).filter((l) => l.length <= 90 && /^[[【<]/.test(l));
    for (const token of new Set(candidates)) {
      const m = token.match(TOKEN_RE);
      if (!m || /^\{\{|^</.test(token) === false && token.startsWith('{{')) continue;
      const core = m[2];
      if (/^\/|^!--|^StatusPlaceHolderImpl$/i.test(core) || /^(?:b|i|u|br|hr|p|div|span|center|details|summary|img)\b/i.test(core)) continue;
      const only = token === whole;
      const pos = g.text.indexOf(token);
      const at = fieldAt(g, pos, token.length);
      const matching = compiled.filter((c) => c.re && testFresh(c.re, token) && testFresh(c.re, g.text));
      const shows = (r) => !r.disabled && !(r.promptOnly && !r.markdownOnly) && (!Array.isArray(r.placement) || r.placement.includes(2));
      if (matching.some((c) => shows(c.r))) continue;
      if (inScripts(token, core)) continue;
      const sev = only ? 'BLOCKER' : 'MAJOR';
      const screen = only ? 'màn mở đầu chỉ hiện đúng chuỗi này thay vì giao diện' : 'chuỗi này hiện nguyên văn giữa lời chào';
      const off = matching.find((c) => c.r.disabled);
      if (off) {
        report(2, sev, 'GREETING_REGEX_OFF', `Regex dựng màn mở đầu "${off.r.scriptName}" đang tắt`, `${g.label} dùng "${token}" để gọi giao diện, nhưng regex xử lý nó đang tắt — ${screen}.`, { at, suggestion: `Bật REGEX[${regexes.indexOf(off.r)}] "${off.r.scriptName}".` });
        continue;
      }
      if (matching.length) {
        const r = matching[0].r;
        report(2, sev, 'GREETING_REGEX_SCOPE', `Regex dựng màn mở đầu "${r.scriptName}" không áp dụng cho lời chào`, `${g.label} dùng "${token}", regex khớp nhưng ${r.promptOnly && !r.markdownOnly ? 'chỉ sửa prompt, không sửa phần hiển thị' : 'không bật vị trí "AI Output"'} — ${screen}.`, { at, suggestion: 'Trong regex, bật "AI Output" và "Alter Chat Display".' });
        continue;
      }
      const near = regexes.find((r) => {
        const src = decodeEscapes(r.findRegex || '');
        return fuzzyKey(src).includes(fuzzyKey(core)) && fuzzyKey(core).length >= 4;
      });
      if (near) {
        report(2, sev, 'GREETING_TOKEN_MISMATCH', `Chuỗi gọi giao diện "${token}" không khớp regex "${near.scriptName}"`, `findRegex là "${decodeEscapes(near.findRegex).slice(0, 100)}" — khác hoa-thường, dấu hoặc khoảng trắng nên không khớp; ${screen}.`, { at, suggestion: `Viết chuỗi trong lời chào giống hệt findRegex của REGEX[${regexes.indexOf(near)}].` });
      } else if (only) {
        report(2, 'BLOCKER', 'GREETING_NO_HANDLER', `Không có gì xử lý chuỗi mở đầu "${token}"`, `${g.label} chỉ có "${token}", nhưng không regex nào khớp và không script nào nhắc tới chuỗi này — ${screen}.`, { at, suggestion: 'Thêm regex/script dựng giao diện cho chuỗi này, hoặc viết lời chào bằng chữ thường.' });
      }
    }
  }
}

function testFresh(re, text) {
  re.lastIndex = 0;
  return re.test(text);
}

function safeTest({ pattern, flags }, text) {
  if ((pattern.match(/\p{L}|\\u/gu) || []).length < 3) return false; // regex quá chung chung không chứng minh điều gì
  try {
    return new RegExp(pattern, flags.replace(/[gy]/g, '')).test(text);
  } catch {
    return false;
  }
}

const decodeEscapes = (s) => String(s || '').replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

function checkScriptMetadata(ctx) {
  const { report, scripts, units } = ctx;
  for (const s of scripts) {
    if (s.loader || !s.code.trim()) continue;
    const own = units.filter((u) => u.owner === 'script' && u.ref === s.script);
    if (!own.length || own.some((u) => !u.js)) continue; // lỗi cú pháp đã báo ở hạng mục 1
    const strings = stringsOfScript(ctx, s.script);
    const at = scriptAt(ctx, s.script);

    // nút bấm
    const buttons = (s.script.button?.enabled === false ? [] : s.script.button?.buttons || []).filter((b) => b?.name && b.visible !== false);
    const listens = new Set(own.flatMap((u) => [...u.js.buttonNames()]));
    const managed = /\b(?:replaceScriptButtons|updateScriptButtonsWith|appendInexistentScriptButtons|getScriptButtons)\b/.test(s.code) || own.some((u) => u.js.nodes.some((n) => n.type === 'ImportExpression'));
    const dead = buttons.filter((b) => !strings.has(b.name) && !own.some((u) => u.code.includes(b.name)));
    if (dead.length && !managed) {
      const names = new Set(buttons.map((b) => b.name));
      const orphanEvents = [...listens].filter((n) => !names.has(n));
      const pair = orphanEvents.length ? ` Code đang nghe: ${list(orphanEvents)}.` : '';
      report(2, soften(orphanEvents.length ? 'MAJOR' : 'MINOR', s.active), 'TH_BUTTON_UNBOUND', `Nút của script "${s.script.name}" bấm không có tác dụng`, `Nút ${list(dead.map((b) => b.name))} hiện trên thanh công cụ nhưng code không nhắc tới tên này.${pair}${offNote(s.active)}`, {
        at,
        suggestion: orphanEvents.length ? 'Đổi tên nút trong phần "button" cho giống hệt tên trong getButtonEvent(…) (hoặc ngược lại).' : 'Thêm eventOn(getButtonEvent("tên nút"), …) hoặc ẩn nút.',
      });
    }

    // cấu hình `data`
    const dataKeys = Object.keys(s.script.data || {});
    if (dataKeys.length) {
      const cfg = own.map((u) => u.js.scriptConfigKeys());
      const reads = new Set(cfg.flatMap((c) => [...c.reads, ...c.writes]));
      const lost = dataKeys.filter((k) => !reads.has(k) && !strings.has(k) && !own.some((u) => u.code.includes(k)));
      if (reads.size && lost.length) {
        const unmet = [...reads].filter((k) => !dataKeys.includes(k));
        report(2, soften('MAJOR', s.active), 'TH_DATA_KEYS', `Cấu hình đã lưu của script "${s.script.name}" không được đọc`, `Phần "data" có khóa ${list(lost)} nhưng code không đọc khóa nào trong số đó${unmet.length ? `; code đọc ${list(unmet)}` : ''}. Script sẽ chạy bằng giá trị mặc định, bỏ qua thiết lập của bạn.${offNote(s.active)}`, {
          at,
          suggestion: unmet.length ? 'Đổi tên khóa trong "data" cho giống hệt tên code đang đọc (thường do dịch code mà quên dịch "data").' : 'Xóa khóa thừa trong "data", hoặc sửa code để đọc đúng khóa.',
        });
      }
    }
  }
}

function checkRegexSetup(ctx) {
  const { report, regexes, arch } = ctx;
  const vietnamese = !['zh', 'ja', 'ko'].includes(arch.language.main);
  let corpus = null;
  const producedAnywhere = (run) => {
    corpus ??= [...ctx.entries.map((e) => e.content || ''), ...ctx.fields.map((f) => f.text), ...ctx.scripts.flatMap((s) => [...stringsOfScript(ctx, s.script)])].join('\n');
    return corpus.includes(run);
  };

  for (const r of regexes) {
    if (r.disabled) continue;
    const rep = String(r.replaceString || '');
    const at = regexAt(ctx, r);
    const find = decodeEscapes(r.findRegex);
    const findAt = (hit) => ({ ...at, excerpt: { line: 1, pre: find.slice(0, Math.max(0, find.indexOf(hit))).slice(-60), hit, post: find.slice(find.indexOf(hit) + hit.length).slice(0, 60) } });

    if (Array.isArray(r.placement) && r.placement.length === 0) report(2, 'MAJOR', 'REGEX_NO_PLACEMENT', `Regex "${r.scriptName}" không bao giờ chạy`, 'Chưa chọn vị trí áp dụng nào (placement rỗng).', { at, suggestion: 'Chọn ít nhất một vị trí, thường là "AI Output".' });

    const thRendered = /```html/i.test(rep) || /<html[\s>]|<!doctype/i.test(rep) || /```[\w-]*[ \t]*\r?\n[\s\S]*?<body[\s>]/i.test(rep);
    if (r.markdownOnly && /<script[\s>]/i.test(rep) && !thRendered) {
      report(2, 'BLOCKER', 'REGEX_DOMPURIFY', `<script> của regex "${r.scriptName}" bị SillyTavern xóa`, 'Phần thay thế có <script> nằm ngoài khối ```html, bộ lọc HTML của SillyTavern sẽ cắt mất → nút bấm, giao diện chết.', { at: regexAt(ctx, r, rep.search(/<script[\s>]/i), 7), suggestion: 'Bọc toàn bộ HTML trong khối ```html … ``` để Tavern Helper dựng thành khung riêng.' });
    }

    if (!vietnamese) continue;
    const need = requiredCjk(find);
    if (need && !producedAnywhere(need)) {
      report(2, 'MAJOR', 'REGEX_SOURCE_LANG', `Regex "${r.scriptName}" còn chờ chữ gốc "${need}"`, `findRegex bắt buộc phải có "${need}", nhưng không nơi nào trong card yêu cầu AI viết ra chuỗi này — regex không bao giờ khớp.`, { at: findAt(need), suggestion: 'Dịch chuỗi trong findRegex cho khớp với thẻ mà Worldbook yêu cầu AI xuất ra.' });
    }
    const cls = find.match(/\[(?!\^)[^\]]*(?:[\u4e00-\u9fff]-[\u4e00-\u9fff])[^\]]*\]/);
    if (cls && !/\\p\{|A-Z|a-z|\\w|À|\\S|\\s\\S/.test(cls[0])) {
      report(2, 'MAJOR', 'REGEX_CJK_CLASS', `Regex "${r.scriptName}" chỉ nhận chữ Hán`, `Nhóm ký tự ${cls[0]} không nhận chữ Latinh nên tên/nội dung tiếng Việt không khớp.`, { at: findAt(cls[0]), suggestion: 'Thay bằng nhóm nhận mọi chữ, ví dụ [\\p{L}\\p{N} ]+ kèm cờ u.' });
    }
    // tên nhân vật bị giới hạn kiểu tiếng Trung: ([^\s:：]{1,6})：
    const name = find.match(/\(\??<?[\p{L}\w]*>?\[\^((?:\\.|[^\]\\])*)\](\{\d*,(\d+)\}|[+*])\??\)\s*(?:\[?[:：|｜】])/u);
    if (name && (/\\s| /.test(name[1]) || (name[3] && Number(name[3]) <= 10))) {
      const why = /\\s| /.test(name[1]) ? 'cấm khoảng trắng' : `giới hạn tối đa ${name[3]} ký tự`;
      report(2, 'MAJOR', 'REGEX_NAME_LIMIT', `Regex "${r.scriptName}" không bắt được tên tiếng Việt`, `Nhóm bắt tên ${why}, trong khi tên tiếng Việt có dấu cách và dài hơn (vd: "Nguyễn Thị Ánh Tuyết").`, { at: findAt(name[0]), suggestion: 'Bỏ \\s khỏi nhóm loại trừ và nới độ dài, ví dụ ([^:：\\n]{1,40}).' });
    }
  }
}

/** Chuỗi CJK mà regex BẮT BUỘC phải thấy (không có nhánh thay thế nào không chứa CJK). */
export function requiredCjk(src) {
  const body = src.match(/^\/([\s\S]*)\/[a-z]*$/)?.[1] ?? src;
  let i = 0;
  const parseAlt = () => {
    const branches = [];
    let need = null;
    while (i < body.length && body[i] !== ')') {
      if (body[i] === '|') {
        branches.push(need);
        need = null;
        i++;
        continue;
      }
      let got = null;
      if (body[i] === '\\') i += 2;
      else if (body[i] === '[') {
        i++;
        while (i < body.length && body[i] !== ']') i += body[i] === '\\' ? 2 : 1;
        i++;
      } else if (body[i] === '(') {
        const neg = /^\(\?<?!/.test(body.slice(i));
        i++;
        const m = body.slice(i).match(/^\?(?:<?[=!]|:|<[^>]*>)/);
        if (m) i += m[0].length;
        got = parseAlt();
        i++; // ')'
        if (neg) got = null;
      } else if (CJK_RE.test(body[i])) {
        const m = body.slice(i).match(CJK_RUN);
        got = m[0];
        i += got.length;
        if (/^[?*]|^\{0/.test(body.slice(i))) got = got.length > 1 ? got.slice(0, -1) : null;
      } else i++;
      if (/^[?*]|^\{0/.test(body.slice(i))) {
        if (got) got = null;
      }
      const q = body.slice(i).match(/^(?:[?*+]|\{\d*,?\d*\})\??/);
      if (q) i += q[0].length;
      need = need || got;
    }
    branches.push(need);
    return branches.every(Boolean) ? branches[0] : null;
  };
  let out = parseAlt();
  if (i < body.length) out = null; // ngoặc lệch — không kết luận
  return out;
}

/* ================================================================== */
/* 3 — Tên biến                                                         */
/* ================================================================== */

/** Chỗ dùng biến đáng tin để đối chiếu: đang chạy, không phải thư viện, không phải code chuyển đổi dữ liệu cũ. */
function activeUnits(ctx) {
  return ctx.units.filter((u) => u.js && u.active && !u.lib);
}

function checkVariables(ctx) {
  const { report, truth, recon } = ctx;
  for (const bad of recon.mvuRules.badStatDataPrefix) {
    report(3, 'MAJOR', 'PATCH_PREFIX', 'JSONPatch thừa "/stat_data" ở đầu đường dẫn', `"${bad.path}" — gốc "/" của JSONPatch đã là stat_data, MVU sẽ ghi nhầm vào stat_data.stat_data.`, { at: ruleAt(ctx, bad), group: 'patch', suggestion: `Bỏ tiền tố, viết "${bad.path.replace(/^\/stat_data/, '') || '/'}".` });
  }
  if (truth.kind === 'none') return;
  const schema = truth.kind === 'schema';
  const strip = schema ? 'Zod sẽ xóa khóa này khi kiểm dữ liệu nên giá trị luôn trống.' : `${truth.label} không có khóa này.`;

  const reportKey = (segs, res, at, { fix = null, verb = 'dùng', extra = '' } = {}) => {
    const bad = segs[res.failedAt];
    const upto = segs.slice(0, res.failedAt + 1);
    const parent = show(segs.slice(0, res.failedAt)) || 'cấp ngoài cùng';
    const mismatch = res.status === 'mismatch';
    const guess = res.suggestion || closest(bad, res.siblings);
    if (res.status === 'too_deep') {
      report(3, 'MAJOR', 'WRONG_LEVEL', `Sai cấp đường dẫn: "${show(segs)}"`, `"${parent}" trong ${truth.label} là một giá trị đơn, không có khóa con "${bad}".${extra}`, { at, group: show(upto), suggestion: 'Sửa đường dẫn cho đúng cấp của biến.' });
      return;
    }
    const foreign = CJK_RE.test(bad) ? ' Khóa còn là chữ gốc chưa dịch.' : '';
    report(3, 'MAJOR', mismatch ? 'CASE_MISMATCH' : 'NOT_IN_SCHEMA', mismatch ? `Tên biến viết lệch: "${bad}" (đúng: "${res.suggestion}")` : `Khóa "${bad}" không có trong ${truth.label}`, `${verb} "${show(segs)}", nhưng ${mismatch ? `${truth.label} ghi là "${res.suggestion}" — khác hoa-thường, dấu hoặc khoảng trắng là thành khóa khác` : `trong "${parent}" của ${truth.label} không có khóa "${bad}"`}. ${strip}${foreign}${extra}`, {
      at,
      group: show(upto),
      suggestion: guess ? `Đổi "${bad}" thành "${guess}"${mismatch ? '' : ' nếu đó là ý bạn'} — hoặc khai báo thêm khóa này trong ${truth.label}.` : `Khai báo khóa này trong ${truth.label}, hoặc sửa lại tên cho đúng. Các khóa đang có: ${list(res.siblings || [], 6) || '—'}.`,
      fix,
    });
  };
  const bad = (st) => st === 'mismatch' || st === 'missing' || st === 'too_deep';

  // [initvar] ↔ Schema
  if (schema) {
    walkData(ctx.init.statData, [], (segs) => {
      const res = resolveSchemaPath(truth.tree, segs);
      if (!bad(res.status)) return true;
      if (res.status !== 'mismatch' && truth.aliases.hasKey?.(segs[res.failedAt])) return false; // schema tự chuyển đổi khóa cũ
      reportKey(segs, res, initvarAt(ctx, segs), { verb: '[initvar] khai báo' });
      return false;
    });
  }

  // [mvu_update] ↔ chuẩn
  for (const ref of recon.mvuRules.pathRefs) {
    const res = resolveSchemaPath(truth.tree, ref.segs);
    if (!bad(res.status)) continue;
    if (!schema && res.status !== 'mismatch') continue; // không có Schema thì AI được phép tạo khóa mới
    reportKey(ref.segs, res, ruleAt(ctx, ref), { verb: 'Quy tắc cập nhật yêu cầu AI ghi' });
  }
  for (const e of recon.mvuRules.ruleEntries) checkRuleOutline(ctx, e, reportKey);

  // code đọc / ghi
  const writers = new Set();
  if (!schema) for (const u of activeUnits(ctx)) for (const a of u.js.varAccesses()) if (a.mode === 'write') writers.add(show(a.path));
  for (const u of activeUnits(ctx)) {
    for (const a of u.js.varAccesses()) {
      ctx.stats.varRefs++;
      if (!a.prefixed || a.fallback || a.mode === 'delete') continue;
      const res = resolveSchemaPath(truth.tree, a.path);
      if (!bad(res.status)) continue;
      if (res.failedAt !== a.path.length - 1 && a.fn === 'member') continue; // đoạn cha đã được báo ở chính nó
      if (res.status !== 'mismatch') {
        if (a.mode === 'test' || u.js._isGuarded(a.node)) continue;
        if (a.mode === 'write' && isBlankWrite(u, a)) continue; // dọn khóa cũ
        if (u.owner === 'script' && u.ref.id === truth.scriptId && u.ref.id !== null) continue; // script Schema xử lý dữ liệu cũ
        if (!schema) {
          if (a.hasDefault || writers.has(show(a.path)) || u.owner === 'entry' || res.status === 'too_deep') continue; // EJS: xét ở hạng mục 6
        }
      }
      reportKey(a.path, res, u.at(a.pos, a.len), { verb: a.mode === 'write' ? 'Code ghi' : 'Code đọc', fix: res.status === 'mismatch' ? renameFix(u, a, res) : null });
    }
  }

  // getvar('Khóa') quên "stat_data."
  const top = truth.tree.kind === 'object' ? truth.tree.children : new Map();
  const bare = activeUnits(ctx).flatMap((u) => u.js.varAccesses().filter((a) => !a.prefixed && a.path[0] !== DYN).map((a) => ({ u, a })));
  const written = new Set(bare.filter(({ a }) => a.mode === 'write').map(({ a }) => show(a.path)));
  for (const { u, a } of bare) {
    if (!top.has(a.path[0]) || (a.mode === 'read' && written.has(show(a.path)))) continue;
    if (a.mode === 'write' && !bare.some((b) => b.a.mode === 'read' && show(b.a.path) === show(a.path)) === false) continue;
    report(3, 'MAJOR', 'GETVAR_PREFIX', `${a.fn}("${show(a.path)}") thiếu "stat_data."`, `"${a.path[0]}" là biến MVU, nằm trong stat_data — gọi thiếu tiền tố thì luôn ra undefined.`, { at: u.at(a.pos, a.len), group: show(a.path), suggestion: `Viết ${a.fn}('stat_data.${show(a.path)}', …).` });
  }
}

const isBlankWrite = (u, a) => {
  const p = a.node._parent;
  if (p?.type !== 'AssignmentExpression') return false;
  const v = u.js.constOf(p.right);
  return v === '' || v === null || (p.right.type === 'Identifier' && p.right.name === 'undefined');
};

/** Đổi đúng một đoạn tên khóa trong code: x['Sai'] hoặc getvar('stat_data.A.Sai'). */
function renameFix(u, a, res) {
  const wrong = a.path[res.failedAt];
  const right = res.suggestion;
  if (wrong === DYN || !right || /['"`\\\n]/.test(right)) return null;
  const n = a.node;
  const lit = n.type === 'MemberExpression' && n.computed ? n.property : n.type === 'CallExpression' ? n.arguments.find((x) => x.type === 'Literal' && typeof x.value === 'string' && x.value.includes(wrong)) : null;
  if (!lit || lit.type !== 'Literal') return null;
  const raw = u.js.code.slice(lit.start, lit.end);
  if (raw.split(wrong).length !== 2) return null;
  return replaceFix(u, lit.start, raw, raw.replace(wrong, right), false);
}

function walkData(v, segs, visit) {
  if (segs.length && !visit(segs, v)) return;
  if (Array.isArray(v)) v.forEach((x, i) => x && typeof x === 'object' && walkChildren(x, [...segs, String(i)], visit));
  else walkChildren(v, segs, visit);
}
function walkChildren(v, segs, visit) {
  if (v && typeof v === 'object') for (const k of Object.keys(v)) walkData(v[k], [...segs, k], visit);
}

/** Tìm dòng khai báo một đường dẫn trong YAML [initvar]. */
function initvarAt(ctx, segs) {
  for (const src of ctx.init.sources || []) {
    const e = ctx.entries.find((x) => x.id === src.id);
    const pos = e ? yamlKeyPos(String(e.content || ''), segs) : null;
    if (pos !== null) return entryAt(ctx, e, pos.pos, pos.len);
  }
  const e = ctx.entries.find((x) => x.id === ctx.init.entryId);
  return e ? entryAt(ctx, e) : { location: '[INITVAR]', target: { type: 'variables', id: null }, excerpt: null };
}

function yamlKeyPos(text, segs) {
  const names = segs.filter((s) => !/^\d+$/.test(s));
  let pos = 0;
  let indent = -1;
  let hit = null;
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[\\n{,])([ \\t]*(?:- )?)(["']?)${esc}\\3[ \\t]*:`, 'g');
    re.lastIndex = pos;
    let m = re.exec(text);
    while (m && m[1] !== '{' && m[1] !== ',' && m[2].length <= indent) m = re.exec(text);
    if (!m) return hit;
    const start = m.index + m[1].length + m[2].length;
    hit = { pos: start, len: m[0].length - m[1].length - m[2].length - 1 };
    pos = start;
    indent = m[2].length;
  }
  return hit;
}

/** Dời vị trí từ tên khóa sang đúng giá trị sai đứng ngay sau nó; đoán được giá trị đúng thì kèm cách sửa (phải bấm mới sửa). */
function onValue(ctx, at, value, near) {
  const t = at?.target;
  const e = t?.type === 'entry' && t.offset !== null ? ctx.entries[t.index] : null;
  if (!e) return { at, fix: null };
  const text = String(e.content || '');
  const hit = at.excerpt?.hit || '';
  const after = t.offset + hit.length;
  // vị trí có thể đã bao cả cặp "value": "…" (JSONPatch), hoặc mới chỉ tới tên khóa (YAML)
  const inHit = /["':]/.test(hit) && text.startsWith(hit, t.offset) ? hit.lastIndexOf(value) : -1;
  const next = text.slice(after, after + 300).split(/\}|\n\s*\n/)[0].indexOf(value);
  if (inHit < 0 && next < 0) return { at, fix: null };
  const pos = inHit >= 0 ? t.offset + inHit : after + next;
  return {
    at: entryAt(ctx, e, pos, value.length),
    fix: near ? { kind: 'replace', safe: false, owner: 'entry', id: e.id, index: t.index, offset: pos, expect: value, text: near } : null,
  };
}

function ruleAt(ctx, ref) {
  if (ref.entryId !== undefined) {
    const e = ctx.entries.find((x) => x.id === ref.entryId);
    if (e) return entryAt(ctx, e, ref.pos ?? null, ref.len || 1);
  }
  const s = ctx.scripts.find((x) => x.script.id === ref.scriptId);
  return s ? place('script', s.script, s.index, String(s.script.content || ''), ref.pos ?? null, ref.len || 1) : { location: '[RULES]', target: null, excerpt: null };
}

/**
 * Quy tắc biến viết dạng dàn ý YAML (Nhân vật chính: → HP: → …): chỉ bắt khóa viết LỆCH với chuẩn,
 * khóa lạ có thể là chú thích (type, check, range…) nên bỏ qua.
 */
function checkRuleOutline(ctx, e, reportKey) {
  const { truth } = ctx;
  if (truth.tree.kind !== 'object') return;
  const text = String(e.content || '');
  const stack = [];
  const problems = [];
  let good = 0;
  let pos = 0;
  for (const line of text.split('\n')) {
    const m = line.match(/^([ \t]*)(?:[-*] )?(["'`]?)([\p{L}][^:"'`{}[\]<>|\n]{0,60}?)\2[ \t]*:(?:\s|$)/u);
    const at = pos;
    pos += line.length + 1;
    if (!m) continue;
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1];
    const base = parent ? parent.segs : [];
    if (parent && !parent.ok) {
      stack.push({ indent, segs: [], ok: false });
      continue;
    }
    const segs = [...base, ...m[3].trim().split('.')];
    const res = resolveSchemaPath(truth.tree, segs);
    const ok = res.status === 'ok' || res.status === 'dynamic';
    if (ok) good++;
    else if (res.status === 'mismatch' && parent) problems.push({ segs, res, pos: at + line.indexOf(m[3]), len: m[3].length });
    // nhãn nhóm không phải khóa biến ("Quy tắc cập nhật:") → coi như trong suốt
    stack.push(ok ? { indent, segs, ok: true } : { indent, segs: base, ok: !parent });
  }
  if (good < 3) return;
  for (const p of problems) reportKey(p.segs, p.res, entryAt(ctx, e, p.pos, p.len), { verb: 'Quy tắc cập nhật nhắc tới' });
}

/* ================================================================== */
/* 4 — Enum & parser                                                    */
/* ================================================================== */

function checkEnums(ctx) {
  const { report, truth, recon } = ctx;
  if (truth.kind !== 'schema') return;
  const enumOf = (segs) => {
    const r = resolveSchemaPath(truth.tree, segs);
    return r.node?.kind === 'enum' ? r.node : null;
  };
  const say = (segs, value, node, at, { verb, code, why, fix = null, sev = 'MAJOR', taken }) => {
    const vals = node.values.map(String);
    const near = closestValue(value, vals, taken);
    if (!fix) ({ at, fix } = onValue(ctx, at, value, near));
    report(4, sev, code, `"${value}" không phải giá trị hợp lệ của "${segs.filter((s) => s !== DYN).pop()}"`, `${verb} "${show(segs)}" = "${value}", nhưng Schema chỉ nhận ${list(vals, 10)}. ${why}`, {
      at,
      group: `${show(segs)}=${value}`,
      suggestion: near ? `Có thể ý là "${near}". Đổi cho giống hệt, hoặc thêm "${value}" vào enum.` : `Dùng một trong các giá trị trên, hoặc thêm "${value}" vào enum trong Schema.`,
      fix,
    });
  };
  /** Dữ liệu đầu vào có thể được preprocess quy đổi trước khi kiểm. */
  const handled = (node, value) => !node.strict && (truth.aliases.has(value) || node.values.some((v) => fuzzyKey(String(v)) === fuzzyKey(value)));
  const outside = (node, value) => typeof value === 'string' && value !== '' && !node.values.some((v) => String(v) === value);

  walkData(ctx.init.statData, [], (segs, v) => {
    if (typeof v !== 'string') return true;
    const node = enumOf(segs);
    if (node && outside(node, v) && !handled(node, v)) say(segs, v, node, initvarAt(ctx, segs), { code: 'ENUM_INITVAR', verb: '[initvar] đặt', why: 'Giá trị khởi tạo sẽ bị loại hoặc thay bằng mặc định.' });
    return true;
  });
  for (const ref of recon.mvuRules.pathRefs) {
    if (ref.op !== 'replace' || typeof ref.value !== 'string' || /[<>{}…]|\.\.\.|\|/.test(ref.value)) continue;
    const node = enumOf(ref.segs);
    if (node && outside(node, ref.value) && !handled(node, ref.value)) say(ref.segs, ref.value, node, ruleAt(ctx, ref), { code: 'ENUM_RULES', verb: 'Quy tắc cập nhật dạy AI ghi', why: 'AI làm theo mẫu này thì biến bị từ chối.' });
  }

  for (const u of activeUnits(ctx)) {
    const cmps = u.js.enumComparisons();
    const valid = new Set();
    const used = new Map(); // đường dẫn → các giá trị đúng đã có nhánh riêng
    for (const c of cmps) {
      const node = enumOf(c.path);
      if (!node || outside(node, c.value)) continue;
      valid.add(c.node);
      const p = show(c.path);
      if (!used.has(p)) used.set(p, new Set());
      used.get(p).add(c.value);
    }
    const siblingsOk = (c) => {
      if (!c.alt) return false;
      if (valid.has(c.node)) return true; // cùng một mảng / switch có giá trị hợp lệ
      let top = c.node;
      while (top._parent?.type === 'LogicalExpression') top = top._parent;
      return cmps.some((o) => o !== c && valid.has(o.node) && o.node.start >= top.start && o.node.end <= top.end && show(o.path) === show(c.path));
    };
    for (const c of cmps) {
      const node = enumOf(c.path);
      if (!node || node.transformed || !outside(node, c.value) || siblingsOk(c)) continue;
      const near = node.values.find((v) => fuzzyKey(String(v)) === fuzzyKey(c.value));
      const raw = u.js.code.slice(c.pos, c.pos + c.len);
      const fix = near && raw.split(c.value).length === 2 && !/['"`\\]/.test(near) ? replaceFix(u, c.pos, raw, raw.replace(c.value, near), false) : null;
      const negated = c.node.type === 'BinaryExpression' && c.node.operator.startsWith('!');
      say(c.path, c.value, node, u.at(c.node.start, Math.min(c.node.end - c.node.start, 160)), {
        code: 'ENUM_COMPARE',
        sev: negated ? 'MINOR' : 'MAJOR',
        verb: 'Code so sánh',
        why: negated ? 'Phép so sánh khác (!==) này luôn đúng nên điều kiện thừa.' : 'Nhánh này không bao giờ chạy.',
        fix,
        taken: used.get(show(c.path)),
      });
    }
    for (const w of u.js.literalWrites()) {
      if (typeof w.value !== 'string' || !w.prefixed) continue;
      const node = enumOf(w.path);
      if (node && outside(node, w.value) && !handled(node, w.value)) say(w.path, w.value, node, u.at(w.pos, w.len), { code: 'ENUM_WRITE', verb: 'Code gán', why: 'Schema sẽ loại giá trị này.' });
    }
  }
  checkParsers(ctx, enumOf);
}

/** 4b — regex phân tích chuỗi (có nhóm bắt) phải đọc được chính dữ liệu của card. */
function checkParsers(ctx, enumOf) {
  const { report } = ctx;
  const sample = (segs) => {
    if (segs.includes(DYN)) return null;
    let v = ctx.init.statData;
    for (const s of segs) v = v?.[s];
    return typeof v === 'string' && v.trim() ? v : null;
  };
  for (const u of activeUnits(ctx)) {
    const tries = new Map();
    for (const c of u.js.calls) {
      if (c.type !== 'CallExpression' || c.callee.type !== 'MemberExpression' || c.callee.computed) continue;
      const m = c.callee.property.name;
      let subject = null;
      let re = null;
      if (m === 'match') [subject, re] = [c.callee.object, c.arguments[0]];
      else if (m === 'exec') [subject, re] = [c.arguments[0], c.callee.object];
      else continue;
      const lit = re && regexLiteral(u.js, re);
      if (!lit || !/\((?!\?[:=!<])|\(\?<[^=!]/.test(lit.pattern)) continue; // phải có nhóm bắt → đúng là parser
      let subj = subject;
      while (subj?.type === 'CallExpression' && ((subj.callee.name === 'String' && subj.arguments.length === 1) || ['trim', 'toString'].includes(subj.callee.property?.name))) subj = subj.callee.name === 'String' ? subj.arguments[0] : subj.callee.object;
      if (subj?.type === 'LogicalExpression') subj = subj.left;
      const v = u.js.valueOf(subj);
      if (v?.k !== 'stat' || !v.p.length) continue;
      const key = show(v.p);
      if (!tries.has(key)) tries.set(key, { path: v.p, list: [] });
      try {
        tries.get(key).list.push({ re: new RegExp(lit.pattern, lit.flags.replace(/[gy]/g, '')), node: c, src: `/${lit.pattern}/${lit.flags}` });
      } catch {
        /* cú pháp regex lạ */
      }
    }
    for (const { path, list: res } of tries.values()) {
      const node = enumOf(path);
      const data = sample(path);
      const values = node ? node.values.map(String) : data ? [data] : [];
      const missed = values.filter((v) => !res.some((r) => r.re.test(v)));
      if (!values.length || missed.length < values.length) continue; // đọc được ít nhất một giá trị → parser có chủ đích lọc
      report(4, 'MAJOR', 'PARSER_MISS', `Regex đọc "${show(path)}" không khớp dữ liệu của card`, `${res[0].src.slice(0, 120)} không khớp ${node ? `giá trị enum nào (${list(values, 5)})` : `giá trị khởi tạo "${data}"`} — phần tách chuỗi luôn trả về null.`, { at: u.at(res[0].node.start, Math.min(res[0].node.end - res[0].node.start, 160)), group: show(path), suggestion: 'Sửa regex cho khớp cách viết hiện tại của dữ liệu (thường do dịch dữ liệu mà quên dịch regex).' });
    }
  }
}

function regexLiteral(js, node, depth = 0) {
  if (!node || depth > 4) return null;
  if (node.type === 'Literal' && node.regex) return node.regex;
  if (node.type === 'Identifier') {
    const b = js.bindingOf(node);
    return b?.init && !b.writes.length && b.path?.length === 0 ? regexLiteral(js, b.init, depth + 1) : null;
  }
  return null;
}

/* ================================================================== */
/* 5 — Tham chiếu Worldbook                                             */
/* ================================================================== */

function checkLookups(ctx) {
  const { report, entries, byComment, units, arch } = ctx;
  const ownBook = ctx.book.name || ctx.data.extensions?.world || '';
  ctx.pulled = new Map(); // comment → số lần gọi
  ctx.pulledByScript = new Set();
  if (!entries.length) return;
  const mark = (c, u) => {
    ctx.pulled.set(c, (ctx.pulled.get(c) || 0) + 1);
    if (u.owner !== 'entry') ctx.pulledByScript.add(c);
  };
  const titles = entries.map((e) => e.comment || '');
  void arch;

  for (const u of units) {
    if (!u.js) continue;
    const refs = u.js.worldbookLookups();
    ctx.stats.getwiCalls += refs.length;
    const created = createdEntryNames(u);
    const chainOf = (r) => {
      let n = r.node;
      if (!n) return null;
      let top = null;
      for (let p = n._parent, i = 0; p && i < 8; n = p, p = p._parent, i++) {
        if (p.type === 'LogicalExpression') top = p;
        else if (!['AwaitExpression', 'ChainExpression', 'ConditionalExpression', 'CallExpression', 'MemberExpression'].includes(p.type)) break;
      }
      return top;
    };
    const okChains = new Set();
    for (const r of refs) {
      const known = r.kind === 'title' ? byComment.has(r.title) : (r.literals || []).some((t) => byComment.has(t));
      if (known) okChains.add(chainOf(r));
    }
    okChains.delete(null);

    for (const r of refs) {
      const foreignBook = (r.book && ownBook && r.book !== ownBook && !/^(?:charLoreBook|null|undefined)$/.test(r.book)) || r.bookDynamic;
      if (r.kind === 'dynamic') {
        ctx.stats.dynamicLookups++;
        for (const t of r.literals || []) if (byComment.has(t)) mark(t, u);
        if (!foreignBook && !u.lib && u.active) for (const t of new Set(r.literals || [])) if (!byComment.has(t) && !okChains.has(chainOf(r))) miss(u, r, t);
        continue;
      }
      if (r.kind === 'uid') {
        const e = entries.find((x) => String(x.id) === String(r.title));
        if (e) mark(e.comment, u);
        else if (!foreignBook && u.active) report(5, 'MAJOR', 'GETWI_UID', `${r.fn}(${r.title}) gọi mục không tồn tại`, `Không có mục Worldbook nào mang id ${r.title}.`, { at: u.at(r.pos, r.len), suggestion: 'Sửa id, hoặc gọi bằng tên mục.' });
        continue;
      }
      if (r.kind === 'regex') {
        try {
          const re = parseSTRegex(r.title);
          const hits = titles.filter((t) => testFresh(re, t));
          hits.forEach((t) => mark(t, u));
          if (!hits.length && !foreignBook && u.active) report(5, 'MAJOR', 'GETWI_REGEX', `${r.fn}(${r.title}) không khớp mục nào`, 'Không tên mục nào khớp biểu thức này.', { at: u.at(r.pos, r.len), suggestion: 'Sửa biểu thức theo tên mục hiện có.' });
        } catch {
          /* regex hỏng đã báo ở hạng mục 1 */
        }
        continue;
      }
      if (r.kind === 'part') {
        const hits = titles.filter((t) => t[r.how](r.title));
        hits.forEach((t) => mark(t, u));
        const nearHit = !hits.length && fuzzyKey(r.title).length >= 4 ? titles.find((t) => fuzzyKey(t).includes(fuzzyKey(r.title))) : null;
        if (nearHit && u.active && !u.lib) report(5, 'MAJOR', 'GETWI_MISS', `Code lọc mục theo "${r.title}" nhưng không mục nào khớp`, `Gần giống tên mục "${nearHit}" nhưng lệch hoa-thường, dấu hoặc khoảng trắng.`, { at: u.at(r.pos, r.len), group: r.title, suggestion: `Viết giống hệt phần tên trong "${nearHit}".` });
        continue;
      }
      if (byComment.has(r.title)) {
        mark(r.title, u);
        const dup = byComment.get(r.title);
        if (dup.length > 1 && u.active) report(5, 'MAJOR', 'DUP_COMMENT', `${dup.length} mục cùng tên "${r.title}" đang được gọi`, `Lời gọi theo tên chỉ lấy được một mục, các mục còn lại (id ${dup.map((e) => e.id).join(', ')}) bị bỏ qua.`, { at: entryAt(ctx, dup[1]), group: r.title, suggestion: 'Đổi tên để mỗi mục có một tên riêng, rồi gọi đúng tên cần dùng.' });
        continue;
      }
      if (foreignBook || !u.active || u.lib || created.has(r.title) || okChains.has(chainOf(r))) continue;
      miss(u, r, r.title);
    }
  }

  function miss(u, r, title) {
    const exact = entries.find((e) => fuzzyKey(e.comment) === fuzzyKey(title) && fuzzyKey(title));
    // script lọc theo tên mà không giống mục nào: có thể là mục của card khác / do script tự tạo → không kết luận
    if (!exact && r.fn.startsWith('entry.') && !CJK_RE.test(title)) return;
    if (!exact && r.fn.startsWith('.')) return;
    const guess = exact?.comment || closest(title, titles, 0.7);
    const raw = u.js.code.slice(r.pos, r.pos + r.len);
    const fix = exact && raw.split(title).length === 2 && !/['"`\\\n]/.test(exact.comment) ? replaceFix(u, r.pos, raw, raw.replace(title, exact.comment), false) : null;
    report(5, 'MAJOR', 'GETWI_MISS', `Gọi mục "${title}" nhưng Worldbook không có`, exact ? `Tên thật là "${exact.comment}" — khác hoa-thường, dấu hoặc khoảng trắng nên không tìm thấy.` : `Không mục nào có tên này. Lời gọi tra theo tên mục (comment), không tra theo từ khóa.${CJK_RE.test(title) ? ' Tên trong code vẫn là chữ gốc chưa dịch.' : ''}`, {
      at: u.at(r.pos, r.len),
      group: title,
      suggestion: guess ? `Đổi thành "${guess}".` : 'Sửa chuỗi cho giống hệt tên mục cần gọi, hoặc tạo mục đó.',
      fix,
    });
  }
}

/** Tên mục do chính script tạo ra: { name: 'X', content: … } */
function createdEntryNames(u) {
  const out = new Set();
  for (const n of u.js.nodes) {
    if (n.type !== 'Property' || n.computed) continue;
    const k = n.key.name ?? n.key.value;
    if (k === 'name' || k === 'comment') {
      const v = u.js.constOf(n.value);
      if (typeof v === 'string') out.add(v);
    }
  }
  return out;
}

/* ================================================================== */
/* 6 — Logic runtime                                                    */
/* ================================================================== */

function checkRuntime(ctx) {
  const { report, lints, entries, units, truth, recon, scripts } = ctx;

  for (const [e, lint] of lints) {
    for (const li of lint.issues) {
      if (['5a', '5e', '5x'].includes(li.rule)) continue;
      const fix = li.fixable === 'always_enabled' ? { kind: 'always_enabled', safe: true, entryId: e.id } : null;
      const always = li.rule === '5b' && li.sub === 'always';
      report(6, li.severity, `EJS_${li.rule}`, always ? 'Khối "if (true)" thừa trong EJS' : `${EJS_TITLES[li.rule] || li.rule} — "${e.comment}"`, li.message, { at: ejsAt(ctx, e, li), suggestion: li.suggestion || null, fix, group: always ? 'always' : null });
    }
  }

  // biến đọc ra undefined (card không có Schema)
  if (truth.kind === 'initvar' && !truth.unreadableSchema) {
    const writers = new Set(units.flatMap((u) => (u.js ? u.js.varAccesses().filter((a) => a.mode === 'write').map((a) => show(a.path)) : [])));
    const ruled = [...recon.mvuRules.paths];
    for (const u of activeUnits(ctx)) {
      if (u.owner !== 'entry') continue;
      for (const a of u.js.varAccesses()) {
        if (!a.prefixed || a.mode !== 'read' || a.hasDefault || a.fallback || a.path.includes(DYN) || u.js._isGuarded(a.node)) continue;
        const res = resolveSchemaPath(truth.tree, a.path);
        if (res.status !== 'missing' || res.failedAt !== a.path.length - 1) continue;
        const p = show(a.path);
        if (writers.has(p) || ruled.some((r) => r === p || r.startsWith(`${p}.`))) continue;
        report(6, 'MAJOR', 'RUNTIME_UNDEFINED', `Biến "${p}" chưa có giá trị khi chạy`, `EJS đọc "stat_data.${p}" nhưng [initvar] không khai báo và lời gọi không có giá trị dự phòng — kết quả là undefined.`, { at: u.at(a.pos, a.len), group: p, suggestion: `Thêm "${p}" vào [initvar], hoặc viết getvar('stat_data.${p}', { defaults: … }).` });
      }
    }
  }

  for (const u of units) {
    if (!u.js || u.lib || u.owner === 'entry') continue;
    const sev = (s) => soften(s, u.active);
    const where = u.owner === 'script' ? `script "${u.ref.name}"` : u.owner === 'regex' ? `regex "${u.ref.scriptName}"` : u.ref.label;
    for (const t of u.js.findTdz()) {
      report(6, sev('BLOCKER'), 'JS_TDZ', `Đọc "${t.name}" trước khi khai báo trong ${where}`, `Biến ${t.kind} "${t.name}" được dùng trước dòng khai báo của nó → ReferenceError, script dừng tại đây.`, { at: u.at(t.pos, t.name.length), group: `${u.code.length}|${t.name}|${t.pos}`, suggestion: 'Đưa dòng khai báo lên trước lần dùng đầu tiên.' });
    }
    for (const a of u.js.arrowThis()) {
      report(6, sev('MAJOR'), 'ARROW_THIS', `"this" trong arrow function luôn trống (${where})`, 'Arrow function (=>) không có "this" riêng nên this.… hoặc _.get(this, …) trả về undefined.', { at: u.at(a.node._parent.start, Math.min(a.node._parent.end - a.node._parent.start, 80)), group: `${u.code.length}|this`, suggestion: 'Đổi sang function() { … }, hoặc dùng tham số thay cho this.' });
    }
    for (const m of u.js.shapeMismatches()) {
      if (m.guarded || !m.unread.length) continue;
      const near = closest(m.key, m.unread, 0.5);
      report(6, sev('MAJOR'), 'SHAPE_MISMATCH', `Code đọc khóa "${m.key}" mà nơi tạo dữ liệu không có (${where})`, `"${m.objText}" được tạo với các khóa ${list(m.keys)}, nhưng chỗ này đọc "${m.key}" → undefined.${m.unread.length ? ` Khóa được tạo mà không ai đọc: ${list(m.unread, 5)}.` : ''}`, { at: u.at(m.pos, m.len), group: `${m.objText}.${m.key}|${m.keys.length}`, suggestion: near ? `Có thể ý là "${near}".` : 'Dùng cùng một tên khóa ở nơi tạo và nơi đọc.' });
    }
  }

  // Schema Zod: các luật của MVU Zod 4
  for (const si of recon.schemaInfo.issues) {
    const s = scripts.find((x) => x.script.id === si.scriptId);
    report(6, soften(si.severity, s?.active ?? true), si.rule, `Schema "${si.scriptName}": ${ZOD_TITLES[si.rule] || 'cách viết chưa đúng'}`, si.message, { at: s ? scriptAt(ctx, s.script) : null, suggestion: si.suggestion });
  }
  const owners = scripts.filter((s) => /registerMvuSchema\s*\(/.test(s.code));
  if (owners.length && !owners.some((s) => s.active)) {
    report(6, 'MAJOR', 'TH_SCHEMA_SCRIPT_OFF', `Script Schema "${owners[0].script.name}" đang tắt`, `Script gọi registerMvuSchema nhưng đang tắt${owners[0].folder ? ` (hoặc nằm trong thư mục "${owners[0].folder}" đang tắt)` : ''} — MVU sẽ không kiểm tra biến.`, { at: scriptAt(ctx, owners[0].script), suggestion: 'Bật script (và thư mục chứa nó) trong Tavern Helper.' });
  }

  for (const e of entries) {
    const stages = [...new Set([...String(e.content || '').matchAll(/\[STAGE\s+(\d+)\]/gi)].map((m) => Number(m[1])))].sort((a, b) => a - b);
    for (let i = 1; i < stages.length; i++) {
      if (stages[i] - stages[i - 1] > 1) report(6, 'MAJOR', 'STAGE_JUMP', `Thiếu [STAGE ${stages[i - 1] + 1}] trong "${e.comment}"`, `Các giai đoạn đang có: ${stages.join(', ')}.`, { at: entryAt(ctx, e, String(e.content).search(new RegExp(`\\[STAGE\\s+${stages[i]}\\]`, 'i')), 9), suggestion: 'Thêm giai đoạn còn thiếu, hoặc đánh số lại.' });
    }
  }

  // let/const trùng tên ở nhiều mục EJS
  const decl = new Map();
  for (const [e, lint] of lints) {
    if (!e.enabled && !SPECIAL_DECORATORS.some((d) => lint.decorators.includes(d))) continue;
    for (const name of lint.topDecls) decl.set(name, [...(decl.get(name) || []), e]);
  }
  for (const [name, own] of decl) {
    if (own.length < 2) continue;
    for (const e of own) report(6, 'MINOR', 'EJS_DUP_DECL', `Biến "${name}" khai báo bằng let/const ở nhiều mục EJS`, `${own.length} mục đang bật cùng khai báo "${name}" ở ngoài cùng — nếu chạy chung phạm vi sẽ lỗi "đã được khai báo".`, { at: entryAt(ctx, e), group: name, suggestion: `Dùng "if (typeof ${name} === 'undefined') var ${name} = …" như mẫu bảng màu đa giai đoạn.` });
  }

  checkThRuntime(ctx);
}

const ZOD_TITLES = {
  ZOD_COERCE_BOOL: 'z.coerce.boolean() đảo sai giá trị',
  ZOD_STRICT: 'dùng .strict()',
  ZOD_PASSTHROUGH: 'dùng .passthrough()',
  ZOD_IMPORT: 'tự import z / lodash',
  ZOD_TRANSFORM_CTX: 'transform nhận 2 tham số',
  ZOD_DEFAULT: 'nên dùng .prefault()',
  ZOD_MINMAX: 'giới hạn số bằng .min()/.max()',
  ZOD_NOT_REGISTERED: 'chưa gọi registerMvuSchema()',
};

/** Kết quả chạy thử script trong khung cách ly (nếu người dùng đã bấm chạy). */
function checkThRuntime(ctx) {
  const { report, scripts, thTree } = ctx;
  const rt = ctx.cardState?.thRuntime;
  if (!rt || rt.signature !== thScriptsSignature(thTree)) return;
  const syntaxBad = new Set(ctx.units.filter((u) => u.owner === 'script' && u.error).map((u) => u.ref.id));
  for (const r of rt.scripts || []) {
    if (!r) continue;
    const s = scripts.find((x) => (x.script.id ?? null) === r.id);
    const at = (line) => (s ? { location: locOf('script', s.script, s.index, line), target: targetOf('script', s.script, line, null, s.index), excerpt: null } : { location: r.name, target: { type: 'scripts', id: r.id }, excerpt: null });
    for (const e of r.errors || []) {
      if (e.kind === 'sandbox') continue;
      if (e.kind === 'syntax') {
        if (!syntaxBad.has(r.id)) report(1, 'BLOCKER', 'TH_RUN_SYNTAX', `Script "${r.name}" không chạy được`, e.message, { at: at(e.line), suggestion: 'Trình duyệt từ chối biên dịch script này — sửa cú pháp tại dòng được chỉ.' });
      } else if (e.kind === 'undefined') {
        report(6, 'MAJOR', 'TH_UNDEFINED_GLOBAL', `Script "${r.name}" dùng "${e.ref}" nhưng không nơi nào định nghĩa`, `${e.message} — Tavern Helper ${rt.version} không có tên này và script cũng không tự khai báo.`, { at: at(e.line), suggestion: 'Kiểm tra gõ sai tên hoặc thiếu import. Nếu do script khác tạo ra, dùng initializeGlobal / waitGlobalInitialized.' });
      } else if (e.kind === 'network') {
        report('X', 'INFO', 'TH_RUN_NETWORK', `Script "${r.name}" không tải được thư viện ngoài khi chạy thử`, e.message, { at: at(e.line), suggestion: 'Kiểm tra mạng và địa chỉ import.' });
      } else {
        report(6, 'MINOR', 'TH_RUN_ERROR', `Script "${r.name}" báo lỗi khi chạy thử`, `${e.name || 'Error'}: ${e.message}`, { at: at(e.line), suggestion: 'Chạy thử dùng đoạn chat giả nên lỗi đọc chat/DOM có thể không xảy ra trong ST; các lỗi khác nên sửa.' });
      }
    }
  }
  const sch = rt.schema;
  if (sch && sch.ok === false) {
    for (const iss of (sch.issues || []).slice(0, 25)) {
      const segs = splitPath(iss.path || '');
      report(4, 'MAJOR', 'ZOD_INITVAR_INVALID', `[initvar] không qua được Schema: ${iss.path || '(gốc)'}`, `${iss.message} — kết quả chạy Schema thật của script "${sch.scriptName}" với dữ liệu [initvar].`, { at: segs.length ? initvarAt(ctx, segs) : null, suggestion: 'Sửa giá trị trong [initvar] cho đúng kiểu, enum, khoảng giá trị.' });
    }
  }
}

/* ================================================================== */
/* 7 — Ngôn ngữ                                                         */
/* ================================================================== */

function checkLanguage(ctx) {
  const { report, arch, fields, entries, lints, units, regexes, scripts, truth } = ctx;
  if (!arch.language.translated) return;

  // chuỗi giữ nguyên có chủ đích: khóa/enum trong Schema
  const synced = new Set();
  (function walk(n, d) {
    if (!n || d > 25) return;
    if (n.kind === 'object') for (const [k, c] of n.children) synced.add(k), walk(c, d + 1);
    else if (n.kind === 'enum') n.values.forEach((v) => synced.add(String(v)));
    else walk(n.value || n.element, d + 1);
  })(truth.tree, 0);
  const inSchema = (run) => synced.has(run);
  // trong văn bản: chuỗi trùng với hằng trong code hoặc trong findRegex cũng là chuỗi kỹ thuật
  let codeRuns = null;
  const technical = (run) => {
    if (inSchema(run)) return true;
    if (!codeRuns) {
      codeRuns = new Set();
      for (const u of units) if (u.js && !u.lib) for (const s of u.js.strings()) if (s.value.length < 60) for (const m of s.value.matchAll(CJK_RUN)) codeRuns.add(m[0]);
      for (const r of regexes) for (const m of decodeEscapes(r.findRegex).matchAll(CJK_RUN)) codeRuns.add(m[0]);
    }
    return codeRuns.has(run);
  };

  const text = (body, at, group, label) => {
    // chuỗi được chính văn bản đánh dấu là giá trị kỹ thuật: `杂兵`
    const quoted = new Set([...body.matchAll(/`([^`\n]{1,40})`/g)].flatMap((m) => m[1].match(CJK_RUN_G) || []));
    const f = findForeignText(body, (run) => quoted.has(run) || technical(run));
    if (!f?.hits.length) return;
    const h = f.hits[0];
    const big = f.count >= 20 || f.ratio > 0.05;
    const sample = f.hits.slice(0, 3).map((x) => `"${x.text.slice(0, 24)}"`).join(', ');
    report(7, big ? 'MAJOR' : 'MINOR', big ? 'CJK_CONTENT' : 'CJK_MINOR', big ? `Còn đoạn chưa dịch trong ${label}` : 'Vài chữ gốc còn sót trong nội dung', big ? `Còn ${f.count} ký tự chưa dịch (${sample}…)${f.ratio > 0.3 ? `, chiếm khoảng ${Math.round(f.ratio * 100)}% nội dung` : ''}.` : `Ví dụ: ${sample}. AI đọc được nhưng dễ trả lời lẫn chữ gốc.`, { at: at(h.pos, h.len), group: big ? null : group, suggestion: 'Dịch nốt phần này. Tên riêng cố ý giữ chữ Hán thì đặt trong ngoặc sau tên Việt: Lý Tố (李溯).' });
  };
  for (const f of fields) {
    if (/<script|<html/i.test(f.text)) uiHtml(f.text, (p, l) => fieldAt(f, p, l), f.label, true);
    else text(f.text, (p, l) => fieldAt(f, p, l), 'text', f.label);
  }
  for (const e of entries) {
    const s = String(e.content || '');
    if (!CJK_RE.test(s)) continue;
    const body = lints.has(e) ? s.replace(/<%[\s\S]*?%>/g, (m) => m.replace(/[^\n]/g, ' ')) : s;
    text(body, (p, l) => entryAt(ctx, e, p, l), 'text', `mục "${e.comment}"`);
  }

  function uiHtml(html, at, label, active) {
    const f = findForeignHtml(html, inSchema);
    if (!f?.hits.length) return;
    report(7, soften('MAJOR', active), 'CJK_UI', `Giao diện còn chữ gốc: ${label}`, `${f.hits.length} chỗ người chơi nhìn thấy chưa dịch: ${f.hits.slice(0, 5).map((h) => `"${h.text}"`).join(', ')}${f.hits.length > 5 ? '…' : ''}.`, { at: at(f.hits[0].pos, f.hits[0].len), suggestion: 'Dịch các nhãn này sang tiếng Việt.' });
  }
  for (const r of regexes) if (!r.disabled) uiHtml(r.replaceString, (p, l) => regexAt(ctx, r, p, l), `regex "${r.scriptName}"`, true);

  const seen = new Set();
  for (const u of units) {
    if (!u.js || !u.active || u.loader || seen.has(u.code)) continue;
    seen.add(u.code);
    const found = foreignStrings(u, inSchema);
    const ui = found.filter((x) => x.role === 'ui');
    const label = u.owner === 'entry' ? `mục "${u.ref.comment}"` : u.owner === 'script' ? `script "${u.ref.name}"` : u.owner === 'regex' ? `regex "${u.ref.scriptName}"` : u.ref.label;
    if (ui.length) report(7, 'MAJOR', 'CJK_UI', `Giao diện còn chữ gốc: ${label}`, `${ui.length} chuỗi hiển thị chưa dịch: ${ui.slice(0, 5).map((h) => `"${h.text.slice(0, 30)}"`).join(', ')}${ui.length > 5 ? '…' : ''}.`, { at: u.at(ui[0].pos, ui[0].len), suggestion: 'Dịch các chuỗi hiển thị. Khóa dữ liệu và tên kỹ thuật thì giữ nguyên.' });
    const unsure = found.filter((x) => x.role === 'unknown' && x.run.length >= 2 && !u.lib);
    if (unsure.length) report(7, 'INFO', 'CJK_UNSURE', 'Chuỗi chữ gốc trong code, chưa rõ có hiển thị không', `Ví dụ: ${unsure.slice(0, 4).map((h) => `"${h.text.slice(0, 24)}"`).join(', ')}. Có thể là tên file, bảng tra hoặc dữ liệu cũ được giữ cố ý.`, { at: u.at(unsure[0].pos, unsure[0].len), group: 'unsure', suggestion: 'Chỉ dịch nếu bạn thấy chữ này xuất hiện khi chơi.' });
  }
  for (const s of scripts) {
    if (s.loader) continue;
    const info = String(s.script.info || '');
    const f = findForeignText(info);
    if (f?.hits.length) report(7, 'MINOR', 'CJK_INFO', 'Phần giới thiệu script chưa dịch', `Ví dụ: "${f.hits[0].text.slice(0, 40)}".`, { at: scriptAt(ctx, s.script), group: 'info', suggestion: 'Dịch ô "info" của script trong Tavern Helper.' });
    const names = (s.script.button?.buttons || []).filter((b) => b?.visible !== false && CJK_RE.test(b?.name || '')).map((b) => b.name);
    if (names.length) report(7, soften('MAJOR', s.active), 'CJK_UI', `Nút của script "${s.script.name}" chưa dịch`, `Tên nút: ${list(names)}.`, { at: scriptAt(ctx, s.script), suggestion: 'Dịch tên nút, đồng thời sửa cùng tên trong getButtonEvent(…).' });
  }
}

/* ================================================================== */
/* X — Bổ sung                                                          */
/* ================================================================== */

function checkExtras(ctx) {
  const { report, cardState, data, book, entries, regexes, scripts, arch, lints, units } = ctx;

  if (cardState.spec !== 'chara_card_v3' && cardState.sourceType !== 'worldbook') report('X', 'INFO', 'SPEC', 'Card chưa ở chuẩn chara_card_v3', `Chuẩn hiện tại: "${cardState.spec || 'trống'}". Khi xuất từ đây sẽ tự chuyển sang V3.`, { at: metaAt('spec') });
  if (book.name && entries.length && cardState.sourceType !== 'worldbook' && data.extensions?.world !== book.name) {
    report('X', 'MAJOR', 'WORLD_LINK', 'Card chưa gắn đúng Worldbook', `Card trỏ tới "${data.extensions?.world || '(trống)'}" còn Worldbook kèm theo tên "${book.name}" — SillyTavern có thể không tự gắn khi nhập card.`, { at: metaAt('data.extensions.world'), suggestion: `Đặt extensions.world = "${book.name}".`, fix: { kind: 'world_link', safe: true } });
  }

  regexes.forEach((r) => {
    if (r.disabled) return;
    const rep = String(r.replaceString || '');
    const at = regexAt(ctx, r);
    let re = null;
    try {
      re = parseSTRegex(r.findRegex);
    } catch {
      return;
    }
    const ms = measureRegexTime(re);
    if (ms > 50) report('X', 'MAJOR', 'REGEX_REDOS', `Regex "${r.scriptName}" có thể làm treo SillyTavern`, `Mất ${Math.round(ms)}ms trên một đoạn thử ngắn — gặp tin nhắn dài sẽ đơ trang.`, { at, suggestion: 'Tránh lồng dấu lặp kiểu (a+)+ hay (.*)*; dùng [\\s\\S]*? kèm điểm dừng rõ ràng.' });
    if (r.markdownOnly && r.promptOnly && rep.length > 300 && /<(?:div|style|script|table|html|section|span)[\s>]/i.test(rep)) {
      report('X', 'MAJOR', 'REGEX_DUAL_PLANE', `HTML của regex "${r.scriptName}" bị gửi kèm vào prompt`, `Regex áp dụng cho cả phần hiển thị lẫn prompt nên khối HTML ≈ ${estimateTokens(rep)} token bị gửi cho AI mỗi lượt.`, { at, suggestion: 'Tách làm hai regex: một cái chỉ sửa hiển thị (HTML), một cái chỉ sửa prompt (để trống hoặc tóm tắt).' });
    }
  });

  let constantTokens = 0;
  for (const e of entries) if (e.enabled && e.constant) constantTokens += estimateTokens(e.content);
  const budget = book.token_budget || 0;
  if (budget > 0 && constantTokens > budget * 0.6) report('X', 'INFO', 'CONST_BUDGET', `Mục luôn bật chiếm ≈ ${constantTokens} token`, `Bằng ${Math.round((constantTokens / budget) * 100)}% hạn mức ${budget} của Worldbook — mục kích hoạt theo từ khóa dễ bị đẩy ra ngoài.`, { at: metaAt('character_book.token_budget'), suggestion: 'Chuyển bớt mục sang kích hoạt bằng từ khóa hoặc getwi(), hoặc tăng hạn mức.' });

  for (const f of analyzeThScripts(ctx.thTree)) {
    if (f.code === 'TH_BUTTON_UNBOUND') continue; // đã xét kỹ hơn ở hạng mục 2
    const s = f.script ? scripts.find((x) => x.script === f.script) : null;
    const at = s ? { location: locOf('script', s.script, s.index, f.line), target: targetOf('script', s.script, f.line ?? null, null, s.index), excerpt: null } : { location: 'Tavern Helper', target: { type: 'scripts', id: null }, excerpt: null };
    report('X', f.severity === 'MAJOR' ? 'MAJOR' : 'INFO', f.code, f.title, f.detail, { at, suggestion: f.suggestion });
  }
  for (const s of scripts) {
    const u = units.find((x) => x.owner === 'script' && x.ref === s.script && x.js && !x.lib);
    const call = u?.js.calls.find((c) => c.callee.name === 'getAllVariables');
    if (call) report('X', 'INFO', 'GET_ALL_VARS', 'Script dùng getAllVariables()', 'Hàm này trộn mọi phạm vi biến; đọc biến MVU nên dùng getVariables({ type: "message" }) hoặc Mvu.getMvuData().', { at: u.at(call.start, 18), group: 'all' });
  }

  // kích hoạt
  const called = ctx.pulled || new Map();
  const scriptDriven = arch.dispatch.thWorldbook;
  const isInit = (e) => String(e.comment || '').toLowerCase().includes('[initvar]');
  const foreignOnly = [];
  const never = [];
  for (const e of entries) {
    if (!e.enabled || e.constant || !String(e.content || '').trim() || isInit(e)) continue;
    if (e.extensions?.vectorized || parseDecoratorHeader(e.content).decorators.length) continue;
    const keys = (e.keys || []).map((k) => String(k).trim()).filter(Boolean);
    if (!keys.length) {
      if (!called.has(e.comment) && !scriptDriven) never.push(e);
    } else if (arch.language.translated && keys.every((k) => CJK_RE.test(k) && !/[a-zà-ỹ]{2}/i.test(k)) && !called.has(e.comment)) foreignOnly.push(e);
  }
  for (const e of never) report('X', 'MINOR', 'NEVER_TRIGGER', 'Mục đang bật nhưng không có cách nào kích hoạt', 'Không đặt "luôn bật", không có từ khóa và không nơi nào gọi tới — AI không bao giờ thấy nội dung này.', { at: entryAt(ctx, e), group: 'never', suggestion: 'Thêm từ khóa, bật "luôn bật" (constant), hoặc tắt mục nếu không dùng.' });
  for (const e of foreignOnly) report('X', 'MINOR', 'KEYS_FOREIGN_ONLY', 'Mục chỉ có từ khóa tiếng gốc', `Từ khóa toàn chữ gốc (${list(e.keys || [], 3)}) — chat bằng tiếng Việt sẽ không kích hoạt được.`, { at: entryAt(ctx, e), group: 'keys', suggestion: 'Thêm từ khóa tiếng Việt (tên đã dịch), giữ lại từ khóa cũ cũng được.' });

  for (const [title] of called) {
    for (const e of ctx.byComment.get(title) || []) {
      if (!e.enabled && !String(e.content || '').trim()) report(5, 'MAJOR', 'GETWI_EMPTY_TARGET', `Mục "${title}" được gọi nhưng rỗng`, 'Lời gọi không đưa gì vào prompt.', { at: entryAt(ctx, e), group: title, suggestion: 'Viết nội dung cho mục, hoặc bỏ lời gọi.' });
      else if (e.enabled && (e.constant || (e.keys || []).some((k) => String(k).trim())) && !ctx.pulledByScript.has(title)) report('X', 'INFO', 'GETWI_DOUBLE', 'Mục có thể bị chèn hai lần', `Vừa được getwi() gọi, vừa tự kích hoạt vì đang bật${e.constant ? ' và luôn bật' : ' và có từ khóa'}.`, { at: entryAt(ctx, e), group: 'double', suggestion: 'Nếu chỉ dùng qua getwi() thì tắt mục này.' });
    }
  }

  // mục tắt không ai gọi
  if (!ctx.stats.dynamicLookups && !scriptDriven) {
    const code = [...units.map((u) => u.code), ...regexes.map((r) => r.replaceString || '')].join('\n');
    for (const e of entries) {
      if (e.enabled || isInit(e) || !String(e.content || '').trim() || called.has(e.comment) || (e.comment && code.includes(e.comment)) || lints.get(e)?.decorators.length) continue;
      report('X', 'INFO', 'ORPHAN', 'Mục đang tắt và không nơi nào gọi tới', 'Có thể là bản nháp hoặc nội dung tùy chọn để người chơi tự bật.', { at: entryAt(ctx, e), group: 'orphan', suggestion: 'Nếu không dùng nữa thì xóa cho gọn Worldbook.' });
    }
  }
}

/* ================================================================== */
/* API dùng chung                                                       */
/* ================================================================== */

export function isThirdPartyBundle(code) {
  const s = String(code || '').trim();
  if (!s) return true;
  if (/^import\s+['"][^'"]+['"];?$/.test(s) || /^import\s+[^;]+from\s+['"]https?:[^'"]+['"];?$/.test(s)) return true;
  if (s.length > 80000 && s.length / s.split('\n').length > 400) return true; // bundle đã nén
  return false;
}

export const checkScriptSyntax = checkModuleSyntax;

/** So sánh biến MVU với hằng trong một đoạn JS: [{ path: 'stat_data.…', value }] */
export function extractEnumComparisons(code) {
  const { js } = analyzeJs(String(code || ''), { sourceType: 'script', ejs: true });
  return js ? js.enumComparisons().map((c) => ({ path: `stat_data.${show(c.path)}`, value: c.value })) : [];
}

export function measureRegexTime(re) {
  const samples = ['a'.repeat(3000) + '!', `<${'x'.repeat(1500)}`, `${'ab '.repeat(800)}<UpdateVariable>`, ' '.repeat(2000) + '\n'.repeat(200)];
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let worst = 0;
  for (const sample of samples) {
    const local = new RegExp(re.source, re.flags.replace('y', ''));
    const t0 = now();
    try {
      sample.replace(local, '');
    } catch {
      /* bỏ qua */
    }
    worst = Math.max(worst, now() - t0);
    if (worst > 50) break;
  }
  return worst;
}

/* ================================================================== */
/* Sửa tự động                                                          */
/* ================================================================== */

/** Thêm "@@always_enabled" ngay dưới khối decorator. null nếu không áp dụng. */
export function addAlwaysEnabled(content) {
  const text = String(content ?? '');
  const header = parseDecoratorHeader(text);
  if (!header.decorators.some((d) => SPECIAL_DECORATORS.includes(d.name))) return null;
  if (header.decorators.some((d) => d.name === 'always_enabled')) return null;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const firstSpecial = header.decorators.find((d) => SPECIAL_DECORATORS.includes(d.name));
  lines.splice(firstSpecial.line, 0, '@@always_enabled');
  return lines.join(nl);
}

const SAFE_KINDS = ['always_enabled', 'world_link', 'initvar_disable'];

/** Sửa an toàn theo loại, quét cả card. Trả về [{ kind, entryId?, comment? }] */
export function applySafeFixes(cardState, kinds = SAFE_KINDS, onlyEntryId = null) {
  const changes = [];
  const data = cardState?.data;
  if (!data) return changes;
  const entries = data.character_book?.entries || [];
  const wanted = (e) => onlyEntryId === null || String(e.id) === String(onlyEntryId);
  if (kinds.includes('always_enabled')) {
    for (const e of entries.filter(wanted)) {
      const next = addAlwaysEnabled(e.content);
      if (next === null) continue;
      e.content = next;
      changes.push({ kind: 'always_enabled', entryId: e.id, comment: e.comment });
    }
  }
  if (kinds.includes('world_link') && data.character_book?.name && data.extensions?.world !== data.character_book.name) {
    data.extensions = data.extensions || {};
    data.extensions.world = data.character_book.name;
    changes.push({ kind: 'world_link' });
  }
  if (kinds.includes('initvar_disable')) {
    for (const e of entries.filter(wanted)) {
      if (!String(e.comment || '').toLowerCase().includes('[initvar]') || !e.enabled) continue;
      e.enabled = false;
      changes.push({ kind: 'initvar_disable', entryId: e.id, comment: e.comment });
    }
  }
  return changes;
}

/**
 * Áp dụng các sửa lỗi gắn trong danh sách lỗi QA (bấm "Sửa" ở từng lỗi, hoặc "Sửa nhanh tất cả").
 * Chỉ thay đúng đoạn đã soi; nội dung đã đổi khác thì bỏ qua.
 * @returns {{ applied: number, skipped: number, undo: () => void }}
 */
export function applyIssueFixes(cardState, issues) {
  const data = cardState?.data;
  let applied = 0;
  let skipped = 0;
  const undos = [];
  const undo = () => undos.splice(0).reverse().forEach((fn) => fn());
  if (!data) return { applied, skipped, undo };
  const edits = new Map();
  for (const issue of issues) {
    for (const { fix } of issue.occurrences || []) {
      if (!fix) continue;
      if (fix.kind === 'replace') {
        const key = `${fix.owner}|${fix.index}|${fix.field ?? ''}`;
        if (!edits.has(key)) edits.set(key, []);
        if (!edits.get(key).some((f) => f.offset === fix.offset)) edits.get(key).push(fix);
      } else {
        const world = data.extensions?.world;
        const before = (data.character_book?.entries || []).map((e) => [e, e.content, e.enabled]);
        const n = applySafeFixes(cardState, [fix.kind], fix.entryId ?? null).length;
        if (!n) continue;
        applied += n;
        undos.push(() => {
          if (fix.kind === 'world_link') data.extensions.world = world;
          for (const [e, content, enabled] of before) Object.assign(e, fix.kind === 'initvar_disable' ? { enabled } : fix.kind === 'always_enabled' ? { content } : {});
        });
      }
    }
  }
  const scripts = [...flattenScripts(data.extensions?.tavern_helper?.scripts)];
  for (const group of edits.values()) {
    const f0 = group[0];
    const slot = editableText(data, scripts, f0);
    if (!slot) {
      skipped += group.length;
      continue;
    }
    const original = slot.get();
    let text = original;
    for (const f of [...group].sort((a, b) => b.offset - a.offset)) {
      if (text.slice(f.offset, f.offset + f.expect.length) !== f.expect) {
        skipped++;
        continue;
      }
      text = text.slice(0, f.offset) + f.text + text.slice(f.offset + f.expect.length);
      applied++;
    }
    if (text === original) continue;
    slot.set(text);
    undos.push(() => slot.set(original));
  }
  return { applied, skipped, undo };
}

function* flattenScripts(tree) {
  for (const s of tree || []) {
    if (!s || typeof s !== 'object') continue;
    if (s.type === 'folder' || (Array.isArray(s.scripts) && s.content === undefined)) yield* flattenScripts(s.scripts);
    else yield s;
  }
}

function editableText(data, scripts, fix) {
  const slot = (obj, key) => (obj ? { get: () => String(obj[key] ?? ''), set: (v) => (obj[key] = v) } : null);
  if (fix.owner === 'entry') return slot(data.character_book?.entries?.[fix.index], 'content');
  if (fix.owner === 'script') return slot(scripts[fix.index], 'content');
  if (fix.owner === 'regex') return slot(data.extensions?.regex_scripts?.[fix.index], 'replaceString');
  const m = String(fix.field || '').match(/^data\.(first_mes|alternate_greetings\[(\d+)\])$/);
  if (m) return m[2] !== undefined ? slot(data.alternate_greetings, Number(m[2])) : slot(data, 'first_mes');
  return null;
}

/* ================================================================== */
/* Báo cáo Markdown                                                     */
/* ================================================================== */

const oneLine = (x) => `${x.pre}${x.hit}${x.post}`.replace(/\s+/g, ' ').trim();

export function formatQaMarkdownReport(cardState, qa, { minSeverity = 'INFO' } = {}) {
  const shown = (i) => SEV_RANK[i.severity] <= SEV_RANK[minSeverity];
  const d = cardState?.data || {};
  const c = qa.counts;
  const lines = [`# Báo cáo QA — ${d.name || 'Card'}`, ''];
  lines.push(`**Kết quả: ${qa.passed ? 'ĐẠT' : 'CẦN SỬA'}** — BLOCKER ${c.BLOCKER} · MAJOR ${c.MAJOR} · MINOR ${c.MINOR} · gợi ý ${c.INFO}`, '');
  for (const a of qa.archText || []) lines.push(`- ${a.label}: ${a.value}`);
  lines.push(`- Quy mô: ${qa.stats?.entries ?? '?'} mục Worldbook (${qa.stats?.ejsEntries ?? '?'} EJS) · ${qa.stats?.scripts ?? '?'} script · ${qa.stats?.regex ?? '?'} regex`);
  lines.push('- Phạm vi: kiểm tra tĩnh trên file card, chưa chạy thật trong SillyTavern.', '');
  for (const cat of QA_CATEGORIES) {
    if (cat.id === 'W') continue;
    const found = (qa.byCategory?.[cat.id] || []).filter((i) => i.severity !== 'INFO' && shown(i));
    lines.push(`## ${cat.title}`);
    if (!found.length) {
      lines.push(cat.id === 'X' ? '[Bổ sung] Không phát hiện lỗi.' : `[Hạng mục ${cat.id}] Không phát hiện lỗi.`, '');
      continue;
    }
    for (const i of found) {
      const where = i.occurrences.map((o) => o.location).filter(Boolean);
      lines.push(`* **[${i.severity}] [Hạng mục ${cat.id}]** ${i.title}`);
      lines.push(`* **[Vị trí]**: ${where.slice(0, 6).join('; ') || '—'}${where.length > 6 ? ` … và ${where.length - 6} chỗ khác` : ''}`);
      lines.push(`* **[Mô tả lỗi]**: ${i.detail}${i.excerpt ? ` Trích: \`${oneLine(i.excerpt).replace(/`/g, "'")}\`` : ''}`);
      lines.push(`* **[Đề xuất sửa]**: ${i.suggestion || '—'}`, '');
    }
  }
  const info = qa.issues.filter((i) => i.severity === 'INFO' && shown(i));
  if (info.length) {
    lines.push('## Phụ lục — Gợi ý (không tính là lỗi)');
    for (const i of info) lines.push(`- [${i.categoryLabel}] ${i.title}${i.location ? ` — ${i.location}${i.occurrences.length > 1 ? ` (+${i.occurrences.length - 1})` : ''}` : ''}: ${i.detail}`);
    lines.push('');
  }
  return lines.join('\n');
}
