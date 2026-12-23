/**
 * Bộ chuyển Hán → Việt kiểu QuickTranslate (VietPhrase / Names / Phiên âm).
 *
 * - Từ điển dạng "中文=nghĩa" hoặc "中文 = nghĩa" (mỗi dòng 1 mục; "a/b" hoặc "a|b" → lấy nghĩa đầu).
 * - Nhiều tầng ưu tiên: Names (tên riêng) → VietPhrase (cụm từ) → Phiên âm (từng chữ).
 * - Ghép dài nhất (longest match) trên từng đoạn CJK; phần chữ Latin/Việt giữ nguyên.
 * - `protectedTerms`: chuỗi CJK phải giữ nguyên (tên biến, enum, comment được getwi tra cứu…).
 *
 * Module thuần (không DOM) để dùng được cả trong trình duyệt, CLI và test.
 */

const HAN = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u{20000}-\\u{2fa1f}';
const KANA = '\\u3040-\\u30ff';
const CJK_PUNCT = '\\u3000-\\u303f\\uff00-\\uffef';
/** Một "đoạn CJK": chữ Hán/Kana và dấu câu toàn khổ đi liền nhau. */
export const CJK_RUN_RE = new RegExp(`[${HAN}${KANA}${CJK_PUNCT}]+`, 'gu');
export const HAS_CJK_RE = new RegExp(`[${HAN}${KANA}]`, 'u');
const HAN_CHAR_RE = new RegExp(`^[${HAN}${KANA}]$`, 'u');

const PUNCT = {
  '，': ',', '、': ',', '。': '.', '．': '.', '！': '!', '？': '?', '：': ':', '；': ';',
  '（': '(', '）': ')', '【': '[', '】': ']', '〔': '[', '〕': ']', '［': '[', '］': ']',
  '「': '"', '」': '"', '『': '"', '』': '"', '《': '«', '》': '»', '〈': '‹', '〉': '›',
  '～': '~', '…': '…', '—': '—', '　': ' ', '·': '·', '・': '·', '％': '%', '＋': '+',
  '－': '-', '＝': '=', '／': '/', '＼': '\\', '＆': '&', '＊': '*', '＃': '#', '＠': '@',
  '＜': '<', '＞': '>', '｜': '|', '＂': '"', '＇': "'", '｛': '{', '｝': '}', '＿': '_',
};
const OPENERS = new Set(['(', '[', '«', '‹', '{']);
const SENTENCE_END = new Set(['.', '!', '?', '…']);

function fullwidthToAscii(ch) {
  if (PUNCT[ch] !== undefined) return PUNCT[ch];
  const code = ch.codePointAt(0);
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCodePoint(code - 0xfee0); // Ａ１ → A1
  return ch;
}

/** Parse một file từ điển → Map(chuỗi Hán → nghĩa). */
export function parseDictionary(text) {
  const map = new Map();
  let maxLen = 1;
  const src = String(text || '').replace(/^﻿/, '');
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (!key || !HAS_CJK_RE.test(key)) continue;
    value = value.split(/[/|]/)[0].trim();
    if (!value) continue;
    map.set(key, value);
    const len = [...key].length;
    if (len > maxLen) maxLen = len;
  }
  return { map, maxLen, size: map.size };
}

/** Dự phòng cho vài hư từ rất hay gặp mà nhiều bảng phiên âm bỏ sót (ưu tiên thấp nhất). */
const FALLBACK_DICT = '的=đích\n了=liễu\n着=trứ\n么=ma\n吗=ma\n呢=ni\n吧=ba\n啊=a\n哦=nga\n嗯=ân';

export class Translator {
  constructor() {
    /** @type {{ name: string, kind: string, priority: number, map: Map<string,string>, maxLen: number }[]} */
    this.layers = [];
    this.maxLen = 1;
    this.addDictionary('__fallback__', FALLBACK_DICT, 'fallback', 1000);
  }

