/**
 * Dịch toàn card bằng Translator (từ điển), an toàn với kỹ thuật:
 *  - KHÔNG đụng: code EJS <% %>, macro {{ }}, khối ```html/js/json/css, thẻ HTML/thuộc tính, <script>/<style>,
 *    entry [initvar] / @@initial_variables, script TavernHelper, findRegex.
 *  - GIỮ NGUYÊN các chuỗi CJK là tên biến (Schema/[initvar]), giá trị enum, comment entry (getwi tra theo comment).
 *  - Từ khóa (keys): THÊM bản dịch bên cạnh từ khóa gốc thay vì thay thế.
 * Mọi thay đổi được lập thành danh sách mục (plan) để xem trước, chọn, áp dụng và hoàn tác.
 */
import { thScriptList } from './th-scripts.js';
import { HAS_CJK_RE, countCjk } from './translator.js';
import { initializeVariablesFromCard } from './variable-engine.js';
import { parseSchemaFromScripts } from './schema-parser.js';

const PROTECT_SEGMENT_RE = /<%[\s\S]*?%>|\{\{[\s\S]*?\}\}|```(?:html?|js|javascript|ts|json|css|ejs)\b[\s\S]*?(?:```|$)|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[a-zA-Z/!][^>]*>|`[^`\n]*`|@@[a-z_]+[^\n]*/g;

/** Tập chuỗi CJK phải giữ nguyên. */
export function collectProtectedTerms(cardState) {
  const terms = new Set();
  const add = (t) => {
    if (typeof t === 'string' && HAS_CJK_RE.test(t)) terms.add(t.trim());
  };
  const data = cardState?.data || {};
  const entries = data.character_book?.entries || [];
  entries.forEach((e) => add(e.comment));

  const walk = (v, depth = 0) => {
    if (depth > 12 || v === null || typeof v !== 'object') return;
    for (const [k, child] of Object.entries(v)) {
      add(k);
      if (typeof child === 'string' && child.length <= 24) add(child); // giá trị ngắn hay là enum/trạng thái
      walk(child, depth + 1);
    }
  };
  try {
    walk(initializeVariablesFromCard(cardState).statData);
  } catch {
    /* initvar lỗi → bỏ qua */
  }
  try {
    const schema = parseSchemaFromScripts(thScriptList(data.extensions?.tavern_helper?.scripts || []));
    const walkSchema = (node, depth = 0) => {
      if (!node || depth > 16) return;
      if (node.kind === 'object') for (const [k, c] of node.children) { add(k); walkSchema(c, depth + 1); }
      else if (node.kind === 'enum') (node.values || []).forEach(add);
      else if (node.kind === 'record') { (node.keyEnum || []).forEach(add); walkSchema(node.value, depth + 1); }
      else if (node.kind === 'array') walkSchema(node.element, depth + 1);
    };
    walkSchema(schema.root);
  } catch {
    /* schema không đọc được → bỏ qua */
  }
  return terms;
}

/** Dịch phần chữ, chừa các đoạn kỹ thuật. */
export function translateProse(text, translator, protectedTerms, { protectSegments = true } = {}) {
  const src = String(text ?? '');
  if (!HAS_CJK_RE.test(src)) return src;
  if (!protectSegments) return translator.convert(src, { protectedTerms }).text;
  let out = '';
  let last = 0;
  for (const m of src.matchAll(PROTECT_SEGMENT_RE)) {
    out += translator.convert(src.slice(last, m.index), { protectedTerms, prevText: out, nextText: m[0] }).text + m[0];
    last = m.index + m[0].length;
  }
  return out + translator.convert(src.slice(last), { protectedTerms, prevText: out }).text;
}

const META_FIELDS = [
  ['name', 'Tên card (name)', false],
  ['description', 'Description', true],
  ['personality', 'Personality', true],
  ['scenario', 'Scenario', true],
  ['first_mes', 'First message', true],
  ['mes_example', 'Message examples', true],
  ['creator_notes', 'Creator notes', true],
  ['system_prompt', 'System prompt', true],
  ['post_history_instructions', 'Post-history instructions', true],
];

const isDataEntry = (e) => /\[initvar\]/i.test(e.comment || '') || /^\s*@@initial_variables/m.test(e.content || '');

/**
 * Lập danh sách mục dịch. Mỗi mục: { id, group, label, note, defaultOn, before, after, cjkBefore, cjkAfter, apply(card) }
 */
export function planCardTranslation(cardState, translator, { includeComments = false } = {}) {
  const data = cardState?.data || {};
  const protectedTerms = collectProtectedTerms(cardState);
  const items = [];
  const push = (item) => {
    if (item.after === item.before) return;
    items.push({ ...item, cjkBefore: countCjk(item.before), cjkAfter: countCjk(item.after) });
  };

  for (const [field, label, defaultOn] of META_FIELDS) {
    const before = data[field];
    if (typeof before !== 'string' || !HAS_CJK_RE.test(before)) continue;
    push({ id: `meta:${field}`, group: 'Card', label, defaultOn, note: field === 'name' ? 'Đổi tên card — chỉ chọn nếu muốn đổi tên hiển thị.' : '', before, after: translateProse(before, translator, protectedTerms), path: ['data', field] });
  }
  (data.alternate_greetings || []).forEach((g, i) => {
    if (typeof g !== 'string' || !HAS_CJK_RE.test(g)) return;
    push({ id: `meta:alt:${i}`, group: 'Card', label: `Alternate greeting #${i + 1}`, defaultOn: true, before: g, after: translateProse(g, translator, protectedTerms), path: ['data', 'alternate_greetings', i] });
  });
  (data.group_only_greetings || []).forEach((g, i) => {
    if (typeof g !== 'string' || !HAS_CJK_RE.test(g)) return;
    push({ id: `meta:group:${i}`, group: 'Card', label: `Group greeting #${i + 1}`, defaultOn: true, before: g, after: translateProse(g, translator, protectedTerms), path: ['data', 'group_only_greetings', i] });
  });
  const dp = data.extensions?.depth_prompt;
  if (dp && typeof dp.prompt === 'string' && HAS_CJK_RE.test(dp.prompt)) {
    push({ id: 'meta:depth_prompt', group: 'Card', label: 'Depth prompt', defaultOn: true, before: dp.prompt, after: translateProse(dp.prompt, translator, protectedTerms), path: ['data', 'extensions', 'depth_prompt', 'prompt'] });
  }

  for (const e of data.character_book?.entries || []) {
    const name = `#${e.id} ${e.comment || ''}`.trim();
    if (HAS_CJK_RE.test(e.content || '') && !isDataEntry(e)) {
      push({ id: `entry:${e.id}:content`, group: 'Entry', label: `Nội dung ${name}`, entryId: e.id, defaultOn: true, before: e.content, after: translateProse(e.content, translator, protectedTerms), field: 'content' });
    }
    const cjkKeys = (e.keys || []).filter((k) => HAS_CJK_RE.test(k));
    if (cjkKeys.length) {
      const added = [...new Set(cjkKeys.map((k) => translator.convert(k).text.trim()).filter((k) => k && !HAS_CJK_RE.test(k) && !e.keys.includes(k)))];
      if (added.length) {
        push({ id: `entry:${e.id}:keys`, group: 'Từ khóa', label: `Từ khóa ${name}`, entryId: e.id, defaultOn: true, note: 'Thêm bản dịch, giữ nguyên từ khóa gốc.', before: e.keys.join(', '), after: [...e.keys, ...added].join(', '), field: 'keys', keysToAdd: added });
      }
    }
    if (includeComments && HAS_CJK_RE.test(e.comment || '')) {
      push({ id: `entry:${e.id}:comment`, group: 'Comment', label: `Comment ${name}`, entryId: e.id, defaultOn: false, note: 'getwi()/tham chiếu tới comment cũ sẽ gãy — chỉ chọn khi chắc chắn không ai gọi entry này theo tên.', before: e.comment, after: translator.convert(e.comment).text, field: 'comment' });
    }
  }

  (data.extensions?.regex_scripts || []).forEach((r, idx) => {
    if (typeof r.replaceString !== 'string' || !HAS_CJK_RE.test(r.replaceString)) return;
    push({ id: `regex:${idx}`, group: 'Regex', label: `Regex "${r.scriptName || idx}" (replaceString)`, regexIndex: idx, defaultOn: false, note: 'Chỉ dịch chữ hiển thị, chừa thẻ HTML/script/style — kiểm tra lại giao diện sau khi dịch.', before: r.replaceString, after: translateProse(r.replaceString, translator, protectedTerms), field: 'replaceString' });
  });

  const skipped = {
    dataEntries: (data.character_book?.entries || []).filter((e) => isDataEntry(e) && HAS_CJK_RE.test(e.content || '')).length,
    scripts: thScriptList(data.extensions?.tavern_helper?.scripts || []).filter((s) => HAS_CJK_RE.test(s.content || '')).length,
    comments: includeComments ? 0 : (data.character_book?.entries || []).filter((e) => HAS_CJK_RE.test(e.comment || '')).length,
  };
  return {
    items,
    protectedCount: protectedTerms.size,
    skipped,
    totals: { cjkBefore: items.reduce((n, i) => n + i.cjkBefore, 0), cjkAfter: items.reduce((n, i) => n + i.cjkAfter, 0) },
  };
}

/** Áp dụng các mục đã chọn. Trả về số mục đã đổi. */
export function applyCardTranslation(cardState, items, selectedIds = null) {
  const data = cardState?.data;
  if (!data) return 0;
  const pick = selectedIds ? new Set(selectedIds) : null;
  const entryById = new Map((data.character_book?.entries || []).map((e) => [String(e.id), e]));
  let n = 0;
  for (const item of items) {
    if (pick ? !pick.has(item.id) : !item.defaultOn) continue;
    if (item.path) {
      let obj = cardState;
      for (let i = 0; i < item.path.length - 1; i++) obj = obj?.[item.path[i]];
      if (!obj) continue;
      obj[item.path[item.path.length - 1]] = item.after;
      n++;
    } else if (item.entryId !== undefined) {
      const e = entryById.get(String(item.entryId));
      if (!e) continue;
      if (item.field === 'keys') e.keys = [...e.keys, ...item.keysToAdd.filter((k) => !e.keys.includes(k))];
      else e[item.field] = item.after;
      n++;
    } else if (item.regexIndex !== undefined) {
      const r = data.extensions?.regex_scripts?.[item.regexIndex];
      if (!r) continue;
      r.replaceString = item.after;
      n++;
    }
  }
  return n;
}
