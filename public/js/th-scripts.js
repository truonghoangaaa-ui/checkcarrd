/**
 * Tavern Helper (JS-Slash-Runner) — hỗ trợ script của card.
 *
 *  - Cây script có thư mục (type: 'folder' → scripts[]), như TH 4.x lưu trong card
 *  - Phân tích tĩnh: API đã bị TH bỏ, nút không có xử lý, import từ mạng, thư mục tắt
 *  - Môi trường TH giả lập (thShimMain) để CHẠY THỬ script trong iframe cách ly:
 *    đủ 179 hàm TH 4.10, sự kiện, biến theo scope, Mvu, SillyTavern, toastr…;
 *    bắt registerMvuSchema → lấy schema Zod THẬT và validate [initvar] bằng chính nó.
 */
import { TH_API } from './th-api.js';
import { maskNonCode } from './js-scan.js';

/* ------------------------------------------------------------------ */
/* Cây script / thư mục                                                */
/* ------------------------------------------------------------------ */

/**
 * Duyệt cây script TH. Trả về [{ script, folder, folderEnabled, active }] theo thứ tự hiển thị.
 * `script` là CHÍNH object trong card (sửa nội dung ở đây là sửa vào card).
 */
export function thScriptEntries(scripts = []) {
  const out = [];
  const walk = (list, folder, folderEnabled) => {
    for (const s of Array.isArray(list) ? list : []) {
      if (!s || typeof s !== 'object') continue;
      if (s.type === 'folder' || (Array.isArray(s.scripts) && s.content === undefined)) {
        walk(s.scripts, s.name || '(thư mục)', folderEnabled && s.enabled !== false);
        continue;
      }
      out.push({ script: s, folder, folderEnabled, active: folderEnabled && s.enabled !== false });
    }
  };
  walk(scripts, null, true);
  return out;
}

/** Danh sách phẳng các script (bỏ thư mục) — thay cho `tavern_helper.scripts` khi đọc nội dung. */
export function thScriptList(scripts = []) {
  return thScriptEntries(scripts).map((e) => e.script);
}

export function thFolders(scripts = []) {
  return (Array.isArray(scripts) ? scripts : []).filter((s) => s && (s.type === 'folder' || (Array.isArray(s.scripts) && s.content === undefined)));
}

/** Chữ ký (băm nhanh) của cây script — kết quả chạy thử chỉ dùng khi script chưa đổi. */
export function thScriptsSignature(scripts = []) {
  let h = 0x811c9dc5;
  const add = (str) => {
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  };
  for (const e of thScriptEntries(scripts)) {
    add(`\u0001${e.script.id ?? ''}\u0002${e.active ? 1 : 0}\u0003`);
    add(String(e.script.content || ''));
  }
  return (h >>> 0).toString(36);
}

/** Nội dung TH thực sự chạy: TH bỏ ```fence``` bao ngoài nếu có. */
export function thRunnableCode(content) {
  const c = String(content ?? '');
  return c.match(/^\s*```[^\n]*\n(.*)\n```\s*$/is)?.[1] ?? c;
}

/** Script chỉ để nạp framework MVU (MagVarUpdate bundle) — app tự giả lập Mvu nên không chạy. */
export function isMvuFrameworkLoader(code) {
  const c = String(code || '');
  return /MagVarUpdate[^'"`\s]*\/(?:artifact\/)?bundle\.js/i.test(c) && c.length < 20000;
}

const IMPORT_RE = /\bimport\s*(?:[\w$*{}\s,]+\s*from\s*)?(['"])(https?:\/\/[^'"]+)\1|\bimport\s*\(\s*(['"`])(https?:\/\/[^'"`]+)\3\s*\)/g;

export function thImports(code) {
  const out = new Set();
  for (const m of String(code || '').matchAll(IMPORT_RE)) out.add(m[2] || m[4]);
  return [...out];
}

/* ------------------------------------------------------------------ */
/* Phân tích tĩnh                                                      */
/* ------------------------------------------------------------------ */

/** Dịch ghi chú "请使用 `x`" của TH sang tiếng Việt. */
export function deprecatedHint(name) {
  const raw = TH_API.deprecated[name];
  if (raw === undefined) return null;
  const alt = raw.match(/`([^`]+)`/)?.[1];
  if (alt) return `Dùng \`${alt}\` thay thế.`;
  if (/内置库/.test(raw)) return 'Dùng thư viện có sẵn của TH thay thế (theo ghi chú của TH: thiết lập global worldbook khuyến nghị).';
  return raw;
}

/**
 * Kiểm tra tĩnh một cây script TH. Trả về danh sách phát hiện:
 * { severity, code, title, detail, suggestion, script, line? }
 */
