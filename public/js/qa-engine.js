/**
 * SillyTavern Technical QA Audit Engine — Hạng mục 0..7 theo card/QA.md
 *
 * Nguồn quy tắc:
 *  - card/QA.md (định nghĩa nguồn dữ liệu + 8 hạng mục + format báo cáo)
 *  - card/EJS_MVU_ALWAYS_ENABLED_HOTFIX_GUIDE_2026-09-03.md
 *  - card/Hướng dẫn thực chiến EJS phiên bản ZOD 2026.md, card/Hướng dẫn MVU_ZOD.md
 *  - skill/skills/st-qa-and-debugging (mức độ CRITICAL / MAJOR / MINOR)
 *  - Hành vi thật của MagVarUpdate 4.8.x (initvar, JSONPatch)
 *
 * Mỗi lỗi: { category: 0..7 | 'X', code, severity, title, detail, location, suggestion, target, fix? }
 * Quy tắc "chỉ báo lỗi đã xác nhận": các phát hiện mang tính gợi ý luôn để MINOR
 * và được tách khỏi kết luận PASS / CẦN SỬA.
 */

import { thScriptList, thScriptEntries, analyzeThScripts, thScriptsSignature } from './th-scripts.js';
import { initializeVariablesFromCard, buildFourWayReconciliation } from './variable-engine.js';
import { lintEjsEntryCached, isEjsContent, extractWorldInfoRefs, extractVarRefs, SPECIAL_DECORATORS, parseDecoratorHeader } from './ejs-lint.js';
import { resolveSchemaPath } from './schema-parser.js';
import { maskNonCode, checkJsSyntax, extractStringLiterals, fuzzyKey, lineOf } from './js-scan.js';
import { estimateTokens, parseSTRegex, splitPath } from './utils.js';

export const QA_CATEGORIES = [
  { id: 0, short: 'QA 0 · Cắt xén', title: 'Hạng mục 0 — TRUNCATION (Cắt xén nội dung)' },
  { id: 1, short: 'QA 1 · Ngôn ngữ', title: 'Hạng mục 1 — LỖI NGÔN NGỮ' },
  { id: 2, short: 'QA 2 · Tên biến', title: 'Hạng mục 2 — TÊN BIẾN: SCHEMA vs RULES vs INITVAR' },
  { id: 3, short: 'QA 3 · Enum', title: 'Hạng mục 3 — GIÁ TRỊ ENUM: SCHEMA vs RULES vs INITVAR vs WB' },
  { id: 4, short: 'QA 4 · getvar/getwi', title: 'Hạng mục 4 — GETVAR/GETWI: KEY PATH VÀ COMMENT LOOKUP' },
  { id: 5, short: 'QA 5 · EJS/Macro', title: 'Hạng mục 5 — TEMPLATE LOGIC (EJS / MACROS)' },
  { id: 6, short: 'QA 6 · Script/YAML', title: 'Hạng mục 6 — JAVASCRIPT: TAVERN_HELPER SCRIPTS' },
  { id: 7, short: 'QA 7 · Logic lớn', title: 'Hạng mục 7 — LỖI LOGIC LỚN' },
  { id: 'X', short: 'Bổ sung', title: 'Bổ sung (ngoài QA.md) — Cấu trúc card, Regex, Ngân sách token' },
];

const CJK_RE = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]/;
const CJK_RE_G = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]+/g;

const entryLoc = (e, line) => `Entry #${e.id} "${e.comment || '(không có comment)'}"${line ? ` · dòng ${line}` : ''}`;
const scriptLoc = (s, idx, line) => `Script #${idx} "${s.name || 'Unnamed'}"${line ? ` · dòng ${line}` : ''}`;
const regexLoc = (r, idx) => `Regex #${idx} "${r.scriptName || 'Unnamed'}"`;

/* ================================================================== */
/* Main audit                                                          */
/* ================================================================== */

