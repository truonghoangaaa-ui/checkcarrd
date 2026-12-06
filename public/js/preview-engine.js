/**
 * SillyTavern Display & Prompt Pipeline Preview Engine
 * - Dual-plane Regex execution (markdownOnly vs promptOnly) + ReDoS timing
 * - Fenced ```html extraction -> Interactive Iframe with TavernHelper/MVU Mock Bridge
 * - DOMPurify raw <script> warning
 * - Văn Sắc (§) 16-code + tooltip + malformed #code#hex recovery renderer
 */

import { escapeHtml, parseSTRegex } from './utils.js';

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
 * Run SillyTavern Regex Scripts for a chosen plane ('display' | 'prompt')
 */
export function runRegexPipeline(rawText, regexScripts = [], options = {}) {
  const plane = options.plane || 'display'; // 'display' | 'prompt'
  const placement = options.placement ?? 2; // 2 = AI Output
  const depth = options.depth ?? 0;

  let text = String(rawText ?? '');
  const trace = [];
  const warnings = [];

  for (const script of regexScripts) {
    if (!script || script.disabled) continue;

    // Plane filtering
    if (plane === 'display' && script.promptOnly && !script.markdownOnly) continue;
    if (plane === 'prompt' && script.markdownOnly && !script.promptOnly) continue;

    // Placement filtering
    if (Array.isArray(script.placement) && script.placement.length > 0 && !script.placement.includes(placement)) {
      continue;
    }

    // Depth filtering
    if (typeof script.minDepth === 'number' && depth < script.minDepth) continue;
    if (typeof script.maxDepth === 'number' && depth > script.maxDepth) continue;

    const findStr = script.findRegex || '';
    if (!findStr) continue;

    // Warn on ASCII \b with Vietnamese characters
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

      // Detect downstream collision corrupting an earlier ```html block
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
 * Render Markdown + Văn Sắc (§) + <thought> + <details> safely (DOMPurify-like)
 */
export function renderSafeProseHtml(rawProse, options = {}) {
  const simulateDomPurify = options.simulateDomPurify !== false;
  let text = String(rawProse || '');

  // Preserve safe <details>/<summary> blocks from markdownOnly regexes
  const preservedDetails = [];
  text = text.replace(/<details[^>]*>([\s\S]*?)<\/details>/gi, (full) => {
    const idx = preservedDetails.length;
    const sanitized = simulateDomPurify
      ? full.replace(/<script[\s\S]*?<\/script>/gi, '<!-- [DOMPurify removed script] -->')
      : full;
    preservedDetails.push(sanitized);
    return `__ST_DETAILS_${idx}__`;
  });

  // Extract <thought>...</thought>
  const thoughts = [];
  text = text.replace(/<thought>([\s\S]*?)<\/thought>/gi, (_, inner) => {
    const idx = thoughts.length;
    thoughts.push(inner.trim());
    return `__ST_THOUGHT_${idx}__`;
  });

  // Unwrap <content>...</content>
  text = text.replace(/<\/?content>/gi, '');

  // Strip raw <script> if simulating DOMPurify
  if (simulateDomPurify) {
    text = text.replace(/<script[\s\S]*?<\/script>/gi, '\n> ⚠️ *[DOMPurify đã chặn thẻ `<script>` nằm ngoài block ` ```html `]*\n');
  }

  // Repair malformed #code#hex (v3.4 Văn Sắc recovery) -> §code#hex
  text = text.replace(/#([hbstilmgkpwfconr])#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-fA-F])/gi, '§$1#$2');

  // Escape remaining HTML safely
  let html = escapeHtml(text);

  // Văn Sắc escape §§
  html = html.replace(/§§/g, '&#167;');

  // Văn Sắc tooltip: §n text|tooltip §n
  html = html.replace(/§n(?:#([0-9a-fA-F]{3,6}))?\s*([^§|]+?)\|([^§]+?)\s*§n/g, (_, hex, label, tip) => {
    const colorStyle = hex ? ` style="color:#${hex}"` : '';
    return `<span class="vs-tooltip" data-tip="${tip.trim()}"${colorStyle}>${label.trim()}</span>`;
  });

  // Văn Sắc 16 codes: §code#hex ... §code
  html = html.replace(/§([hbstilmgkpwfconr])(?:#([0-9a-fA-F]{3,6}))?([^§\n]+?)§\1/gi, (_, code, hex, inner) => {
    const c = code.toLowerCase();
    const color = hex ? `#${hex}` : (VAN_SAC_COLORS[c] || '#d4a853');
    const cls = c === 'i' ? 'vs-italic' : c === 'b' ? 'vs-bold' : c === 'h' ? 'vs-heading' : 'vs-accent';
    return `<span class="${cls}" style="color:${color}">${inner}</span>`;
  });

  // Basic Markdown formatting
  html = html
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');

  // Paragraphs
  html = html
    .split(/\n{2,}/)
    .map((p) => {
      const t = p.trim();
      if (!t) return '';
      if (/^<(?:h[1-3]|blockquote)|^__ST_(?:DETAILS|THOUGHT)_\d+__$/.test(t)) return t;
      return `<p>${t.replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');

  // Restore <thought> blocks
  thoughts.forEach((inner, idx) => {
    const renderedThought = `<div class="st-thought-box"><div class="st-thought-label">Suy nghĩ nội tâm</div><div class="st-thought-body">${escapeHtml(inner).replace(/\n/g, '<br>')}</div></div>`;
    html = html.replace(`__ST_THOUGHT_${idx}__`, renderedThought);
  });

  // Restore <details> blocks
  preservedDetails.forEach((inner, idx) => {
    html = html.replace(`__ST_DETAILS_${idx}__`, inner);
  });

  return html;
}

/**
 * Build interactive iframe srcdoc with mocked TavernHelper + MVU + Lodash bridge
 */
export function buildInteractiveIframeSrcdoc(htmlPayload, statData, bridgeId) {
  const safeJson = JSON.stringify({ stat_data: statData || {} }).replace(/<\//g, '<\\/');

  const bridgeScript = `
<script>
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

  // Mini Lodash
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
    post('log', { level: 'warn', msg: 'Widget gọi getAllVariables() (legacy) — khuyến nghị dùng getVariables({ type }) hoặc Mvu.getMvuData().' });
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

  // Mvu Mock API
  window.Mvu = {
    events: {
      COMMAND_PARSED: 'mvu:command_parsed',
      VARIABLE_UPDATE_ENDED: 'mvu:variable_update_ended'
    },
    getMvuData: function() { return clone(state.chatVars); },
    replaceMvuData: function(data) {
      const next = clone(data || {});
      if (next.stat_data) {
        state.chatVars = next;
      } else {
        state.chatVars = { stat_data: next };
      }
      state.messageVars = clone(state.chatVars);
      post('vars_updated', { scope: 'mvu', api: 'Mvu.replaceMvuData', stat_data: state.chatVars.stat_data });
      return clone(state.chatVars);
    }
  };

  window.waitGlobalInitialized = async function(name) {
    post('log', { level: 'info', msg: 'waitGlobalInitialized("' + name + '") -> OK' });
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
    triggerSlash: window.triggerSlash,
    createChatMessages: window.createChatMessages,
    setChatMessages: window.setChatMessages,
    eventOn: window.eventOn,
    eventEmit: window.eventEmit
  };

  // Auto-resize height observer
  function notifyHeight() {
    const h = Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0,
      120
    );
    post('resize', { height: Math.min(h + 16, 1800) });
  }

  window.addEventListener('load', () => {
    notifyHeight();
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      new ResizeObserver(notifyHeight).observe(document.body);
    }
    setTimeout(notifyHeight, 250);
  });

  window.addEventListener('error', (e) => {
    post('log', { level: 'error', msg: 'Iframe Error: ' + e.message });
  });
})();
</script>`;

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
