/**
 * QA — Hạng mục 0a (mã hóa), 0b (cắt xén) và 7 (ngôn ngữ gốc còn sót).
 *
 * Nguyên tắc của hạng mục 7: chỉ báo chữ mà NGƯỜI DÙNG hoặc AI nhìn thấy. Khóa object, vế so sánh, bảng quy đổi
 * giá trị cũ, regex, selector, tên file, URL, console… là kỹ thuật — không báo.
 */
import { CJK_RE, CJK_RUN, CJK_CLASS } from './qa-context.js';

/* ------------------------------------------------------------------ */
/* Mã hóa                                                               */
/* ------------------------------------------------------------------ */

const REPLACEMENT = '\ufffd';
// UTF-8 bị đọc nhầm thành Latin-1/Windows-1252: "Ã¡", "áº£", "Æ°", "Ä‘", "â€œ"
const MOJIBAKE = /(?:Ã[\u0080-\u00bf]|á[º»][\u0080-\u00bf\u2018-\u203a]|Æ[°¡]|Ä[‘\u0091\u0083ƒ]|â€[œ\u009d™˜”“]|ï¿½)/g;

export function findEncodingDamage(text) {
  const s = String(text || '');
  const at = s.indexOf(REPLACEMENT);
  if (at >= 0) {
    const count = s.split(REPLACEMENT).length - 1;
    return { kind: 'replacement', pos: at, len: 1, count };
  }
  const hits = [...s.matchAll(MOJIBAKE)];
  if (hits.length >= 3) return { kind: 'mojibake', pos: hits[0].index, len: hits[0][0].length, count: hits.length };
  return null;
}

/* ------------------------------------------------------------------ */
/* Cắt xén                                                              */
/* ------------------------------------------------------------------ */

const KNOWN_PAIRED_TAGS = ['UpdateVariable', 'JSONPatch', 'json_patch', 'initvar', 'script', 'style'];
const DANGLING = /(?:[\p{L}\d)][,;]|\s(?:và|của|với|nhưng|hoặc|để|một|những|các|trong|khi|rằng|vì|do|tại|bởi|the|of|and|to|with|in|a|an))$/iu;

/**
 * Dấu hiệu bị cắt cụt chắc chắn. Trả về [{ code, message, suggestion, pos, len }].
 * @param {{ ejs?: boolean, closedElsewhere?: (tag:string)=>boolean, consumed?: (tag:string)=>boolean }} opts
 */
