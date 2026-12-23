/**
 * Liệt kê MỌI màn hình của card để xem thử được từng cái:
 *  - lời mở đầu (và các lời mở đầu phụ)
 *  - mỗi regex dựng giao diện (bảng chiến đấu, luyện chế, thanh trạng thái…)
 *  - mỗi khối con mà giao diện chính văn / script Tavern Helper biết vẽ (<skill>, <DiceCombat>…)
 *  - trạng thái chiến đấu lấy từ biến ("Đang giao chiến")
 *  - mỗi nút script
 * Nội dung mẫu lấy từ ví dụ có thật trong Worldbook / lời mở đầu; không có ví dụ mới tự sinh từ regex.
 */
import { parseSTRegex, setByPath } from './utils.js';
import { sampleForRegex } from './regex-sample.js';
import { thScriptEntries, isMvuFrameworkLoader } from './th-scripts.js';

export const SCREEN_GROUPS = [
  { id: 'greeting', label: 'Lời mở đầu' },
  { id: 'battle', label: 'Chiến đấu' },
  { id: 'main', label: 'Chính văn' },
  { id: 'block', label: 'Khối giao diện' },
  { id: 'status', label: 'Thanh trạng thái' },
  { id: 'button', label: 'Nút script' },
  { id: 'off', label: 'Regex đang tắt' },
  { id: 'custom', label: 'Tự nhập' },
];

export const STATUS_PLACEHOLDER = '<StatusPlaceHolderImpl/>';

const BATTLE_RE = /trận\s*_?(?:đấu|chiến)|giao\s*_?đấu|chi[ếê]n\s*đấu|giao\s*chiến|đấu\s*pháp|combat|battle|战斗|交战|initiative|enemy|kẻ\s*địch|đối\s*thủ|match3|ghép\s*3/i;
const UPDATE_RE = /^(?:update|updatevariable|initvar|jsonpatch|json_patch|variableupdate|analysis)$/i;
const THINK_RE = /cot$|^think|thought|tư\s*duy|suy\s*ngh/i;
const HTML_TAGS = new Set(
  'a abbr article aside audio b big blockquote body br button canvas caption center cite code col colgroup custom-style dd del details dialog div dl dt em embed fieldset figcaption figure font footer form frame g h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li link main map mark meta nav noscript object ol optgroup option p param path picture pre progress q rp rt ruby s samp script section select small source span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul use var video'.split(' ')
);

/** Regex này có vẽ ra gì trên màn hình không (có HTML trong phần thay thế). */
export function isUiRegex(rx) {
  if (!rx || (rx.promptOnly && !rx.markdownOnly)) return false;
  const place = rx.placement;
  if (Array.isArray(place) && place.length && !place.includes(2) && !place.includes(1)) return false;
  return /<(?:div|body|html|!doctype|style|details|table|section|span|p|button|img|article|figure)[\s>]/i.test(String(rx.replaceString || ''));
}

/* ------------------------------------------------------------------ */
/* Tìm khối ví dụ trong nội dung card                                   */
/* ------------------------------------------------------------------ */

