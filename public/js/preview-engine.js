/**
 * SillyTavern Display & Prompt Pipeline Preview Engine
 * - Auto-discovers in-game MVU-Zod Status HUD / StarterUI regex widgets
 * - Dual-plane Regex execution (markdownOnly vs promptOnly) + ReDoS timing
 * - Fenced ```html extraction -> Interactive Iframe with full TavernHelper/MVU/ST Mock Bridge
 * - DOMPurify raw <script> warning
 * - Văn Sắc (§) 16-code + tooltip + malformed #code#hex recovery renderer
 */

import { escapeHtml, parseSTRegex } from './utils.js';
import { TH_API } from './th-api.js';

const VAN_SAC_COLORS = {
  h: '#f59e0b',
  b: '#60a5fa',
  s: '#c8a2c8',
  t: '#34d399',
  i: '#cbd5e1',
  l: '#93c5fd',
  m: '#f472b6',
  g: '#fbbf24',
  k: '#a78bfa',
  p: '#f9a8d4',
  w: '#f8fafc',
  f: '#fb7185',
  c: '#22d3ee',
  o: '#fb923c',
  n: '#d4a853',
  r: '#ef4444',
};

/**
 * Discover all UI / HUD widgets defined inside Card regex_scripts (markdownOnly with ```html / <!doctype)
 * and synthesize a matching sample trigger string so users can preview in-game MVU-Zod HUDs directly!
 */
export function discoverUiRegexWidgets(regexScripts = []) {
  const widgets = [];

  for (let idx = 0; idx < regexScripts.length; idx++) {
    const rx = regexScripts[idx];
    if (!rx || rx.disabled) continue;
    const rep = String(rx.replaceString || '');
    const isHtmlWidget = /```html|<!doctype\s+html|<html[\s>]/i.test(rep);
    if (!isHtmlWidget) continue;

    const findStr = String(rx.findRegex || '');
    let sampleTrigger = '';

    // Try extracting XML-like tag pair from findRegex: /<TagName>[\s\S]*?<\/TagName>/
    const tagMatch = findStr.match(/<([A-Za-z0-9_:-]+)(?:[^>]*)>[\s\S]*?<\\?\/\1>/);
    if (tagMatch) {
      const tag = tagMatch[1];
      sampleTrigger = `<${tag}>\n</${tag}>`;
    } else {
      // Try single tag /<TagName\s*\/?>/
      const singleTag = findStr.match(/<([A-Za-z0-9_:-]+)[^>]*>/);
      if (singleTag) {
        sampleTrigger = `<${singleTag[1]}></${singleTag[1]}>`;
      } else {
        // Fallback: use direct HTML extracted from replaceString if regex uses anchors or special tokens
        sampleTrigger = '__DIRECT_REGEX_HTML__';
      }
    }

    widgets.push({
      key: `hud_${idx}`,
      index: idx,
      id: rx.id || `rx_${idx}`,
      name: rx.scriptName || `UI Widget #${idx + 1}`,
      sampleTrigger,
      replaceString: rep,
    });
  }

  return widgets;
}

/**
 * Run SillyTavern Regex Scripts for a chosen plane ('display' | 'prompt')
 */