export function findTruncation(text, { ejs = false, closedElsewhere = () => false, consumed = () => false } = {}) {
  const s = String(text || '');
  const out = [];
  if (!s.trim()) return out;

  const fences = [...s.matchAll(/^[ \t]*(`{3,}|~{3,})/gm)];
  if (fences.length % 2 === 1) {
    const last = fences[fences.length - 1];
    out.push({ code: 'FENCE', message: `Khối code \`\`\` mở mà chưa đóng (đếm được ${fences.length} dấu \`\`\`).`, suggestion: 'Thêm ``` ở cuối khối, hoặc khôi phục phần bị cắt.', pos: last.index, len: last[0].length });
  }

  // Nhắc tới thẻ trong câu văn ("xuất ra trong <UpdateVariable>:") không phải khối: chỉ xét thẻ mở đứng đầu dòng.
  const noInline = s.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
  const seen = new Set();
  const check = (tag, known) => {
    if (seen.has(tag.toLowerCase())) return;
    seen.add(tag.toLowerCase());
    if (ejs && known && tag !== 'UpdateVariable') return;
    const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let open = 0;
    let firstOpen = null;
    for (const m of noInline.matchAll(new RegExp(`<(/?)${esc}(?:\\s[^<>]*)?(/?)>`, 'gi'))) {
      if (m[1]) open = Math.max(0, open - 1);
      else if (!m[2]) {
        const lineStart = noInline.lastIndexOf('\n', m.index - 1) + 1;
        if (!/^[ \t>*-]*$/.test(noInline.slice(lineStart, m.index))) continue;
        open++;
        firstOpen = m;
      }
    }
    if (!open || !firstOpen) return;
    if (!known && (closedElsewhere(tag) || consumed(tag))) return;
    // dòng cuối viết <X> thay vì </X> — lỗi gõ rất hay gặp, sửa tự động được
    const tail = s.trimEnd();
    const typo = !known && open >= 2 && new RegExp(`<${esc}>$`, 'i').test(tail);
    if (typo) {
      const pos = tail.length - tag.length - 2;
      out.push({ code: 'TAG_TYPO', message: `Dòng cuối viết thẻ mở <${tag}> thay vì thẻ đóng </${tag}> — khối này không bao giờ được đóng.`, suggestion: `Đổi dòng cuối thành </${tag}>.`, pos, len: tag.length + 2, replacement: `</${tag}>` });
      return;
    }
    out.push({ code: 'TAG', message: `Khối <${tag}> mở ra nhưng không có </${tag}> đóng phía sau.`, suggestion: `Thêm </${tag}> còn thiếu, hoặc khôi phục phần bị cắt.`, pos: firstOpen.index, len: firstOpen[0].length });
  };
  for (const tag of KNOWN_PAIRED_TAGS) check(tag, true);
  // thẻ bao cả mục: <Tên_mục> ở ngay dòng đầu
  const wrap = noInline.match(/^\s*<([\p{L}_][\p{L}\p{N}_\-. ]{0,60}?)>[ \t]*\r?\n/u);
  if (wrap && !ejs) check(wrap[1], false);

  const t = s.trim();
  if ((t.startsWith('{') && !t.startsWith('{{')) || (t.startsWith('[') && /^\[\s*[{"\d]/.test(t))) {
    try {
      JSON.parse(t);
    } catch (err) {
      if (/end of (JSON )?input|Unterminated/i.test(err.message)) out.push({ code: 'JSON', message: 'Nội dung JSON kết thúc giữa chừng.', suggestion: 'Khôi phục phần JSON bị mất.', pos: s.trimEnd().length - 1, len: 1 });
    }
  }

  // câu văn dài đứt giữa chừng: "…, và" / "…,"
  if (!ejs) {
    const lastLine = t.slice(t.lastIndexOf('\n') + 1).trim();
    if (lastLine.length >= 60 && !/[<>{}|=]/.test(lastLine) && DANGLING.test(lastLine)) {
      const tail = lastLine.slice(-40);
      out.push({ code: 'SENTENCE', message: `Câu cuối dừng giữa chừng: "…${tail}".`, suggestion: 'Viết nốt câu, hoặc khôi phục phần bị cắt từ bản gốc.', pos: s.trimEnd().length - tail.length, len: tail.length });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Chữ gốc còn sót trong văn bản                                        */
/* ------------------------------------------------------------------ */

const NOTE_BEFORE = /(?:tên gốc|tên hán|hán tự|chữ hán|tiếng trung|nguyên văn|bản gốc|tên khác|alias|原名|phiên âm|hanzi|chinese)[^\n]{0,24}$/i;
const OPENERS = /[(（[［【〔「『《]\s*[^()（）\n]{0,24}$/;

/**
 * Các đoạn CJK trong văn bản, đã bỏ phần chú thích cố ý: "Lý Tố (李溯)", "Tên gốc: 李溯".
 * @param {(run:string)=>boolean} isTechnical chuỗi dùng đồng bộ làm khóa/enum/thẻ regex → không báo
 */
export function findForeignText(text, isTechnical = () => false) {
  const s = String(text || '');
  if (!CJK_RE.test(s)) return null;
  const hits = [];
  let count = 0;
  let notes = 0;
  for (const m of s.matchAll(CJK_RUN)) {
    const before = s.slice(Math.max(0, m.index - 40), m.index);
    const after = s[m.index + m[0].length] || '';
    const line = before.slice(before.lastIndexOf('\n') + 1);
    if (/^[\u3040-\u30ff]{1,2}$/.test(m[0])) {
      notes++; // の, っ… trang trí
      continue;
    }
    const annotated = /^\s*[(（]\s*[^)）\u4e00-\u9fff]{2,}[)）]/.test(s.slice(m.index + m[0].length, m.index + m[0].length + 60)) || NOTE_BEFORE.test(line) || (OPENERS.test(line) && /\p{L}/u.test(line.replace(CJK_RUN, '')) && /[)）\]］】〕」』》,，、/\s]/.test(after));
    if (annotated || isTechnical(m[0]) || isInsideTagName(s, m.index)) {
      notes++;
      continue;
    }
    count += m[0].length;
    hits.push({ pos: m.index, len: m[0].length, text: m[0] });
  }
  const letters = (s.match(/\p{L}/gu) || []).length || 1;
  return { hits, count, notes, ratio: count / letters };
}

/** <选项>, </选项>, thuộc tính class="中文": tên thẻ/kỹ thuật */
function isInsideTagName(s, i) {
  const from = Math.max(0, i - 40);
  const open = s.lastIndexOf('<', i);
  if (open < from) return false;
  const seg = s.slice(open, i);
  return /^<\/?[^\s<>]*$/.test(seg);
}

/* ------------------------------------------------------------------ */
/* Chữ hiển thị trong HTML                                              */
/* ------------------------------------------------------------------ */

const UI_ATTR = new RegExp(`\\b(title|placeholder|alt|aria-label|label|value|data-tip|data-tooltip)\\s*=\\s*("[^"]*[${CJK_CLASS}][^"]*"|'[^']*[${CJK_CLASS}][^']*')`, 'gi');

/** Các đoạn CJK người dùng nhìn thấy trong HTML (bỏ script/style/comment/tên thẻ). */
export function findForeignHtml(html, isTechnical = () => false) {
  const s = String(html || '');
  if (!CJK_RE.test(s)) return null;
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  const attrs = [];
  const stripped = s
    .replace(/<script[\s\S]*?<\/script\s*>/gi, blank)
    .replace(/<style[\s\S]*?<\/style\s*>/gi, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
  for (const m of stripped.matchAll(UI_ATTR)) {
    const inner = m[2].match(CJK_RUN);
    if (inner && !isTechnical(inner[0])) attrs.push({ pos: m.index + m[0].indexOf(inner[0]), len: inner[0].length, text: inner[0] });
  }
  const text = stripped.replace(/<[^>]*>/g, blank);
  const hits = [];
  for (const m of text.matchAll(CJK_RUN)) if (!isTechnical(m[0])) hits.push({ pos: m.index, len: m[0].length, text: m[0] });
  return { hits: [...hits, ...attrs].sort((a, b) => a.pos - b.pos) };
}

/* ------------------------------------------------------------------ */
/* Chuỗi trong code JS                                                  */
/* ------------------------------------------------------------------ */

const UI_PROPS = new Set(['textContent', 'innerText', 'innerHTML', 'outerHTML', 'title', 'placeholder', 'alt', 'label', 'ariaLabel']);
const UI_KEYS = /^(?:label|title|text|message|msg|placeholder|tooltip|tip|hint|desc|description|caption|header|heading|okButton|cancelButton|content|html)$/i;
const UI_CALLS = new Set(['alert', 'confirm', 'prompt', 'callGenericPopup', 'callPopup', 'print', 'createTextNode', 'toast', 'notify', 'showToast']);
const UI_METHODS = new Set(['text', 'html', 'append', 'prepend', 'before', 'after', 'insertAdjacentHTML', 'info', 'success', 'warning', 'warn', 'error', 'setAttribute', 'attr', 'fillText', 'val']);
const TECH_METHODS = new Set(['includes', 'indexOf', 'lastIndexOf', 'startsWith', 'endsWith', 'match', 'matchAll', 'test', 'exec', 'replace', 'replaceAll', 'split', 'get', 'has', 'set', 'delete', 'add', 'querySelector', 'querySelectorAll', 'closest', 'matches', 'find', 'filter', 'getItem', 'setItem', 'removeItem', 'getAttribute', 'hasAttribute', 'on', 'off', 'addEventListener', 'log', 'debug', 'group', 'time', 'assert', 'push', 'unshift', 'localeCompare', 'concat']);

/** 'ui' = người dùng thấy · 'tech' = kỹ thuật · 'unknown' */
export function stringRole(js, node) {
  let n = node.type === 'TemplateElement' ? node._parent || node : node;
  const value = node.type === 'TemplateElement' ? node.value.cooked || '' : String(node.value ?? '');
  if (/^(?:https?:|data:|\/|\.\/)/.test(value) || /\.(?:webp|png|jpe?g|gif|svg|mp3|ogg|wav|json|js|css|ttf|woff2?)\b/i.test(value)) return 'tech';
  const visibleHtml = /<[a-z][^>]*>/i.test(value);
  for (let p = n._parent, i = 0; p && i < 10; n = p, p = p._parent, i++) {
    switch (p.type) {
      case 'Property':
        if (p.key === n && p.value !== n) return 'tech';
        if (p.value === n || true) {
          const k = String(p.key.name ?? p.key.value ?? '');
          if (UI_KEYS.test(k) && !p.computed) return 'ui';
          return visibleHtml ? 'ui' : 'unknown';
        }
      // eslint-disable-next-line no-fallthrough
      case 'MemberExpression':
        if (p.property === n) return 'tech';
        if (!p.computed && TECH_METHODS.has(p.property.name)) return 'tech'; // ['中','文'].includes(x)
        if (p.computed) return 'unknown';
        break;
      case 'SwitchCase':
        return 'tech';
      case 'BinaryExpression':
        if (p.operator !== '+') return 'tech';
        break;
      case 'TemplateLiteral':
        break;
      case 'ArrayExpression': {
        // ['正常', 'Bình thường'] / danh sách bí danh
        const hasOther = p.elements.some((e) => e && e !== n && e.type === 'Literal' && typeof e.value === 'string' && e.value && !CJK_RE.test(e.value));
        if (hasOther) return 'tech';
        break;
      }
      case 'AssignmentExpression': {
        if (p.right !== n) return 'tech';
        const prop = p.left.type === 'MemberExpression' ? String(p.left.property.name ?? p.left.property.value ?? '') : '';
        if (UI_PROPS.has(prop)) return 'ui';
        return visibleHtml ? 'ui' : 'unknown';
      }
      case 'NewExpression':
      case 'CallExpression': {
        if (p.callee === n) break;
        const cal = p.callee;
        // f('Tên tiếng Việt', '旧名'): truyền cả tên mới lẫn tên cũ để tra cứu
        if (p.arguments.some((a) => a !== n && a.type === 'Literal' && typeof a.value === 'string' && /\p{L}{2}/u.test(a.value) && !CJK_RE.test(a.value)) && !/toastr/.test(js.code.slice(cal.start, cal.start + 12))) return 'tech';
        if (cal.type === 'Identifier') {
          if (cal.name === 'RegExp' || cal.name === 'Set' || cal.name === 'Map') return 'tech';
          if (UI_CALLS.has(cal.name)) return 'ui';
          if (/^(?:getwi|getWorldInfo|activewi|getvar|setvar|getButtonEvent|eventOn|eventEmit|require|import)$/i.test(cal.name)) return 'tech';
          return visibleHtml ? 'ui' : 'unknown';
        }
        const obj = cal.object ? js.code.slice(cal.object.start, Math.min(cal.object.end, cal.object.start + 40)) : '';
        const m = String(cal.property?.name || '');
        if (/^console\b/.test(obj)) return 'tech';
        if (/toastr\b/.test(obj) || UI_CALLS.has(m)) return 'ui';
        if (UI_METHODS.has(m)) return m === 'attr' || m === 'setAttribute' ? (p.arguments[0] === n ? 'tech' : 'ui') : 'ui';
        if (TECH_METHODS.has(m)) return 'tech';
        return visibleHtml ? 'ui' : 'unknown';
      }
      case 'ConditionalExpression':
        if (p.test === n) return 'tech';
        break;
      case 'LogicalExpression':
        break;
      case 'ThrowStatement':
        return 'tech';
      case 'ExpressionStatement':
      case 'ReturnStatement':
      case 'VariableDeclarator':
        return visibleHtml ? 'ui' : 'unknown';
      default:
        return visibleHtml ? 'ui' : 'unknown';
    }
  }
  return visibleHtml ? 'ui' : 'unknown';
}

/**
 * Chuỗi CJK trong một unit code, đã phân vai. Trả về [{ role, pos, len, text }].
 */
export function foreignStrings(unit, isTechnical = () => false) {
  const { js } = unit;
  if (!js) return [];
  const out = [];
  for (const { value, node } of js.strings()) {
    if (!CJK_RE.test(value)) continue;
    // chuỗi code lồng được soi riêng như một unit khác
    if (value.length > 2000 && /\b(?:function|const|=>)\b/.test(value) && !/^\s*</.test(value)) continue;
    const role = stringRole(js, node);
    if (role === 'tech') continue;
    let run;
    if (/<[a-z!][^>]*>/i.test(value)) {
      const f = findForeignHtml(value, isTechnical);
      if (!f?.hits.length) continue;
      run = f.hits[0].text;
    } else {
      run = (value.match(CJK_RUN) || []).find((r) => !isTechnical(r));
      if (!run) continue;
    }
    const raw = js.code.slice(node.start, node.end);
    const inRaw = raw.indexOf(run);
    out.push({ role, pos: node.start + Math.max(0, inRaw), len: inRaw >= 0 ? run.length : Math.min(raw.length, 60), text: value.replace(/\s+/g, ' ').trim().slice(0, 80), run });
  }
  return out;
}