  /**
   * kind: 'names' | 'vietphrase' | 'phienam' — quyết định ưu tiên mặc định (nhỏ = ưu tiên hơn).
   */
  addDictionary(name, textOrParsed, kind = 'vietphrase', priority = null) {
    const parsed = typeof textOrParsed === 'string' ? parseDictionary(textOrParsed) : textOrParsed;
    const defaultPriority = { names: 0, vietphrase: 10, phienam: 100 }[kind] ?? 50;
    this.layers = this.layers.filter((l) => l.name !== name);
    this.layers.push({ name, kind, priority: priority ?? defaultPriority, map: parsed.map, maxLen: Math.min(parsed.maxLen, 32) });
    this.layers.sort((a, b) => a.priority - b.priority);
    this.maxLen = Math.max(1, ...this.layers.map((l) => l.maxLen));
    return parsed.size;
  }

  removeDictionary(name) {
    this.layers = this.layers.filter((l) => l.name !== name);
    this.maxLen = Math.max(1, ...this.layers.map((l) => l.maxLen));
  }

  get ready() {
    return this.layers.some((l) => l.kind !== 'fallback');
  }

  lookup(s) {
    for (const layer of this.layers) {
      if (layer.maxLen < [...s].length) continue;
      const v = layer.map.get(s);
      if (v !== undefined) return { value: v, kind: layer.kind };
    }
    return null;
  }

  /** Chuyển 1 đoạn CJK thuần → mảng token { text, type: 'word'|'punct'|'unknown', kind } */
  tokenizeRun(run) {
    const chars = [...run];
    const out = [];
    let i = 0;
    while (i < chars.length) {
      const ch = chars[i];
      if (!HAN_CHAR_RE.test(ch)) {
        const ascii = fullwidthToAscii(ch);
        if (/^[A-Za-z0-9]$/.test(ascii)) {
          // gom chữ/số toàn khổ liền nhau: １２３ → "123"
          let word = ascii;
          while (i + 1 < chars.length && /^[A-Za-z0-9]$/.test(fullwidthToAscii(chars[i + 1]))) word += fullwidthToAscii(chars[++i]);
          out.push({ text: word, type: 'word', kind: 'raw' });
        } else {
          out.push({ text: ascii, type: 'punct' });
        }
        i++;
        continue;
      }
      let matched = null;
      let len = Math.min(this.maxLen, chars.length - i);
      for (; len >= 1; len--) {
        const piece = chars.slice(i, i + len).join('');
        if (len > 1 && !chars.slice(i, i + len).every((c) => HAN_CHAR_RE.test(c))) continue;
        const hit = this.lookup(piece);
        if (hit) {
          matched = hit;
          break;
        }
      }
      if (matched) {
        out.push({ text: matched.value, type: 'word', kind: matched.kind });
        i += len;
      } else {
        out.push({ text: ch, type: 'unknown' });
        i++;
      }
    }
    return out;
  }

