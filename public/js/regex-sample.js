/**
 * Sinh một chuỗi khớp với regex cho trước — dùng khi card có regex dựng giao diện mà không mục
 * Worldbook nào có ví dụ. Chỉ là "đoán có kiểm chứng": kết quả luôn được chạy lại qua chính regex,
 * không khớp thì trả null chứ không đưa mẫu sai.
 */
import { parseSTRegex } from './utils.js';

const TEXT = 'Nội dung mẫu';

/** Bộ đọc regex tối thiểu: đủ cho các mẫu hay gặp trong card (nhóm, lớp ký tự, lượng từ, nhìn trước/sau). */
function parse(src) {
  let i = 0;
  let groups = 0;
  const alt = () => {
    const branches = [seq()];
    while (src[i] === '|') {
      i++;
      branches.push(seq());
    }
    return branches.length === 1 ? branches[0] : { t: 'alt', branches };
  };
  const seq = () => {
    const items = [];
    while (i < src.length && src[i] !== '|' && src[i] !== ')') {
      const atom = readAtom();
      if (!atom) continue;
      items.push(quantified(atom));
    }
    return { t: 'seq', items };
  };
  const quantified = (atom) => {
    const m = /^(?:\*|\+|\?|\{(\d+)(?:(,)(\d*))?\})/.exec(src.slice(i, i + 20));
    if (!m) return atom;
    i += m[0].length;
    let min = 0;
    let max = Infinity;
    if (m[0] === '+') min = 1;
    else if (m[0] === '?') max = 1;
    else if (m[0] !== '*') {
      min = Number(m[1]);
      max = m[2] ? (m[3] ? Number(m[3]) : Infinity) : min;
    }
    if (src[i] === '?') i++;
    return { t: 'rep', atom, min, max };
  };
  const readAtom = () => {
    const c = src[i++];
    if (c === '^' || c === '$') return null;
    if (c === '.') return { t: 'any' };
    if (c === '(') {
      let kind = 'group';
      let index = 0;
      let name = null;
      if (src[i] === '?') {
        const m = /^\?(?:<([^=!>][^>]*)>|(<?[=!])|[a-z-]*:)/i.exec(src.slice(i, i + 60));
        if (m) {
          i += m[0].length;
          if (m[2]) kind = 'look';
          else if (m[1]) {
            index = ++groups;
            name = m[1];
          }
        }
      } else index = ++groups;
      const body = alt();
      i++; // ')'
      return kind === 'look' ? null : { t: 'group', index, name, body };
    }
    if (c === '[') {
      let j = i;
      if (src[j] === '^') j++;
      if (src[j] === ']') j++;
      while (j < src.length && src[j] !== ']') j += src[j] === '\\' ? 2 : 1;
      const body = src.slice(i, j);
      i = j + 1;
      return { t: 'class', body };
    }
    if (c === '\\') {
      const e = src[i++];
      if (/[1-9]/.test(e)) {
        let n = e;
        while (/\d/.test(src[i] || '')) n += src[i++];
        return { t: 'back', index: Number(n) };
      }
      if (e === 'k' && src[i] === '<') {
        const end = src.indexOf('>', i);
        const name = src.slice(i + 1, end);
        i = end + 1;
        return { t: 'back', name };
      }
      if (e === 'b' || e === 'B') return null;
      if (e === 'u' || e === 'x') {
        const m = (e === 'u' ? /^(?:\{([0-9a-f]+)\}|([0-9a-f]{4}))/i : /^()([0-9a-f]{2})/i).exec(src.slice(i, i + 10));
        if (m) {
          i += m[0].length;
          return { t: 'lit', c: String.fromCodePoint(parseInt(m[1] || m[2], 16)) };
        }
      }
      if (e === 'p' || e === 'P') {
        const end = src.indexOf('}', i);
        i = end + 1;
        return { t: 'lit', c: 'a' };
      }
      const known = { n: '\n', r: '\r', t: '\t', s: ' ', S: 'a', d: '1', D: 'a', w: 'a', W: ' ' };
      return { t: 'lit', c: known[e] ?? e };
    }
    return { t: 'lit', c };
  };
  return alt();
}

const CLASS_TRIES = ['a', '1', ' ', '\n', 'Đ', '-', '_', '|', '｜', ':', '"', '<', '>', '/', '=', '【', '】'];

function pickFromClass(body, flags) {
  let re;
  try {
    re = new RegExp(`^[${body}]$`, flags.replace(/[gy]/g, ''));
  } catch {
    return 'a';
  }
  for (const c of CLASS_TRIES) if (re.test(c)) return c;
  const first = /^\^?\\?([\s\S])/.exec(body);
  return first ? first[1] : 'a';
}

