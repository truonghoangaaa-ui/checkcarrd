/**
 * Shared utility helpers for ST Card Studio
 */

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function deepClone(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(obj);
    } catch {
      // Fallback for non-cloneable values
    }
  }
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Rough token estimator calibrated for Vietnamese + English + JSON/EJS
 */
export function estimateTokens(text) {
  if (!text) return 0;
  const s = String(text);
  // Vietnamese syllables & diacritics average ~3.1 chars/token on modern tokenizers
  return Math.max(1, Math.ceil(s.length / 3.2));
}

export function formatNumber(n) {
  return new Intl.NumberFormat('vi-VN').format(Number(n) || 0);
}

/**
 * Lodash-like path utilities supporting dot and bracket notation
 */
export function splitPath(path) {
  if (Array.isArray(path)) return path.map(String);
  if (!path) return [];
  const str = String(path).replace(/^\//, '');
  if (String(path).startsWith('/')) {
    return str.split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  const parts = [];
  const re = /[^.[\]]+|\[(?:'([^']*)'|"([^"]*)"|([^\]]*))\]/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    parts.push(m[1] ?? m[2] ?? m[3] ?? m[0]);
  }
  return parts;
}

export function getByPath(obj, path, defaultValue = undefined) {
  if (obj == null) return defaultValue;
  const keys = splitPath(path);
  let cur = obj;
  for (const k of keys) {
    if (cur == null || typeof cur !== 'object' || !(k in cur)) {
      return defaultValue;
    }
    cur = cur[k];
  }
  return cur === undefined ? defaultValue : cur;
}

export function setByPath(obj, path, value) {
  const keys = splitPath(path);
  if (!keys.length) return obj;
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    const nextKey = keys[i + 1];
    if (cur[k] == null || typeof cur[k] !== 'object') {
      cur[k] = /^\d+$/.test(nextKey) || nextKey === '-' ? [] : {};
    }
    cur = cur[k];
  }
  const last = keys[keys.length - 1];
  if (Array.isArray(cur) && last === '-') {
    cur.push(value);
  } else {
    cur[last] = value;
  }
  return obj;
}

export function deleteByPath(obj, path) {
  const keys = splitPath(path);
  if (!keys.length) return false;
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (cur == null || typeof cur !== 'object') return false;
    cur = cur[keys[i]];
  }
  const last = keys[keys.length - 1];
  if (cur == null || typeof cur !== 'object') return false;
  if (Array.isArray(cur)) {
    const idx = Number(last);
    if (!Number.isNaN(idx) && idx >= 0 && idx < cur.length) {
      cur.splice(idx, 1);
      return true;
    }
    return false;
  }
  if (last in cur) {
    delete cur[last];
    return true;
  }
  return false;
}

export function hasPath(obj, path) {
  const keys = splitPath(path);
  let cur = obj;
  for (const k of keys) {
    if (cur == null || typeof cur !== 'object' || !(k in cur)) return false;
    cur = cur[k];
  }
  return true;
}

export function flattenPaths(obj, prefix = '', out = new Map()) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    if (prefix) out.set(prefix, obj);
    return out;
  }
  const entries = Object.entries(obj);
  if (entries.length === 0 && prefix) {
    out.set(prefix, obj);
    return out;
  }
  for (const [k, v] of entries) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      out.set(next, v);
      flattenPaths(v, next, out);
    } else {
      out.set(next, v);
    }
  }
  return out;
}

/**
 * Parse SillyTavern regex string `/pattern/flags` into RegExp
 */
export function parseSTRegex(regexStr) {
  if (!regexStr || typeof regexStr !== 'string') {
    throw new Error('Regex rỗng');
  }
  const trimmed = regexStr.trim();
  const match = trimmed.match(/^\/([\s\S]*)\/([gimsuyd]*)$/);
  if (match) {
    return new RegExp(match[1], match[2]);
  }
  return new RegExp(trimmed, 'g');
}

export function decodeBase64Utf8(b64) {
  const binary = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function downloadTextFile(filename, content, mime = 'application/json;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createMiniLodash() {
  return {
    get: getByPath,
    set: setByPath,
    has: hasPath,
    cloneDeep: deepClone,
    clamp(val, min, max) {
      const n = Number(val);
      if (Number.isNaN(n)) return min;
      return Math.min(max, Math.max(min, n));
    },
    random(a = 0, b = 1, floating = false) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      if (floating || !Number.isInteger(lo) || !Number.isInteger(hi)) return lo + Math.random() * (hi - lo);
      return lo + Math.floor(Math.random() * (hi - lo + 1));
    },
    sample(arr) {
      const list = Array.isArray(arr) ? arr : Object.values(arr || {});
      return list.length ? list[Math.floor(Math.random() * list.length)] : undefined;
    },
    shuffle(arr) {
      const list = [...(arr || [])];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      return list;
    },
    uniq: (arr) => [...new Set(arr || [])],
    takeRight: (arr, n = 1) => (arr || []).slice(Math.max(0, (arr || []).length - n)),
    take: (arr, n = 1) => (arr || []).slice(0, n),
    sum: (arr) => (arr || []).reduce((a, b) => a + (Number(b) || 0), 0),
    isEmpty: (v) => v == null || (typeof v === 'object' ? Object.keys(v).length === 0 : String(v).length === 0),
    isNil: (v) => v == null,
    isString: (v) => typeof v === 'string',
    isNumber: (v) => typeof v === 'number',
    isArray: Array.isArray,
    isPlainObject: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
    keys: (o) => Object.keys(o || {}),
    values: (o) => Object.values(o || {}),
    entries: (o) => Object.entries(o || {}),
    toPairs: (o) => Object.entries(o || {}),
    fromPairs: (p) => Object.fromEntries(p || []),
    pickBy(o, fn = Boolean) {
      return Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => fn(v, k)));
    },
    omitBy(o, fn = Boolean) {
      return Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => !fn(v, k)));
    },
    mapValues(o, fn) {
      return Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, fn(v, k)]));
    },
    filter: (c, fn) => (Array.isArray(c) ? c : Object.values(c || {})).filter(fn),
    map: (c, fn) => (Array.isArray(c) ? c : Object.values(c || {})).map(fn),
    find: (c, fn) => (Array.isArray(c) ? c : Object.values(c || {})).find(fn),
    includes: (c, v) => (Array.isArray(c) || typeof c === 'string' ? c.includes(v) : Object.values(c || {}).includes(v)),
    size: (c) => (Array.isArray(c) || typeof c === 'string' ? c.length : Object.keys(c || {}).length),
    round: (n, p = 0) => Math.round(Number(n) * 10 ** p) / 10 ** p,
    toNumber: (v) => Number(v),
    escape: (s) => escapeHtml(s),
    merge(target, ...sources) {
      for (const src of sources) {
        if (!src || typeof src !== 'object') continue;
        for (const [k, v] of Object.entries(src)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
            this.merge(target[k], v);
          } else {
            target[k] = deepClone(v);
          }
        }
      }
      return target;
    },
  };
}
