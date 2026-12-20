/**
 * Đọc, kiểm tra và so sánh preset Chat Completion của SillyTavern.
 * Module thuần (không DOM) — dùng chung cho tab Preset, CLI và test.
 */
import { thScriptEntries } from './th-scripts.js';
import { estimateTokens, parseSTRegex } from './utils.js';
import { lintEjsEntry, isEjsContent } from './ejs-lint.js';
import { checkScriptSyntax, isThirdPartyBundle, measureRegexTime } from './qa-engine.js';

/** Marker hệ thống: nội dung do ST tự điền (không có content). */
export const MARKERS = {
  chatHistory: 'Lịch sử chat',
  worldInfoBefore: 'Worldbook (trước)',
  worldInfoAfter: 'Worldbook (sau)',
  charDescription: 'Mô tả nhân vật',
  charPersonality: 'Tính cách nhân vật',
  scenario: 'Bối cảnh',
  personaDescription: 'Persona người dùng',
  dialogueExamples: 'Ví dụ đối thoại',
};

/** Thông số so sánh (khóa, nhãn). */
export const SETTING_FIELDS = [
  ['temperature', 'Temperature'],
  ['top_p', 'Top P'],
  ['top_k', 'Top K'],
  ['top_a', 'Top A'],
  ['min_p', 'Min P'],
  ['frequency_penalty', 'Frequency penalty'],
  ['presence_penalty', 'Presence penalty'],
  ['repetition_penalty', 'Repetition penalty'],
  ['openai_max_context', 'Max context'],
  ['openai_max_tokens', 'Max tokens (trả lời)'],
  ['max_context_unlocked', 'Mở khóa context'],
  ['stream_openai', 'Streaming'],
  ['reasoning_effort', 'Reasoning effort'],
  ['show_thoughts', 'Hiện thinking'],
  ['squash_system_messages', 'Gộp system message'],
  ['names_behavior', 'Names behavior'],
  ['continue_prefill', 'Continue prefill'],
  ['function_calling', 'Function calling'],
  ['enable_web_search', 'Web search'],
  ['seed', 'Seed'],
  ['n', 'n'],
  ['verbosity', 'Verbosity'],
  ['media_inlining', 'Media inlining'],
  ['wrap_in_quotes', 'Wrap in quotes'],
];

/** Trường văn bản (prompt phụ) so sánh như nội dung. */
export const TEXT_FIELDS = [
  ['assistant_prefill', 'Assistant prefill'],
  ['assistant_impersonation', 'Prefill impersonation'],
  ['impersonation_prompt', 'Impersonation prompt'],
  ['new_chat_prompt', 'New chat prompt'],
  ['new_group_chat_prompt', 'New group chat prompt'],
  ['new_example_chat_prompt', 'New example chat prompt'],
  ['continue_nudge_prompt', 'Continue nudge'],
  ['group_nudge_prompt', 'Group nudge'],
  ['wi_format', 'WI format'],
  ['scenario_format', 'Scenario format'],
  ['personality_format', 'Personality format'],
  ['send_if_empty', 'Send if empty'],
  ['continue_postfix', 'Continue postfix'],
];

const CJK_RE_G = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/g;

export function isChatCompletionPreset(json) {
  return !!json && typeof json === 'object' && !Array.isArray(json) && Array.isArray(json.prompts) && !json.spec && !json.data;
}

/** Nhận diện file JSON không phải preset để báo lỗi dễ hiểu. */
export function describeJsonKind(json) {
  if (!json || typeof json !== 'object') return 'không phải JSON object';
  if (isChatCompletionPreset(json)) return 'preset';
  if (json.spec || (json.data && (json.data.name || json.data.first_mes !== undefined))) return 'character card';
  if (json.entries && !json.prompts) return 'worldbook';
  if (json.findRegex !== undefined || json.scriptName !== undefined) return 'regex';
  if (json.type === 'script' || (json.content && json.button)) return 'script Tavern Helper';
  if (json.input_sequence !== undefined || json.story_string !== undefined) return 'preset Text Completion (instruct/context)';
  return 'JSON không rõ loại';
}

/** Đếm "{{" không được đóng — hỗ trợ macro lồng nhau và macro chú thích {{// …}} nhiều dòng ({{setvar::a::{{getvar::b}}}}). Bỏ qua EJS và khối code. */
export function countUnclosedMacros(text) {
  const s = String(text || '').replace(/<%[\s\S]*?%>/g, '').replace(/```[\s\S]*?```/g, '');
  let depth = 0;
  for (let i = 0; i < s.length - 1; i++) {
    if (s[i] === '{' && s[i + 1] === '{') {
      depth++;
      i++;
    } else if (s[i] === '}' && s[i + 1] === '}' && depth > 0) {
      depth--;
      i++;
    }
  }
  return depth;
}