/** Chuỗi chữ cho đoạn "ăn hết" ([\s\S]*?, .*?, [^"]+): dùng câu mẫu nếu lớp ký tự cho phép. */
function fillerFor(atom, flags, { inline }) {
  const text = inline ? 'Mẫu' : TEXT;
  if (atom.t === 'any') return text;
  if (atom.t !== 'class') return null;
  try {
    const re = new RegExp(`^[${atom.body}]+$`, flags.replace(/[gy]/g, ''));
    for (const t of [text, 'Mau', 'mau', '12', '1']) if (re.test(t)) return t;
  } catch {
    /* lớp ký tự lạ */
  }
  return null;
}

function generate(ast, flags, variant) {
  const captured = new Map();
  const walk = (n) => {
    switch (n.t) {
      case 'seq':
        return n.items.map(walk).join('');
      case 'alt':
        return walk(n.branches[Math.min(variant.branch, n.branches.length - 1)]);
      case 'group': {
        const s = walk(n.body);
        if (n.index) captured.set(n.index, s);
        if (n.name) captured.set(n.name, s);
        return s;
      }
      case 'lit':
        return n.c;
      case 'any':
        return 'a';
      case 'class':
        return pickFromClass(n.body, flags);
      case 'back':
        return captured.get(n.name ?? n.index) ?? '';
      case 'rep': {
        // nhóm "(?:(?!…)[\s\S])*" là cách viết khác của "[\s\S]*?"
        const inner = n.atom.t === 'group' && n.atom.body.t === 'seq' && n.atom.body.items.length === 1 ? n.atom.body.items[0] : n.atom;
        // "[^>]*>" chỉ là phần thuộc tính thừa trước dấu đóng thẻ
        if (!n.min && inner.t === 'class' && /^\^[<>]{1,2}$/.test(inner.body)) return '';
        if (n.max > 8) {
          const f = variant.fill ? fillerFor(inner, flags, { inline: variant.inline }) : null;
          if (f) {
            if (n.atom.t === 'group' && n.atom.index) captured.set(n.atom.index, f);
            return f;
          }
        }
        let out = '';
        for (let k = 0; k < Math.max(n.min, variant.optional && n.max >= 1 && n.max <= 8 ? 1 : 0); k++) out += walk(n.atom);
        return out;
      }
      default:
        return '';
    }
  };
  return walk(ast);
}

/** Mẫu kiểu `<thẻ a="…" b="…">nội dung</thẻ>` cho regex kiểm thuộc tính bằng nhìn trước (?=[^>]*\bname=…). */
function attributeSample(source) {
  const tag = /<([\p{L}_][\p{L}\p{N}_-]*)/u.exec(source)?.[1];
  if (!tag) return null;
  const attrs = new Map();
  for (const m of source.matchAll(/(?:\\b|\\s[*+])([A-Za-z_][\w-]*)(?:\\s\*)?=(?:\\s\*)?(?=(.{0,60}))/g)) {
    if (attrs.has(m[1])) continue;
    const fixed = /["'](?:\(\?:)?([\p{L}][\p{L}\p{N} ]*)["'|]/u.exec(m[2]);
    attrs.set(m[1], fixed ? fixed[1] : 'Mẫu');
  }
  const list = [...attrs].map(([k, v]) => ` ${k}="${v}"`).join('');
  return `<${tag}${list}>\n${TEXT}\n</${tag}>`;
}

/** Chuỗi khớp regex kiểu SillyTavern (`/…/gi` hoặc chuỗi thường); null nếu không sinh được. */
export function sampleForRegex(findRegex) {
  const src = String(findRegex || '');
  if (!src) return null;
  let re;
  try {
    re = parseSTRegex(src);
  } catch {
    return null;
  }
  const flags = re.flags;
  const byAttrs = /\(\?=/.test(re.source) ? attributeSample(re.source) : null;
  if (byAttrs) {
    re.lastIndex = 0;
    if (re.test(byAttrs)) return byAttrs;
  }
  let ast;
  try {
    ast = parse(re.source);
  } catch {
    return null;
  }
  for (const branch of [0, 1, 2]) {
    for (const v of [
      { fill: true, inline: false, optional: false },
      { fill: true, inline: true, optional: true },
      { fill: false, inline: true, optional: false },
      { fill: false, inline: true, optional: true },
    ]) {
      let s;
      try {
        s = generate(ast, flags, { ...v, branch });
      } catch {
        continue;
      }
      if (!s.trim() || s.length > 4000) continue;
      for (const cand of [s, `\n${s}\n`]) {
        re.lastIndex = 0;
        const m = re.exec(cand);
        if (m && m[0].trim()) return cand.trim();
      }
    }
  }
  return null;
}