  /** Ghép token thành câu: khoảng trắng giữa từ, dính dấu câu, viết hoa đầu câu. */
  static joinTokens(tokens, capitalizeFirst) {
    let s = '';
    let capNext = capitalizeFirst;
    for (const t of tokens) {
      if (t.type === 'punct') {
        const p = t.text;
        if (p === ' ') {
          if (!s.endsWith(' ')) s += ' ';
          continue;
        }
        if (OPENERS.has(p) || p === '"') {
          // dấu mở: cách trước, dính sau; lời thoại sau ":" hoặc đầu câu viết hoa
          if (!s.trim() || /[:.!?…]\s*$/.test(s)) capNext = true;
          if (s && !/[\s([«‹{"]$/.test(s)) s += ' ';
          s += p;
        } else {
          s = s.replace(/ +$/, '') + p;
        }
        if (SENTENCE_END.has(p)) capNext = true;
        continue;
      }
      let w = t.text;
      if (capNext && t.kind !== 'names' && t.kind !== 'raw') w = w.charAt(0).toLocaleUpperCase('vi') + w.slice(1);
      capNext = false;
      if (s && !/[\s([«‹{"]$/.test(s)) s += ' ';
      s += w;
    }
    // dấu " đóng: bỏ khoảng trắng trước nó (cặp thứ 2)
    let quoteOpen = false;
    s = s.replace(/ ?"/g, (m) => {
      quoteOpen = !quoteOpen;
      return quoteOpen ? m : '"';
    });
    return s;
  }

  /**
   * Chuyển toàn bộ văn bản: chỉ đụng tới đoạn CJK, giữ nguyên phần còn lại.
   * @returns {{ text: string, converted: number, unknown: string[] }}
   */
  convert(text, { protectedTerms = null, prevText = '', nextText = '' } = {}) {
    const src = String(text ?? '');
    if (!HAS_CJK_RE.test(src) && !/[　-〿＀-￯]/.test(src)) return { text: src, converted: 0, unknown: [] };
    const unknown = new Set();
    let converted = 0;
    const protRe = buildProtectedRegex(protectedTerms);

    // prevText/nextText: văn bản liền kề bên ngoài (đoạn code bị chừa ra…) để viết hoa/cách chữ đúng
    const convertPlain = (plain, ctxBefore = '', ctxAfter = '') =>
      plain.replace(CJK_RUN_RE, (run, offset, whole) => {
        const before = (ctxBefore + whole.slice(0, offset)).slice(-200);
        const after = (whole.slice(offset + run.length) + ctxAfter).slice(0, 200);
        const atSentenceStart = /((^|[.!?…]\s*|\n\s*)|(^|[.!?…:。！？：]\s*|\n\s*)[“‘])$/.test(before) && !/[\p{L}\p{N}]$/u.test(before);
        const tokens = this.tokenizeRun(run);
        tokens.forEach((t) => {
          if (t.type === 'unknown') unknown.add(t.text);
          if (t.type === 'word') converted++;
        });
        let out = Translator.joinTokens(tokens, atSentenceStart);
        if (/[\p{L}\p{N})\]"»}”’]$/u.test(before) && /^[\p{L}\p{N}(«"]/u.test(out)) out = ` ${out}`;
        if (/[\p{L}\p{N},.;:!?]$/u.test(out) && /^[\p{L}\p{N}(«{“‘]/u.test(after)) out = `${out} `;
        else if (/[,.;:!?]$/.test(out) && /^(?:<%|\{\{)/.test(after)) out = `${out} `;
        return out;
      });

    let result;
    if (protRe) {
      result = '';
      let last = 0;
      const glue = (a, b) => (a && b && /[\p{L}\p{N}]$/u.test(a) && /^[\p{L}\p{N}]/u.test(b) && !(HAS_CJK_RE.test(a.slice(-1)) && HAS_CJK_RE.test(b[0])) ? `${a} ${b}` : a + b);
      for (const m of src.matchAll(protRe)) {
        result = glue(glue(result, convertPlain(src.slice(last, m.index), prevText + result, m[0])), m[0]);
        last = m.index + m[0].length;
      }
      result = glue(result, convertPlain(src.slice(last), prevText + result, nextText));
    } else {
      result = convertPlain(src, prevText, nextText);
    }
    return { text: result, converted, unknown: [...unknown] };
  }
}

const protCache = new WeakMap();
function buildProtectedRegex(terms) {
  if (!terms) return null;
  if (protCache.has(terms)) return protCache.get(terms);
  const list = [...terms].filter((t) => t && HAS_CJK_RE.test(t)).sort((a, b) => b.length - a.length);
  const re = list.length ? new RegExp(list.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gu') : null;
  protCache.set(terms, re);
  return re;
}

export function countCjk(text) {
  const m = String(text || '').match(new RegExp(`[${HAN}${KANA}]`, 'gu'));
  return m ? m.length : 0;
}