/** Chọn prompt_order dùng thật: ưu tiên character_id 100001 (global), rồi danh sách dài nhất. */
function pickOrder(json) {
  const orders = Array.isArray(json.prompt_order) ? json.prompt_order.filter((o) => Array.isArray(o?.order)) : [];
  if (!orders.length) return { order: [], characterId: null, count: 0 };
  const global = orders.find((o) => o.character_id === 100001);
  const best = global || orders.reduce((a, b) => (b.order.length > a.order.length ? b : a));
  return { order: best.order, characterId: best.character_id ?? null, count: orders.length };
}

/**
 * Chuẩn hóa preset → { name, raw, prompts: Map, ordered: [...], settings, texts, regex, scripts, extensions, totals }
 */
export function parsePreset(json, name = 'Preset') {
  if (!isChatCompletionPreset(json)) throw new Error(`File này là ${describeJsonKind(json)}, không phải preset Chat Completion (cần có "prompts").`);
  const prompts = new Map();
  const duplicates = [];
  for (const p of json.prompts) {
    if (!p || typeof p !== 'object') continue;
    const id = String(p.identifier ?? '');
    if (prompts.has(id)) duplicates.push(id);
    else prompts.set(id, p);
  }
  const { order, characterId, count } = pickOrder(json);
  const seen = new Set();
  const orderDuplicates = [];
  const ordered = [];
  order.forEach((o, index) => {
    const id = String(o?.identifier ?? '');
    if (seen.has(id)) orderDuplicates.push(id);
    seen.add(id);
    const p = prompts.get(id) || null;
    const content = typeof p?.content === 'string' ? p.content : '';
    const isMarker = Boolean(p?.marker) || (id in MARKERS && !content);
    ordered.push({
      index,
      identifier: id,
      name: p?.name || MARKERS[id] || id,
      enabled: o?.enabled !== false,
      missing: !p,
      marker: isMarker,
      role: p?.role || 'system',
      position: p?.injection_position === 1 ? 'depth' : 'relative',
      depth: p?.injection_depth ?? 4,
      injectionOrder: p?.injection_order ?? 100,
      triggers: Array.isArray(p?.injection_trigger) ? p.injection_trigger : [],
      content,
      tokens: content ? estimateTokens(content) : 0,
    });
  });
  const orphans = [...prompts.values()].filter((p) => !seen.has(String(p.identifier ?? '')));

  const settings = {};
  for (const [k] of SETTING_FIELDS) if (json[k] !== undefined) settings[k] = json[k];
  const texts = {};
  for (const [k] of TEXT_FIELDS) if (typeof json[k] === 'string') texts[k] = json[k];

  const ext = json.extensions && typeof json.extensions === 'object' ? json.extensions : {};
  const regex = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];
  // script trong thư mục tắt coi như tắt
  const scripts = thScriptEntries(ext.tavern_helper?.scripts || []).map((e) => (e.active || e.script.enabled === false ? e.script : { ...e.script, enabled: false }));
  const enabled = ordered.filter((o) => o.enabled && !o.missing);
  return {
    name,
    raw: json,
    prompts,
    ordered,
    orphans,
    duplicates,
    orderDuplicates,
    orderCharacterId: characterId,
    orderCount: count,
    settings,
    texts,
    regex,
    scripts,
    extensionKeys: Object.keys(ext),
    totals: {
      prompts: prompts.size,
      inOrder: ordered.length,
      enabled: enabled.length,
      enabledTokens: enabled.reduce((n, o) => n + o.tokens, 0),
      depthInjected: enabled.filter((o) => o.position === 'depth').length,
      regexOn: regex.filter((r) => !r.disabled).length,
      scriptsOn: scripts.filter((s) => s.enabled !== false).length,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Kiểm tra                                                            */
/* ------------------------------------------------------------------ */

export const PRESET_CHECK_GROUPS = [
  { id: 'structure', title: 'Cấu trúc & thứ tự prompt' },
  { id: 'markers', title: 'Marker hệ thống (lịch sử, worldbook, nhân vật…)' },
  { id: 'content', title: 'Nội dung prompt (EJS, macro, chữ Hán sót…)' },
  { id: 'settings', title: 'Thông số gửi API' },
  { id: 'regex', title: 'Regex của preset' },
  { id: 'scripts', title: 'Script Tavern Helper' },
];

export function checkPreset(preset) {
  const issues = [];
  const push = (group, severity, code, title, detail, extra = {}) => issues.push({ group, severity, code, title, detail, ...extra });
  const loc = (o) => `#${o.index + 1} "${o.name}"`;

  /* --- Cấu trúc --- */
  if (!preset.ordered.length) push('structure', 'CRITICAL', 'NO_ORDER', 'Không có prompt_order', 'Preset không có danh sách thứ tự — ST sẽ không biết gửi prompt nào.');
  for (const id of preset.duplicates) push('structure', 'CRITICAL', 'DUP_PROMPT', `Trùng identifier "${id}" trong prompts`, 'Hai prompt cùng identifier: ST chỉ dùng một, nội dung kia bị bỏ.', { promptId: id });
  for (const id of [...new Set(preset.orderDuplicates)]) push('structure', 'MAJOR', 'DUP_ORDER', `"${id}" xuất hiện nhiều lần trong prompt_order`, 'Prompt có thể bị gửi lặp hoặc bật/tắt không như ý.', { promptId: id });
  for (const o of preset.ordered.filter((x) => x.missing)) {
    push('structure', o.enabled ? 'MAJOR' : 'MINOR', 'ORDER_MISSING', `prompt_order trỏ tới "${o.identifier}" nhưng không có prompt này`, `Vị trí ${loc(o)}${o.enabled ? ' đang bật' : ''} — mục rỗng, có thể do xóa prompt mà quên dọn thứ tự.`, { promptId: o.identifier });
  }
  if (preset.orphans.length) {
    push('structure', 'MINOR', 'ORPHAN', `${preset.orphans.length} prompt không nằm trong prompt_order`, `Không bao giờ được gửi: ${preset.orphans.slice(0, 8).map((p) => `"${p.name || p.identifier}"`).join(', ')}${preset.orphans.length > 8 ? '…' : ''}`);
  }
  if (preset.orderCount > 1) push('structure', 'MINOR', 'MULTI_ORDER', `Có ${preset.orderCount} prompt_order`, `Đang kiểm tra bản character_id ${preset.orderCharacterId}. Các bản khác chỉ dùng khi chat với đúng nhân vật đó.`);

  /* --- Marker --- */
  const markerState = (id) => preset.ordered.find((o) => o.identifier === id);
  const ch = markerState('chatHistory');
  if (!ch) push('markers', 'CRITICAL', 'NO_CHAT_HISTORY', 'Thiếu marker Lịch sử chat (chatHistory)', 'Không có chatHistory trong thứ tự → lịch sử hội thoại không được gửi cho model.');
  else if (!ch.enabled) push('markers', 'CRITICAL', 'CHAT_HISTORY_OFF', 'Marker Lịch sử chat đang tắt', 'Model sẽ không thấy các lượt chat trước.', { promptId: 'chatHistory' });
  for (const id of ['worldInfoBefore', 'worldInfoAfter']) {
    const m = markerState(id);
    if (!m) push('markers', 'MAJOR', 'NO_WI_MARKER', `Thiếu marker ${MARKERS[id]} (${id})`, 'Entry Worldbook ở vị trí này sẽ không được chèn vào prompt.');
    else if (!m.enabled) push('markers', 'MAJOR', 'WI_MARKER_OFF', `Marker ${MARKERS[id]} đang tắt`, 'Entry Worldbook đặt ở vị trí này sẽ bị bỏ qua.', { promptId: id });
  }
  for (const id of ['charDescription', 'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples']) {
    const m = markerState(id);
    if (!m) push('markers', 'MINOR', 'NO_MARKER', `Không có marker ${MARKERS[id]} (${id})`, 'Phần này của card/persona sẽ không được gửi — chỉ ổn nếu preset cố ý bỏ.');
    else if (!m.enabled) push('markers', 'MINOR', 'MARKER_OFF', `Marker ${MARKERS[id]} đang tắt`, 'Phần này của card/persona sẽ không được gửi.', { promptId: id });
  }
  if (ch && ch.enabled) {
    const after = preset.ordered.filter((o) => o.index > ch.index && o.enabled && !o.missing && !o.marker);
    if (after.length) {
      const tok = after.reduce((n, o) => n + o.tokens, 0);
      push('markers', 'INFO', 'AFTER_HISTORY', `${after.length} prompt nằm sau lịch sử chat (≈ ${tok} tokens)`, 'Các prompt này đi sau lượt chat cuối (thường là CoT/jailbreak/nhắc định dạng). Liệt kê để đối chiếu.', { promptIds: after.map((o) => o.identifier) });
    }
  }

  /* --- Nội dung --- */
  for (const o of preset.ordered) {
    if (o.missing || o.marker) continue;
    const where = { promptId: o.identifier, location: loc(o) };
    if (o.enabled && !o.content.trim()) push('content', 'MINOR', 'EMPTY_PROMPT', `Prompt bật nhưng rỗng: "${o.name}"`, 'Không gửi gì, chỉ làm rối danh sách.', where);
    if (!o.content) continue;
    if (isEjsContent(o.content)) {
      const lint = lintEjsEntry(o.content);
      for (const i of lint.issues.filter((x) => x.severity !== 'MINOR' && !x.rule.startsWith('DEC_'))) {
        push('content', o.enabled ? i.severity : 'MINOR', `EJS_${i.rule}`, `EJS lỗi trong "${o.name}"${i.line ? ` (dòng ${i.line})` : ''}`, i.message, { ...where, suggestion: i.suggestion });
      }
    }
    const unclosed = countUnclosedMacros(o.content);
    if (unclosed > 0) push('content', o.enabled ? 'MAJOR' : 'MINOR', 'MACRO_OPEN', `Macro {{…}} chưa đóng trong "${o.name}"`, `${unclosed} "{{" không có "}}" tương ứng — macro sẽ in nguyên văn.`, where);
    const fences = (o.content.match(/^\s*```/gm) || []).length;
    if (fences % 2 === 1 && o.enabled) push('content', 'MINOR', 'ODD_FENCE', `Số dấu \`\`\` lẻ trong "${o.name}"`, 'Có thể là khối code chưa đóng (hoặc cố ý mở khối cho model viết tiếp).', where);
    const cjk = o.content.match(CJK_RE_G);
    if (o.enabled && cjk && cjk.length >= 3) push('content', 'MINOR', 'CJK', `Còn ${cjk.length} ký tự Hán/Nhật trong "${o.name}"`, 'Có thể là phần chưa dịch (bỏ qua nếu cố ý giữ).', where);
  }
  const big = preset.ordered.filter((o) => o.enabled && !o.missing && o.tokens > 6000);
  for (const o of big) push('content', 'INFO', 'BIG_PROMPT', `Prompt lớn: "${o.name}" ≈ ${o.tokens} tokens`, 'Gửi ở mọi lượt — cân nhắc nếu context hẹp.', { promptId: o.identifier, location: loc(o) });

  const groups = preset.raw.extensions?.sk_groups;
  if (Array.isArray(groups)) {
    const names = new Set([...preset.prompts.values()].map((p) => p.name));
    const lost = groups.flatMap((g) => (Array.isArray(g?.m) ? g.m : []).filter((n) => !names.has(n)).map((n) => `${g.nm || g.id}: "${n}"`));
    if (lost.length) push('structure', 'MINOR', 'SK_GROUP_NAME', `${lost.length} tên trong nhóm hiển thị (sk_groups) không khớp prompt nào`, `Đổi tên prompt làm gãy nhóm: ${lost.slice(0, 6).join(', ')}${lost.length > 6 ? '…' : ''}`);
  }

  /* --- Thông số --- */
  const s = preset.settings;
  const num = (k) => (typeof s[k] === 'number' ? s[k] : null);
  if (num('temperature') !== null && (s.temperature < 0 || s.temperature > 2)) push('settings', 'MAJOR', 'TEMP_RANGE', `Temperature = ${s.temperature} ngoài khoảng 0–2`, 'Đa số API từ chối hoặc tự kẹp giá trị này.');
  if (num('top_p') !== null && (s.top_p <= 0 || s.top_p > 1)) push('settings', 'MAJOR', 'TOP_P_RANGE', `Top P = ${s.top_p} ngoài khoảng (0, 1]`, 'API sẽ báo lỗi tham số.');
  for (const k of ['frequency_penalty', 'presence_penalty']) if (num(k) !== null && (s[k] < -2 || s[k] > 2)) push('settings', 'MAJOR', 'PENALTY_RANGE', `${k} = ${s[k]} ngoài khoảng -2…2`, 'API OpenAI-compatible sẽ báo lỗi.');
  if (num('openai_max_tokens') !== null && num('openai_max_context') !== null && s.openai_max_tokens >= s.openai_max_context) {
    push('settings', 'MAJOR', 'TOKENS_GT_CONTEXT', `Max tokens (${s.openai_max_tokens}) ≥ Max context (${s.openai_max_context})`, 'Không còn chỗ cho prompt — ST sẽ cắt gần hết lịch sử.');
  }
  if (num('openai_max_context') !== null && preset.totals.enabledTokens > s.openai_max_context * 0.6) {
    push('settings', 'MAJOR', 'PROMPT_TOO_BIG', `Prompt bật ≈ ${preset.totals.enabledTokens} tokens, chiếm ${Math.round((preset.totals.enabledTokens / s.openai_max_context) * 100)}% max context`, 'Chừa quá ít chỗ cho card, worldbook và lịch sử chat.');
  }
  if (typeof preset.texts.assistant_prefill === 'string' && preset.texts.assistant_prefill.trim()) {
    push('settings', 'INFO', 'PREFILL', `Có assistant prefill (${preset.texts.assistant_prefill.length} ký tự)`, 'Một số model/endpoint không nhận prefill (ví dụ khi bật extended thinking) — kiểm tra nếu API báo lỗi.');
  }

  /* --- Regex --- */
  preset.regex.forEach((r, idx) => {
    const where = { location: `Regex #${idx + 1} "${r.scriptName || 'Unnamed'}"`, regexIndex: idx };
    if (r.disabled) return;
    let re = null;
    try {
      re = parseSTRegex(r.findRegex);
    } catch (err) {
      push('regex', 'CRITICAL', 'REGEX_INVALID', `Regex "${r.scriptName}" không biên dịch được`, err.message, where);
    }
    if (re) {
      const ms = measureRegexTime(re);
      if (ms > 50) push('regex', 'MAJOR', 'REGEX_SLOW', `Regex "${r.scriptName}" chậm (${Math.round(ms)}ms trên chuỗi thử)`, 'Nguy cơ backtracking làm đơ SillyTavern với tin nhắn dài.', where);
    }
    if (Array.isArray(r.placement) && !r.placement.length) push('regex', 'MINOR', 'REGEX_NO_PLACEMENT', `Regex "${r.scriptName}" không có placement`, 'Regex không bao giờ chạy.', where);
    const rep = String(r.replaceString || '');
    if (r.markdownOnly && r.promptOnly && rep.length > 300 && /<(?:div|style|script|table|html|section)[\s>]/i.test(rep)) {
      push('regex', 'MINOR', 'REGEX_DUAL', `Regex "${r.scriptName}" chèn HTML lớn (${rep.length} ký tự) cả vào prompt`, 'Bật cả "Alter Chat Display" và "Alter Outgoing Prompt" → khối HTML bị gửi cho model ở mỗi tin khớp. Bỏ qua nếu cố ý.', where);
    }
  });

  /* --- Script --- */
  preset.scripts.forEach((sc, idx) => {
    if (sc.enabled === false || isThirdPartyBundle(sc.content)) return;
    const err = checkScriptSyntax(sc.content || '');
    if (err) push('scripts', 'CRITICAL', 'SCRIPT_SYNTAX', `Script "${sc.name || idx}" lỗi cú pháp`, err, { location: `Script #${idx + 1} "${sc.name || ''}"` });
  });

  const counts = { CRITICAL: 0, MAJOR: 0, MINOR: 0, INFO: 0 };
  issues.forEach((i) => counts[i.severity]++);
  return { issues, counts, passed: counts.CRITICAL === 0 && counts.MAJOR === 0 };
}

/* ------------------------------------------------------------------ */
/* So sánh nhiều preset                                                */
/* ------------------------------------------------------------------ */

/** Tìm prompt tương ứng trong preset khác: theo identifier, nếu không có thì theo tên. */
function matchPrompt(preset, row) {
  const byId = preset.ordered.find((o) => o.identifier === row.identifier);
  if (byId) return byId;
  const p = preset.prompts.get(row.identifier);
  if (p) return { identifier: row.identifier, name: p.name, content: p.content || '', enabled: false, orphan: true, tokens: estimateTokens(p.content || '') };
  return preset.ordered.find((o) => o.name === row.name && !o.missing) || null;
}

/**
 * Căn hàng prompt của nhiều preset. Thứ tự: theo preset gốc (base), prompt chỉ có ở preset khác chèn sau prompt đứng trước nó.
 * @returns {{ key, identifier, name, cells: ({ present, enabled, tokens, content, index, same }|null)[], differs }[]}
 */
export function alignPrompts(presets, baseIndex = 0) {
  if (!presets.length) return [];
  const base = presets[baseIndex];
  const rows = [];
  const seen = new Set();
  const addRow = (o, afterKey = null) => {
    const key = o.identifier || `name:${o.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    const row = { key, identifier: o.identifier, name: o.name, marker: o.marker };
    if (afterKey === null) rows.push(row);
    else {
      const at = rows.findIndex((r) => r.key === afterKey);
      rows.splice(at + 1, 0, row);
    }
  };
  base.ordered.forEach((o) => addRow(o));
  presets.forEach((p, pi) => {
    if (pi === baseIndex) return;
    let prevKey = null;
    for (const o of p.ordered) {
      const existing = rows.find((r) => r.identifier === o.identifier) || rows.find((r) => r.name === o.name && !r.marker);
      if (existing) {
        prevKey = existing.key;
        continue;
      }
      addRow(o, prevKey);
      prevKey = o.identifier || `name:${o.name}`;
    }
  });

  return rows.map((row) => {
    const cells = presets.map((p) => {
      const m = matchPrompt(p, row);
      if (!m || m.missing) return null;
      return { present: true, enabled: Boolean(m.enabled), orphan: Boolean(m.orphan), tokens: m.tokens, content: m.content || '', index: m.index ?? null, name: m.name };
    });
    const ref = cells[baseIndex];
    cells.forEach((c) => {
      if (c) c.same = ref ? c.content === ref.content : false;
    });
    const states = cells.map((c) => (c ? `${c.enabled ? 1 : 0}|${c.content}` : 'x'));
    return { ...row, cells, differs: new Set(states).size > 1 };
  });
}

/* ------------------------------------------------------------------ */
/* Ghép prompt giữa 2 preset (trái ↔ phải)                             */
/* ------------------------------------------------------------------ */

/** Tên prompt rút gọn để so: bỏ emoji, dấu câu, khoảng trắng, phân biệt hoa thường. */
export function normalizePromptName(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

const SIM_CAP = 20000;

const simWords = (text) =>
  String(text || '')
    .slice(0, SIM_CAP)
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Tập cặp 2 từ liên tiếp (tiếng Việt dùng chung quá nhiều cụm ký tự ngắn nên so theo từ). */
function wordPairs(text) {
  const w = simWords(text);
  const set = new Set();
  for (let i = 0; i + 1 < w.length; i++) set.add(`${w[i]} ${w[i + 1]}`);
  if (!set.size && w.length) set.add(w[0]);
  return set;
}

function dice(a, b) {
  if (!a.size || !b.size) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let n = 0;
  for (const x of small) if (big.has(x)) n++;
  return (2 * n) / (a.size + b.size);
}

/** Độ giống nội dung 0..1 (Dice trên cặp 2 từ liên tiếp). */
export function textSimilarity(a, b) {
  if (a === b) return 1;
  return dice(wordPairs(a), wordPairs(b));
}

const cellOf = (o) => ({
  identifier: o.identifier,
  name: o.name,
  enabled: Boolean(o.enabled),
  orphan: Boolean(o.orphan),
  marker: Boolean(o.marker),
  tokens: o.tokens || 0,
  content: o.content || '',
  index: o.index ?? null,
  role: o.role || 'system',
});

/**
 * Ghép prompt của preset trái (A) với preset phải (B), kể cả khi tên / identifier khác nhau.
 * Thứ tự ghép: tay (manual) → identifier → tên giống (bỏ emoji, dấu) → nội dung giống ('content')
 * hoặc tên gần giống ('fuzzy') — chấm điểm có trọng số IDF để cụm từ phổ biến không gây ghép nhầm.
 * @param {object} manual { links: [[idA, idB]], noneA: [idA], noneB: [idB] } — ghép tay / ép không ghép
 * @returns {{ key, a, b, match: 'manual'|'id'|'name'|'content'|'fuzzy'|null, score, parts, differs, marker }[]}
 *   theo thứ tự preset trái; prompt chỉ có bên phải chèn sau prompt đứng trước nó bên phải.
 */
export function pairPrompts(A, B, manual = {}, { minScore = 0.25 } = {}) {
  const listA = A.ordered.filter((o) => !o.missing);
  const listB = B.ordered.filter((o) => !o.missing);
  const pairOfA = new Map(); // idA → { idB, match, score }
  const takenB = new Map(); // idB → idA
  const blockedA = new Set(manual.noneA || []);
  const blockedB = new Set(manual.noneB || []);
  const hasA = new Set(listA.map((o) => o.identifier));
  const hasB = new Set(listB.map((o) => o.identifier));
  const link = (ia, ib, match, score, parts = null) => {
    pairOfA.set(ia, { idB: ib, match, score, parts });
    takenB.set(ib, ia);
  };
  const freeA = (o) => !pairOfA.has(o.identifier) && !blockedA.has(o.identifier);
  const freeB = (o) => !takenB.has(o.identifier) && !blockedB.has(o.identifier);

  for (const [ia, ib] of manual.links || []) {
    if (!hasA.has(ia) || !hasB.has(ib) || pairOfA.has(ia) || takenB.has(ib)) continue;
    const a = listA.find((o) => o.identifier === ia);
    const b = listB.find((o) => o.identifier === ib);
    link(ia, ib, 'manual', textSimilarity(a.content, b.content));
  }
  // 1. cùng identifier
  for (const a of listA) {
    if (!freeA(a)) continue;
    const b = listB.find((o) => o.identifier === a.identifier);
    if (b && freeB(b)) link(a.identifier, b.identifier, 'id', a.content === b.content ? 1 : textSimilarity(a.content, b.content));
  }
  // 2. tên giống nhau (marker chỉ ghép theo identifier)
  const byName = new Map();
  for (const b of listB) {
    if (!freeB(b) || b.marker) continue;
    const k = normalizePromptName(b.name);
    if (k && !byName.has(k)) byName.set(k, b);
  }
  for (const a of listA) {
    if (!freeA(a) || a.marker) continue;
    const b = byName.get(normalizePromptName(a.name));
    if (b && freeB(b)) link(a.identifier, b.identifier, 'name', a.content === b.content ? 1 : textSimilarity(a.content, b.content));
  }
  // 3. nội dung / tên gần giống — ghép tham lam theo điểm cao nhất.
  //    Nội dung so bằng cặp 2 từ có trọng số IDF: cụm câu nào preset cũng có (vd "của nhân vật") gần như không tính,
  //    nên hai prompt khác chủ đề không bị ghép nhầm. Tên so theo từ (bỏ emoji, dấu câu).
  const candA = listA.filter((o) => freeA(o) && !o.marker);
  const candB = listB.filter((o) => freeB(o) && !o.marker);
  if (candA.length && candB.length) {
    const feat = (o) => ({ o, g: wordPairs(o.content), n: new Set(simWords(o.name)) });
    const fa = candA.map(feat);
    const fb = candB.map(feat);
    const df = new Map();
    for (const x of [...fa, ...fb]) for (const g of x.g) df.set(g, (df.get(g) || 0) + 1);
    const ndf = new Map();
    for (const x of [...fa, ...fb]) for (const w of x.n) ndf.set(w, (ndf.get(w) || 0) + 1);
    const N = fa.length + fb.length;
    const mkIdf = (table) => {
      const cache = new Map();
      return (g) => {
        let v = cache.get(g);
        if (v === undefined) cache.set(g, (v = Math.log(1 + N / (table.get(g) || 1))));
        return v;
      };
    };
    const idf = mkIdf(df);
    const nidf = mkIdf(ndf);
    // trọng số tính sẵn một lần cho mỗi prompt
    for (const x of [...fa, ...fb]) {
      x.gw = new Map([...x.g].map((g) => [g, idf(g)]));
      x.gt = [...x.gw.values()].reduce((t, v) => t + v, 0);
      x.nw = new Map([...x.n].map((w) => [w, nidf(w)]));
      x.nt = [...x.nw.values()].reduce((t, v) => t + v, 0);
    }
    const wdice = (p, q, tp, tq) => {
      if (!tp || !tq) return 0;
      const [small, big] = p.size <= q.size ? [p, q] : [q, p];
      let n = 0;
      for (const [k, v] of small) if (big.has(k)) n += v;
      return (2 * n) / (tp + tq);
    };
    const pairs = [];
    for (const x of fa) {
      for (const y of fb) {
        const same = x.o.content === y.o.content && x.o.content.trim();
        const c = same ? 1 : wdice(x.gw, y.gw, x.gt, y.gt);
        const nm = wdice(x.nw, y.nw, x.nt, y.nt);
        const score = same ? 1 : Math.max(c, 0.6 * nm + 0.4 * c);
        if (score >= minScore && (c >= 0.15 || nm >= 0.55)) pairs.push([score, { content: c, name: nm }, x.o.identifier, y.o.identifier]);
      }
    }
    pairs.sort((p, q) => q[0] - p[0]);
    // nội dung giống ít (< 15%) mà vẫn ghép → do tên gần giống: báo riêng để người dùng biết độ tin cậy thấp hơn
    for (const [sc, parts, ia, ib] of pairs) if (!pairOfA.has(ia) && !takenB.has(ib)) link(ia, ib, parts.content >= 0.15 ? 'content' : 'fuzzy', sc, parts);
  }

  // dựng hàng theo thứ tự bên trái, chèn hàng chỉ-có-bên-phải
  const rows = listA.map((a) => {
    const p = pairOfA.get(a.identifier);
    const b = p ? listB.find((o) => o.identifier === p.idB) : null;
    return { key: `a:${a.identifier}`, a: cellOf(a), b: b ? cellOf(b) : null, match: p ? p.match : null, score: p ? p.score : 0, parts: p ? p.parts : null };
  });
  const rowOfB = new Map(rows.filter((r) => r.b).map((r) => [r.b.identifier, r.key]));
  let prevKey = null;
  for (const b of listB) {
    if (rowOfB.has(b.identifier)) {
      prevKey = rowOfB.get(b.identifier);
      continue;
    }
    const row = { key: `b:${b.identifier}`, a: null, b: cellOf(b), match: null, score: 0 };
    const at = prevKey === null ? -1 : rows.findIndex((r) => r.key === prevKey);
    rows.splice(at + 1, 0, row);
    prevKey = row.key;
  }
  for (const r of rows) {
    r.marker = Boolean(r.a?.marker || r.b?.marker);
    r.differs = !r.a || !r.b || r.a.content !== r.b.content || r.a.enabled !== r.b.enabled;
  }
  return rows;
}

/** So sánh thông số / trường văn bản: [{ key, label, values, differs }] */
export function compareSettings(presets) {
  const rows = [];
  for (const [key, label] of SETTING_FIELDS) {
    const values = presets.map((p) => p.settings[key]);
    if (values.every((v) => v === undefined)) continue;
    rows.push({ key, label, values, differs: new Set(values.map((v) => JSON.stringify(v ?? null))).size > 1 });
  }
  return rows;
}

export function compareTexts(presets) {
  const rows = [];
  for (const [key, label] of TEXT_FIELDS) {
    const values = presets.map((p) => p.texts[key]);
    if (values.every((v) => v === undefined || v === '')) continue;
    rows.push({ key, label, values, differs: new Set(values.map((v) => v ?? '')).size > 1 });
  }
  return rows;
}

/** So sánh regex theo tên script. */
export function compareRegex(presets) {
  const names = [];
  presets.forEach((p) => p.regex.forEach((r) => {
    const n = r.scriptName || '(không tên)';
    if (!names.includes(n)) names.push(n);
  }));
  return names.map((name) => {
    const cells = presets.map((p) => {
      const r = p.regex.find((x) => (x.scriptName || '(không tên)') === name);
      return r ? { enabled: !r.disabled, findRegex: r.findRegex, replaceString: r.replaceString || '', sig: JSON.stringify([r.findRegex, r.replaceString, r.placement, r.markdownOnly, r.promptOnly, r.disabled]) } : null;
    });
    return { name, cells, differs: new Set(cells.map((c) => (c ? c.sig : 'x'))).size > 1 };
  });
}

export function comparePresets(presets, baseIndex = 0) {
  return {
    prompts: alignPrompts(presets, baseIndex),
    settings: compareSettings(presets),
    texts: compareTexts(presets),
    regex: compareRegex(presets),
  };
}

/**
 * Diff theo dòng (LCS) giữa 2 văn bản. Trả về [{ type: 'same'|'add'|'del', text }].
 * Văn bản quá dài → so theo khối để tránh O(n·m) quá lớn.
 */
export function diffLines(a, b, maxCells = 4_000_000) {
  const A = String(a ?? '').split('\n');
  const B = String(b ?? '').split('\n');
  let start = 0;
  while (start < A.length && start < B.length && A[start] === B[start]) start++;
  let endA = A.length;
  let endB = B.length;
  while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
    endA--;
    endB--;
  }
  const out = A.slice(0, start).map((text) => ({ type: 'same', text }));
  const midA = A.slice(start, endA);
  const midB = B.slice(start, endB);
  if (midA.length * midB.length > maxCells) {
    midA.forEach((text) => out.push({ type: 'del', text }));
    midB.forEach((text) => out.push({ type: 'add', text }));
  } else {
    const n = midA.length;
    const m = midB.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ type: 'same', text: midA[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ type: 'del', text: midA[i++] });
      else out.push({ type: 'add', text: midB[j++] });
    }
    while (i < n) out.push({ type: 'del', text: midA[i++] });
    while (j < m) out.push({ type: 'add', text: midB[j++] });
  }
  A.slice(endA).forEach((text) => out.push({ type: 'same', text }));
  return out;
}

/**
 * Diff theo từ giữa 2 dòng (dùng để tô chỗ sửa trong một đoạn dài).
 * Trả về { a: [{text, changed}], b: [{text, changed}] } hoặc null nếu dòng quá dài.
 */
export function diffWords(a, b, maxCells = 1_500_000) {
  const A = String(a ?? '').split(/(\s+)/).filter(Boolean);
  const B = String(b ?? '').split(/(\s+)/).filter(Boolean);
  if (A.length * B.length > maxCells) return null;
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const outA = [];
  const outB = [];
  const push = (arr, text, changed) => {
    const last = arr[arr.length - 1];
    if (last && last.changed === changed) last.text += text;
    else arr.push({ text, changed });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      push(outA, A[i++], false);
      push(outB, B[j++], false);
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push(outA, A[i], !/^\s+$/.test(A[i++]));
    else push(outB, B[j], !/^\s+$/.test(B[j++]));
  }
  while (i < n) push(outA, A[i], !/^\s+$/.test(A[i++]));
  while (j < m) push(outB, B[j], !/^\s+$/.test(B[j++]));
  return { a: outA, b: outB };
}
