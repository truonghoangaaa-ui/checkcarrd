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
      s = typeof v === 'string' ? v : v instanceof Error ? `${v.name}: ${v.message}` : JSON.stringify(v);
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

  /* ---- biến theo scope ---- */
  const stat = clone(cfg.statData || {});
  const vars = {
    chat: {},
    message: { stat_data: clone(stat), display_data: clone(stat), delta_data: {} },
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
  const calls = {};
  const note = (name) => {
    calls[name] = (calls[name] || 0) + 1;
  };
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const merge = (a, b) => {
    for (const [k, v] of Object.entries(b || {})) a[k] = isObj(v) && isObj(a[k]) ? merge(a[k], v) : clone(v);
    return a;
  };

  const api = {};
  api.getVariables = (opt) => clone(vars[scopeOf(opt)]);
  api.getAllVariables = () => merge(merge(merge(merge({}, vars.global), vars.character), vars.chat), vars.message);
  api.replaceVariables = (v, opt) => {
    vars[scopeOf(opt)] = clone(v || {});
  };
  api.updateVariablesWith = (fn, opt) => {
    const sc = scopeOf(opt);
    const r = fn(clone(vars[sc]));
    if (r && typeof r.then === 'function') return r.then((x) => (vars[sc] = clone(x ?? vars[sc])));
    vars[sc] = clone(r ?? vars[sc]);
    return clone(vars[sc]);
  };
  api.insertOrAssignVariables = (v, opt) => {
    const sc = scopeOf(opt);
    merge(vars[sc], v);
    return clone(vars[sc]);
  };
  api.insertVariables = (v, opt) => {
    const sc = scopeOf(opt);
    const add = (t, s) => {
      for (const [k, x] of Object.entries(s || {})) {
        if (!(k in t)) t[k] = clone(x);
        else if (isObj(t[k]) && isObj(x)) add(t[k], x);
      }
    };
    add(vars[sc], v);
    return clone(vars[sc]);
  };
  api.deleteVariable = (path, opt) => {
    const sc = scopeOf(opt);
    const keys = String(path).split('.');
    let cur = vars[sc];
    for (let i = 0; i < keys.length - 1 && cur; i++) cur = cur[keys[i]];
    const ok = !!(cur && keys[keys.length - 1] in cur);
    if (ok) delete cur[keys[keys.length - 1]];
    return { variables: clone(vars[sc]), delete_occurred: ok };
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
  api.getButtonEvent = (name) => `${cfg.script.id}_${name}`;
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
  api.getLastMessageId = () => 0;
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
  const msg0 = () => ({ message_id: 0, name: cfg.charName, role: 'assistant', is_hidden: false, message: cfg.firstMes || '', data: clone(vars.message), extra: {}, swipe_id: 0, swipes: [cfg.firstMes || ''], swipes_data: [clone(vars.message)] });
  api.getChatMessages = () => [msg0()];
  api.substitudeMacros = (s) => String(s ?? '').replace(/\{\{char\}\}/gi, cfg.charName).replace(/\{\{user\}\}/gi, cfg.userName);
  api.getCurrentCharacterName = () => cfg.charName;
  api.getCharacterNames = () => [cfg.charName];
  api.getCurrentPersonaName = () => cfg.userName;
  api.getTavernHelperVersion = () => cfg.api.version;
  api.getFrontendVersion = api.getTavernHelperVersion;
  api.getTavernVersion = () => '1.14.0';
  api.getButtonEvent = api.getButtonEvent;

  /* ---- MVU ---- */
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
  window.__thShim = { mvuZod };

  const Mvu = {
    events: { VARIABLE_INITIALIZED: 'mag_variable_initiailized', VARIABLE_UPDATE_STARTED: 'mag_variable_update_started', COMMAND_PARSED: 'mag_command_parsed', VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended', BEFORE_MESSAGE_UPDATE: 'mag_before_message_update' },
    getMvuData: (opt) => clone(vars[scopeOf(opt || { type: 'message' })]),
    replaceMvuData: async (d, opt) => {
      vars[scopeOf(opt || { type: 'message' })] = clone(d);
    },
    parseMessage: async (_m, old) => clone(old),
    isDuringExtraAnalysis: () => false,
    getMvuVariable: (d, path, o = {}) => {
      let cur = d && d.stat_data;
      for (const k of String(path).split('.')) cur = cur == null ? undefined : cur[k];
      return cur === undefined ? o.default_value : cur;
    },
    setMvuVariable: async () => true,
    reloadInitVar: async () => true,
  };
  // 'then' phải là undefined, nếu không await waitGlobalInitialized('Mvu') sẽ coi Mvu là promise và treo
  const NOT_STUB = new Set(['then', 'toJSON', 'constructor', 'valueOf', 'toString']);
  window.Mvu = new Proxy(Mvu, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' && !NOT_STUB.has(k) ? (note(`Mvu.${k}`), () => undefined) : undefined) });

  /* ---- SillyTavern ---- */
  const evSrc = { on: (t, f) => on(t, f), once: (t, f) => api.eventOnce(t, f), emit: (t, ...a) => api.eventEmit(t, ...a), removeListener: (t, f) => api.eventRemoveListener(t, f), makeFirst: (t, f) => on(t, f, 'first'), makeLast: (t, f) => on(t, f) };
  const ctx = {
    chat: [{ name: cfg.charName, is_user: false, mes: cfg.firstMes || '', extra: {}, swipe_id: 0, swipes: [cfg.firstMes || ''], variables: [clone(vars.message)] }],
    characters: [{ name: cfg.charName, avatar: 'studio.png', data: { name: cfg.charName, extensions: {} } }],
    characterId: 0,
    this_chid: 0,
    groupId: null,
    name1: cfg.userName,
    name2: cfg.charName,
    chatId: 'st-card-studio',
    getCurrentChatId: () => 'st-card-studio',
    chatMetadata: { variables: {} },
    extensionSettings: {},
    eventSource: evSrc,
    eventTypes: cfg.api.tavern_events,
    event_types: cfg.api.tavern_events,
    saveSettingsDebounced: () => {},
    saveMetadata: async () => {},
    saveChat: async () => {},
    reloadCurrentChat: async () => {},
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
  ctx.getContext = () => window.SillyTavern;
  window.SillyTavern = ctx;

  /* ---- toastr, showdown, EjsTemplate ---- */
  const toast = (level) => (m, title) => {
    send('log', { level: `toast-${level}`, msg: short(`${title ? `${title}: ` : ''}${m}`) });
    return { remove() {} };
  };
  window.toastr = { info: toast('info'), success: toast('success'), warning: toast('warning'), error: toast('error'), clear() {}, remove() {}, options: {} };
  window.showdown = {
    Converter: function () {
      this.makeHtml = (s) => String(s ?? '');
      this.setOption = () => {};
    },
    setOption() {},
  };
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
}