function corpusOf(card) {
  const d = card?.data || {};
  const out = [];
  const add = (label, text, on = true) => {
    const s = String(text || '');
    if (s.trim()) out.push({ label, text: s, on });
  };
  add('Lời mở đầu', d.first_mes);
  (d.alternate_greetings || []).forEach((g, i) => add(`Lời mở đầu ${i + 2}`, g));
  add('Ví dụ hội thoại', d.mes_example);
  for (const e of d.character_book?.entries || []) add(e.comment || `Mục #${e.id}`, e.content, e.enabled !== false);
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function dedent(block) {
  const lines = block.replace(/\t/g, '  ').split('\n');
  const rest = lines.slice(1).filter((l) => l.trim());
  const min = rest.length ? Math.min(...rest.map((l) => /^ */.exec(l)[0].length)) : 0;
  return [lines[0].trim(), ...lines.slice(1).map((l) => l.slice(Math.min(min, /^ */.exec(l)[0].length)).trimEnd())].join('\n');
}

/** Bỏ macro/EJS còn sót trong ví dụ — chúng không có nghĩa khi hiển thị. */
const cleanSample = (s) =>
  dedent(
    s
      .replace(/<%[\s\S]*?%>/g, '')
      .replace(/\{\{(?:getvar|setvar|addvar|random|roll|pick|getglobalvar|setglobalvar)::?[^{}]*\}\}/gi, '')
      .trim()
  );

const innerText = (block) => block.replace(/<\/?[^<>]*>/g, '').replace(/[\s.…,:;|｜·\-–—_=*#[\]{}()"'“”‘’<>/\\]+/g, '');

/** Điểm chọn mẫu: ví dụ cụ thể hơn khuôn, dài vừa phải hơn cụt. */
function scoreBlock(b) {
  const inner = innerText(b.text);
  if (inner.length < 2) return -1;
  let s = Math.min(inner.length, 600) / 100;
  if (b.lineStart) s += 3;
  if (b.on) s += 1;
  if (b.example) s += 3;
  if (/nsfw|18\+/i.test(b.text)) s -= 5; // mẫu hiện sẵn nên là mẫu bình thường
  s -= Math.min(6, (b.text.match(/\$\{|YYYY|\[[^\]\n]{2,40}\/[^\]\n]{2,40}\]|<[^<>/]{1,20}>\s*$/g) || []).length * 0.7);
  if (/^\s*\[[^\]]*\]\s*$/.test(b.text.replace(/<\/?[^<>]*>/g, ''))) s -= 6;
  return s;
}

/** Mọi cặp thẻ <T>…</T>, 【T】…【/T】, [T]…[/T] chặt nhất trong nội dung card: tên thẻ → danh sách khối. */
export function indexBlocks(card) {
  const index = new Map();
  const openRe = /<([\p{L}_][\p{L}\p{N}_:.-]*(?: [\p{L}\p{N}_]+){0,4})((?:\s+[\p{L}_:-]+\s*=\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s"'<>]+))*)\s*>|【([^】/\n]{1,30})】|\[([\p{L}][^\]/\n|]{1,30})\]/gu;
  for (const src of corpusOf(card)) {
    const { text } = src;
    openRe.lastIndex = 0;
    let m;
    let budget = 4000;
    // thẻ đóng gần nhất đã dò, theo tên: không dò lại tới cuối văn bản cho mỗi thẻ mở không có thẻ đóng
    const closeAt = new Map();
    while ((m = openRe.exec(text)) && budget-- > 0) {
      const name = m[1] || m[3] || m[4];
      if (m[1] && HTML_TAGS.has(name.toLowerCase())) continue;
      const kind = m[1] ? '<' : m[3] ? '【' : '[';
      const close = kind === '<' ? `</${name}>` : kind === '【' ? `【/${name}】` : `[/${name}]`;
      const from = m.index + m[0].length;
      let end = closeAt.get(close);
      if (end === undefined || (end !== -1 && end < from)) closeAt.set(close, (end = text.indexOf(close, from)));
      if (end === -1 || end - m.index > 60000) continue;
      // có thẻ mở khác cùng tên ở giữa → cái đang xét chỉ là lời nhắc tới thẻ, không phải khối thật
      const between = text.slice(m.index + m[0].length, end);
      const openHead = kind === '<' ? new RegExp(`<${escapeRe(name)}[\\s>]`) : kind === '【' ? `【${name}】` : `[${name}]`;
      if (typeof openHead === 'string' ? between.includes(openHead) : openHead.test(between)) continue;
      const lineBegin = text.lastIndexOf('\n', m.index - 1) + 1;
      const lineStart = !text.slice(lineBegin, m.index).trim();
      const before = text.slice(Math.max(0, lineBegin - 160), m.index);
      const block = { text: cleanSample(text.slice(m.index, end + close.length)), origin: src.label, on: src.on, lineStart, example: /ví dụ|example|例[如：:]|mẫu/i.test(before.split('\n').slice(-3).join('\n')) };
      block.score = scoreBlock(block);
      if (block.score < 0) continue;
      if (!index.has(name)) index.set(name, []);
      const list = index.get(name);
      if (list.length < 60 && !list.some((x) => x.text === block.text)) list.push(block);
    }
  }
  for (const list of index.values()) list.sort((a, b) => b.score - a.score);
  return index;
}

/** Bỏ mọi nhóm (?!…) (kể cả lồng nhau) khỏi mã nguồn regex. */
function dropNegative(src) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    if (src.startsWith('(?!', i)) {
      let depth = 0;
      let inClass = false;
      for (; i < src.length; i++) {
        const c = src[i];
        if (c === '\\') i++;
        else if (inClass) inClass = c !== ']';
        else if (c === '[') inClass = true;
        else if (c === '(') depth++;
        else if (c === ')' && --depth === 0) break;
      }
      continue;
    }
    if (src[i] === '\\') out += src[i++];
    out += src[i] ?? '';
  }
  return out;
}

/** Tên thẻ xuất hiện trong mẫu tìm của regex: <T>, 【T】, [T]. */
export function regexTokens(findRegex) {
  const src = String(findRegex || '').replace(/\\u([0-9a-f]{4})/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  const names = new Set();
  // khối phủ định (?!…) chỉ nói thứ KHÔNG được có trong khối
  const flat = dropNegative(src);
  for (const m of flat.matchAll(/<(?!\/|\\\/|[?!])\(?(?:\?:)?([\p{L}_][\p{L}\p{N}_|-]*)/gu)) for (const n of m[1].split('|')) if (n && !HTML_TAGS.has(n.toLowerCase())) names.add(n);
  for (const m of flat.matchAll(/【(?!\\?\/)(?:\(\?:)?([^】\\/()]+)\)?】/g)) for (const n of m[1].split('|')) names.add(n);
  for (const m of flat.matchAll(/\\\[(?!\\?\/)([\p{L}][^\\\]\n]{1,30})\\\]/gu)) names.add(m[1]);
  return [...names];
}

/** Regex của thanh trạng thái: chỉ bắt thẻ chỗ trống do MVU chèn. */
const isStatusRegex = (tokens) => tokens.length > 0 && tokens.every((t) => /^StatusPlaceHolder/i.test(t));

const matches = (rx, text) => {
  try {
    const re = parseSTRegex(rx.findRegex);
    re.lastIndex = 0;
    return re.test(text);
  } catch {
    return false;
  }
};

/** Tiêu đề ngắn của một mẫu: dòng chữ đầu tiên bên trong khối. */
function variantLabel(text, fallback) {
  const line = text
    .replace(/<\/?[^<>]*>|【\/?[^】]*】/g, '\n')
    .split('\n')
    .map((l) => l.replace(/^[\s|{[(*#>-]+|[\s|})\]*]+$/g, '').trim())
    .find((l) => l.length > 1);
  return line ? (line.length > 48 ? `${line.slice(0, 47)}…` : line) : fallback;
}

/* ------------------------------------------------------------------ */
/* Biến chiến đấu                                                       */
/* ------------------------------------------------------------------ */

const FLAG_RE = /đang\s*_?(?:giao\s*_?chiến|chiến\s*_?đấu|đấu)|(?:is|in)_?(?:combat|battle|fight)|(?:combat|battle)_?(?:active|on|started)|战斗中|交战中|是否(?:战斗|交战)/i;
const FOE_RE = /đối\s*_?thủ|kẻ\s*_?địch|quân\s*_?địch|^địch|enem|opponent|foe|敌|对手|quái/i;
const ALLY_RE = /phe\s*_?ta|đồng\s*_?minh|đồng\s*_?đội|allies|ally|我方|队友/i;

/** Tìm cụm biến chiến đấu: object có cờ "đang giao chiến" (theo schema, thiếu schema thì theo dữ liệu). */
export function findBattleVars(statData, schemaRoot) {
  const found = [];
  const seen = new Set();
  const push = (path, flag, node) => {
    const key = path.join('\u0000');
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ path, flag, node: node || null });
  };
  const walkSchema = (n, path) => {
    if (n?.kind !== 'object' || path.length > 4) return;
    for (const [k, v] of n.children) {
      if (v.kind === 'leaf' && v.type === 'boolean' && FLAG_RE.test(k)) push(path, k, n);
      walkSchema(v, [...path, k]);
    }
  };
  const walkData = (o, path) => {
    if (!o || typeof o !== 'object' || Array.isArray(o) || path.length > 4) return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'boolean' && FLAG_RE.test(k)) push(path, k, null);
      walkData(v, [...path, k]);
    }
  };
  if (schemaRoot) walkSchema(schemaRoot, []);
  walkData(statData, []);
  return found;
}

const NUM_BY_KEY = [
  [/hiện\s*_?tại|current|^(?:hp|mp|sp)$|khí\s*_?huyết|máu|huyết/i, 65],
  [/tối\s*_?đa|max|thượng\s*_?hạn|giới\s*_?hạn/i, 100],
  [/hiệp|lượt|vòng|round|turn/i, 2],
  [/chênh\s*_?lệch|delta/i, 1],
];
const STR_BY_KEY = [
  [/tên|name|họ/i, 'Đối thủ mẫu'],
  [/môi\s*_?trường/i, 'Gió lớn, tầm nhìn kém'],
  [/địa\s*_?điểm|chiến\s*_?trường|location|place/i, 'Bãi đất trống ngoài thành'],
  [/cục\s*_?diện|tình\s*_?thế/i, 'Hai bên giằng co, chưa phân thắng bại'],
  [/trạng\s*_?thái/i, 'Bị thương nhẹ'],
  [/mô\s*_?tả|giải\s*_?thích|giới\s*_?thiệu|desc/i, 'Dữ liệu mẫu để thử màn chiến đấu.'],
];

/** Giá trị mẫu cho một nút schema. */
export function sampleValue(node, key = '', depth = 0) {
  if (!node || depth > 5) return null;
  switch (node.kind) {
    case 'object':
      return Object.fromEntries([...node.children].map(([k, v]) => [k, sampleValue(v, k, depth + 1)]));
    case 'record': {
      if (FOE_RE.test(key)) return { 'Đối thủ mẫu A': sampleValue(node.value, 'Đối thủ', depth + 1), 'Đối thủ mẫu B': sampleValue(node.value, 'Đối thủ', depth + 1) };
      const k = node.keyEnum?.[0] ?? 'Mẫu';
      return { [k]: sampleValue(node.value, key, depth + 1) };
    }
    case 'array':
      return [sampleValue(node.element, key, depth + 1)].filter((x) => x !== null);
    case 'enum':
      return node.values.find((v) => v !== '' && v !== null && !/^(?:không|none|无|chưa)/i.test(String(v))) ?? node.values[0] ?? null;
    case 'leaf':
      if (node.type === 'boolean') return false;
      if (node.type === 'number') return NUM_BY_KEY.find(([re]) => re.test(key))?.[1] ?? 50;
      if (node.type === 'string') return STR_BY_KEY.find(([re]) => re.test(key))?.[1] ?? 'Mẫu';
      return null;
    default:
      return null;
  }
}

/** Bật cờ chiến đấu và điền đối thủ mẫu; trả bản sao mới + danh sách chỗ đã đặt. */
export function enterBattle(statData, schemaRoot) {
  const next = JSON.parse(JSON.stringify(statData || {}));
  const changed = [];
  const at = (path) => path.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), next);
  const put = (path, value) => {
    setByPath(next, path.map((s) => String(s)).length === 1 ? `/${escPtr(path[0])}` : `/${path.map(escPtr).join('/')}`, value);
    changed.push(path.join('.'));
  };
  const isEmpty = (v) => v === undefined || v === null || v === '' || v === 0 || (typeof v === 'object' && !Object.keys(v).length);
  // phe ta là danh sách tên: lấy nhân vật chính trong biến nếu có
  const hero = heroName(next);
  for (const b of findBattleVars(next, schemaRoot)) {
    put([...b.path, b.flag], true);
    if (b.node) {
      for (const [k, v] of b.node.children) {
        if (k === b.flag || !isEmpty(at([...b.path, k]))) continue;
        const foeOrPlace = FOE_RE.test(k) || (v.kind === 'leaf' && v.type !== 'boolean' && v.type !== 'any');
        if (ALLY_RE.test(k) && v.kind === 'array') put([...b.path, k], v.element?.kind === 'object' ? [sampleValue(v.element, k)] : [hero]);
        else if (foeOrPlace) put([...b.path, k], sampleValue(v, k));
      }
    } else {
      const parent = at(b.path);
      for (const [k, v] of Object.entries(parent || {})) if (FOE_RE.test(k) && isEmpty(v)) put([...b.path, k], Array.isArray(v) ? ['Đối thủ mẫu A'] : { 'Đối thủ mẫu A': {} });
    }
  }
  return { stat: next, changed };
}

const escPtr = (s) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');

function heroName(stat) {
  for (const [k, v] of Object.entries(stat || {})) {
    if (!/nhân\s*_?vật\s*_?chính|người\s*_?chơi|player|protagonist|user|主角/i.test(k) || !v || typeof v !== 'object') continue;
    for (const [k2, v2] of Object.entries(v)) if (/^(?:họ\s*_?)?tên|name|họ\s*_?tên/i.test(k2) && typeof v2 === 'string' && v2.trim()) return v2;
  }
  return '{{user}}';
}

/* ------------------------------------------------------------------ */
/* Danh sách màn hình                                                   */
/* ------------------------------------------------------------------ */

const PROSE = 'Đây là đoạn văn mẫu để xem khung chính văn. Gió lùa qua khe cửa, ngọn đèn trên bàn khẽ lay.';
const SAY = '「Ngươi tới rồi à? Ngồi xuống đi.」';

/** Một khối cập nhật biến thật: đổi số đầu tiên tìm thấy trong biến, để thử luôn MVU. */
export function sampleUpdateBlock(statData, tag = 'UpdateVariable') {
  let path = null;
  let value = null;
  const walk = (o, p) => {
    if (path || p.length > 5 || !o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const [k, v] of Object.entries(o)) {
      if (path) return;
      if (typeof v === 'number') {
        path = `/${[...p, k].map(escPtr).join('/')}`;
        value = v + 1;
      } else walk(v, [...p, k]);
    }
  };
  walk(statData, []);
  const ops = path ? [{ op: 'replace', path, value }] : [];
  return `<${tag}>\n<Analysis>Khối cập nhật mẫu</Analysis>\n<JSONPatch>\n${JSON.stringify(ops, null, 2)}\n</JSONPatch>\n</${tag}>`;
}

const remoteHosts = (code) => [
  ...new Set(
    [...String(code || '').matchAll(/https?:\/\/([\w.-]+\.[a-z]{2,})\//gi)]
      .map((m) => m[1].toLowerCase())
      .filter((h) => !/w3\.org|fonts\.(?:googleapis|gstatic)\.com|github\.com|schema\.org/.test(h))
  ),
];
/** Giao diện tự tải từ mạng: khối regex rất ngắn mà có .load()/fetch/import từ ngoài. */
const loadsRemote = (code) => code.length < 20000 && /\.load\(|\bfetch\s*\(|\bimport\s*\(|<script[^>]+src=|<iframe[^>]+src=/i.test(code) && remoteHosts(code).length > 0;

/** Danh sách màn hình của card, theo thứ tự nhóm trong SCREEN_GROUPS. */
export function buildScreens(card, { statData = {}, schemaRoot = null } = {}) {
  const d = card?.data || {};
  const regexes = d.extensions?.regex_scripts || [];
  const active = thScriptEntries(d.extensions?.tavern_helper?.scripts || []).filter((e) => e.active && String(e.script.content || '').trim());
  const hasMvu = active.some((e) => isMvuFrameworkLoader(e.script.content)) || active.some((e) => /registerMvuSchema|\bMvu\b/.test(e.script.content));
  const thCode = active.map((e) => String(e.script.content)).join('\n');

  const index = indexBlocks(card);

  const screens = [];
  const add = (s) => {
    let id = s.id;
    for (let n = 2; screens.some((x) => x.id === id); n++) id = `${s.id}~${n}`;
    screens.push({ ...s, id });
  };

  /* ---- lời mở đầu ---- */
  const ui = regexes.map((rx, i) => ({ rx, i, tokens: regexTokens(rx.findRegex) })).filter((x) => isUiRegex(x.rx));
  const inGreeting = new Set();
  [d.first_mes || '', ...(d.alternate_greetings || [])].forEach((g, i) => {
    const hits = ui.filter((u) => !u.rx.disabled && !isStatusRegex(u.tokens) && matches(u.rx, String(g)));
    for (const u of hits) inGreeting.add(u.i);
    const hit = hits.find((u) => !u.tokens.some((t) => UPDATE_RE.test(t)));
    const title = hit ? hit.rx.scriptName : variantLabel(String(g).replace(/```[\s\S]*?```/g, ''), '');
    add({ id: i ? `alt_${i - 1}` : 'first_mes', group: 'greeting', kind: 'greeting', swipe: i, name: i ? `Lời mở đầu ${i + 1}` : 'Lời mở đầu', hint: title, remote: hit && loadsRemote(hit.rx.replaceString) ? remoteHosts(hit.rx.replaceString) : [] });
  });

  /* ---- khung chính văn: regex bắt cả đoạn văn rồi vẽ lại (hoặc để script vẽ) ---- */
  const enabledUi = ui.filter((u) => !u.rx.disabled);
  const wrappers = enabledUi.filter((u) => u.tokens.some((t) => !UPDATE_RE.test(t) && !THINK_RE.test(t) && /(?:content|plot|story|text|chính|正文|main)/i.test(t)));
  const wrap = wrappers[0] || null;
  const wrapTag = wrap ? wrap.tokens.find((t) => /(?:content|plot|story|text|chính|正文|main)/i.test(t)) : null;
  const wrapCode = wrap ? `${wrap.rx.replaceString}\n${thCode}` : thCode;
  const wrapped = (body) => (wrapTag ? `<${wrapTag}>\n${body}\n</${wrapTag}>` : body);
  const tail = hasMvu ? `\n\n${STATUS_PLACEHOLDER}` : '';

  // thẻ con mà code giao diện có nhắc tới dưới dạng thẻ, hoặc bằng tên riêng khó trùng
  const direct = new Set(enabledUi.flatMap((u) => u.tokens));
  const wrapOrigins = new Set((index.get(wrapTag) || []).map((b) => b.origin));
  const regexNames = new Set(regexes.filter((r) => !r.disabled).flatMap((r) => [...String(r.findRegex || '').matchAll(/[\p{L}_][\p{L}\p{N}_]{3,}/gu)].map((m) => m[0])));
  const drawn = (tag, list) => {
    if (HTML_TAGS.has(tag.toLowerCase()) || UPDATE_RE.test(tag) || THINK_RE.test(tag) || tag === wrapTag) return false;
    const special = /[A-Z].*[A-Z]|_|\s|[^\x00-\x7f]/.test(tag) && tag.length > 4;
    if (!wrapCode.includes(tag)) return !!wrap && special && regexNames.has(tag);
    const e = escapeRe(tag);
    // card không có khung chính văn: chỉ nhận khối mà Worldbook đang bật có dạy AI viết
    if (!wrap && !list.some((b) => b.on && b.lineStart)) return false;
    if (new RegExp(`(?:<|&lt;)\\\\*/?${e}(?![\\p{L}\\p{N}_])`, 'u').test(wrapCode)) return true;
    if (!special) return false;
    // tên nằm trong dấu nháy có thể chỉ là tên biến → phải được dạy cùng chỗ với khung chính văn
    return regexNames.has(tag) || (list.some((b) => wrapOrigins.has(b.origin)) && new RegExp(`['"\`|(]${e}['"\`|)]`, 'u').test(wrapCode));
  };
  const inner = wrap || active.length ? [...index].filter(([tag, list]) => !direct.has(tag) && drawn(tag, list)) : [];

  const full = wrapTag ? index.get(wrapTag)?.find((b) => b.lineStart && b.score > 2)?.text : null;
  const base = full || wrapped(`${PROSE}\n\n{${d.name || 'Nhân vật'}}${SAY}`);
  if (wrap) {
    const body = full ? full.replace(new RegExp(`^<${escapeRe(wrapTag)}[^>]*>\\n?|\\n?</${escapeRe(wrapTag)}>$`, 'g'), '') : `${PROSE}\n\n{${d.name || 'Nhân vật'}}${SAY}`;
    const allBlocks = inner.filter(([tag]) => !body.includes(`<${tag}`)).map(([, list]) => list[0].text);
    add({ id: `rx_${wrap.i}`, group: 'main', kind: 'message', regex: wrap.i, name: 'Chính văn', hint: wrap.rx.scriptName, variants: [{ text: base + tail, label: 'Đoạn chính văn', origin: full ? `Ví dụ trong ${index.get(wrapTag).find((b) => b.text === full)?.origin}` : 'Mẫu tự sinh' }] });
    if (inner.length > 1) add({ id: 'all_blocks', group: 'main', kind: 'message', name: 'Chính văn + mọi khối', hint: `${inner.length} khối trong một tin`, variants: [{ text: `${wrapped(`${body}\n\n${allBlocks.join(`\n\n${PROSE}\n\n`)}`)}${tail}`, label: 'Mọi khối', origin: 'Ghép từ các ví dụ trong Worldbook' }] });
  }
  for (const [tag, list] of inner) {
    const variants = list.slice(0, 12).map((b, i) => ({ text: wrapped(`${PROSE}\n\n${b.text}`) + tail, label: variantLabel(b.text, `Mẫu ${i + 1}`), origin: `Ví dụ trong ${b.origin}` }));
    add({ id: `tag_${tag}`, group: BATTLE_RE.test(tag) || /^Combat|Combat$/.test(tag) ? 'battle' : 'block', kind: 'message', name: tag, hint: variants[0].label, variants });
  }

  /* ---- từng regex dựng giao diện ---- */
  for (const u of ui) {
    const { rx, i, tokens } = u;
    if (u === wrap) continue;
    const isStatus = isStatusRegex(tokens);
    if (!rx.disabled && inGreeting.has(i) && !isStatus) continue; // đã thấy ở lời mở đầu
    const userSide = Array.isArray(rx.placement) && rx.placement.length && !rx.placement.includes(2);
    let variants = [];
    if (isStatus) variants = [{ text: wrap ? base + tail || STATUS_PLACEHOLDER : `${PROSE}\n\n${STATUS_PLACEHOLDER}`, label: 'Thanh trạng thái', origin: 'Thẻ chỗ trống của MVU' }];
    else {
      const isUpdate = tokens.some((t) => UPDATE_RE.test(t));
      if (isUpdate) {
        const tag = tokens.find((t) => /^updatevariable$/i.test(t)) || tokens.find((t) => UPDATE_RE.test(t));
        const text = sampleUpdateBlock(statData, tag);
        if (matches(rx, text)) variants.push({ text, label: 'Khối cập nhật biến', origin: 'Mẫu tự sinh từ biến của card' });
      }
      for (const t of tokens) {
        for (const b of index.get(t) || []) {
          if (variants.length >= 30) break;
          if (matches(rx, b.text) && !variants.some((v) => v.text === b.text)) variants.push({ text: b.text, label: variantLabel(b.text, `Mẫu ${variants.length + 1}`), origin: `Ví dụ trong ${b.origin}` });
        }
      }
      if (!variants.length) {
        const s = sampleForRegex(rx.findRegex);
        if (s) variants.push({ text: s, label: 'Mẫu', origin: 'Mẫu tự sinh từ regex (Worldbook không có ví dụ)' });
      }
    }
    const name = rx.scriptName || `Regex #${i + 1}`;
    add({
      id: `rx_${i}`,
      group: rx.disabled ? 'off' : isStatus ? 'status' : BATTLE_RE.test(name) || tokens.some((t) => BATTLE_RE.test(t)) ? 'battle' : 'block',
      kind: 'message',
      regex: i,
      user: userSide,
      disabled: !!rx.disabled,
      name,
      hint: variants.length > 1 ? `${variants.length} mẫu` : variants[0]?.label || '',
      variants,
      // không sinh nổi mẫu khớp → vẽ thẳng phần thay thế để vẫn xem được
      direct: !variants.length,
      remote: loadsRemote(rx.replaceString) ? remoteHosts(rx.replaceString) : [],
    });
  }

  /* ---- chiến đấu theo biến ---- */
  const battle = findBattleVars(statData, schemaRoot);
  if (battle.length) {
    const where = battle.map((b) => [...b.path, b.flag].join('.')).join(', ');
    add({ id: 'battle_vars', group: 'battle', kind: 'message', battle: true, name: 'Đang giao chiến (theo biến)', hint: where, variants: [{ text: base.includes(STATUS_PLACEHOLDER) ? base : `${base}\n\n${STATUS_PLACEHOLDER}`, label: 'Bật cờ chiến đấu, thêm đối thủ mẫu', origin: `Biến ${where}` }] });
  }

  /* ---- nút script ---- */
  // nút của script chiến đấu cần cuộc chat có sẵn vài hiệp đấu
  const battleChat = () => {
    const s = screens.find((x) => x.group === 'battle' && !x.battle && x.variants?.length);
    if (!s) return null;
    const list = s.variants.slice(0, 5).map((v) => v.text);
    return { text: list.at(-1), before: list.slice(0, -1) };
  };
  for (const e of active) {
    // nút của khung MVU chỉ xử lý lại biến, không mở màn hình nào
    if (e.script.button?.enabled === false || isMvuFrameworkLoader(e.script.content)) continue;
    const aboutBattle = BATTLE_RE.test(e.script.name || '');
    for (const b of e.script.button?.buttons || []) {
      if (!b?.name || b.visible === false) continue;
      add({ id: `btn_${b.name}`, group: 'button', kind: 'button', button: b.name, name: b.name, hint: e.script.name || '', variants: [{ ...(((aboutBattle || BATTLE_RE.test(b.name)) && battleChat()) || { text: base + tail }), label: 'Nền để bấm nút', origin: 'Nút trên thanh công cụ của Tavern Helper' }] });
    }
  }

  add({ id: 'custom', group: 'custom', kind: 'custom', name: 'Tin nhắn thử', hint: 'Dán câu trả lời của AI vào đây' });

  const order = new Map(SCREEN_GROUPS.map((g, i) => [g.id, i]));
  screens.sort((a, b) => order.get(a.group) - order.get(b.group));
  return { screens, hasMvu, baseText: base + tail };
}

/** Regex dùng khi xem một màn: màn của regex đang tắt thì bật tạm nó và tắt các regex khác tranh cùng mẫu. */
export function regexesForScreen(regexes, screen, text) {
  if (!screen?.disabled) return regexes;
  return regexes.map((rx, i) => {
    if (i === screen.regex) return { ...rx, disabled: false, minDepth: null, maxDepth: null };
    return !rx.disabled && isUiRegex(rx) && matches(rx, text) ? { ...rx, disabled: true } : rx;
  });
}