export function runRegexPipeline(rawText, regexScripts = [], options = {}) {
  const plane = options.plane || 'display';
  const placement = options.placement ?? 2;
  const depth = options.depth ?? 0;

  let text = String(rawText ?? '');
  const trace = [];
  const warnings = [];

  for (const script of regexScripts) {
    if (!script || script.disabled) continue;

    if (plane === 'display' && script.promptOnly && !script.markdownOnly) continue;
    if (plane === 'prompt' && script.markdownOnly && !script.promptOnly) continue;

    if (Array.isArray(script.placement) && script.placement.length > 0 && !script.placement.includes(placement)) {
      continue;
    }

    if (typeof script.minDepth === 'number' && depth < script.minDepth) continue;
    if (typeof script.maxDepth === 'number' && depth > script.maxDepth) continue;

    const findStr = script.findRegex || '';
    if (!findStr) continue;

    if (/\\b/.test(findStr) && /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i.test(findStr)) {
      warnings.push(`Regex "${script.scriptName}": Dùng \\b trên từ tiếng Việt có dấu — nên dùng (?<![\\p{L}\\p{N}])...(?![\\p{L}\\p{N}]) với cờ /u.`);
    }

    const hadFencedHtmlBefore = /```html[\s\S]*?```/i.test(text);
    const t0 = performance.now();

    try {
      const re = parseSTRegex(findStr);
      const before = text;
      const replacement = String(script.replaceString ?? '').replace(/\{\{match\}\}/g, '$&');
      text = text.replace(re, replacement);
      const elapsed = Math.round((performance.now() - t0) * 100) / 100;

      const changed = before !== text;
      trace.push({
        id: script.id,
        name: script.scriptName || 'Unnamed Regex',
        changed,
        elapsedMs: elapsed,
        plane: script.promptOnly ? 'promptOnly' : script.markdownOnly ? 'markdownOnly' : 'both',
      });

      if (elapsed > 50) {
        warnings.push(`Regex "${script.scriptName}" chạy mất ${elapsed}ms (> 50ms — nguy cơ ReDoS trên chat dài!).`);
      }

      if (changed && hadFencedHtmlBefore && plane === 'display') {
        const beforeBlocks = (before.match(/```html[\s\S]*?```/gi) || []).join('');
        const afterBlocks = (text.match(/```html[\s\S]*?```/gi) || []).join('');
        if (beforeBlocks && beforeBlocks !== afterBlocks) {
          warnings.push(`Va chạm Regex hạ lưu: "${script.scriptName}" đã chỉnh sửa nội dung bên trong block \`\`\`html của Regex trước đó!`);
        }
      }
    } catch (err) {
      warnings.push(`Regex "${script.scriptName}" lỗi biên dịch: ${err.message}`);
    }
  }

  return { text, trace, warnings };
}

/**
 * Split transformed display text into prose segments and fenced ```html blocks
 */
export function extractRenderBlocks(transformedText) {
  const blocks = [];
  const rawScriptWarnings = [];
  const fenceRe = /```html\s*\n([\s\S]*?)```/gi;
  let lastIndex = 0;
  let m;

  while ((m = fenceRe.exec(transformedText)) !== null) {
    const prose = transformedText.slice(lastIndex, m.index);
    if (prose.trim()) {
      if (/<script[\s>]/i.test(prose)) {
        rawScriptWarnings.push('Phát hiện thẻ <script> nằm NGOÀI block ```html — bộ lọc DOMPurify của SillyTavern sẽ xóa sạch script này!');
      }
      blocks.push({ type: 'prose', content: prose });
    }
    blocks.push({ type: 'html_iframe', content: m[1] });
    lastIndex = fenceRe.lastIndex;
  }

  const tail = transformedText.slice(lastIndex);
  if (tail.trim()) {
    if (/<script[\s>]/i.test(tail)) {
      rawScriptWarnings.push('Phát hiện thẻ <script> nằm NGOÀI block ```html — bộ lọc DOMPurify của SillyTavern sẽ xóa sạch script này!');
    }
    blocks.push({ type: 'prose', content: tail });
  }

  return { blocks, rawScriptWarnings };
}

/**
 * Render Markdown + Văn Sắc (§) + <thought> + <details> safely
 */