export function analyzeThScripts(scripts = []) {
  const findings = [];
  const entries = thScriptEntries(scripts);
  const deprecatedNames = Object.keys(TH_API.deprecated);
  const depRe = deprecatedNames.length ? new RegExp(`(?<![\\w$.])(${deprecatedNames.join('|')})\\s*\\(`, 'g') : null;

  for (const f of thFolders(scripts)) {
    const inner = thScriptEntries(f.scripts).filter((e) => e.script.enabled !== false);
    if (f.enabled === false && inner.length) {
      findings.push({
        severity: 'INFO',
        code: 'TH_FOLDER_OFF',
        title: `Thư mục script "${f.name}" đang tắt`,
        detail: `${inner.length} script bên trong vẫn để bật (${inner.map((e) => e.script.name).slice(0, 4).join(', ')}${inner.length > 4 ? '…' : ''}) nhưng KHÔNG chạy vì cả thư mục tắt.`,
        suggestion: 'Nếu cố ý thì bỏ qua; nếu không, bật thư mục trong Tavern Helper → Script.',
        script: null,
      });
    }
  }

  for (const { script: s, active } of entries) {
    const code = thRunnableCode(s.content);
    if (!code.trim()) continue;
    const masked = maskNonCode(code);
    if (depRe) {
      const seen = new Set();
      for (const m of masked.matchAll(depRe)) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        findings.push({
          severity: 'MINOR',
          code: 'TH_DEPRECATED_API',
          title: `Script "${s.name}" dùng API cũ ${m[1]}()`,
          detail: `Tavern Helper ${TH_API.version} đánh dấu ${m[1]}() là đã bỏ (deprecated) — vẫn chạy nhưng có thể bị gỡ ở bản sau.`,
          suggestion: deprecatedHint(m[1]),
          script: s,
          line: code.slice(0, m.index).split('\n').length,
        });
      }
    }
    const buttons = Array.isArray(s.button?.buttons) ? s.button.buttons : [];
    // script nạp code từ ngoài (MVU, thư viện…) thì nút do code ngoài xử lý — không kết luận được
    const loadsRemote = thImports(code).length > 0 || isMvuFrameworkLoader(code) || /\bimport\s*\(/.test(masked) || /\$\.getScript\s*\(|createElement\(\s*['"]script['"]\s*\)/.test(masked);
    if (active && s.button?.enabled !== false && !loadsRemote) {
      for (const b of buttons) {
        if (!b?.name || b.visible === false) continue;
        if (!code.includes(b.name)) {
          findings.push({
            severity: 'MINOR',
            code: 'TH_BUTTON_UNBOUND',
            title: `Nút "${b.name}" của script "${s.name}" không có xử lý`,
            detail: `Nút đang hiện trên thanh công cụ nhưng code không nhắc tới tên "${b.name}" (không thấy eventOn(getButtonEvent('${b.name}'), …)) — bấm sẽ không làm gì.`,
            suggestion: `Thêm eventOn(getButtonEvent('${b.name}'), () => { … }) hoặc ẩn/xóa nút.`,
            script: s,
          });
        }
      }
    }
    for (const url of thImports(code)) {
      if (/^http:\/\//i.test(url)) {
        findings.push({ severity: 'MAJOR', code: 'TH_IMPORT_HTTP', title: `Script "${s.name}" import qua http://`, detail: `${url} — trình duyệt chặn nội dung http trên trang https, script sẽ không nạp được.`, suggestion: 'Đổi sang https://.', script: s });
      } else if (/@latest\b|\/npm\/[^@/]+\/|\/gh\/[^@/]+\/[^@/]+\/(?!.*@)/i.test(url) && !/@[\w.-]+\//.test(url)) {
        findings.push({ severity: 'INFO', code: 'TH_IMPORT_UNPINNED', title: `Script "${s.name}" import thư viện không ghim phiên bản`, detail: url, suggestion: 'Ghim phiên bản/commit (vd: …@1.2.3/…) để card không tự hỏng khi thư viện cập nhật.', script: s });
      }
    }
  }
  return findings;
}

/** Dữ liệu card đưa vào shim (getTavernRegexes, getWorldbook, getCharacter…). */
export function thCardData(d = {}) {
  const pick = (k) => (typeof d[k] === 'string' ? d[k] : '');
  return {
    worldName: d.extensions?.world || d.character_book?.name || null,
    regexes: d.extensions?.regex_scripts || [],
    entries: d.character_book?.entries || [],
    description: pick('description'),
    personality: pick('personality'),
    scenario: pick('scenario'),
    first_mes: pick('first_mes'),
    mes_example: pick('mes_example'),
    creator: pick('creator'),
    creator_notes: pick('creator_notes'),
    character_version: pick('character_version'),
    alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings : [],
  };
}

/* ------------------------------------------------------------------ */
/* Chuẩn bị code để chạy thử                                            */
/* ------------------------------------------------------------------ */

/**
 * Làm JS an toàn khi nhúng thẳng vào thẻ <script>: "</script" đóng thẻ sớm, còn "<!--" đi kèm
 * "<script" đẩy trình duyệt vào trạng thái "double escaped" và nuốt luôn phần còn lại của trang.
 * Chỉ cần chặn "<!--" (không có nó thì "<script" vô hại) — chuỗi này chỉ có trong chuỗi / regex /
 * comment nên thay "<" bằng \x3C không đổi nghĩa (còn "i<scripts.length" trong code thì phải giữ nguyên).
 */
export function escapeInlineScript(code) {
  return String(code)
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '\\x3C!--');
}

/**
 * Viết lại import mvu_zod (registerMvuSchema) thành shim nội bộ để bắt được schema,
 * giữ nguyên mọi phần khác như TH chạy.
 */
export function prepareThCode(content) {
  let code = thRunnableCode(content);
  code = code.replace(/\bimport\s*\{([^}]*)\}\s*from\s*(['"])[^'"]*mvu_zod[^'"]*\2\s*;?/g, (_m, names) => {
    const binds = names
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => x.replace(/\s+as\s+/, ': '))
      .join(', ');
    return `const { ${binds} } = globalThis.__thShim.mvuZod;`;
  });
  code = code.replace(/\bimport\s+\*\s+as\s+([\w$]+)\s+from\s*(['"])[^'"]*mvu_zod[^'"]*\2\s*;?/g, 'const $1 = globalThis.__thShim.mvuZod;');
  // giống TH: nhúng nguyên vào <script type="module">
  return escapeInlineScript(code);
}

/* ------------------------------------------------------------------ */
/* Schema Zod (runtime) → cây schema của app                           */
/* ------------------------------------------------------------------ */

/** Chuyển JSON cây schema (children dạng mảng) về dạng Map mà schema-parser dùng. */
export function reviveSchemaNode(node) {
  if (!node || typeof node !== 'object') return { kind: 'unknown' };
  switch (node.kind) {
    case 'object':
      return { kind: 'object', children: new Map((node.children || []).map(([k, v]) => [k, reviveSchemaNode(v)])), ...(node.union ? { union: true } : {}) };
    case 'record':
      return { kind: 'record', value: reviveSchemaNode(node.value), ...(node.keyEnum ? { keyEnum: node.keyEnum } : {}) };
    case 'array':
      return { kind: 'array', element: reviveSchemaNode(node.element) };
    case 'enum':
      return { kind: 'enum', values: node.values || [] };
    case 'leaf':
      return { kind: 'leaf', type: node.type || 'any' };
    default:
      return { kind: 'unknown' };
  }
}

/**
 * Hàm này được NHÚNG vào iframe (qua toString) — không được dùng biến ngoài.
 * Chuyển schema Zod 4 thành cây JSON { kind, children:[[k,node]] … }.
 */
export function zodToSchemaJson(schema) {
  let budget = 30000;
  const walk = (s, depth) => {
    if (!s || depth > 40 || --budget < 0) return { kind: 'unknown' };
    const def = (s._zod && s._zod.def) || s._def;
    if (!def) return { kind: 'unknown' };
    const inner = (x) => walk(x, depth + 1);
    switch (def.type) {
      case 'object':
        return { kind: 'object', children: Object.entries(def.shape || {}).map(([k, v]) => [k, inner(v)]) };
      case 'record': {
        const n = { kind: 'record', value: inner(def.valueType) };
        const kd = def.keyType && def.keyType._zod && def.keyType._zod.def;
        if (kd && kd.type === 'enum') n.keyEnum = Object.values(kd.entries || {});
        return n;
      }
      case 'map':
        return { kind: 'record', value: inner(def.valueType) };
      case 'array':
      case 'set':
        return { kind: 'array', element: inner(def.element || def.valueType) };
      case 'tuple':
        return { kind: 'array', element: def.items && def.items.length ? inner(def.items[0]) : { kind: 'unknown' } };
      case 'enum':
        return { kind: 'enum', values: Object.values(def.entries || {}) };
      case 'literal':
        return { kind: 'enum', values: [...(def.values || [])] };
      case 'union': {
        const opts = (def.options || []).map(inner);
        const objs = opts.filter((o) => o.kind === 'object');
        if (objs.length && objs.length === opts.filter((o) => o.kind !== 'unknown').length) {
          const merged = new Map();
          for (const o of objs) for (const [k, v] of o.children) if (!merged.has(k)) merged.set(k, v);
          return { kind: 'object', children: [...merged], union: true };
        }
        if (opts.length && opts.every((o) => o.kind === 'enum')) return { kind: 'enum', values: [...new Set(opts.flatMap((o) => o.values))] };
        const known = opts.filter((o) => o.kind !== 'unknown');
        if (known.length && known.every((o) => o.kind === known[0].kind && o.kind !== 'leaf')) return known[0];
        if (known.length === 1) return known[0];
        return { kind: 'leaf', type: 'any' };
      }
      case 'intersection': {
        const a = inner(def.left);
        const b = inner(def.right);
        if (a.kind === 'object' && b.kind === 'object') return { kind: 'object', children: [...new Map([...a.children, ...b.children])] };
        return a.kind !== 'unknown' ? a : b;
      }
      case 'optional':
      case 'nullable':
      case 'default':
      case 'prefault':
      case 'catch':
      case 'readonly':
      case 'nonoptional':
      case 'success':
        return inner(def.innerType);
      case 'pipe': {
        const inType = def.in && def.in._zod && def.in._zod.def && def.in._zod.def.type;
        return inner(inType === 'transform' ? def.out : def.in);
      }
      case 'lazy':
        try {
          return inner(def.getter());
        } catch {
          return { kind: 'unknown' };
        }
      case 'string':
      case 'template_literal':
        return { kind: 'leaf', type: 'string' };
      case 'number':
      case 'int':
      case 'bigint':
        return { kind: 'leaf', type: 'number' };
      case 'boolean':
        return { kind: 'leaf', type: 'boolean' };
      default:
        return { kind: 'leaf', type: 'any' };
    }
  };
  return walk(schema, 0);
}

/* ------------------------------------------------------------------ */
/* Môi trường Tavern Helper giả lập (chạy TRONG iframe)                 */
/* ------------------------------------------------------------------ */

/**
 * Nhúng vào iframe sandbox (allow-scripts, KHÔNG same-origin) trước code của script.
 * cfg: { channel, api, script:{id,name,info,buttons}, statData, characterVars, charName, userName, firstMes }
 * cfg.live (chỉ trang ST giả của Xem thử): gửi tin, AI giả trả lời, lệnh / và cập nhật biến MVU chạy thật.
 */
export function thShimMain(cfg, zodToSchemaJson) {
  const realParent = window.parent;
  const send = (type, payload) => {
    try {
      realParent.postMessage({ __thRun: cfg.channel, type, payload }, '*');
    } catch {
      /* không gửi được (vd: payload không clone được) */
    }
  };
  send('boot', null);
  const clone = (v) => {
    try {
      return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    } catch {
      return v;
    }
  };
  const short = (v, n = 400) => {
    let s;
    try {
      // lỗi từ iframe script con là Error của realm khác → không dùng instanceof
      s = typeof v === 'string' ? v : Object.prototype.toString.call(v) === '[object Error]' || (v && typeof v === 'object' && 'message' in v && 'stack' in v) ? `${v.name}: ${v.message}` : JSON.stringify(v);
    } catch {
      s = String(v);
    }
    return String(s ?? '').slice(0, n);
  };
  const errInfo = (e, extra = {}) => ({ name: (e && e.name) || 'Error', message: short(e && e.message !== undefined ? e.message : e, 600), stack: String((e && e.stack) || '').split('\n').slice(0, 4).join('\n'), ...extra });

  // Trong ST, script coi trang ST là window.parent (cùng origin). Ở đây trỏ parent về chính iframe
  // để code kiểu window.parent.document / $(parent.document) chạy được mà không chạm vào app.
  try {
    Object.defineProperty(window, 'parent', { value: window, configurable: true, writable: true });
  } catch {
    /* trình duyệt không cho — để nguyên */
  }

  // iframe sandbox (không same-origin) ném SecurityError khi đọc localStorage/sessionStorage —
  // trong ST thì có. Thay bằng bộ nhớ tạm trong khung để script chạy tiếp như thật.
  for (const k of ['localStorage', 'sessionStorage']) {
    try {
      void window[k].length;
    } catch {
      const m = new Map();
      const store = {
        get length() { return m.size; },
        key: (i) => [...m.keys()][i] ?? null,
        getItem: (key) => (m.has(String(key)) ? m.get(String(key)) : null),
        setItem: (key, v) => void m.set(String(key), String(v)),
        removeItem: (key) => void m.delete(String(key)),
        clear: () => m.clear(),
      };
      try { Object.defineProperty(window, k, { value: store, configurable: true }); } catch { /* bỏ qua */ }
    }
  }

  /* ---- hỏi app (chạy MVU, lấy câu trả lời của AI giả) và chờ trả lời ---- */
  const live = !!cfg.live;
  const asks = new Map();
  let askSeq = 0;
  const ask = (kind, payload, ms) =>
    new Promise((resolve, reject) => {
      const req = ++askSeq;
      asks.set(req, { resolve, reject });
      send('ask', { ...payload, req, kind });
      if (ms) setTimeout(() => asks.delete(req) && reject(new Error(`Xem thử không trả lời kịp (${kind})`)), ms);
    });
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__thHost !== cfg.channel || d.type !== 'answer' || !asks.has(d.req)) return;
    const w = asks.get(d.req);
    asks.delete(d.req);
    if (d.error) w.reject(new Error(d.error));
    else w.resolve(d.data);
  });

  /* ---- biến theo scope ---- */
  // MVU thay {{user}}/{{char}} trong [initvar] trước khi đọc
  const fillNames = (v) => {
    if (typeof v === 'string') return v.replace(/\{\{user\}\}/gi, cfg.userName).replace(/\{\{char\}\}/gi, cfg.charName);
    if (Array.isArray(v)) return v.map(fillNames);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fillNames(k), fillNames(x)])) : v;
  };
  const stat = live ? fillNames(cfg.statData || {}) : clone(cfg.statData || {});
  const vars = {
    chat: {},
    message: null, // = biến của tin nhắn cuối, gắn sau khi dựng chat
    global: {},
    character: clone(cfg.characterVars || {}),
    script: {},
    extension: {},
    preset: {},
  };
  const scopeOf = (opt) => {
    const t = (opt && opt.type) || 'chat';
    return Object.prototype.hasOwnProperty.call(vars, t) ? t : 'chat';
  };
  // biến 'message' nằm trên từng tin nhắn (từng swipe) như ST; mặc định là tin cuối
  const msgIndex = (opt) => {
    const id = opt && opt.message_id;
    return id === undefined || id === null || id === 'latest' ? lastId() : resolveId(id);
  };
  const readVars = (opt) => {
    const sc = scopeOf(opt);
    if (sc !== 'message') return vars[sc];
    const m = chat[msgIndex(opt)];
    return (m && m.variables[m.swipe_id]) || {};
  };
  const writeVars = (opt, v) => {
    const sc = scopeOf(opt);
    if (sc !== 'message') {
      vars[sc] = v;
      return;
    }
    const m = chat[msgIndex(opt)];
    if (m) m.variables[m.swipe_id] = v;
  };
  const calls = {};
  const note = (name) => {
    calls[name] = (calls[name] || 0) + 1;
  };
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const merge = (a, b) => {
    for (const [k, v] of Object.entries(b || {})) a[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : clone(v);
    return a;
  };

  let varsTimer = 0;
  const notifyVars = () => {
    if (varsTimer) return;
    varsTimer = setTimeout(() => {
      varsTimer = 0;
      send('vars', { stat_data: clone((vars.message && vars.message.stat_data) || {}) });
    }, 30);
  };

  const api = {};
  api.getVariables = (opt) => clone(readVars(opt));
  api.getAllVariables = () => merge(merge(merge(merge({}, vars.global), vars.character), vars.chat), vars.message);
  api.replaceVariables = (v, opt) => {
    writeVars(opt, clone(v || {}));
    notifyVars();
  };
  api.updateVariablesWith = (fn, opt) => {
    const cur = readVars(opt);
    const save = (x) => {
      writeVars(opt, clone(x ?? cur));
      notifyVars();
      return clone(readVars(opt));
    };
    const r = fn(clone(cur));
    return r && typeof r.then === 'function' ? r.then(save) : save(r);
  };
  api.insertOrAssignVariables = (v, opt) => {
    writeVars(opt, merge(readVars(opt), v));
    notifyVars();
    return clone(readVars(opt));
  };
  api.insertVariables = (v, opt) => {
    const add = (t, s) => {
      for (const [k, x] of Object.entries(s || {})) {
        if (!(k in t)) t[k] = clone(x);
        else if (isObj(t[k]) && isObj(x)) add(t[k], x);
      }
      return t;
    };
    writeVars(opt, add(readVars(opt), v));
    notifyVars();
    return clone(readVars(opt));
  };
  api.deleteVariable = (path, opt) => {
    const root = readVars(opt);
    const keys = String(path).split('.');
    let cur = root;
    for (let i = 0; i < keys.length - 1 && cur; i++) cur = cur[keys[i]];
    const ok = !!(cur && keys[keys.length - 1] in cur);
    if (ok) delete cur[keys[keys.length - 1]];
    if (ok) notifyVars();
    return { variables: clone(root), delete_occurred: ok };
  };

  /* ---- sự kiện ---- */
  const listeners = new Map();
  const registered = new Set();
  const on = (type, fn, where = 'push') => {
    if (!listeners.has(type)) listeners.set(type, []);
    const arr = listeners.get(type);
    if (where === 'first') arr.unshift(fn);
    else arr.push(fn);
    if (!registered.has(type)) {
      registered.add(type);
      send('event', type);
    }
    return { stop: () => api.eventRemoveListener(type, fn) };
  };
  api.eventOn = (t, f) => on(t, f);
  api.eventMakeLast = (t, f) => on(t, f);
  api.eventMakeFirst = (t, f) => on(t, f, 'first');
  api.eventOnce = (t, f) => {
    const w = (...a) => {
      api.eventRemoveListener(t, w);
      return f(...a);
    };
    return on(t, w);
  };
  api.eventEmit = async (t, ...a) => {
    for (const f of [...(listeners.get(t) || [])]) await f(...a);
  };
  api.eventEmitAndWait = (t, ...a) => {
    for (const f of [...(listeners.get(t) || [])]) f(...a);
  };
  api.eventRemoveListener = (t, f) => listeners.set(t, (listeners.get(t) || []).filter((x) => x !== f));
  api.eventClearEvent = (t) => listeners.delete(t);
  api.eventClearListener = (f) => listeners.forEach((arr, t) => listeners.set(t, arr.filter((x) => x !== f)));
  api.eventClearAll = () => listeners.clear();
  api.tavern_events = cfg.api.tavern_events;
  api.iframe_events = cfg.api.iframe_events;

  /* ---- nút & thông tin script ---- */
  let buttons = clone(cfg.script.buttons || []);
  api.getButtonEvent = (name) => (cfg.shared ? `__btn_${name}` : `${cfg.script.id}_${name}`);
  api.eventOnButton = (name, f) => on(api.getButtonEvent(name), f);
  api.getScriptButtons = () => clone(buttons);
  api.replaceScriptButtons = (b) => {
    buttons = clone(b || []);
  };
  api.updateScriptButtonsWith = (fn) => {
    buttons = clone(fn(clone(buttons)) || buttons);
    return clone(buttons);
  };
  api.appendInexistentScriptButtons = (b) => {
    for (const x of b || []) if (!buttons.some((y) => y.name === x.name)) buttons.push(clone(x));
  };
  api.getScriptName = () => cfg.script.name;
  api.getScriptInfo = () => cfg.script.info || '';
  api.replaceScriptInfo = () => {};
  api.getScriptId = () => cfg.script.id;
  api.getIframeName = () => `TH-script--${cfg.script.name}--${cfg.script.id}`;
  api.getCurrentMessageId = () => 0;
  api.getMessageId = () => 0;
  api.reloadIframe = () => {};

  /* ---- global dùng chung giữa script ---- */
  const waiters = new Map();
  api.initializeGlobal = (name, value) => {
    window[name] = value;
    send('global', name);
    (waiters.get(name) || []).forEach((r) => r(value));
    waiters.delete(name);
  };
  api.waitGlobalInitialized = (name) => {
    if (name === 'Mvu') return Promise.resolve(window.Mvu);
    if (window[name] !== undefined) return Promise.resolve(window[name]);
    send('wait', name);
    return new Promise((r) => {
      if (!waiters.has(name)) waiters.set(name, []);
      waiters.get(name).push(r);
    });
  };
  api.errorCatched = (fn) =>
    function (...a) {
      try {
        const r = fn.apply(this, a);
        if (r && typeof r.then === 'function') return r.catch((e) => send('error', errInfo(e, { via: 'errorCatched' })));
        return r;
      } catch (e) {
        send('error', errInfo(e, { via: 'errorCatched' }));
      }
    };

  /* ---- chat / nhân vật ---- */
  // chat giống ST: mỗi tin có swipes; tin 0 = first_mes (+ alternate_greetings)
  const freshVars = (s) => ({ stat_data: s ? fillNames(s) : clone(stat), display_data: s ? fillNames(s) : clone(stat), delta_data: {} });
  const srcMsgs = Array.isArray(cfg.messages) && cfg.messages.length ? cfg.messages : [{ is_user: false, mes: cfg.firstMes || '', swipes: [cfg.firstMes || ''], swipe_id: 0 }];
  const chat = srcMsgs.map((m) => {
    const swipes = Array.isArray(m.swipes) && m.swipes.length ? m.swipes.map((x) => String(x ?? '')) : [String(m.mes ?? '')];
    const swipe_id = Math.min(Math.max(Number(m.swipe_id) || 0, 0), swipes.length - 1);
    return { name: m.name || (m.is_user ? cfg.userName : cfg.charName), is_user: !!m.is_user, is_system: false, mes: swipes[swipe_id], swipes, swipe_id, extra: {}, variables: swipes.map((_s, k) => freshVars(m.stats && m.stats[k])) };
  });
  Object.defineProperty(vars, 'message', { enumerable: true, configurable: true, get: () => readVars({ type: 'message' }), set: (v) => writeVars({ type: 'message' }, v) });
  const lastId = () => chat.length - 1;
  const resolveId = (x) => {
    const n = Number(String(x).replace(/\{\{lastMessageId\}\}/g, String(lastId())));
    return n < 0 ? lastId() + 1 + n : n;
  };
  const rangeIds = (r) => {
    const str = r === undefined || r === null ? `0-${lastId()}` : String(r).replace(/\{\{lastMessageId\}\}/g, String(lastId()));
    const m = str.match(/^\s*(-?\d+)\s*(?:-\s*(-?\d+))?\s*$/);
    if (!m) return [];
    let a = resolveId(m[1]);
    let b = m[2] !== undefined ? resolveId(m[2]) : a;
    if (a > b) [a, b] = [b, a];
    const out = [];
    for (let i = Math.max(0, a); i <= Math.min(b, lastId()); i++) out.push(i);
    return out;
  };
  const toMsg = (i) => {
    const m = chat[i];
    return { message_id: i, name: m.name, role: m.is_user ? 'user' : m.is_system ? 'system' : 'assistant', is_hidden: !!m.is_system, message: m.mes, data: clone(m.variables[m.swipe_id] || {}), extra: clone(m.extra), swipe_id: m.swipe_id, swipes: [...m.swipes], swipes_data: m.swipes.map((_s, k) => clone(m.variables[k] || {})), swipes_info: m.swipes.map(() => ({})) };
  };
  const rerender = async (ids) => {
    try {
      if (window.__stHost) await window.__stHost.rerender(ids);
    } catch (e) {
      send('error', errInfo(e, { via: 'rerender' }));
    }
  };
  api.getLastMessageId = () => lastId();
  api.getChatMessages = (range, opt = {}) =>
    rangeIds(range)
      .map(toMsg)
      .filter((m) => !opt.role || opt.role === 'all' || m.role === opt.role)
      .filter((m) => !opt.hide_state || opt.hide_state === 'all' || (opt.hide_state === 'hidden') === m.is_hidden);
  api.setChatMessages = async (list, opt = {}) => {
    const ids = [];
    for (const x of Array.isArray(list) ? list : [list]) {
      const i = resolveId(x && x.message_id);
      const m = chat[i];
      if (!m) continue;
      if (Array.isArray(x.swipes) && x.swipes.length) {
        m.swipes = x.swipes.map((v) => String(v ?? ''));
        m.variables = m.swipes.map((_s, k) => m.variables[k] || clone(vars.message));
      }
      if (Array.isArray(x.swipes_data)) x.swipes_data.forEach((v, k) => k < m.swipes.length && v && (m.variables[k] = clone(v)));
      if (x.swipe_id !== undefined) m.swipe_id = Math.min(Math.max(Number(x.swipe_id) || 0, 0), m.swipes.length - 1);
      if (x.message !== undefined) m.swipes[m.swipe_id] = String(x.message ?? '');
      m.mes = m.swipes[m.swipe_id];
      if (x.name !== undefined) m.name = x.name;
      if (x.role) m.is_user = x.role === 'user';
      if (x.is_hidden !== undefined) m.is_system = !!x.is_hidden;
      if (x.data !== undefined) m.variables[m.swipe_id] = clone(x.data);
      if ((x.data !== undefined || x.swipes_data || x.swipe_id !== undefined) && i === lastId()) notifyVars();
      ids.push(i);
    }
    if (opt.refresh !== 'none' && ids.length) await rerender(ids);
  };
  api.setChatMessage = async (field, id, opt = {}) => api.setChatMessages([{ message_id: id, ...(typeof field === 'string' ? { message: field } : field), ...(opt.swipe_id !== undefined ? { swipe_id: opt.swipe_id } : {}) }], opt);
  api.createChatMessages = async (list, opt = {}) => {
    const add = (Array.isArray(list) ? list : [list]).map((x) => ({ name: x.name || (x.role === 'user' ? cfg.userName : cfg.charName), is_user: x.role === 'user', is_system: !!x.is_hidden, mes: String(x.message ?? ''), swipes: [String(x.message ?? '')], swipe_id: 0, extra: {}, variables: [clone(x.data || vars.message)] }));
    const at = opt.insert_at === undefined || opt.insert_at === 'end' ? chat.length : resolveId(opt.insert_at);
    chat.splice(at, 0, ...add);
    notifyVars();
    if (opt.refresh !== 'none') rerender(at === chat.length - add.length ? add.map((_m, k) => at + k) : null);
  };
  api.deleteChatMessages = async (ids, opt = {}) => {
    const del = new Set((Array.isArray(ids) ? ids : [ids]).map(resolveId));
    for (let i = chat.length - 1; i >= 0; i--) if (del.has(i)) chat.splice(i, 1);
    notifyVars();
    if (opt.refresh !== 'none') rerender(null);
    if (live) api.eventEmit(cfg.api.tavern_events.MESSAGE_DELETED, chat.length);
  };
  api.retrieveDisplayedMessage = (id) => window.jQuery && window.jQuery(`#chat .mes[mesid="${resolveId(id)}"] .mes_text`);
  api.formatAsDisplayedMessage = (text) => (window.__stHost ? window.__stHost.format(String(text ?? '')) : String(text ?? ''));
  api.refreshOneMessage = async (id) => rerender([resolveId(id)]);
  api.substitudeMacros = (s) => String(s ?? '').replace(/\{\{char\}\}/gi, cfg.charName).replace(/\{\{user\}\}/gi, cfg.userName);
  /* ---- dữ liệu card thật (regex, worldbook, thẻ) — script hay kiểm tra những thứ này ---- */
  const card = cfg.card || {};
  const worldName = card.worldName || null;
  const PLACE = { 1: 'user_input', 2: 'ai_output', 3: 'slash_command', 5: 'world_info', 6: 'reasoning' };
  const thRegexes = () =>
    (card.regexes || []).map((r, i) => {
      const place = new Set((r.placement || []).map((p) => PLACE[p]).filter(Boolean));
      return {
        id: String(r.id ?? `regex-${i}`),
        script_name: r.scriptName || '',
        enabled: !r.disabled,
        scope: 'character',
        find_regex: r.findRegex || '',
        replace_string: r.replaceString || '',
        trim_strings: r.trimStrings || [],
        source: { user_input: place.has('user_input'), ai_output: place.has('ai_output'), slash_command: place.has('slash_command'), world_info: place.has('world_info'), reasoning: place.has('reasoning') },
        destination: { display: !r.promptOnly, prompt: !r.markdownOnly },
        run_on_edit: !!r.runOnEdit,
        min_depth: r.minDepth ?? null,
        max_depth: r.maxDepth ?? null,
      };
    });
  const POS = ['before_character_definition', 'after_character_definition', 'before_author_note', 'after_author_note', 'at_depth', 'before_example_messages', 'after_example_messages', 'outlet'];
  const LOGIC = ['and_any', 'not_all', 'not_any', 'and_all'];
  const thEntries = () =>
    (card.entries || []).map((e, i) => {
      const x = e.extensions || {};
      const pos = typeof x.position === 'number' ? x.position : e.position === 'before_char' ? 0 : 1;
      return {
        uid: Number(e.id ?? x.uid ?? i),
        name: e.comment || e.name || '',
        enabled: e.enabled !== false,
        strategy: { type: e.constant ? 'constant' : x.vectorized ? 'vectorized' : 'selective', keys: e.keys || [], keys_secondary: { logic: LOGIC[x.selectiveLogic || 0] || 'and_any', keys: e.secondary_keys || [] }, scan_depth: x.scan_depth ?? 'same_as_global' },
        position: { type: POS[pos] || 'after_character_definition', role: ['system', 'user', 'assistant'][x.role || 0] || 'system', depth: x.depth ?? 4, order: e.insertion_order ?? x.order ?? 100 },
        content: e.content || '',
        probability: x.useProbability === false ? 100 : x.probability ?? 100,
        recursion: { prevent_incoming: !!x.exclude_recursion, prevent_outgoing: !!x.prevent_recursion, delay_until: x.delay_until_recursion ? 1 : null },
        effect: { sticky: x.sticky ?? null, cooldown: x.cooldown ?? null, delay: x.delay ?? null },
        extra: {},
      };
    });
  api.getTavernRegexes = (opt = {}) => {
    const t = opt.type || opt.scope || 'all';
    return t === 'all' || t === 'character' ? thRegexes() : [];
  };
  api.isCharacterTavernRegexesEnabled = () => true;
  api.formatAsTavernRegexedString = (text) => String(text ?? '');
  api.getWorldbookNames = () => (worldName ? [worldName] : []);
  api.getGlobalWorldbookNames = () => [];
  api.getCharWorldbookNames = () => ({ primary: worldName, additional: [] });
  api.getChatWorldbookName = () => null;
  api.getWorldbook = async (name) => (name === worldName ? thEntries() : []);
  api.getLorebooks = () => (worldName ? [worldName] : []);
  api.getCharLorebooks = () => ({ primary: worldName, additional: [] });
  api.getCurrentCharPrimaryLorebook = () => worldName;
  api.getChatLorebook = () => null;
  api.getLorebookEntries = async (name) =>
    name !== worldName
      ? []
      : thEntries().map((e, i) => ({ uid: e.uid, display_index: i, comment: e.name, enabled: e.enabled, type: e.strategy.type, position: e.position.type, depth: e.position.depth, role: e.position.role, order: e.position.order, probability: e.probability, keys: e.strategy.keys, logic: e.strategy.keys_secondary.logic, filters: e.strategy.keys_secondary.keys, scan_depth: e.strategy.scan_depth, content: e.content }));
  const charObj = () => ({ avatar: 'studio.png', version: card.character_version || '', creator: card.creator || '', creator_notes: card.creator_notes || '', worldbook: worldName, description: card.description || '', first_messages: [card.first_mes || '', ...(card.alternate_greetings || [])], extensions: { regex_scripts: thRegexes(), tavern_helper: { scripts: [], variables: clone(cfg.characterVars || {}) } } });
  api.getCharacter = async () => charObj();
  api.getCharData = () => ({ name: cfg.charName, description: card.description || '', personality: card.personality || '', scenario: card.scenario || '', first_mes: card.first_mes || '', mes_example: card.mes_example || '', avatar: 'studio.png', data: { ...clone(card), extensions: { world: worldName } } });
  api.getCharAvatarPath = () => '/img/ai4.png';
  api.getCurrentCharacterId = () => '0';
  api.getCharacterIds = () => ['0'];
  api.getCurrentCharacterName = () => cfg.charName;
  api.getCharacterNames = () => [cfg.charName];
  api.getCurrentPersonaName = () => cfg.userName;
  api.getTavernHelperVersion = () => cfg.api.version;
  api.getFrontendVersion = api.getTavernHelperVersion;
  api.getTavernVersion = () => '1.14.0';
  api.getButtonEvent = api.getButtonEvent;

  /* ---- MVU ---- */
  let applySchema = null;
  const schemaFrom = (x) => (typeof x === 'function' ? x() : x);
  const captureSchema = (via, x, option) => {
    note(via);
    let schema;
    try {
      schema = schemaFrom(x);
    } catch (e) {
      send('error', errInfo(e, { via }));
      return;
    }
    if (!schema || typeof schema.safeParse !== 'function') {
      send('error', { name: 'TypeError', message: `${via}() nhận giá trị không phải schema Zod`, via });
      return;
    }
    let tree = null;
    try {
      tree = zodToSchemaJson(schema);
    } catch (e) {
      send('error', errInfo(e, { via: 'zodToSchemaJson' }));
    }
    // registerMvuSchema: schema của stat_data. registerVariableSchema(schema, {type}) của TH: schema của
    // CẢ scope biến (vd type 'message' → { stat_data: {...} }) → parse đúng scope rồi lấy nhánh stat_data.
    const scope = via === 'registerVariableSchema' ? scopeOf(option) : null;
    if (live && (!scope || scope === 'message')) {
      applySchema = (data) => {
        const r = schema.safeParse(scope ? clone(data) : clone(data.stat_data));
        if (!r.success) return r.error.issues.slice(0, 5).map((x) => `${(x.path || []).join('.')}: ${x.message}`);
        if (scope) Object.assign(data, clone(r.data));
        else data.stat_data = clone(r.data);
        return [];
      };
      // như MVU: ngay khi có schema, biến khởi tạo được điền giá trị mặc định của schema
      let changed = false;
      for (const m of chat)
        for (const v of m.variables) {
          const was = JSON.stringify(v.stat_data);
          try {
            applySchema(v);
          } catch {
            /* schema ném lỗi: đã báo ở phần kiểm tra bên dưới */
          }
          changed = changed || was !== JSON.stringify(v.stat_data);
        }
      if (changed) {
        window.__thShim.schemaChanged = true;
        notifyVars();
      }
    }
    const statChild = scope && tree && tree.kind === 'object' ? (tree.children || []).find(([k]) => k === 'stat_data') : null;
    const out = { via, scope, stat: !scope || !!statChild, tree: statChild ? statChild[1] : tree, issues: [], stripped: [], ok: null };
    const input = scope ? clone(vars[scope]) : clone(stat);
    const relPath = (p) => (statChild ? (p[0] === 'stat_data' ? p.slice(1) : ['(ngoài stat_data)', ...p]) : p).join('.');
    try {
      const r = schema.safeParse(input);
      out.ok = r.success;
      if (!r.success) out.issues = r.error.issues.slice(0, 60).map((i) => ({ path: relPath(i.path || []), message: short(i.message, 300), code: i.code }));
      else {
        const walk = (a, b, p) => {
          if (out.stripped.length > 80 || !isObj(a) || !isObj(b)) return;
          for (const k of Object.keys(a)) {
            const kp = p ? `${p}.${k}` : k;
            if (!(k in b)) out.stripped.push(kp);
            else walk(a[k], b[k], kp);
          }
        };
        walk(statChild ? input.stat_data : input, statChild ? r.data && r.data.stat_data : r.data, '');
      }
    } catch (e) {
      out.ok = false;
      out.issues = [{ path: '', message: `Schema ném lỗi khi parse: ${short(e && e.message, 300)}`, code: 'throw' }];
    }
    send('schema', out);
  };
  const mvuZod = { registerMvuSchema: (x) => captureSchema('registerMvuSchema', x) };
  api.registerVariableSchema = (x, option) => captureSchema('registerVariableSchema', x, option);
  window.__thShim = { mvuZod, chat, api: null, send, errInfo };
  // MagVarUpdate cũng đặt registerMvuSchema làm biến toàn cục (script schema hay gọi thẳng)
  api.registerMvuSchema = mvuZod.registerMvuSchema;

  const Mvu = {
    events: { VARIABLE_INITIALIZED: 'mag_variable_initiailized', VARIABLE_UPDATE_STARTED: 'mag_variable_update_started', COMMAND_PARSED: 'mag_command_parsed', VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended', BEFORE_MESSAGE_UPDATE: 'mag_before_message_update', SINGLE_VARIABLE_UPDATED: 'mag_variable_updated' },
    getMvuData: (opt) => clone(readVars(opt || { type: 'message' })),
    replaceMvuData: async (d, opt) => {
      writeVars(opt || { type: 'message' }, clone(d));
      notifyVars();
    },
    parseMessage: async (text, old) => (live ? mvuUpdate(String(text ?? ''), old) : clone(old)),
    isDuringExtraAnalysis: () => false,
    getMvuVariable: (d, path, o = {}) => {
      let cur = d && d.stat_data;
      for (const k of String(path).split('.')) cur = cur == null ? undefined : cur[k];
      return cur === undefined ? o.default_value : cur;
    },
    setMvuVariable: async (d, path, value) => {
      if (!d || typeof d !== 'object') return false;
      if (!isObj(d.stat_data)) d.stat_data = {};
      const keys = String(path).split('.');
      let cur = d.stat_data;
      for (const k of keys.slice(0, -1)) cur = isObj(cur[k]) ? cur[k] : (cur[k] = {});
      cur[keys[keys.length - 1]] = value;
      return true;
    },
    reloadInitVar: async () => true,
  };
  // 'then' phải là undefined, nếu không await waitGlobalInitialized('Mvu') sẽ coi Mvu là promise và treo
  const NOT_STUB = new Set(['then', 'toJSON', 'constructor', 'valueOf', 'toString']);
  window.Mvu = new Proxy(Mvu, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' && !NOT_STUB.has(k) ? (note(`Mvu.${k}`), () => undefined) : undefined) });

  /** Chạy các lệnh cập nhật biến trong một tin nhắn, bắn đủ sự kiện theo đúng thứ tự của MVU. */
  const mvuUpdate = async (text, old) => {
    const before = clone(old || {});
    const next = clone(old || {});
    if (!isObj(next.stat_data)) return next;
    const ev = Mvu.events;
    await api.eventEmit(ev.VARIABLE_UPDATE_STARTED, next);
    let r = { stat: next.stat_data, ops: [], errors: [] };
    if (/<(?:UpdateVariable|json_?patch|update)\b|_\.(?:set|add|insert|assign|remove|unset|delete)\s*\(/i.test(text)) r = await ask('mvu', { text: api.substitudeMacros(text), stat: next.stat_data }, 10000);
    await api.eventEmit(ev.COMMAND_PARSED, next, (r.ops || []).map((o) => ({ type: o.type, full_match: '', args: [o.path, JSON.stringify(o.value)], reason: '' })), text);
    next.stat_data = clone(r.stat);
    for (const o of r.ops || []) await api.eventEmit(ev.SINGLE_VARIABLE_UPDATED, next.stat_data, o.path, o.before, o.value);
    next.display_data = clone(next.stat_data);
    next.delta_data = Object.fromEntries((r.ops || []).map((o) => [o.path, `${JSON.stringify(o.before)}->${JSON.stringify(o.value)}`]));
    await api.eventEmit(ev.VARIABLE_UPDATE_ENDED, next, before);
    if (applySchema) for (const m of applySchema(next)) send('log', { level: 'warn', msg: `Schema không nhận biến sau khi cập nhật — ${m}` });
    for (const m of r.errors || []) send('log', { level: 'error', msg: `Cập nhật biến: ${m}` });
    return next;
  };
  /** AI vừa trả lời: cập nhật biến của tin đó rồi chèn chỗ trống thanh trạng thái (như MVU). */
  const mvuOnMessage = async (id) => {
    const m = chat[id];
    if (!m || m.is_user || m.mes.length < 5) return;
    const next = await mvuUpdate(m.mes, m.variables[m.swipe_id]);
    const context = { variables: next, message_id: id, swipe_id: m.swipe_id, message_content: m.mes };
    await api.eventEmit(Mvu.events.BEFORE_MESSAGE_UPDATE, context);
    let text = context.message_content;
    if (!text.includes('<StatusPlaceHolderImpl/>')) text += '\n\n<StatusPlaceHolderImpl/>';
    m.mes = m.swipes[m.swipe_id] = text;
    m.variables[m.swipe_id] = next;
    notifyVars();
  };

  /* ---- gửi tin, AI giả trả lời, lệnh / (chỉ trong Xem thử) ---- */
  const TE = cfg.api.tavern_events || {};
  const pushMessage = (m) => {
    chat.push({ is_user: false, is_system: false, extra: {}, name: cfg.charName, ...m, swipes: [m.mes], swipe_id: 0, variables: [clone(vars.message)] });
    return lastId();
  };
  const sendUser = async (text) => {
    const id = pushMessage({ name: cfg.userName, is_user: true, mes: api.substitudeMacros(text) });
    await api.eventEmit(TE.MESSAGE_SENT, id);
    await rerender([id]);
  };
  let generating = false;
  /** AI giả trả lời: `text` có sẵn hoặc hỏi app. Thứ tự sự kiện như ST. */
  const reply = async (text) => {
    if (generating) return;
    generating = true;
    try {
      await api.eventEmit(TE.GENERATION_STARTED, 'normal', {}, false);
      let mes = text;
      if (mes === undefined) mes = (await ask('reply', { prompt: chat.length ? chat[lastId()].mes : '' })).text;
      if (mes === null || mes === undefined) {
        await api.eventEmit(TE.GENERATION_STOPPED);
        return;
      }
      const id = pushMessage({ mes: String(mes) });
      await api.eventEmit(TE.MESSAGE_RECEIVED, id, 'normal');
      if (cfg.mvu) await mvuOnMessage(id);
      await rerender([id]);
      await api.eventEmit(TE.GENERATION_ENDED, chat.length);
    } catch (e) {
      send('error', errInfo(e, { via: 'reply' }));
    } finally {
      generating = false;
    }
  };
  const promptText = (o) => {
    if (!o || typeof o !== 'object') return String(o ?? '');
    const parts = [];
    if (o.user_input) parts.push(String(o.user_input));
    for (const x of o.injects || []) if (x && x.content) parts.push(String(x.content));
    for (const x of o.ordered_prompts || []) if (x && typeof x === 'object' && x.content) parts.push(String(x.content));
    return parts.join('\n\n');
  };
  /** generate()/generateRaw() của script: xin câu trả lời giả từ app. */
  const fakeGenerate = async (fn, o, script) => {
    const id = (o && o.generation_id) || uuid();
    const IE = cfg.api.iframe_events || {};
    note(fn);
    await api.eventEmit(IE.GENERATION_STARTED, id);
    const { text } = await ask('generate', { fn, script: script || '', prompt: promptText(o).slice(0, 20000) });
    if (text === null || text === undefined) throw new Error('Đã dừng: không có câu trả lời giả cho lần gọi AI này');
    if (o && o.should_stream) await api.eventEmit(IE.STREAM_TOKEN_RECEIVED_FULLY, text, id);
    await api.eventEmit(IE.GENERATION_ENDED, text, id);
    return text;
  };
  const runSlash = async (line, pipe) => {
    const m = /^\/([\w-]+)\s*([\s\S]*)$/.exec(line);
    if (!m) return line;
    const name = m[1].toLowerCase();
    const named = {};
    let rest = m[2];
    for (let a; (a = /^([\w-]+)=("(?:\\.|[^"\\])*"|\{\{[^}]*\}\}|[^\s|]*)\s*/.exec(rest)); rest = rest.slice(a[0].length)) named[a[1]] = a[2].replace(/^"|"$/g, '').replace(/\\(.)/g, '$1');
    const store = /global/.test(name) ? vars.global : vars.chat;
    const text = api
      .substitudeMacros(rest)
      .replace(/\{\{pipe\}\}/gi, () => pipe)
      .replace(/\{\{newline\}\}/gi, '\n')
      .replace(/\{\{lastMessageId\}\}/gi, () => String(lastId()))
      .replace(/\{\{getvar::([^{}]*)\}\}/gi, (_m, k) => String(vars.chat[k] ?? ''))
      .replace(/\\\|/g, '|')
      .trim();
    const arg = text || String(pipe || '');
    const splitVar = () => {
      if (named.key) return [named.key, arg];
      const i = text.search(/\s/);
      return i < 0 ? [text, String(pipe || '')] : [text.slice(0, i), text.slice(i).trim()];
    };
    switch (name) {
      case 'send':
        await sendUser(arg);
        return '';
      case 'sendas':
      case 'sys':
      case 'comment':
      case 'nar':
      case 'narrator': {
        const id = pushMessage({ name: named.name || (name === 'sendas' ? cfg.charName : 'System'), is_system: name === 'comment', mes: arg });
        await rerender([id]);
        return '';
      }
      case 'trigger':
      case 'continue':
      case 'regenerate':
        if (named.await === 'true') await reply();
        else void reply();
        return '';
      case 'setinput': {
        const box = document.getElementById('send_textarea');
        if (box) {
          box.value = arg;
          box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return arg;
      }
      case 'echo':
      case 'popup':
        send('log', { level: `toast-${named.severity || 'info'}`, msg: short(arg) });
        return arg;
      case 'pass':
        return arg;
      case 'gen':
      case 'genraw':
        return fakeGenerate(name === 'gen' ? 'generate' : 'generateRaw', { user_input: arg });
      case 'cut':
      case 'hide':
      case 'unhide': {
        const ids = rangeIds(arg);
        if (name === 'cut') await api.deleteChatMessages(ids);
        else await api.setChatMessages(ids.map((message_id) => ({ message_id, is_hidden: name === 'hide' })));
        return '';
      }
      case 'del': {
        const n = Number(arg) || 1;
        await api.deleteChatMessages(chat.map((_m, i) => i).slice(-n));
        return '';
      }
      case 'getvar':
      case 'getglobalvar':
        return String(store[named.key || text] ?? '');
      case 'setvar':
      case 'setglobalvar': {
        const [k, v] = splitVar();
        store[k] = v;
        return v;
      }
      case 'addvar':
      case 'addglobalvar': {
        const [k, v] = splitVar();
        const sum = Number(store[k] || 0) + Number(v);
        store[k] = Number.isFinite(sum) ? sum : `${store[k] ?? ''}${v}`;
        return String(store[k]);
      }
      case 'flushvar':
      case 'flushglobalvar':
        delete store[named.key || text];
        return '';
      default:
        send('log', { level: 'warn', msg: `Lệnh /${name} chưa giả lập trong Xem thử, bỏ qua` });
        return pipe;
    }
  };
  if (live) {
    api.triggerSlash = async (cmd) => {
      send('log', { level: 'slash', msg: short(cmd, 300) });
      let pipe = '';
      for (const part of String(cmd ?? '').split(/(?<!\\)\|(?=\s*(?:\/|$))/)) if (part.trim()) pipe = await runSlash(part.trim(), pipe);
      return pipe;
    };
    api.triggerSlashWithResult = api.triggerSlash;
    api.generate = (o) => fakeGenerate('generate', o);
    api.generateRaw = (o) => fakeGenerate('generateRaw', o);
  }

  /* ---- SillyTavern ---- */
  const evSrc = { on: (t, f) => on(t, f), once: (t, f) => api.eventOnce(t, f), emit: (t, ...a) => api.eventEmit(t, ...a), removeListener: (t, f) => api.eventRemoveListener(t, f), makeFirst: (t, f) => on(t, f, 'first'), makeLast: (t, f) => on(t, f) };
  const ctx = {
    chat,
    characters: [{ name: cfg.charName, avatar: 'studio.png', data: { name: cfg.charName, extensions: {} } }],
    characterId: 0,
    this_chid: 0,
    groupId: null,
    name1: cfg.userName,
    name2: cfg.charName,
    chatId: 'st-card-studio',
    getCurrentChatId: () => 'st-card-studio',
    chatMetadata: { variables: {} },
    // app mô phỏng Prompt Template (EJS) → khai báo như ST có cài & bật
    extensionSettings: { EjsTemplate: { enabled: true }, variables: { global: {} } },
    eventSource: evSrc,
    eventTypes: cfg.api.tavern_events,
    event_types: cfg.api.tavern_events,
    saveSettingsDebounced: () => {},
    saveMetadata: async () => {},
    saveChat: async () => {},
    reloadCurrentChat: async () => {
      if (!live) return;
      await rerender(null);
      await api.eventEmit(TE.CHAT_CHANGED, 'st-card-studio');
    },
    generate: async () => (live ? reply() : undefined),
    executeSlashCommandsWithOptions: async (cmd) => ({ pipe: live ? await api.triggerSlash(cmd) : '' }),
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    substituteParams: api.substitudeMacros,
    registerSlashCommand: () => {},
    registerMacro: () => {},
    unregisterMacro: () => {},
    writeExtensionField: async () => {},
    getTokenCountAsync: async (s) => Math.ceil(String(s || '').length / 3),
    callGenericPopup: async () => null,
    POPUP_TYPE: { TEXT: 1, CONFIRM: 2, INPUT: 3 },
    Popup: function () {},
  };
  // localforage của ST (IndexedDB) — bản giả lưu trong bộ nhớ, đủ API cho script lưu/đọc dữ liệu
  const makeForage = () => {
    const m = new Map();
    const done = (v, cb) => {
      if (typeof cb === 'function') cb(null, v);
      return Promise.resolve(v);
    };
    const lf = {
      INDEXEDDB: 'asyncStorage',
      LOCALSTORAGE: 'localStorageWrapper',
      WEBSQL: 'webSQLStorage',
      getItem: (k, cb) => done(m.has(String(k)) ? clone(m.get(String(k))) : null, cb),
      setItem: (k, v, cb) => (m.set(String(k), clone(v)), done(v, cb)),
      removeItem: (k, cb) => (m.delete(String(k)), done(undefined, cb)),
      clear: (cb) => (m.clear(), done(undefined, cb)),
      length: (cb) => done(m.size, cb),
      key: (i, cb) => done([...m.keys()][i] ?? null, cb),
      keys: (cb) => done([...m.keys()], cb),
      iterate: (fn, cb) => {
        let i = 0;
        for (const [k, v] of m) {
          const r = fn(clone(v), k, ++i);
          if (r !== undefined) return done(r, cb);
        }
        return done(undefined, cb);
      },
      config: () => true,
      ready: () => Promise.resolve(),
      driver: () => 'asyncStorage',
      setDriver: () => Promise.resolve(),
      supports: () => true,
      defineDriver: () => Promise.resolve(),
      createInstance: () => makeForage(),
      dropInstance: () => (m.clear(), Promise.resolve()),
    };
    return lf;
  };
  window.localforage = makeForage();

  // Trang ST giả có origin riêng (không phải secure context) → không có crypto.subtle / randomUUID.
  // digest nhờ app tính hộ qua postMessage; randomUUID tự dựng từ getRandomValues.
  const digestWait = new Map();
  let digestSeq = 0;
  const toBuf = (d) => {
    const tag = Object.prototype.toString.call(d);
    if (tag === '[object ArrayBuffer]') return d.slice(0);
    if (d && d.buffer && typeof d.byteLength === 'number') return d.buffer.slice(d.byteOffset || 0, (d.byteOffset || 0) + d.byteLength);
    return new TextEncoder().encode(String(d ?? '')).buffer;
  };
  const subtleShim = {
    digest: (alg, data) =>
      new Promise((resolve, reject) => {
        const req = ++digestSeq;
        digestWait.set(req, { resolve, reject });
        send('digest', { req, alg: typeof alg === 'string' ? alg : alg && alg.name, data: toBuf(data) });
        setTimeout(() => {
          if (digestWait.has(req)) {
            digestWait.delete(req);
            reject(new Error('crypto.subtle.digest không chạy được trong chạy thử'));
          }
        }, 5000);
      }),
  };
  const uuid = () => {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  const patchCrypto = (win) => {
    try {
      if (!win.crypto) return;
      if (!win.crypto.subtle) Object.defineProperty(win.crypto, 'subtle', { value: subtleShim, configurable: true });
      if (typeof win.crypto.randomUUID !== 'function') Object.defineProperty(win.crypto, 'randomUUID', { value: uuid, configurable: true });
    } catch {
      /* bỏ qua */
    }
  };
  patchCrypto(window);
  // fetch('/api/...') tới máy chủ ST: không có máy chủ → trả 404 JSON thay vì lỗi parse URL
  const patchFetch = (win) => {
    try {
      const orig = win.fetch;
      if (!orig || orig.__stStudio) return;
      const f = function (input, init) {
        const u = typeof input === 'string' ? input : input && input.url;
        if (typeof u === 'string' && /^\/(?!\/)/.test(u)) {
          send('log', { level: 'info', msg: `fetch ${u.slice(0, 80)} → 404 (không có máy chủ SillyTavern khi xem thử)` });
          return Promise.resolve(new win.Response(JSON.stringify({ error: 'SillyTavern server not available in preview' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
        }
        const r = orig.call(win, input, init);
        if (live) r.then((x) => !x.ok && loadFailed(u, x.status), () => loadFailed(u));
        return r;
      };
      f.__stStudio = true;
      win.fetch = f;
    } catch {
      /* bỏ qua */
    }
  };
  /* tải từ mạng không được (CDN chết, chặn mạng) → báo app để chỉ rõ vì sao màn hình trống */
  const loadFailed = (url, status) => {
    const u = String(url || '');
    if (/^https?:/i.test(u)) send('netfail', { url: u.slice(0, 300), status: status || 0 });
  };
  const watchLoads = (win) => {
    try {
      win.addEventListener(
        'error',
        (e) => {
          const t = e.target;
          if (t && t !== win && t.tagName) loadFailed(t.src || t.href);
        },
        true
      );
      const open = win.XMLHttpRequest.prototype.open;
      if (open.__stStudio) return;
      const f = function (method, url, ...rest) {
        this.addEventListener('error', () => loadFailed(url));
        this.addEventListener('load', () => this.status >= 400 && loadFailed(url, this.status));
        return open.call(this, method, url, ...rest);
      };
      f.__stStudio = true;
      win.XMLHttpRequest.prototype.open = f;
    } catch {
      /* bỏ qua */
    }
  };
  patchFetch(window);
  if (live) watchLoads(window);
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__thHost !== cfg.channel || d.type !== 'digested' || !digestWait.has(d.req)) return;
    const w = digestWait.get(d.req);
    digestWait.delete(d.req);
    if (d.error) w.reject(new Error(d.error));
    else w.resolve(d.data);
  });
  ctx.libs = { localforage: window.localforage, lodash: window._, showdown: window.showdown, DOMPurify: window.DOMPurify, yaml: window.YAML };
  ctx.getContext = () => window.SillyTavern;
  window.SillyTavern = ctx;

  /* ---- toastr, showdown, EjsTemplate ---- */
  const toast = (level) => (m, title) => {
    send('log', { level: `toast-${level}`, msg: short(`${title ? `${title}: ` : ''}${m}`) });
    return { remove() {} };
  };
  window.toastr = { info: toast('info'), success: toast('success'), warning: toast('warning'), error: toast('error'), clear() {}, remove() {}, options: {} };
  if (!window.showdown || typeof window.showdown.Converter !== 'function') {
    window.showdown = {
      Converter: function () {
        this.makeHtml = (s) => String(s ?? '');
        this.setOption = () => {};
      },
      setOption() {},
    };
  }
  window.EjsTemplate = {
    evalTemplate: async (c) => String(c ?? ''),
    prepareContext: async (x) => ({ ...(x || {}), variables: api.getAllVariables() }),
    getSyntaxErrorInfo: async () => '',
    allVariables: () => api.getAllVariables(),
    getFeatures: () => ({}),
    setFeatures: () => {},
    resetFeatures: () => {},
  };

  /* ---- mọi hàm TH còn lại: stub ghi nhận lời gọi ---- */
  const guess = (name) => {
    if (/^is[A-Z]/.test(name)) return false;
    if (/^get\w*(Names|Ids|List|Entries|Messages|Regexes|Trees|Buttons)$/.test(name)) return [];
    if (/^get/.test(name)) return null;
    return undefined;
  };
  for (const name of cfg.api.globals) {
    if (api[name] !== undefined) continue;
    const isAsync = /^(create|delete|replace|update|set|import|install|uninstall|reinstall|rebind|load|rename|generate|trigger|play|pause|audio|inject|uninject|refresh|rotate|stop)/.test(name);
    api[name] = function (...args) {
      note(name);
      if (/^(generate|generateRaw)$/.test(name)) send('log', { level: 'info', msg: `${name}() — bỏ qua trong chạy thử` });
      const v = guess(name);
      return isAsync ? Promise.resolve(v) : v;
    };
  }
  for (const k of ['builtin', 'default_preset']) api[k] = new Proxy({}, { get: (_t, p) => (typeof p === 'string' && !NOT_STUB.has(p) ? (note(`${k}.${p}`), () => undefined) : undefined) });
  api.RawCharacter = class {
    constructor(d) {
      this.data = d || {};
    }
    getCardData() {
      return this.data;
    }
  };
  for (const [k, v] of Object.entries(api)) {
    try {
      window[k] = v;
    } catch {
      /* bỏ qua */
    }
  }
  window.TavernHelper = { ...api, _bind: {} };
  window.__thShim.api = api;

  /* ---- bắt log & lỗi ---- */
  let logCount = 0;
  for (const level of ['error', 'warn', 'info', 'log']) {
    const orig = console[level].bind(console);
    console[level] = (...a) => {
      if (logCount++ < 80) send('log', { level, msg: short(a.map((x) => short(x, 300)).join(' '), 500) });
      orig(...a);
    };
  }
  window.addEventListener('error', (e) => send('error', errInfo(e.error || { name: 'Error', message: e.message }, { line: e.lineno, col: e.colno, uncaught: true })));
  window.addEventListener('unhandledrejection', (e) => send('error', errInfo(e.reason, { async: true })));
  window.__thFlush = () => send('calls', calls);
  window.addEventListener('message', (e) => {
    if (e.data && e.data.__thRunCollect === cfg.channel) window.__thFlush();
  });

  /*
   * Preview: mỗi script chạy trong iframe con riêng (như TH), cùng origin với trang này.
   * bindScript gắn vào window của iframe con: hàm TH dùng chung (biến, sự kiện, chat), hàm theo
   * script (id, tên, nút), thư viện của trang cha ($ của trang ST như predefine.js của TH), bắt lỗi.
   */
  const SHARED_LIBS = ['localforage', '_', '$', 'jQuery', 'z', 'YAML', 'showdown', 'DOMPurify', 'toastr', 'Vue', 'VueRouter', 'EjsTemplate', 'Mvu', 'SillyTavern', 'TavernHelper', 'tavern_events', 'iframe_events', '__thShim'];
  const bindScript = (win, meta) => {
    for (const [k, v] of Object.entries(api)) {
      try {
        win[k] = v;
      } catch {
        /* bỏ qua */
      }
    }
    for (const k of SHARED_LIBS) {
      // khung khối html có thư viện riêng (jQuery trỏ vào document của khung, như TH)
      if (meta.fence && /^(\$|jQuery|_|z|YAML|showdown|DOMPurify|Vue|VueRouter)$/.test(k)) continue;
      try {
        if (window[k] !== undefined) win[k] = window[k];
      } catch {
        /* bỏ qua */
      }
    }
    for (const k of ['localStorage', 'sessionStorage']) {
      try {
        void win[k].length;
      } catch {
        try {
          Object.defineProperty(win, k, { value: window[k], configurable: true });
        } catch {
          /* bỏ qua */
        }
      }
    }
    patchCrypto(win);
    patchFetch(win);
    if (live) watchLoads(win);
    let btns = clone(meta.buttons || []);
    // script đổi nút lúc chạy → thanh nút của trang ST giả đổi theo
    const showButtons = () => window.__stHost && window.__stHost.setButtons && window.__stHost.setButtons(meta.id, btns);
    const own = {
      getScriptId: () => meta.id,
      getScriptName: () => meta.name,
      getScriptInfo: () => meta.info || '',
      getIframeName: () => (meta.fence ? `TH-message--${meta.messageId}--0` : `TH-script--${meta.name}--${meta.id}`),
      getCurrentMessageId: () => (meta.fence ? meta.messageId : lastId()),
      getScriptButtons: () => clone(btns),
      replaceScriptButtons: (b) => {
        btns = clone(b || []);
        showButtons();
      },
      updateScriptButtonsWith: (fn) => {
        btns = clone(fn(clone(btns)) || btns);
        showButtons();
        return clone(btns);
      },
      appendInexistentScriptButtons: (b) => {
        for (const x of b || []) if (!btns.some((y) => y.name === x.name)) btns.push(clone(x));
        showButtons();
      },
      ...(live ? { generate: (o) => fakeGenerate('generate', o, meta.name), generateRaw: (o) => fakeGenerate('generateRaw', o, meta.name) } : {}),
      errorCatched: (fn) =>
        function (...a) {
          try {
            const r = fn.apply(this, a);
            if (r && typeof r.then === 'function') return r.catch((e) => send('error', errInfo(e, { script: meta.name, via: 'errorCatched' })));
            return r;
          } catch (e) {
            send('error', errInfo(e, { script: meta.name, via: 'errorCatched' }));
          }
        },
    };
    Object.assign(win, own);
    win.TavernHelper = { ...api, ...own, _bind: {} };
    if (meta.fence) return; // cầu nối của khung đã tự báo log/lỗi
    let n = 0;
    for (const level of ['error', 'warn', 'info', 'log']) {
      const orig = win.console[level].bind(win.console);
      win.console[level] = (...a) => {
        if (n++ < 60) send('log', { level, script: meta.name, msg: short(a.map((x) => short(x, 300)).join(' '), 500) });
        orig(...a);
      };
    }
    win.addEventListener('error', (e) => send('error', errInfo(e.error || { name: 'Error', message: e.message }, { script: meta.name, line: e.lineno ? Math.max(1, e.lineno - (meta.offset || 0)) : null, uncaught: true })));
    win.addEventListener('unhandledrejection', (e) => send('error', errInfo(e.reason, { script: meta.name, async: true })));
  };
  // app đẩy biến mới vào (vd nút trong khối html đổi biến) → script đọc lại thấy giá trị mới
  const setStat = (d) => {
    vars.message.stat_data = clone(d || {});
    vars.message.display_data = clone(d || {});
  };
  /** Tên các nút đang có code chờ (để báo nút bấm không ai nhận). */
  const boundButtons = () => [...listeners].filter(([t, fns]) => String(t).startsWith('__btn_') && fns.length).map(([t]) => t.slice(6));
  window.__thCore = { api, chat, send, bindScript, setStat, notifyVars, sendUser, reply, boundButtons };
}