export function runFullQaAudit(cardState, liveStatData) {
  const issues = [];
  const data = cardState?.data || {};
  const book = data.character_book || { entries: [] };
  const entries = book.entries || [];
  const regexScripts = data.extensions?.regex_scripts || [];
  const thScripts = thScriptList(data.extensions?.tavern_helper?.scripts || []);
  const stats = { entries: entries.length, ejsEntries: 0, scripts: thScripts.length, regex: regexScripts.length, getwiCalls: 0, varRefs: 0 };

  const seenIssues = new Set();
  const push = (category, severity, code, title, detail, { location = null, suggestion = null, target = null, fix = null } = {}) => {
    const key = `${category}|${code}|${title}|${detail}|${location}`;
    if (seenIssues.has(key)) return;
    seenIssues.add(key);
    issues.push({ category, severity, code, title, detail, location, suggestion, target, fix });
  };

  const entryById = new Map(entries.map((e) => [String(e.id), e]));
  const commentIndex = new Map();
  for (const e of entries) {
    const c = e.comment || '';
    if (!commentIndex.has(c)) commentIndex.set(c, []);
    commentIndex.get(c).push(e);
  }

  /* ---------------------------------------------------------------- */
  /* Pre-computation                                                   */
  /* ---------------------------------------------------------------- */
  const initRes = initializeVariablesFromCard(cardState);
  const statData = liveStatData && Object.keys(liveStatData).length ? liveStatData : initRes.statData;
  const recon = buildFourWayReconciliation(cardState, initRes.statData);
  const schemaInfo = recon.schemaInfo;
  const tree = schemaInfo.treeConfident ? schemaInfo.tree : null;
  const topLevelKeys = new Set([...Object.keys(initRes.statData || {}), ...(tree ? [...tree.children.keys()] : [])]);

  const lints = new Map();
  for (const e of entries) {
    if (isEjsContent(e.content)) {
      lints.set(e.id, lintEjsEntryCached(e.content));
      stats.ejsEntries++;
    }
  }

  /* ---------------------------------------------------------------- */
  /* QA 0 — TRUNCATION                                                 */
  /* ---------------------------------------------------------------- */
  const textFields = [
    ['data.description', data.description],
    ['data.personality', data.personality],
    ['data.scenario', data.scenario],
    ['data.first_mes', data.first_mes],
    ['data.mes_example', data.mes_example],
    ['data.system_prompt', data.system_prompt],
    ['data.post_history_instructions', data.post_history_instructions],
    ...(data.alternate_greetings || []).map((g, i) => [`data.alternate_greetings[${i}]`, g]),
  ];
  for (const [label, text] of textFields) {
    for (const t of findTruncation(text)) {
      push(0, 'MAJOR', 'TRUNC_FIELD', `Nội dung có dấu hiệu bị cắt cụt trong ${label}`, t.message, { location: label, suggestion: t.suggestion, target: { type: 'meta' } });
    }
  }
  for (const e of entries) {
    const lint = lints.get(e.id);
    const truncs = findTruncation(e.content, { skipEjs: Boolean(lint) });
    for (const t of truncs) {
      push(0, 'MAJOR', 'TRUNC_ENTRY', `Entry "${e.comment}" có dấu hiệu bị cắt cụt`, t.message, { location: entryLoc(e, t.line), suggestion: t.suggestion, target: { type: 'entry', id: e.id } });
    }
    if (lint) {
      for (const li of lint.issues.filter((i) => i.rule === '5a' && /không có "%>" đóng/.test(i.message))) {
        push(0, 'CRITICAL', 'TRUNC_EJS', `Khối EJS bị cắt cụt trong "${e.comment}"`, li.message, { location: entryLoc(e, li.line), suggestion: li.suggestion, target: { type: 'entry', id: e.id } });
      }
    }
    const header = parseDecoratorHeader(e.content);
    if (header.decorators.some((d) => d.name === 'initial_variables')) {
      const body = header.bodyLines.join('\n').trim();
      if (body.startsWith('{') || body.startsWith('[')) {
        try {
          JSON.parse(body);
        } catch (err) {
          const truncated = /end of (JSON )?input|Unterminated/i.test(err.message);
          push(truncated ? 0 : 6, 'CRITICAL', 'INITIAL_VARS_JSON', `@@initial_variables trong "${e.comment}" không phải JSON hợp lệ`, `${err.message}`, { location: entryLoc(e), suggestion: 'Sửa JSON (đóng đủ ngoặc, bỏ dấu phẩy thừa).', target: { type: 'entry', id: e.id } });
        }
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* QA 1 — LANGUAGE (CJK sót)                                         */
  /* ---------------------------------------------------------------- */
  const cjkReport = (label, text, target, location) => {
    const hits = findCjk(text);
    if (!hits) return;
    push(1, 'MAJOR', 'CJK', `Sót ${hits.count} ký tự CJK chưa dịch trong ${label}`, `Ví dụ: ${hits.samples.map((s) => `"…${s}…"`).join(' · ')}${hits.ratio > 0.3 ? ` — khoảng ${Math.round(hits.ratio * 100)}% nội dung là CJK, có thể chưa dịch cả đoạn.` : ''}`, {
      location: location || label,
      suggestion: 'Dịch phần CJK sang tiếng Việt (giữ nguyên tên biến kỹ thuật, keys[], comment, enum cố ý).',
      target,
    });
  };
  for (const [label, text] of textFields) cjkReport(label, text, { type: 'meta' });
  cjkReport('data.extensions.depth_prompt.prompt', data.extensions?.depth_prompt?.prompt, { type: 'meta' });
  for (const e of entries) {
    const lint = lints.get(e.id);
    // In EJS entries only the plain text outside <% %> is prose; code strings may be intentional enum values.
    const prose = lint ? String(e.content || '').replace(/<%[\s\S]*?%>/g, ' ') : e.content;
    cjkReport(`Entry "${e.comment}"`, prose, { type: 'entry', id: e.id }, entryLoc(e));
  }
  thScripts.forEach((s, idx) => {
    if (isThirdPartyBundle(s.content)) return;
    const uiText = extractStringLiterals(s.content || '')
      .filter((l) => !/^https?:\/\//.test(l.value))
      .map((l) => l.value)
      .join('\n');
    cjkReport(`script "${s.name}" (chuỗi hiển thị)`, uiText, { type: 'scripts', id: s.id }, scriptLoc(s, idx));
  });
  regexScripts.forEach((r, idx) => {
    if (r.disabled) return;
    cjkReport(`regex "${r.scriptName}" (replaceString)`, stripHtmlCode(r.replaceString), { type: 'regex', id: r.id }, regexLoc(r, idx));
  });

  /* ---------------------------------------------------------------- */
  /* QA 2 / QA 4A — key names                                           */
  /* ---------------------------------------------------------------- */
  const failedPrefixes = new Set();
  const isUnderFailed = (p) => [...failedPrefixes].some((f) => p === f || p.startsWith(`${f}.`));
  for (const row of recon.rows) {
    if (row.status !== 'CASE_MISMATCH' && row.status !== 'NOT_IN_SCHEMA') continue;
    if (isUnderFailed(row.path)) continue;
    failedPrefixes.add(row.path);
    const onlyEjs = row.inEjs && !row.inInitvar && !row.inMvuRules;
    const where = [row.inInitvar && '[INITVAR]', row.inMvuRules && '[RULES/MVU]', row.inEjs && `EJS (${row.ejsEntries.slice(0, 3).join(', ')})`].filter(Boolean).join(' + ');
    const target = onlyEjs ? { type: 'entry', id: firstEntryIdByComment(commentIndex, row.ejsEntries[0]) } : row.inInitvar ? { type: 'entry', id: initRes.entryId } : { type: 'variables' };
    push(onlyEjs ? 4 : 2, row.severity, row.status, row.status === 'CASE_MISMATCH' ? `Tên biến lệch Schema: "${row.path}"` : `Biến "${row.path}" không có trong Schema`, row.note, {
      location: where,
      suggestion: row.suggestion ? `Đổi thành "${row.path.split('.').slice(0, -1).concat(row.suggestion).join('.')}" cho khớp Schema (hoặc sửa Schema).` : 'Thêm khóa vào Schema Zod hoặc xóa/đổi tên ở nguồn đang dùng.',
      target,
    });
  }
  for (const bad of recon.mvuRules.badStatDataPrefix) {
    push(2, 'CRITICAL', 'PATCH_PREFIX', `JSONPatch thừa tiền tố /stat_data trong "${bad.comment}"`, `Đường dẫn "${bad.path}" — gốc "/" của JSONPatch đã nằm trong stat_data, MVU sẽ ghi vào stat_data.stat_data.`, {
      location: bad.entryId !== undefined ? `Entry #${bad.entryId} "${bad.comment}"` : `Script "${bad.comment}"`,
      suggestion: `Đổi thành "${bad.path.replace(/^\/stat_data/, '') || '/'}".`,
      target: bad.entryId !== undefined ? { type: 'entry', id: bad.entryId } : { type: 'scripts' },
    });
  }

  /* ---------------------------------------------------------------- */
  /* QA 3 — enum values                                                */
  /* ---------------------------------------------------------------- */
  const enumAt = (dotPath) => {
    if (!tree) return schemaInfo.enums.get(String(dotPath).split('.').pop()) || null;
    const res = resolveSchemaPath(tree, splitPath(dotPath));
    return res.node?.kind === 'enum' ? res.node.values : null;
  };
  for (const row of recon.rows.filter((r) => r.status === 'ENUM_MISMATCH')) {
    push(3, 'MAJOR', 'ENUM_INITVAR', `[INITVAR] "${row.path}" = "${row.value}" ngoài enum`, row.note, {
      location: `[INITVAR] ${initRes.entryComment || ''}`,
      suggestion: `Dùng một trong: ${row.enumValues.map((v) => `"${v}"`).join(', ')}.`,
      target: { type: 'entry', id: initRes.entryId },
    });
  }
  for (const ref of recon.mvuRules.pathRefs) {
    if (typeof ref.value !== 'string' || ref.op !== 'replace') continue;
    const vals = enumAt(ref.path);
    if (vals && !vals.includes(ref.value)) {
      push(3, 'MAJOR', 'ENUM_RULES', `[RULES/MVU] gán "${ref.path}" = "${ref.value}" ngoài enum`, `Enum hợp lệ: [${vals.join(', ')}].`, {
        location: ref.entryId !== undefined ? `Entry #${ref.entryId} "${ref.comment}"` : `Script "${ref.comment}"`,
        suggestion: `Đổi giá trị thành một trong: ${vals.map((v) => `"${v}"`).join(', ')}.`,
        target: ref.entryId !== undefined ? { type: 'entry', id: ref.entryId } : { type: 'scripts' },
      });
    }
  }
  if (tree || schemaInfo.enums.size) {
    for (const e of entries) {
      const lint = lints.get(e.id);
      if (!lint) continue;
      const js = lint.compiled.blocks.map((b) => b.js).join('\n;\n');
      for (const cmp of extractEnumComparisons(js)) {
        if (!cmp.path.startsWith('stat_data.')) continue;
        const vals = enumAt(cmp.path.slice('stat_data.'.length));
        if (vals && !vals.includes(cmp.value)) {
          push(3, 'MAJOR', 'ENUM_WB', `Điều kiện EJS so sánh "${cmp.path}" với "${cmp.value}" (ngoài enum)`, `Nhánh này không bao giờ khớp. Enum hợp lệ: [${vals.join(', ')}].`, {
            location: entryLoc(e),
            suggestion: nearestEnum(cmp.value, vals) ? `Có thể ý là "${nearestEnum(cmp.value, vals)}".` : `Dùng một trong: ${vals.map((v) => `"${v}"`).join(', ')}.`,
            target: { type: 'entry', id: e.id },
          });
        }
      }
    }
    const regexAndScripts = [
      ...regexScripts.filter((r) => !r.disabled).map((r, i) => ({ text: r.replaceString || '', loc: regexLoc(r, i), target: { type: 'regex', id: r.id } })),
      ...thScripts.map((s, i) => ({ text: s.content || '', loc: scriptLoc(s, i), target: { type: 'scripts', id: s.id } })),
    ];
    for (const src of regexAndScripts) {
      for (const set of extractLiteralSets(src.text)) {
        const vals = enumAt(set.path);
        if (vals && typeof set.value === 'string' && !vals.includes(set.value)) {
          push(3, 'MAJOR', 'ENUM_REGEX', `Gán "${set.path}" = "${set.value}" ngoài enum`, `Enum hợp lệ: [${vals.join(', ')}].`, { location: src.loc, suggestion: `Dùng một trong: ${vals.map((v) => `"${v}"`).join(', ')}.`, target: src.target });
        }
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* QA 4 — getvar path prefix & getwi lookup                           */
  /* ---------------------------------------------------------------- */
  // A path both written and read without prefix is a self-consistent chat variable, not a typo.
  const WRITE_FNS = new Set(['setvar', 'incvar', 'decvar', 'insvar', 'delvar', 'patchVariables', 'setLocalVar', 'setGlobalVar']);
  const unprefixedWrites = new Set(recon.noPrefix.filter((r) => WRITE_FNS.has(r.fn)).map((r) => r.path));
  const unprefixedReads = new Set(recon.noPrefix.filter((r) => !WRITE_FNS.has(r.fn)).map((r) => r.path));
  for (const r of recon.noPrefix) {
    const first = splitPath(r.path)[0];
    if (!topLevelKeys.has(first) || r.fn === 'macro') continue;
    if (unprefixedWrites.has(r.path) && unprefixedReads.has(r.path)) continue;
    stats.varRefs++;
    push(4, 'CRITICAL', 'GETVAR_PREFIX', `${r.fn}('${r.path}') thiếu tiền tố "stat_data."`, `"${first}" là biến MVU nằm trong stat_data — đọc thiếu tiền tố sẽ luôn trả về undefined/defaults.`, {
      location: `Entry #${r.entryId} "${r.comment}"${r.line ? ` · dòng ${r.line}` : ''}`,
      suggestion: `Viết ${r.fn}('stat_data.${r.path}'…).`,
      target: { type: 'entry', id: r.entryId },
    });
  }

  const wiRefs = [];
  for (const e of entries) {
    const lint = lints.get(e.id);
    if (lint) lint.wiRefs.forEach((w) => wiRefs.push({ ...w, from: entryLoc(e, w.line), target: { type: 'entry', id: e.id }, srcComment: e.comment }));
  }
  thScripts.forEach((s, idx) => {
    if (isThirdPartyBundle(s.content) || !/getwi|activewi/.test(s.content || '')) return;
    extractWorldInfoRefs(s.content).forEach((w) => wiRefs.push({ ...w, from: scriptLoc(s, idx), target: { type: 'scripts', id: s.id } }));
  });
  regexScripts.forEach((r, idx) => {
    if (r.disabled || !/getwi|activewi/.test(r.replaceString || '')) return;
    extractWorldInfoRefs(r.replaceString).forEach((w) => wiRefs.push({ ...w, from: regexLoc(r, idx), target: { type: 'regex', id: r.id } }));
  });
  stats.getwiCalls = wiRefs.length;

  const ownBook = book.name || data.extensions?.world || '';
  const pulled = new Set();
  let dynamicLookups = 0;
  for (const w of wiRefs) {
    if (w.kind === 'dynamic') {
      dynamicLookups++;
      continue;
    }
    if (w.book && typeof w.book === 'string' && ownBook && w.book !== ownBook && !/^(charLoreBook|null|undefined)$/.test(w.book)) {
      continue; // other lorebook — cannot verify here
    }
    if (w.kind === 'uid') {
      if (entryById.has(String(w.title))) pulled.add(entryById.get(String(w.title)).comment);
      else push(4, 'CRITICAL', 'GETWI_UID', `${w.fn}(${w.title}) — không có entry uid ${w.title}`, 'Không tìm thấy entry có id/uid này trong Worldbook.', { location: w.from, target: w.target });
      continue;
    }
    if (w.kind === 'regex') {
      try {
        const re = parseSTRegex(w.title);
        const hits = entries.filter((e) => re.test(e.comment || ''));
        hits.forEach((h) => pulled.add(h.comment));
        if (!hits.length) push(4, 'MAJOR', 'GETWI_REGEX', `${w.fn}(${w.title}) không khớp comment nào`, 'Biểu thức chính quy không khớp comment của entry nào.', { location: w.from, target: w.target });
      } catch {
        /* invalid regex — reported by syntax check */
      }
      continue;
    }
    const title = w.title;
    if (commentIndex.has(title)) {
      pulled.add(title);
      continue;
    }
    const ci = entries.find((e) => (e.comment || '').toLowerCase() === String(title).toLowerCase());
    const fz = ci ? null : entries.find((e) => fuzzyKey(e.comment) === fuzzyKey(title));
    push(4, 'CRITICAL', 'GETWI_MISS', `${w.fn}("${title}") không khớp comment entry nào`, ci ? `Tên thật là "${ci.comment}" — lookup phân biệt hoa-thường.` : fz ? `Gần giống entry "${fz.comment}" (lệch dấu/khoảng trắng/gạch dưới).` : 'Không có entry nào có comment trùng khớp chính xác. Lưu ý: getwi tra theo comment, KHÔNG theo keys[].', {
      location: w.from,
      suggestion: ci || fz ? `Đổi chuỗi thành "${(ci || fz).comment}".` : 'Sửa chuỗi trong lời gọi cho trùng khớp chính xác comment của entry đích.',
      target: w.target,
    });
  }

  // EJS refs in regex replaceString inline scripts (QA 4A also covers regex)
  regexScripts.forEach((r, idx) => {
    if (r.disabled) return;
    const scriptsInHtml = [...String(r.replaceString || '').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
    if (!scriptsInHtml || !tree) return;
    for (const ref of extractVarRefs(scriptsInHtml)) {
      if (!ref.path || !ref.path.startsWith('stat_data.')) continue;
      const res = resolveSchemaPath(tree, splitPath(ref.path.slice(10)));
      if (res.status === 'mismatch' || res.status === 'missing') {
        push(4, res.status === 'mismatch' ? 'CRITICAL' : 'MAJOR', 'REGEX_PATH', `Regex UI đọc "${ref.path}" không có trong Schema`, res.suggestion ? `Gần giống khóa Schema "${res.suggestion}".` : `Khóa "${splitPath(ref.path.slice(10))[res.failedAt]}" không tồn tại trong Schema.`, {
          location: regexLoc(r, idx),
          target: { type: 'regex', id: r.id },
        });
      }
    }
  });

  /* ---------------------------------------------------------------- */
  /* QA 5 — template logic (EJS / macros)                              */
  /* ---------------------------------------------------------------- */
  const declOwners = new Map();
  for (const e of entries) {
    const lint = lints.get(e.id);
    if (!lint) {
      checkMacroBalance(e, push);
      continue;
    }
    for (const li of lint.issues) {
      if (li.rule === '5a' && /không có "%>" đóng/.test(li.message)) continue; // reported in QA 0
      const category = li.rule === '7c' ? 7 : 5;
      const fix = li.fixable === 'always_enabled' ? { kind: 'always_enabled', entryId: e.id } : null;
      push(category, li.severity, `EJS_${li.rule}`, `${ruleTitle(li.rule)} — "${e.comment}"`, li.message, { location: entryLoc(e, li.line), suggestion: li.suggestion || null, target: { type: 'entry', id: e.id }, fix });
    }
    checkMacroBalance(e, push);
    if (e.enabled || SPECIAL_DECORATORS.some((d) => lint.decorators.includes(d))) {
      for (const name of lint.topDecls) {
        if (!declOwners.has(name)) declOwners.set(name, []);
        declOwners.get(name).push(e);
      }
    }
  }
  for (const [name, owners] of declOwners) {
    if (owners.length < 2) continue;
    push(5, 'MINOR', 'EJS_DUP_DECL', `Biến "${name}" khai báo let/const cấp cao ở ${owners.length} entry`, `Các entry: ${owners.slice(0, 4).map((o) => `"${o.comment}"`).join(', ')}. Nếu chạy chung phạm vi sẽ lỗi "Identifier '${name}' has already been declared".`, {
      location: entryLoc(owners[1]),
      suggestion: `Dùng "if (typeof ${name} === 'undefined') var ${name} = …" hoặc thêm @@private.`,
      target: { type: 'entry', id: owners[1].id },
    });
  }

  /* ---------------------------------------------------------------- */
  /* QA 6 — TavernHelper scripts + YAML [initvar]                      */
  /* ---------------------------------------------------------------- */
  thScripts.forEach((s, idx) => {
    const code = String(s.content || '');
    if (!code.trim() || isThirdPartyBundle(code)) return;
    const err = checkScriptSyntax(code);
    if (err) {
      const truncated = /end of input/i.test(err);
      push(truncated ? 0 : 6, 'CRITICAL', truncated ? 'TRUNC_SCRIPT' : 'SCRIPT_SYNTAX', `${truncated ? 'Script bị cắt cụt' : 'Lỗi cú pháp JavaScript'}: "${s.name}"`, err, {
        location: scriptLoc(s, idx),
        suggestion: truncated ? 'Script kết thúc giữa chừng — khôi phục phần bị mất từ bản gốc.' : 'Sửa cú pháp; script lỗi sẽ không chạy và mọi tính năng phụ thuộc (schema, UI) đều chết.',
        target: { type: 'scripts', id: s.id },
      });
    }
    if (/\bgetAllVariables\s*\(/.test(maskNonCode(code))) {
      push(6, 'MINOR', 'GET_ALL_VARS', `Script "${s.name}" dùng getAllVariables()`, 'Trộn mọi scope biến; nên dùng getVariables({ type: "message" }) hoặc Mvu.getMvuData().', { location: scriptLoc(s, idx), target: { type: 'scripts', id: s.id } });
    }
    if (tree) {
      for (const w of extractScriptWrites(code)) {
        const res = resolveSchemaPath(tree, splitPath(w.path));
        if (res.status === 'missing' || res.status === 'mismatch') {
          push(6, 'MAJOR', 'VIRTUAL_DATA', `Script ghi biến ảo "stat_data.${w.path}"`, `Khóa "${splitPath(w.path)[res.failedAt]}" không có trong Schema — Zod sẽ strip, dữ liệu biến mất sau lần validate kế tiếp.${res.suggestion ? ` Gần giống "${res.suggestion}".` : ''}`, {
            location: scriptLoc(s, idx, lineOf(code, w.index)),
            target: { type: 'scripts', id: s.id },
          });
        }
      }
    }
  });
  for (const si of schemaInfo.issues) {
    const idx = thScripts.findIndex((s) => s.id === si.scriptId);
    push(6, si.severity, si.rule, `${si.rule === 'ARROW_THIS' ? 'Mất context this' : 'Schema Zod'}: "${si.scriptName}"`, si.message, { location: idx >= 0 ? scriptLoc(thScripts[idx], idx) : si.scriptName, suggestion: si.suggestion, target: { type: 'scripts', id: si.scriptId } });
  }
  for (const w of initRes.warnings) {
    const target = w.entryId !== null && w.entryId !== undefined ? { type: 'entry', id: w.entryId } : { type: 'variables' };
    const e = target.type === 'entry' ? entryById.get(String(w.entryId)) : null;
    const loc = e ? entryLoc(e, w.line) : '[INITVAR]';
    if (w.type === 'YAML_COLON_TRAP') push(6, 'CRITICAL', w.type, 'YAML Colon Trap trong [initvar]', w.message, { location: loc, suggestion: 'Bọc giá trị trong dấu nháy kép: key: "giá trị: có dấu hai chấm".', target });
    else if (w.type === 'INITVAR_ENABLED') push(6, 'CRITICAL', w.type, 'Entry [initvar] đang bật', w.message, { location: loc, suggestion: 'Đặt enabled: false (tắt entry).', target, fix: { kind: 'initvar_disable', entryId: w.entryId } });
    else if (w.type === 'INITVAR_NOT_DETECTED') push(6, 'CRITICAL', w.type, 'Biến khởi tạo không được MVU nhận', w.message, { location: loc, suggestion: 'Đổi comment thành "[initvar]Tên…" và đặt enabled: false.', target });
    else if (w.type === 'INITVAR_STAT_DATA_WRAPPER') push(6, 'MAJOR', w.type, 'Bọc thừa "stat_data:" trong [initvar]', w.message, { location: loc, target });
    else if (w.type === 'YAML_TAB_INDENT') push(6, 'MAJOR', w.type, 'YAML [initvar] thụt lề bằng Tab', w.message, { location: loc, suggestion: 'Thay Tab bằng 2 dấu cách.', target });
    else if (w.type === 'INITVAR_EMPTY') push(6, 'MAJOR', w.type, 'Entry [initvar] rỗng', w.message, { location: loc, target });
  }
  for (const err of initRes.errors) {
    const e = err.entryId !== null && err.entryId !== undefined ? entryById.get(String(err.entryId)) : null;
    push(6, 'CRITICAL', 'YAML_PARSE', 'Lỗi parse YAML [initvar]', err.message, { location: e ? entryLoc(e, err.line) : '[INITVAR]', suggestion: 'Sửa cú pháp YAML (thụt lề 2 dấu cách, bọc nháy chuỗi có ký tự đặc biệt).', target: e ? { type: 'entry', id: e.id } : { type: 'variables' } });
  }

  /* ---------------------------------------------------------------- */
  /* QA 6b — Tavern Helper: API thật của extension + chạy thử script     */
  /* ---------------------------------------------------------------- */
  const thTree = data.extensions?.tavern_helper?.scripts || [];
  const thPos = (sc) => thScripts.indexOf(sc);
  for (const fnd of analyzeThScripts(thTree)) {
    push(6, fnd.severity, fnd.code, fnd.title, fnd.detail, {
      location: fnd.script ? scriptLoc(fnd.script, thPos(fnd.script), fnd.line) : 'Tavern Helper',
      suggestion: fnd.suggestion,
      target: fnd.script ? { type: 'scripts', id: fnd.script.id } : { type: 'scripts' },
    });
  }
  const thEntries = thScriptEntries(thTree);
  const schemaOwners = thEntries.filter((e) => /registerMvuSchema\s*\(/.test(e.script.content || ''));
  if (schemaOwners.length && !schemaOwners.some((e) => e.active)) {
    const e0 = schemaOwners[0];
    push(6, 'MAJOR', 'TH_SCHEMA_SCRIPT_OFF', `Script đăng ký Schema "${e0.script.name}" đang tắt`, `Script gọi registerMvuSchema nhưng đang tắt${e0.folder ? ` (hoặc nằm trong thư mục "${e0.folder}" đang tắt)` : ''} — MVU sẽ không có schema để validate biến.`, { location: scriptLoc(e0.script, thPos(e0.script)), suggestion: 'Bật script (và thư mục chứa nó) trong Tavern Helper.', target: { type: 'scripts', id: e0.script.id } });
  }
  const rt = cardState?.thRuntime;
  if (rt && rt.signature === thScriptsSignature(thTree)) {
    const staticSyntax = new Set(issues.filter((i) => i.code === 'SCRIPT_SYNTAX' || i.code === 'TRUNC_SCRIPT').map((i) => i.target?.id));
    for (const r of rt.scripts || []) {
      if (!r) continue;
      const sc = thScripts.find((x) => (x.id ?? null) === r.id) || null;
      const loc = (line) => (sc ? scriptLoc(sc, thPos(sc), line) : r.name);
      const target = { type: 'scripts', id: r.id };
      for (const e of r.errors || []) {
        if (e.kind === 'sandbox') continue;
        if (e.kind === 'syntax') {
          if (!staticSyntax.has(r.id)) push(6, 'CRITICAL', 'TH_RUN_SYNTAX', `Script "${r.name}" lỗi cú pháp khi chạy`, e.message, { location: loc(e.line), suggestion: 'Script lỗi cú pháp sẽ không chạy chút nào trong Tavern Helper.', target });
        } else if (e.kind === 'undefined') {
          push(6, 'MAJOR', 'TH_UNDEFINED_GLOBAL', `Script "${r.name}" dùng "${e.ref}" nhưng không có ở đâu`, `${e.message} — Tavern Helper ${rt.version} không cung cấp tên này và script cũng không tự khai báo/import.`, { location: loc(e.line), suggestion: 'Kiểm tra gõ sai tên, thiếu import, hoặc biến do script khác tạo (khi đó dùng initializeGlobal / waitGlobalInitialized).', target });
        } else if (e.kind === 'network') {
          push(6, 'INFO', 'TH_RUN_NETWORK', `Script "${r.name}" không tải được thư viện ngoài khi chạy thử`, e.message, { location: loc(e.line), suggestion: 'Kiểm tra mạng / đường dẫn import (jsdelivr…). Trong ST thiếu mạng script cũng sẽ hỏng y như vậy.', target });
        } else {
          push(6, 'MINOR', 'TH_RUN_ERROR', `Script "${r.name}" báo lỗi khi chạy thử`, `${e.name || 'Error'}: ${e.message}`, { location: loc(e.line), suggestion: 'Chạy thử dùng chat giả (chỉ có first_mes + [initvar]); nếu lỗi nằm ở đoạn đọc chat/DOM của ST thì có thể chỉ do giả lập — còn lại nên sửa.', target });
        }
      }
    }
    const sch = rt.schema;
    if (sch && sch.ok === false) {
      for (const iss of (sch.issues || []).slice(0, 25)) {
        push(6, 'CRITICAL', 'ZOD_INITVAR_INVALID', `[initvar] không qua Schema Zod thật: ${iss.path ? `stat_data.${iss.path}` : '(gốc)'}`, `${iss.message}${iss.code ? ` (${iss.code})` : ''} — kết quả chạy schema thật của script "${sch.scriptName}" với dữ liệu [initvar].`, { location: '[INITVAR]', suggestion: 'Sửa giá trị trong [initvar] cho khớp schema (kiểu, enum, min/max), nếu không MVU sẽ báo lỗi hoặc thay bằng giá trị mặc định.', target: { type: 'variables' } });
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* QA 7 — major logic                                                */
  /* ---------------------------------------------------------------- */
  const referencedTitles = new Set(pulled);
  for (const [comment, list] of commentIndex) {
    if (comment.trim() === '') {
      for (const e of list) {
        push(7, e.enabled ? 'MINOR' : 'MAJOR', 'EMPTY_COMMENT', `Entry #${e.id} không có comment`, e.enabled ? 'Entry không có tên nên không thể gọi bằng getwi() và khó quản lý.' : 'Entry đang tắt và không có comment → không có cách nào gọi tới (getwi tra theo comment).', { location: entryLoc(e), suggestion: 'Đặt comment duy nhất, mô tả rõ nội dung.', target: { type: 'entry', id: e.id } });
      }
      continue;
    }
    if (list.length > 1) {
      const isCalled = referencedTitles.has(comment);
      push(7, isCalled ? 'MAJOR' : 'MINOR', 'DUP_COMMENT', `Trùng comment "${comment}" (${list.length} entry)`, `${isCalled ? 'Comment này đang được getwi() gọi — lookup chỉ lấy một entry, entry còn lại bị bỏ qua.' : 'Trùng tên khiến getwi() (nếu dùng sau này) trỏ sai mục tiêu.'} IDs: ${list.map((x) => x.id).join(', ')}.`, {
        location: list.map((x) => `#${x.id}`).join(', '),
        suggestion: 'Đổi comment để mỗi entry có tên duy nhất.',
        target: { type: 'entry', id: list[1].id },
      });
    }
  }
  for (const title of referencedTitles) {
    for (const e of commentIndex.get(title) || []) {
      if (!e.enabled && !String(e.content || '').trim()) {
        push(7, 'MAJOR', 'GETWI_EMPTY_TARGET', `getwi() gọi entry tắt nhưng rỗng: "${title}"`, 'Entry đích đang enabled: false và không có nội dung — lời gọi không đưa gì vào prompt.', { location: entryLoc(e), suggestion: 'Điền nội dung cho entry hoặc bỏ lời gọi.', target: { type: 'entry', id: e.id } });
      }
      if (e.enabled && (e.constant || (e.keys || []).some((k) => String(k).trim()))) {
        push(7, 'MINOR', 'GETWI_DOUBLE', `Entry "${title}" vừa được getwi() gọi vừa tự kích hoạt`, `Entry đang bật${e.constant ? ' + constant' : ' và có keys'} nên có thể bị chèn 2 lần (một lần bởi World Info, một lần bởi EJS).`, { location: entryLoc(e), suggestion: 'Nếu chỉ tải động qua getwi(), đặt enabled: false.', target: { type: 'entry', id: e.id } });
      }
    }
  }
  for (const row of recon.rows.filter((r) => r.status === 'RUNTIME_UNDEFINED')) {
    push(7, row.severity, 'RUNTIME_UNDEFINED', `Biến "stat_data.${row.path}" có thể undefined khi chạy`, row.note, {
      location: `EJS: ${row.ejsEntries.slice(0, 3).join(', ')}`,
      suggestion: `Thêm vào [initvar] hoặc dùng getvar('stat_data.${row.path}', { defaults: … }).`,
      target: { type: 'entry', id: firstEntryIdByComment(commentIndex, row.ejsEntries[0]) },
    });
  }
  for (const e of entries) {
    const stages = [...String(e.content || '').matchAll(/\[STAGE\s+(\d+)\]/gi)].map((m) => Number(m[1]));
    if (stages.length > 1) {
      const sorted = [...new Set(stages)].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i] - sorted[i - 1] > 1) {
          push(7, 'MAJOR', 'STAGE_JUMP', `Nhảy cóc [STAGE] trong "${e.comment}"`, `Các mốc [${sorted.join(', ')}] — thiếu STAGE giữa ${sorted[i - 1]} và ${sorted[i]}.`, { location: entryLoc(e), target: { type: 'entry', id: e.id } });
        }
      }
    }
  }

  // Orphan disabled entries — only meaningful when every lookup is static
  const allCodeText = [
    ...entries.filter((e) => lints.has(e.id)).map((e) => e.content || ''),
    ...thScripts.map((s) => s.content || ''),
    ...regexScripts.map((r) => r.replaceString || ''),
  ].join('\n');
  const orphans = entries.filter((e) => {
    if (e.enabled) return false;
    if (String(e.comment || '').toLowerCase().includes('[initvar]')) return false;
    if (referencedTitles.has(e.comment)) return false;
    if (e.comment && allCodeText.includes(e.comment)) return false; // referenced as data (router tables)
    if (isEjsContent(e.content) && parseDecoratorHeader(e.content).decorators.length) return false;
    return true;
  });
  if (orphans.length) {
    const scriptsUseLorebookApi = /getLorebookEntries|getWorldbook|getLorebook|setLorebookEntries/.test(thScripts.map((s) => s.content || '').join('\n'));
    const uncertain = dynamicLookups > 0 || scriptsUseLorebookApi;
    push(7, 'MINOR', 'ORPHAN', `${orphans.length} entry tắt không thấy được gọi tới`, `${uncertain ? `Card có ${dynamicLookups} lời gọi getwi() động${scriptsUseLorebookApi ? ' và script đọc lorebook trực tiếp' : ''} nên không thể xác nhận — ` : ''}Ví dụ: ${orphans.slice(0, 8).map((o) => `"${o.comment}"`).join(', ')}${orphans.length > 8 ? ', …' : ''}.`, {
      location: orphans.slice(0, 8).map((o) => `#${o.id}`).join(', '),
      suggestion: 'Kiểm tra entry có cố ý để dành không; nếu không dùng thì xóa để gọn worldbook.',
      target: { type: 'entry', id: orphans[0].id },
    });
  }

  /* ---------------------------------------------------------------- */
  /* X — structure, regex, budget                                      */
  /* ---------------------------------------------------------------- */
  if (cardState.spec !== 'chara_card_v3' && cardState.sourceType !== 'worldbook') {
    push('X', 'MINOR', 'SPEC', 'Card chưa ở chuẩn chara_card_v3', `spec hiện tại là "${cardState.spec || 'trống'}". Khi xuất từ studio sẽ chuẩn hóa lên chara_card_v3 (3.0).`, { location: 'spec', target: { type: 'meta' } });
  }
  if (book.name && entries.length && cardState.sourceType !== 'worldbook' && data.extensions?.world !== book.name) {
    push('X', 'MAJOR', 'WORLD_LINK', 'Lệch data.extensions.world và character_book.name', `extensions.world = "${data.extensions?.world || '(trống)'}" nhưng character_book.name = "${book.name}" — SillyTavern có thể không tự gắn Worldbook khi import.`, { location: 'data.extensions.world', suggestion: `Đặt extensions.world = "${book.name}".`, target: { type: 'meta' }, fix: { kind: 'world_link' } });
  }
  const idCount = new Map();
  for (const e of entries) idCount.set(String(e.id), (idCount.get(String(e.id)) || 0) + 1);
  const dupIds = [...idCount].filter(([, n]) => n > 1).map(([id]) => id);
  if (dupIds.length) {
    push('X', 'MAJOR', 'DUP_ID', `Trùng id entry: ${dupIds.slice(0, 10).join(', ')}`, 'Nhiều entry cùng id/uid — SillyTavern có thể ghi đè lẫn nhau khi import.', { location: dupIds.map((d) => `#${d}`).join(', '), suggestion: 'Đánh lại id duy nhất cho từng entry.', target: { type: 'worldbook' } });
  }

  regexScripts.forEach((r, idx) => {
    if (r.disabled) return;
    const rep = String(r.replaceString || '');
    let re = null;
    try {
      re = parseSTRegex(r.findRegex);
    } catch (err) {
      push('X', 'CRITICAL', 'REGEX_INVALID', `Regex "${r.scriptName}" không biên dịch được`, `findRegex lỗi: ${err.message}`, { location: regexLoc(r, idx), suggestion: 'Sửa biểu thức (thoát ký tự đặc biệt, cân ngoặc).', target: { type: 'regex', id: r.id } });
    }
    if (re) {
      const ms = measureRegexTime(re);
      if (ms > 50) push('X', 'MAJOR', 'REGEX_REDOS', `Regex "${r.scriptName}" chậm (${Math.round(ms)}ms trên chuỗi thử)`, 'Có nguy cơ ReDoS (backtracking thảm họa) làm đơ SillyTavern với tin nhắn dài.', { location: regexLoc(r, idx), suggestion: 'Tránh lồng lượng từ kiểu (a+)+, (.*)*; dùng [\\s\\S]*? có giới hạn.', target: { type: 'regex', id: r.id } });
    }
    if (Array.isArray(r.placement) && r.placement.length === 0) {
      push('X', 'MINOR', 'REGEX_NO_PLACEMENT', `Regex "${r.scriptName}" không có placement`, 'placement rỗng → regex không bao giờ chạy.', { location: regexLoc(r, idx), suggestion: 'Chọn ít nhất 1 vị trí (AI Output = 2, User Input = 1…).', target: { type: 'regex', id: r.id } });
    }
    const thRendered = /```html/i.test(rep) || /<html[\s>]|<!doctype/i.test(rep) || /```[\w-]*[ \t]*\r?\n[\s\S]*?<body[\s>]/i.test(rep);
    if (r.markdownOnly && /<script[\s>]/i.test(rep) && !thRendered) {
      push('X', 'CRITICAL', 'REGEX_DOMPURIFY', `Regex "${r.scriptName}" xuất <script> ngoài block \`\`\`html`, 'DOMPurify của SillyTavern sẽ cắt <script> khiến nút bấm/UI chết.', { location: regexLoc(r, idx), suggestion: 'Bọc HTML trong fenced ```html … ``` hoặc khối ``` chứa <body> (TavernHelper render thành iframe).', target: { type: 'regex', id: r.id } });
    }
    if (r.markdownOnly && r.promptOnly && rep.length > 300 && /<(?:div|style|script|table|html|section|span)[\s>]/i.test(rep)) {
      push('X', 'CRITICAL', 'REGEX_DUAL_PLANE', `Regex "${r.scriptName}" thay bằng HTML lớn trên cả hiển thị lẫn prompt`, 'Bật cả markdownOnly và promptOnly nghĩa là áp dụng cho CẢ màn hình và prompt gửi LLM — khối HTML/CSS này sẽ bị bơm vào prompt mỗi lượt, tốn token.', { location: regexLoc(r, idx), suggestion: 'Tách thành 2 regex: markdownOnly thay bằng HTML, promptOnly thay bằng chuỗi rỗng/tóm tắt.', target: { type: 'regex', id: r.id } });
    }
  });

  let constantTokens = 0;
  for (const e of entries) if (e.enabled && e.constant) constantTokens += estimateTokens(e.content);
  const budget = book.token_budget || 0;
  if (budget > 0 && constantTokens > budget * 0.6) {
    push('X', 'MINOR', 'CONST_BUDGET', `Nhóm Constant ≈ ${constantTokens} tokens (${Math.round((constantTokens / budget) * 100)}% token_budget ${budget})`, 'Constant chiếm phần lớn ngân sách → entry theo từ khóa dễ bị đẩy ra. (Ước tính ~3.2 ký tự/token.)', { location: 'character_book.token_budget', suggestion: 'Chuyển bớt lore constant sang keyword hoặc tải động bằng getwi().', target: { type: 'worldbook' } });
  }

  /* ---------------------------------------------------------------- */
  const order = { CRITICAL: 0, MAJOR: 1, MINOR: 2 };
  const catRank = (c) => (c === 'X' ? 8 : c);
  issues.sort((a, b) => catRank(a.category) - catRank(b.category) || order[a.severity] - order[b.severity]);
  issues.forEach((i) => {
    i.categoryLabel = QA_CATEGORIES.find((c) => c.id === i.category)?.short || String(i.category);
  });

  const counts = {
    CRITICAL: issues.filter((i) => i.severity === 'CRITICAL').length,
    MAJOR: issues.filter((i) => i.severity === 'MAJOR').length,
    MINOR: issues.filter((i) => i.severity === 'MINOR').length,
  };
  const byCategory = {};
  for (const c of QA_CATEGORIES) byCategory[c.id] = issues.filter((i) => i.category === c.id);

  stats.schema = schemaInfo.hasSchema ? (tree ? 'tree' : 'leaf-keys') : 'none';
  stats.schemaPaths = recon.rows.length;
  stats.dynamicLookups = dynamicLookups;
  stats.fixable = issues.filter((i) => i.fix).length;

  return {
    issues,
    counts,
    byCategory,
    stats,
    passed: counts.CRITICAL === 0 && counts.MAJOR === 0,
    statData,
  };
}

/* ================================================================== */
/* Helpers                                                             */
/* ================================================================== */

function firstEntryIdByComment(index, comment) {
  return (index.get(comment) || [])[0]?.id ?? null;
}

function ruleTitle(rule) {
  return (
    {
      '5a': 'Thẻ EJS không đúng cặp',
      '5b': 'Nhánh điều kiện bất thường',
      '5c': 'Đọc biến trước khi khai báo',
      '5d': 'Sai cú pháp quanh getwi/await',
      '5e': 'Tên biến JS không hợp lệ (do dịch)',
      '5x': 'Lỗi cú pháp JavaScript',
      '7c': 'Khoảng hở/chồng lấn Stage controller',
      DEC_ALWAYS: 'Thiếu @@always_enabled',
      DEC_MIX: 'Gộp sai decorator',
      DEC_PLACEMENT: 'Decorator sai vị trí',
      DEC_UNKNOWN: 'Decorator lạ',
    }[rule] || rule
  );
}

function findCjk(text) {
  const s = String(text || '');
  if (!CJK_RE.test(s)) return null;
  let count = 0;
  const samples = [];
  for (const m of s.matchAll(CJK_RE_G)) {
    count += m[0].length;
    if (samples.length < 2) samples.push(s.slice(Math.max(0, m.index - 10), m.index + m[0].length + 10).replace(/\s+/g, ' ').trim());
  }
  const letters = (s.match(/\p{L}/gu) || []).length || 1;
  return { count, samples, ratio: count / letters };
}

function stripHtmlCode(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
}

export function isThirdPartyBundle(code) {
  const s = String(code || '').trim();
  if (!s) return true;
  if (/^import\s+['"][^'"]+['"];?$/.test(s) || /^import\s+[^;]+from\s+['"]https?:[^'"]+['"];?$/.test(s)) return true;
  if (s.length > 80000) {
    const lines = s.split('\n').length;
    if (s.length / lines > 400) return true; // minified bundle
  }
  return false;
}

export function checkScriptSyntax(code) {
  // ES module syntax is not valid inside a Function body — neutralise import/export first
  let src = String(code)
    .replace(/^\s*import\s+[\s\S]*?\s+from\s+['"][^'"]+['"]\s*;?/gm, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^\s*import\s+['"][^'"]+['"]\s*;?/gm, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^(\s*)export\s+default\s+/gm, '$1void ')
    .replace(/^(\s*)export\s+(?=(?:const|let|var|function|class|async)\b)/gm, '$1')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?/gm, (m) => m.replace(/[^\n]/g, ' '));
  const err = checkJsSyntax(src);
  if (!err) return null;
  if (/import|export/.test(err)) return null; // exotic module syntax we cannot neutralise — do not guess
  return err;
}

const KNOWN_PAIRED_TAGS = ['UpdateVariable', 'JSONPatch', 'json_patch', 'initvar', 'script', 'style'];

function findTruncation(text, { skipEjs = false } = {}) {
  const s = String(text || '');
  const out = [];
  if (!s.trim()) return out;
  const fences = (s.match(/^\s*```/gm) || []).length;
  if (fences % 2 === 1) {
    out.push({ message: `Số dấu \`\`\` mở/đóng khối code bị lẻ (${fences}) — khối code chưa đóng.`, suggestion: 'Thêm ``` đóng khối hoặc khôi phục phần bị cắt.' });
  }
  // Inline mentions ("xuất ra trong <UpdateVariable>:", `<JSONPatch>`) are prose, not blocks:
  // only an opening tag that starts a line counts, and it must stay unclosed to the end.
  const noInlineCode = s.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  for (const tag of KNOWN_PAIRED_TAGS) {
    if (skipEjs && /<%/.test(s) && tag !== 'UpdateVariable') continue;
    const events = [];
    for (const m of noInlineCode.matchAll(new RegExp(`<(/?)${tag}(?:\\s[^>]*)?>`, 'gi'))) {
      if (m[1]) {
        events.push({ type: 'close', index: m.index });
      } else {
        const lineStart = noInlineCode.lastIndexOf('\n', m.index - 1) + 1;
        if (/^[ \t>*-]*$/.test(noInlineCode.slice(lineStart, m.index))) events.push({ type: 'open', index: m.index });
      }
    }
    let unclosed = 0;
    let opens = 0;
    for (const ev of events) {
      if (ev.type === 'open') {
        unclosed++;
        opens++;
      } else if (unclosed > 0) unclosed--;
    }
    if (unclosed > 0) {
      out.push({ message: `Khối <${tag}> (đầu dòng) mở ${opens} lần nhưng còn ${unclosed} khối không có </${tag}> đóng phía sau.`, suggestion: `Thêm </${tag}> còn thiếu hoặc khôi phục phần bị cắt.` });
    }
  }
  const t = s.trim();
  if ((t.startsWith('{') && !t.startsWith('{{')) || (t.startsWith('[') && /^\[\s*[{"\d]/.test(t))) {
    try {
      JSON.parse(t);
    } catch (err) {
      if (/end of (JSON )?input|Unterminated/i.test(err.message)) out.push({ message: `Nội dung dạng JSON kết thúc đột ngột: ${err.message}`, suggestion: 'Khôi phục phần JSON bị mất.' });
    }
  }
  return out;
}

function checkMacroBalance(e, push) {
  const s = String(e.content || '').replace(/<%[\s\S]*?%>/g, '');
  // Only unterminated "{{" matters: extra "}}" is almost always nested JSON ({"a":{"b":1}}).
  let open = 0;
  let close = 0;
  for (const m of s.matchAll(/\{\{[\s\S]*?(\}\}|$|(?=\{\{))/g)) {
    open++;
    if (m[1] === '}}') close++;
  }
  if (open > close) {
    push(5, 'MAJOR', 'MACRO_BALANCE', `Macro {{…}} không cân trong "${e.comment}"`, `Có ${open - close} "{{" không có "}}" đóng — macro sẽ in nguyên văn hoặc nuốt nội dung phía sau.`, {
      location: entryLoc(e),
      suggestion: 'Kiểm tra từng macro {{user}}, {{char}}, {{getvar::…}} đóng đủ "}}".',
      target: { type: 'entry', id: e.id },
    });
  }
}

/** Find `getvar('stat_data.x') === 'Y'`, alias === 'Y', ['A','B'].includes(alias), case 'Y': under switch(alias) */
export function extractEnumComparisons(js) {
  const src = String(js || '');
  const masked = maskNonCode(src);
  const out = [];
  const aliases = new Map();
  for (const m of src.matchAll(/\b(?:var|let|const)\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*=\s*getvar\s*\(\s*(['"`])([^'"`]+)\2/gu)) {
    aliases.set(m[1], m[3]);
  }
  // groups: subject, getvar quote, getvar path — `q` is the absolute number of the quote group
  const subjectRe = (q) => String.raw`(getvar\s*\(\s*(['"\x60])([^'"\x60]+)` + '\\' + q + String.raw`[^)]*\)|[\p{L}_$][\p{L}\p{N}_$]*)`;
  const cmpRe = new RegExp(`${subjectRe(2)}\\s*(?:===|!==|==|!=)\\s*(['"])((?:\\\\.|(?!\\4)[^\\\\\\n])*)\\4`, 'gu');
  for (const m of src.matchAll(cmpRe)) {
    if (masked[m.index] === ' ') continue; // inside string/comment
    if (!m[3] && /\btypeof\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue; // typeof x === 'undefined'
    const path = m[3] || aliases.get(m[1]);
    if (path) out.push({ path, value: m[5].replace(/\\(.)/g, '$1') });
  }
  const revRe = new RegExp(`(['"])((?:\\\\.|(?!\\1)[^\\\\\\n])*)\\1\\s*(?:===|!==|==|!=)\\s*${subjectRe(4)}`, 'gu');
  for (const m of src.matchAll(revRe)) {
    if (masked[m.index] === ' ' && masked[m.index + m[0].length - 1] === ' ') continue;
    const path = m[5] || aliases.get(m[3]);
    if (path) out.push({ path, value: m[2].replace(/\\(.)/g, '$1') });
  }
  for (const m of src.matchAll(/\[([^\]]+)\]\s*\.includes\s*\(\s*([\p{L}_$][\p{L}\p{N}_$]*)\s*\)/gu)) {
    const path = aliases.get(m[2]);
    if (!path) continue;
    for (const lit of m[1].matchAll(/(['"])((?:\\.|(?!\1)[^\\\n])*)\1/g)) out.push({ path, value: lit[2] });
  }
  for (const sw of src.matchAll(/switch\s*\(\s*([\p{L}_$][\p{L}\p{N}_$]*|getvar\s*\(\s*(['"`])([^'"`]+)\2[^)]*\))\s*\)\s*\{/gu)) {
    const path = sw[3] || aliases.get(sw[1]);
    if (!path) continue;
    const body = src.slice(sw.index + sw[0].length, sw.index + sw[0].length + 4000);
    let depth = 1;
    let end = body.length;
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '{') depth++;
      else if (body[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    for (const c of body.slice(0, end).matchAll(/case\s+(['"])((?:\\.|(?!\1)[^\\\n])*)\1\s*:/g)) out.push({ path, value: c[2] });
  }
  return out;
}

/** `_.set(x, 'stat_data.path', 'lit')`, `setvar('stat_data.path', 'lit')` */
function extractLiteralSets(text) {
  const out = [];
  const s = String(text || '');
  for (const m of s.matchAll(/_\.set\s*\(\s*[\p{L}_$][\p{L}\p{N}_$.]*\s*,\s*(['"])stat_data\.([^'"]+)\1\s*,\s*(['"])((?:\\.|(?!\3)[^\\\n])*)\3\s*\)/gu)) {
    out.push({ path: m[2], value: m[4] });
  }
  for (const m of s.matchAll(/setvar\s*\(\s*(['"])stat_data\.([^'"]+)\1\s*,\s*(['"])((?:\\.|(?!\3)[^\\\n])*)\3/gu)) {
    out.push({ path: m[2], value: m[4] });
  }
  return out;
}

/** Writes performed by TavernHelper scripts into stat_data with literal paths */
function extractScriptWrites(code) {
  const out = [];
  const s = String(code || '');
  const masked = maskNonCode(s);
  for (const m of s.matchAll(/_\.set\s*\(\s*[\p{L}_$][\p{L}\p{N}_$.]*\s*,\s*(['"])stat_data\.([^'"$]+)\1/gu)) {
    if (masked[m.index] !== ' ') out.push({ path: m[2], index: m.index });
  }
  for (const m of s.matchAll(/Mvu\s*\.\s*setMvuVariable\s*\(\s*[\p{L}_$][\p{L}\p{N}_$.]*\s*,\s*(['"])([^'"$]+)\1/gu)) {
    if (masked[m.index] !== ' ') out.push({ path: m[2].replace(/^stat_data\./, ''), index: m.index });
  }
  return out;
}

function nearestEnum(value, vals) {
  const fz = fuzzyKey(value);
  return vals.find((v) => fuzzyKey(v) === fz) || null;
}

export function measureRegexTime(re) {
  const samples = ['a'.repeat(3000) + '!', `<${'x'.repeat(1500)}`, `${'ab '.repeat(800)}<UpdateVariable>`, ' '.repeat(2000) + '\n'.repeat(200)];
  let worst = 0;
  for (const sample of samples) {
    const local = new RegExp(re.source, re.flags.replace('y', ''));
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      sample.replace(local, '');
    } catch {
      /* ignore */
    }
    const dt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    worst = Math.max(worst, dt);
    if (worst > 50) break;
  }
  return worst;
}

/* ================================================================== */
/* Safe auto-fixes (Hotfix guide §8 "patch an toàn nhất")              */
/* ================================================================== */

/**
 * Add "@@always_enabled" right below the decorator block of an entry (no blank line).
 * Returns the new content or null when not applicable.
 */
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

/**
 * Apply one or more safe fixes in place. kinds: 'always_enabled' | 'world_link' | 'initvar_disable'
 * Returns [{ kind, entryId?, comment? }]
 */
export function applySafeFixes(cardState, kinds = ['always_enabled', 'world_link', 'initvar_disable'], onlyEntryId = null) {
  const changes = [];
  const data = cardState?.data;
  if (!data) return changes;
  const entries = data.character_book?.entries || [];
  if (kinds.includes('always_enabled')) {
    for (const e of entries) {
      if (onlyEntryId !== null && String(e.id) !== String(onlyEntryId)) continue;
      const next = addAlwaysEnabled(e.content);
      if (next !== null) {
        e.content = next;
        changes.push({ kind: 'always_enabled', entryId: e.id, comment: e.comment });
      }
    }
  }
  if (kinds.includes('world_link') && data.character_book?.name && data.extensions?.world !== data.character_book.name) {
    data.extensions.world = data.character_book.name;
    changes.push({ kind: 'world_link' });
  }
  if (kinds.includes('initvar_disable')) {
    for (const e of entries) {
      if (onlyEntryId !== null && String(e.id) !== String(onlyEntryId)) continue;
      if (String(e.comment || '').toLowerCase().includes('[initvar]') && e.enabled) {
        e.enabled = false;
        changes.push({ kind: 'initvar_disable', entryId: e.id, comment: e.comment });
      }
    }
  }
  return changes;
}

/* ================================================================== */
/* Markdown report (format card/QA.md)                                 */
/* ================================================================== */

export function formatQaMarkdownReport(cardState, qa, { includeMinor = true } = {}) {
  const d = cardState?.data || {};
  const lines = [];
  lines.push(`# Báo cáo QA — ${d.name || 'Card'}`);
  lines.push('');
  lines.push(`- Entries: ${qa.stats?.entries ?? '?'} · EJS: ${qa.stats?.ejsEntries ?? '?'} · Scripts: ${qa.stats?.scripts ?? '?'} · Regex: ${qa.stats?.regex ?? '?'}`);
  lines.push(`- Kết quả: **${qa.passed ? 'PASS' : 'CẦN SỬA'}** — CRITICAL ${qa.counts.CRITICAL} · MAJOR ${qa.counts.MAJOR} · MINOR ${qa.counts.MINOR}`);
  lines.push('- Phạm vi: kiểm tra tĩnh (Static audit) bằng ST Card Studio. Chạy thực tế trên SillyTavern / Prompt Reviewer: **NOT RUN**.');
  lines.push('');
  for (const cat of QA_CATEGORIES) {
    const list = (qa.byCategory?.[cat.id] || qa.issues.filter((i) => i.category === cat.id)).filter((i) => i.severity !== 'MINOR');
    lines.push(`## ${cat.title}`);
    if (!list.length) {
      lines.push(cat.id === 'X' ? '[Bổ sung] Không phát hiện lỗi.' : `[Hạng mục ${cat.id}] Không phát hiện lỗi.`);
      lines.push('');
      continue;
    }
    for (const i of list) {
      lines.push(`* **[Hạng mục]** ${cat.id === 'X' ? 'Bổ sung' : cat.id} — ${i.title} \`${i.severity}\``);
      lines.push(`* **[Vị trí]** ${i.location || '—'}`);
      lines.push(`* **[Mô tả lỗi]** ${i.detail}`);
      lines.push(`* **[Đề xuất sửa]** ${i.suggestion || '—'}`);
      lines.push('');
    }
  }
  if (includeMinor) {
    const minors = qa.issues.filter((i) => i.severity === 'MINOR');
    if (minors.length) {
      lines.push('## Phụ lục — Gợi ý MINOR (không tính là lỗi đã xác nhận)');
      for (const i of minors) lines.push(`- [${i.categoryLabel}] ${i.title}${i.location ? ` — ${i.location}` : ''}: ${i.detail}`);
      lines.push('');
    }
  }
  return lines.join('\n');
}