export function renderSafeProseHtml(rawProse, options = {}) {
  const simulateDomPurify = options.simulateDomPurify !== false;
  let text = String(rawProse || '');

  const preservedDetails = [];
  text = text.replace(/<details[^>]*>([\s\S]*?)<\/details>/gi, (full) => {
    const idx = preservedDetails.length;
    const sanitized = simulateDomPurify
      ? full.replace(/<script[\s\S]*?<\/script>/gi, '<!-- [DOMPurify removed script] -->')
      : full;
    preservedDetails.push(sanitized);
    return `__ST_DETAILS_${idx}__`;
  });

  const thoughts = [];
  text = text.replace(/<thought>([\s\S]*?)<\/thought>/gi, (_, inner) => {
    const idx = thoughts.length;
    thoughts.push(inner.trim());
    return `__ST_THOUGHT_${idx}__`;
  });

  text = text.replace(/<\/?content>/gi, '');

  if (simulateDomPurify) {
    text = text.replace(/<script[\s\S]*?<\/script>/gi, '\n> ⚠️ *[DOMPurify đã chặn thẻ `<script>` nằm ngoài block ` ```html `]*\n');
  }

  text = text.replace(/#([hbstilmgkpwfconr])#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-fA-F])/gi, '§$1#$2');

  let html = escapeHtml(text);
  html = html.replace(/§§/g, '&#167;');

  html = html.replace(/§n(?:#([0-9a-fA-F]{3,6}))?\s*([^§|]+?)\|([^§]+?)\s*§n/g, (_, hex, label, tip) => {
    const colorStyle = hex ? ` style="color:#${hex}"` : '';
    return `<span class="vs-tooltip" data-tip="${tip.trim()}"${colorStyle}>${label.trim()}</span>`;
  });

  html = html.replace(/§([hbstilmgkpwfconr])(?:#([0-9a-fA-F]{3,6}))?([^§\n]+?)§\1/gi, (_, code, hex, inner) => {
    const c = code.toLowerCase();
    const color = hex ? `#${hex}` : (VAN_SAC_COLORS[c] || '#d4a853');
    const cls = c === 'i' ? 'vs-italic' : c === 'b' ? 'vs-bold' : c === 'h' ? 'vs-heading' : 'vs-accent';
    return `<span class="${cls}" style="color:${color}">${inner}</span>`;
  });

  html = html
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');

  html = html
    .split(/\n{2,}/)
    .map((p) => {
      const t = p.trim();
      if (!t) return '';
      if (/^<(?:h[1-3]|blockquote)|^__ST_(?:DETAILS|THOUGHT)_\d+__$/.test(t)) return t;
      return `<p>${t.replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');

  thoughts.forEach((inner, idx) => {
    const renderedThought = `<div class="st-thought-box"><div class="st-thought-label">Suy nghĩ nội tâm</div><div class="st-thought-body">${escapeHtml(inner).replace(/\n/g, '<br>')}</div></div>`;
    html = html.replace(`__ST_THOUGHT_${idx}__`, renderedThought);
  });

  preservedDetails.forEach((inner, idx) => {
    html = html.replace(`__ST_DETAILS_${idx}__`, inner);
  });

  return html;
}

/**
 * Build interactive iframe srcdoc with comprehensive TavernHelper + MVU + SillyTavern Mock Bridge
 * Supports both StarterUI and in-game MVU-Zod Status HUD widgets!
 */
let TH_LIBS_INLINE = null;
/** App gọi sau khi nạp vendor/th-libs.js — iframe preview (sandbox) không tự tải được file của app. */
export function setThLibsInline(text) {
  TH_LIBS_INLINE = text || null;
}

/** extraHead: HTML chèn ngay sau cầu nối (vd trang ST giả gắn API Tavern Helper thật vào khung). */
export function buildInteractiveIframeSrcdoc(htmlPayload, statData, bridgeId, extraHead = '') {
  const safeJson = JSON.stringify({ stat_data: statData || {} }).replace(/<\//g, '<\\/');
  // thư viện TH cấp sẵn cho iframe: lodash, jQuery, zod (z), YAML — đúng bản TH dùng
  const libsUrl = typeof document !== 'undefined' ? new URL('vendor/th-libs.js', document.baseURI).href : 'vendor/th-libs.js';

  const libsTag = TH_LIBS_INLINE ? `<script>${TH_LIBS_INLINE}</script>` : `<script src="${libsUrl}"></script>`;
  const bridgeScript = `
${libsTag}
<script>
(function() {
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
})();
(function() {
  const BRIDGE_ID = ${JSON.stringify(bridgeId)};
  const state = {
    chatVars: ${safeJson},
    messageVars: ${safeJson},
    globalVars: {},
    listeners: {}
  };

  function post(type, payload) {
    try {
      window.parent.postMessage({ __stStudioBridge: true, bridgeId: BRIDGE_ID, type, payload }, '*');
    } catch (e) {}
  }

  function clone(v) { return JSON.parse(JSON.stringify(v === undefined ? null : v)); }

  function getByPath(obj, path, def) {
    if (!obj || !path) return obj;
    const keys = String(path).replace(/^\\//, '').split(/[./]/).filter(Boolean);
    let cur = obj;
    for (const k of keys) {
      if (cur == null || typeof cur !== 'object' || !(k in cur)) return def;
      cur = cur[k];
    }
    return cur === undefined ? def : cur;
  }

  function setByPath(obj, path, val) {
    const keys = String(path).replace(/^\\//, '').split(/[./]/).filter(Boolean);
    let cur = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      if (cur[keys[i]] == null || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {};
      cur = cur[keys[i]];
    }
    if (keys.length) cur[keys[keys.length - 1]] = val;
    return obj;
  }

  function deepMerge(target, src) {
    if (!src || typeof src !== 'object') return target;
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        deepMerge(target[k], v);
      } else {
        target[k] = clone(v);
      }
    }
    return target;
  }

  if (!window._) {
    window._ = {
      get: getByPath,
      set: setByPath,
      cloneDeep: clone,
      merge: deepMerge,
      clamp: (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0))
    };
  }

  // TavernHelper Variable APIs
  window.getVariables = function(opt) {
    const scope = (opt && opt.type) || 'chat';
    if (scope === 'message') return clone(state.messageVars);
    if (scope === 'global') return clone(state.globalVars);
    return clone(state.chatVars);
  };

  window.getAllVariables = function() {
    return clone(state.chatVars);
  };

  window.replaceVariables = function(vars, opt) {
    const scope = (opt && opt.type) || 'chat';
    const next = clone(vars || {});
    if (scope === 'message') state.messageVars = next;
    else if (scope === 'global') state.globalVars = next;
    else { state.chatVars = next; state.messageVars = clone(next); }
    post('vars_updated', { scope, api: 'replaceVariables', stat_data: next.stat_data || next });
    return next;
  };

  window.insertOrAssignVariables = function(vars, opt) {
    const scope = (opt && opt.type) || 'chat';
    const target = scope === 'message' ? state.messageVars : scope === 'global' ? state.globalVars : state.chatVars;
    deepMerge(target, vars || {});
    if (scope === 'chat') state.messageVars = clone(state.chatVars);
    post('vars_updated', { scope, api: 'insertOrAssignVariables', stat_data: target.stat_data || target });
    return clone(target);
  };

  window.getCurrentMessageId = function() { return 0; };
  window.getLastMessageId = function() { return 0; };
  window.getChatMessages = function() {
    return [{ message_id: 0, message: '', data: clone(state.messageVars), variables: [clone(state.messageVars)] }];
  };

  // Mvu Mock API
  window.Mvu = {
    events: {
      COMMAND_PARSED: 'mvu:command_parsed',
      VARIABLE_UPDATE_ENDED: 'mvu:variable_update_ended'
    },
    getMvuData: function() { return clone(state.chatVars); },
    replaceMvuData: function(data) {
      const next = clone(data || {});
      state.chatVars = next.stat_data ? next : { stat_data: next };
      state.messageVars = clone(state.chatVars);
      post('vars_updated', { scope: 'mvu', api: 'Mvu.replaceMvuData', stat_data: state.chatVars.stat_data });
      return clone(state.chatVars);
    }
  };

  window.SillyTavern = {
    getContext: function() {
      return {
        chat: [{ mes: '', variables: [clone(state.messageVars)], swipe_id: 0 }],
        chatMetadata: { variables: clone(state.chatVars) }
      };
    }
  };

  window.waitGlobalInitialized = async function(name) {
    return window[name];
  };

  window.eventOn = function(ev, fn) {
    state.listeners[ev] = state.listeners[ev] || [];
    state.listeners[ev].push(fn);
  };

  window.eventEmit = function(ev, ...args) {
    post('log', { level: 'info', msg: 'eventEmit("' + ev + '")' });
    (state.listeners[ev] || []).forEach(fn => { try { fn(...args); } catch (e) {} });
  };

  window.triggerSlash = async function(cmd) {
    post('slash', { cmd: String(cmd || '') });
    return { ok: true, cmd };
  };

  window.createChatMessages = async function(msgs) {
    post('chat_op', { api: 'createChatMessages', count: Array.isArray(msgs) ? msgs.length : 1, msgs });
    return { ok: true };
  };

  window.setChatMessages = async function(msgs) {
    post('chat_op', { api: 'setChatMessages', count: Array.isArray(msgs) ? msgs.length : 1, msgs });
    return { ok: true };
  };

  window.TavernHelper = {
    getVariables: window.getVariables,
    replaceVariables: window.replaceVariables,
    insertOrAssignVariables: window.insertOrAssignVariables,
    getAllVariables: window.getAllVariables,
    getCurrentMessageId: window.getCurrentMessageId,
    getLastMessageId: window.getLastMessageId,
    getChatMessages: window.getChatMessages,
    triggerSlash: window.triggerSlash,
    createChatMessages: window.createChatMessages,
    setChatMessages: window.setChatMessages,
    eventOn: window.eventOn,
    eventEmit: window.eventEmit
  };

  // Đủ bộ API Tavern Helper ${TH_API.version}: hàm chưa giả lập → stub ghi log thay vì làm vỡ giao diện
  (function () {
    var names = ${JSON.stringify(TH_API.globals)};
    if (!window.tavern_events) window.tavern_events = ${JSON.stringify(TH_API.tavern_events)};
    if (!window.iframe_events) window.iframe_events = ${JSON.stringify(TH_API.iframe_events)};
    names.forEach(function (n) {
      if (typeof window[n] !== 'undefined') { window.TavernHelper[n] = window[n]; return; }
      window[n] = function () {
        post('log', { level: 'info', msg: n + '() — Tavern Helper giả lập (không làm gì)' });
        if (/^is[A-Z]/.test(n)) return false;
        if (/^get\\w*(Names|Ids|List|Entries|Messages|Regexes)$/.test(n)) return [];
        return undefined;
      };
      window.TavernHelper[n] = window[n];
    });
    if (!window.toastr) {
      var t = function (lv) { return function (m) { post('log', { level: lv === 'error' ? 'error' : 'info', msg: 'toastr.' + lv + ': ' + m }); return { remove: function () {} }; }; };
      window.toastr = { info: t('info'), success: t('success'), warning: t('warning'), error: t('error'), clear: function () {}, remove: function () {}, options: {} };
    }
  })();

  function notifyHeight() {
    const h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0,
      160
    );
    post('resize', { height: Math.min(h + 24, 2400) });
  }

  window.addEventListener('load', () => {
    notifyHeight();
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      new ResizeObserver(notifyHeight).observe(document.body);
    }
    setTimeout(notifyHeight, 250);
    setTimeout(notifyHeight, 750);
  });

  window.addEventListener('error', (e) => {
    post('log', { level: 'error', msg: 'Iframe Error: ' + e.message });
  });
})();
</script>${extraHead}`;

  const raw = String(htmlPayload || '').trim();
  if (/<head[\s>]/i.test(raw)) {
    return raw.replace(/<head[^>]*>/i, (m) => `${m}\n${bridgeScript}`);
  }
  if (/<html[\s>]/i.test(raw)) {
    return raw.replace(/<html[^>]*>/i, (m) => `${m}\n<head>${bridgeScript}</head>`);
  }
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
${bridgeScript}
<style>body{margin:0;padding:12px;font-family:system-ui,-apple-system,sans-serif;background:transparent;color:#e5e7eb;}</style>
</head>
<body>
${raw}
</body>
</html>`;
}
