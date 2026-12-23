/**
 * Static Zod 4 / MVU schema analyzer.
 *
 * Builds a full-path schema tree from TavernHelper scripts WITHOUT executing them:
 *  - z.object / z.record / z.array / z.enum / z.union / z.literal / z.preprocess / z.lazy
 *  - chained modifiers (.prefault / .catch / .transform / .describe / .optional ...)
 *  - user helpers (`const Obj = (shape) => z.object(shape).prefault({})`, `En([...], 'x')`)
 *    resolved by textual parameter substitution
 *  - named sub-schemas (`const NpcSchema = z.object(...)`) and spreads (`...Base.shape`)
 *
 * Output nodes:
 *   { kind: 'object', children: Map<string, node> }
 *   { kind: 'record', value: node, keyEnum?: string[] }
 *   { kind: 'array', element: node }
 *   { kind: 'enum', values: any[] }
 *   { kind: 'leaf', type: 'string'|'number'|'boolean'|'any' }
 *   { kind: 'unknown' }
 */

import { readSchemaScript, DYN } from './schema-ast.js';
import { scanCode, findMatching, splitTopLevel, maskNonCode, parseLiteral, fuzzyKey } from './js-scan.js';

const MAX_DEPTH = 40;

/* ------------------------------------------------------------------ */
/* Definition collection                                               */
/* ------------------------------------------------------------------ */

/** Brace depth at every index of masked code. */
function braceDepths(masked) {
  const depth = new Int32Array(masked.length + 1);
  let d = 0;
  for (let i = 0; i < masked.length; i++) {
    depth[i] = d;
    if (masked[i] === '{') d++;
    else if (masked[i] === '}') d = Math.max(0, d - 1);
  }
  depth[masked.length] = d;
  return depth;
}

/**
 * Collect declarations (all depths, first wins; or depth 0 only with topOnly). When a
 * helper function with a block body is "called" during resolution its own block is
 * collected as an inner scope, so locals shadow same-named globals.
 */
function collectDefinitions(code, topOnly = false) {
  const defs = new Map(); // name -> { kind: 'value'|'function', params, body, block? }
  const masked = maskNonCode(code);
  const depth = braceDepths(masked);

  // const/let/var NAME = expr
  const declRe = /(?:^|[;\n{}])\s*(?:export\s+)?(?:const|let|var)\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*=(?!=|>)/gu;
  let m;
  while ((m = declRe.exec(masked)) !== null) {
    const name = m[1];
    const kwIdx = m.index + m[0].search(/(?:const|let|var)\s/);
    if (topOnly && depth[kwIdx] !== 0) continue;
    const exprStart = m.index + m[0].length;
    const exprEnd = findStatementEnd(code, exprStart);
    const expr = code.slice(exprStart, exprEnd).trim();
    const fn = parseArrowOrFunction(expr);
    if (fn) defs.set(name, { kind: 'function', ...fn });
    else defs.set(name, { kind: 'value', expr });
  }

  // function NAME(params) { body }
  const fnRe = /(?:^|[;\n{}])\s*(?:export\s+)?(?:async\s+)?function\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*\(/gu;
  while ((m = fnRe.exec(masked)) !== null) {
    const name = m[1];
    if (topOnly && depth[m.index + m[0].search(/function\s/)] !== 0) continue;
    const parenOpen = m.index + m[0].length - 1;
    const parenClose = findMatching(code, parenOpen);
    if (parenClose === -1) continue;
    const braceOpen = code.indexOf('{', parenClose);
    if (braceOpen === -1) continue;
    const braceClose = findMatching(code, braceOpen);
    if (braceClose === -1) continue;
    const params = parseParams(code.slice(parenOpen + 1, parenClose));
    const block = code.slice(braceOpen + 1, braceClose);
    if (!defs.has(name)) defs.set(name, { kind: 'function', params, body: extractReturnExpr(block), block });
  }
  return defs;
}

function findStatementEnd(code, start) {
  let depth = 0;
  let end = code.length;
  let lastSig = '';
  scanCode(
    code,
    (i, ch) => {
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        depth--;
        if (depth < 0) {
          end = i;
          return false;
        }
      } else if (depth === 0 && ch === ';') {
        end = i;
        return false;
      } else if (depth === 0 && ch === '\n') {
        const rest = code.slice(i + 1).match(/^\s*(\S)/);
        const nextCh = rest ? rest[1] : '';
        const continues = /[.?:+\-*/|&,=)]/.test(nextCh) || /[=,(+\-*/?:&|[{]/.test(lastSig) || lastSig === '';
        if (!continues) {
          end = i;
          return false;
        }
      }
      if (!/\s/.test(ch)) lastSig = ch;
      return true;
    },
    { from: start }
  );
  return end;
}

function parseParams(raw) {
  return splitTopLevel(raw).map((p) => {
    const t = p.text.trim().replace(/^\.\.\./, '');
    const name = t.split('=')[0].trim();
    const def = t.includes('=') ? t.slice(t.indexOf('=') + 1).trim() : undefined;
    return { name, def };
  });
}

function parseArrowOrFunction(expr) {
  const t = expr.trim();
  // (a, b = 1) => body   |  a => body   |  function (a) { ... }
  let params = null;
  let rest = null;
  if (t.startsWith('(')) {
    const close = findMatching(t, 0);
    if (close === -1) return null;
    const after = t.slice(close + 1).trimStart();
    if (!after.startsWith('=>')) return null;
    params = parseParams(t.slice(1, close));
    rest = after.slice(2).trim();
  } else {
    const single = t.match(/^(?:async\s+)?([\p{L}_$][\p{L}\p{N}_$]*)\s*=>\s*/u);
    if (single) {
      params = [{ name: single[1] }];
      rest = t.slice(single[0].length).trim();
    } else {
      const fnm = t.match(/^(?:async\s+)?function\s*[\p{L}_$]*\s*\(/u);
      if (!fnm) return null;
      const po = fnm[0].length - 1;
      const pc = findMatching(t, po);
      if (pc === -1) return null;
      params = parseParams(t.slice(po + 1, pc));
      const bo = t.indexOf('{', pc);
      const bc = bo === -1 ? -1 : findMatching(t, bo);
      if (bc === -1) return null;
      const block = t.slice(bo + 1, bc);
      return { params, body: extractReturnExpr(block), block };
    }
  }
  if (rest.startsWith('{')) {
    const bc = findMatching(rest, 0);
    if (bc === -1) return null;
    const block = rest.slice(1, bc);
    return { params, body: extractReturnExpr(block), block };
  }
  return { params, body: rest };
}

function extractReturnExpr(block) {
  const masked = maskNonCode(block);
  const depth = braceDepths(masked);
  const re = /(?:^|[^\p{L}\p{N}_$.])return\s+/gu;
  let last = null;
  let m;
  while ((m = re.exec(masked)) !== null) {
    if (depth[m.index + m[0].indexOf('return')] === 0) last = m;
  }
  if (!last) return '';
  const start = last.index + last[0].length;
  const end = findStatementEnd(block, start);
  return block.slice(start, end).trim();
}

/* ------------------------------------------------------------------ */
/* Expression → node                                                    */
/* ------------------------------------------------------------------ */

function stripParens(expr) {
  let t = expr.trim();
  while (t.startsWith('(')) {
    const close = findMatching(t, 0);
    if (close !== t.length - 1) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}

/** Read the head of an expression: identifier chain and optional call args. */
function readHead(expr) {
  const t = expr;
  const m = t.match(/^([\p{L}_$][\p{L}\p{N}_$]*(?:\s*\.\s*[\p{L}_$][\p{L}\p{N}_$]*)*)\s*/u);
  if (!m) return null;
  const name = m[1].replace(/\s+/g, '');
  const after = m[0].length;
  if (t[after] === '(') {
    const close = findMatching(t, after);
    if (close === -1) return { name, args: null, rest: '' };
    return { name, args: splitTopLevel(t.slice(after + 1, close)).map((p) => p.text.trim()), rest: t.slice(close + 1) };
  }
  return { name, args: null, rest: t.slice(after) };
}

function substituteParams(body, params, args) {
  let out = body;
  params.forEach((p, idx) => {
    if (!p.name || !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(p.name)) return;
    const val = args[idx] !== undefined ? args[idx] : p.def !== undefined ? p.def : 'undefined';
    const re = new RegExp(`(?<![\\p{L}\\p{N}_$.])${p.name.replace(/\$/g, '\\$')}(?![\\p{L}\\p{N}_$])`, 'gu');
    const v = String(val).trim();
    const bare = /^[\p{L}_$][\p{L}\p{N}_$.]*$/u.test(v) || /^(['"]).*\1$/su.test(v) || /^-?\d/.test(v);
    out = out.replace(re, () => (bare ? v : `(${v})`));
  });
  return out;
}

function resolveArrayLiteral(expr, defs, depth = 0) {
  const t = stripParens(expr);
  const lit = parseLiteral(t);
  if (lit.ok && Array.isArray(lit.value)) return lit.value;
  if (depth < 5 && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(t) && defs.has(t) && defs.get(t).kind === 'value') {
    return resolveArrayLiteral(defs.get(t).expr.replace(/\s+as\s+const\s*$/, ''), defs, depth + 1);
  }
  // Object.keys(MAP) / Object.values(MAP)
  const ok = t.match(/^Object\.(keys|values)\(\s*([\p{L}_$][\p{L}\p{N}_$]*)\s*\)$/u);
  if (ok && defs.has(ok[2]) && defs.get(ok[2]).kind === 'value') {
    const obj = parseObjectLiteralShallow(defs.get(ok[2]).expr);
    if (obj) return ok[1] === 'keys' ? Object.keys(obj) : Object.values(obj);
  }
  return null;
}

function parseObjectLiteralShallow(expr) {
  const t = stripParens(expr);
  if (!t.startsWith('{')) return null;
  const close = findMatching(t, 0);
  if (close === -1) return null;
  const out = {};
  for (const part of splitTopLevel(t.slice(1, close))) {
    const kv = splitKeyValue(part.text);
    if (!kv) continue;
    const lit = parseLiteral(kv.value);
    out[kv.key] = lit.ok ? lit.value : kv.value;
  }
  return out;
}

function splitKeyValue(text) {
  const t = text.trim();
  let key;
  let rest;
  const q = t.match(/^(['"`])((?:\\.|(?!\1)[^\\\n])*)\1\s*:/s);
  if (q) {
    key = q[2];
    rest = t.slice(q[0].length);
  } else {
    const id = t.match(/^([\p{L}_$][\p{L}\p{N}_$]*|\d+)\s*:/u);
    if (!id) return null;
    key = id[1];
    rest = t.slice(id[0].length);
  }
  return { key, value: rest.trim() };
}

class SchemaBuilder {
  constructor(defs) {
    this.scopes = [defs];
    this.visiting = new Set();
  }

  /** innermost-first lookup across nested function scopes */
  get defs() {
    const scopes = this.scopes;
    return {
      get: (name) => {
        for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return scopes[i].get(name);
        return undefined;
      },
      has: (name) => scopes.some((sc) => sc.has(name)),
    };
  }

  parse(expr, depth = 0) {
    if (depth > MAX_DEPTH) return { kind: 'unknown' };
    let t = stripParens(String(expr || ''));
    if (!t) return { kind: 'unknown' };

    // arrow wrapper (z.lazy(() => X))
    const arrow = parseArrowOrFunction(t);
    if (arrow && arrow.params.length === 0) return this.parse(arrow.body, depth + 1);

    if (t.startsWith('{')) {
      // bare object literal passed where a shape is expected
      return this.parseShape(t, depth + 1);
    }

    const head = readHead(t);
    if (!head) return { kind: 'unknown' };
    const { name, args } = head;

    if (name.startsWith('z.') || name === 'z') {
      return this.parseZod(name.slice(2), args, depth, head.rest);
    }

    // Helper call or schema variable
    const baseName = name.split('.')[0];
    const def = this.defs.get(baseName);
    if (def && def.kind === 'function' && args) {
      // Helpers may legitimately nest (Obj({ a: Obj({...}) })) — depth limit guards recursion.
      if (def.block) {
        const block = substituteParams(def.block, def.params, args);
        this.scopes.push(collectDefinitions(block));
        try {
          return this.parse(extractReturnExpr(block), depth + 1);
        } finally {
          this.scopes.pop();
        }
      }
      return this.parse(substituteParams(def.body, def.params, args), depth + 1);
    }
    if (def && !this.visiting.has(def)) {
      this.visiting.add(def);
      try {
        if (def.kind === 'value') {
          // NAME.shape / NAME.extend({...}) / NAME
          const node = this.parse(def.expr, depth + 1);
          const ext = head.rest.match(/^\s*\.\s*extend\s*\(/);
          if (ext && node.kind === 'object') {
            const open = head.rest.indexOf('(', ext.index);
            const close = findMatching(head.rest, open);
            if (close !== -1) {
              const extra = this.parseShape(head.rest.slice(open + 1, close).trim(), depth + 1);
              if (extra.kind === 'object') {
                const merged = new Map(node.children);
                for (const [k, v] of extra.children) merged.set(k, v);
                return { kind: 'object', children: merged };
              }
            }
          }
          return node;
        }
      } finally {
        this.visiting.delete(def);
      }
    }
    return { kind: 'unknown' };
  }

  parseZod(fn, args, depth, rest = '') {
    const a = args || [];
    switch (fn) {
      case 'object':
      case 'strictObject':
      case 'looseObject':
        return this.parseShape(a[0] || '{}', depth + 1);
      case 'record':
      case 'partialRecord': {
        const valueExpr = a.length >= 2 ? a[a.length - 1] : a[0];
        const node = { kind: 'record', value: this.parse(valueExpr, depth + 1) };
        if (a.length >= 2) {
          const keyNode = this.parse(a[0], depth + 1);
          if (keyNode.kind === 'enum') node.keyEnum = keyNode.values.map(String);
        }
        return node;
      }
      case 'map':
        return { kind: 'record', value: this.parse(a[1] || '', depth + 1) };
      case 'array':
      case 'set':
        return { kind: 'array', element: this.parse(a[0] || '', depth + 1) };
      case 'tuple':
        return { kind: 'array', element: { kind: 'unknown' } };
      case 'enum': {
        const vals = resolveArrayLiteral(a[0] || '', this.defs);
        if (vals) return { kind: 'enum', values: vals };
        const obj = parseObjectLiteralShallow(a[0] || '');
        if (obj) return { kind: 'enum', values: Object.values(obj) };
        return { kind: 'leaf', type: 'string' };
      }
      case 'literal': {
        const lit = parseLiteral(a[0] || '');
        return lit.ok ? { kind: 'enum', values: [lit.value] } : { kind: 'unknown' };
      }
      case 'union':
      case 'discriminatedUnion': {
        const listExpr = fn === 'union' ? a[0] : a[1];
        const t = stripParens(listExpr || '');
        if (!t.startsWith('[')) return { kind: 'unknown' };
        const close = findMatching(t, 0);
        const options = splitTopLevel(t.slice(1, close)).map((p) => this.parse(p.text, depth + 1));
        return mergeUnion(options);
      }
      case 'preprocess':
      case 'pipe':
        return this.parse(a[a.length - 1] || '', depth + 1);
      case 'lazy':
      case 'optional':
      case 'nullable':
      case 'nullish':
      case 'default':
      case 'prefault':
      case 'catch':
      case 'readonly':
        return this.parse(a[0] || '', depth + 1);
      case 'intersection': {
        const n1 = this.parse(a[0] || '', depth + 1);
        const n2 = this.parse(a[1] || '', depth + 1);
        return mergeUnion([n1, n2]);
      }
      case 'string':
      case 'email':
      case 'url':
      case 'uuid':
      case 'templateLiteral':
        return { kind: 'leaf', type: 'string' };
      case 'number':
      case 'int':
      case 'bigint':
      case 'coerce.number':
      case 'coerce.bigint':
        return { kind: 'leaf', type: 'number' };
      case 'boolean':
      case 'coerce.boolean':
      case 'stringbool':
        return { kind: 'leaf', type: 'boolean' };
      case 'coerce.string':
        return { kind: 'leaf', type: 'string' };
      case 'any':
      case 'unknown':
      case 'json':
        return { kind: 'leaf', type: 'any' };
      default:
        if (fn.startsWith('coerce.')) return { kind: 'leaf', type: 'any' };
        void rest;
        return { kind: 'unknown' };
    }
  }

  parseShape(expr, depth) {
    let t = stripParens(expr);
    if (!t.startsWith('{')) {
      // shape passed as variable: z.object(BaseShape) or z.object({...A.shape})
      const node = this.parse(t, depth + 1);
      if (node.kind === 'object') return node;
      if (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(t) && this.defs.get(t)?.kind === 'value') {
        return this.parseShape(this.defs.get(t).expr, depth + 1);
      }
      return { kind: 'unknown' };
    }
    const close = findMatching(t, 0);
    if (close === -1) return { kind: 'unknown' };
    const children = new Map();
    for (const part of splitTopLevel(t.slice(1, close))) {
      const text = part.text.trim();
      if (text.startsWith('...')) {
        const spread = text.slice(3).trim().replace(/\.shape$/, '');
        const node = this.parse(spread, depth + 1);
        const shapeNode = node.kind === 'object' ? node : this.parseShape(spread, depth + 1);
        if (shapeNode.kind === 'object') for (const [k, v] of shapeNode.children) children.set(k, v);
        continue;
      }
      const kv = splitKeyValue(text);
      if (!kv) continue;
      children.set(kv.key, this.parse(kv.value, depth + 1));
    }
    return { kind: 'object', children };
  }
}

function mergeUnion(options) {
  const objs = options.filter((o) => o.kind === 'object');
  const enums = options.filter((o) => o.kind === 'enum');
  if (objs.length) {
    const children = new Map();
    for (const o of objs) for (const [k, v] of o.children) if (!children.has(k)) children.set(k, v);
    return { kind: 'object', children, union: true };
  }
  if (enums.length && enums.length === options.length) {
    return { kind: 'enum', values: [...new Set(enums.flatMap((e) => e.values))] };
  }
  if (enums.length) {
    // enum mixed with free string/number → effectively free value
    return { kind: 'leaf', type: 'any' };
  }
  const rec = options.find((o) => o.kind === 'record');
  if (rec) return rec;
  const arr = options.find((o) => o.kind === 'array');
  if (arr) return arr;
  return options[0] || { kind: 'unknown' };
}

/* ------------------------------------------------------------------ */
/* Public API                                                           */
/* ------------------------------------------------------------------ */

/**
 * Analyze all TavernHelper scripts and return the MVU schema tree.
 */
let SCHEMA_CACHE = { key: null, value: null };
const scriptsKey = (scripts) => scripts.map((s) => `${s?.id ?? ''}\u0001${s?.content || ''}`).join('\u0002');

/**
 * Schema lấy được khi CHẠY THỬ script TH (th-runner) — chính xác hơn phân tích tĩnh
 * (helper tự viết, bảng tra, vòng lặp…). Gắn theo đúng bộ script; script đổi là tự hết hiệu lực.
 */
let RUNTIME_SCHEMA = { key: null, value: null };
export function setRuntimeSchema(scripts, value) {
  RUNTIME_SCHEMA = value ? { key: scriptsKey(scripts), value } : { key: null, value: null };
}

export function parseSchemaFromScripts(scripts = []) {
  const cacheKey = scriptsKey(scripts);
  if (RUNTIME_SCHEMA.key === cacheKey && RUNTIME_SCHEMA.value) return RUNTIME_SCHEMA.value;
  if (SCHEMA_CACHE.key === cacheKey) return SCHEMA_CACHE.value;
  const value = parseSchemaUncached(scripts);
  SCHEMA_CACHE = { key: cacheKey, value };
  return value;
}

function parseSchemaUncached(scripts) {
  const schemaScripts = scripts.filter((s) => /registerMvuSchema|z\.object\s*\(/.test(s?.content || ''));
  const result = {
    hasSchema: schemaScripts.length > 0,
    strings: null, // mọi chuỗi trong script schema — để biết giá trị lạ có được chuẩn hóa không
    via: null,
    root: null,
    rootScriptId: null,
    rootScriptName: null,
    confident: false,
  };

  for (const script of schemaScripts) {
    const code = String(script.content || '');
    // AST trước (chính xác hơn); chỉ lùi về bộ đọc bằng văn bản khi code lỗi cú pháp hoặc viết quá lạ
    const viaAst = readSchemaScript(code);
    if (viaAst.root && countKnown(viaAst.root) > 0) {
      result.root = viaAst.root;
      result.rootScriptId = script.id ?? null;
      result.rootScriptName = script.name || null;
      result.confident = true;
      result.strings = viaAst.strings;
      result.via = 'ast';
      break;
    }
    const defs = collectDefinitions(code);
    const masked = maskNonCode(code);
    let rootExpr = null;
    const reg = /registerMvuSchema\s*\(/g.exec(masked);
    if (reg) {
      const open = reg.index + reg[0].length - 1;
      const close = findMatching(code, open);
      if (close !== -1) {
        const args = splitTopLevel(code.slice(open + 1, close));
        rootExpr = args[0]?.text?.trim() || null;
      }
    }
    if (!rootExpr && defs.has('Schema')) rootExpr = 'Schema';
    if (!rootExpr) continue;

    const builder = new SchemaBuilder(defs);
    let node;
    try {
      node = builder.parse(rootExpr);
    } catch {
      node = { kind: 'unknown' };
    }
    if (node.kind === 'object') {
      result.root = node;
      result.rootScriptId = script.id ?? null;
      result.rootScriptName = script.name || null;
      result.confident = countKnown(node) > 0;
      break;
    }
  }
  return result;
}

function countKnown(node, depth = 0) {
  if (!node || depth > 30) return 0;
  if (node.kind === 'object') {
    let n = node.children.size;
    for (const c of node.children.values()) n += countKnown(c, depth + 1);
    return n;
  }
  if (node.kind === 'record') return countKnown(node.value, depth + 1);
  if (node.kind === 'array') return countKnown(node.element, depth + 1);
  return 0;
}

/**
 * Resolve a path (array of segments) against the schema tree.
 * Returns { status, node, failedAt, suggestion }
 *   status: 'ok' | 'missing' | 'mismatch' | 'dynamic' | 'unknown' | 'too_deep'
 */
export function resolveSchemaPath(root, segments) {
  let node = root;
  let dynamic = false;
  for (let i = 0; i < segments.length; i++) {
    const seg = String(segments[i]);
    if (!node) return { status: 'unknown', node: null, failedAt: i };
    if (seg.startsWith('$')) return { status: 'ok', node: { kind: 'unknown' }, meta: true };
    if (seg === DYN) {
      // khóa chỉ biết lúc chạy: đi tiếp qua record/array, còn object nhiều khóa thì không kết luận được
      if (node.kind === 'record') node = node.value;
      else if (node.kind === 'array') node = node.element;
      else return { status: 'unknown', node: null, failedAt: i };
      dynamic = true;
      continue;
    }
    switch (node.kind) {
      case 'object': {
        if (node.children.has(seg)) {
          node = node.children.get(seg);
          break;
        }
        const fz = fuzzyKey(seg);
        const near = [...node.children.keys()].find((k) => fuzzyKey(k) === fz);
        if (!near && (node.partial || node.loose)) return { status: 'unknown', node: null, failedAt: i };
        return {
          status: near ? 'mismatch' : 'missing',
          node: null,
          failedAt: i,
          suggestion: near || null,
          siblings: [...node.children.keys()],
        };
      }
      case 'record':
        if (node.keyEnum && !node.keyEnum.includes(seg)) {
          const fz = fuzzyKey(seg);
          const near = node.keyEnum.find((k) => fuzzyKey(k) === fz);
          return { status: near ? 'mismatch' : 'missing', node: null, failedAt: i, suggestion: near || null, siblings: node.keyEnum };
        }
        dynamic = true;
        node = node.value;
        break;
      case 'array':
        if (!/^\d+$/.test(seg) && seg !== '-') {
          return { status: 'missing', node: null, failedAt: i, suggestion: null };
        }
        dynamic = true;
        node = node.element;
        break;
      case 'leaf':
        if (node.type === 'any') return { status: 'unknown', node, failedAt: i };
        return { status: 'too_deep', node, failedAt: i };
      case 'enum':
        return { status: 'too_deep', node, failedAt: i };
      default:
        return { status: 'unknown', node, failedAt: i };
    }
  }
  return { status: dynamic ? 'dynamic' : 'ok', node };
}

/**
 * Flatten the schema tree into dot paths (records → `*`, arrays → `[]`).
 */
export function flattenSchemaTree(root, prefix = '', out = new Map(), depth = 0) {
  if (!root || depth > 30) return out;
  if (root.kind === 'object') {
    for (const [k, v] of root.children) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.set(p, v);
      flattenSchemaTree(v, p, out, depth + 1);
    }
  } else if (root.kind === 'record') {
    const p = `${prefix}.*`;
    out.set(p, root.value);
    flattenSchemaTree(root.value, p, out, depth + 1);
  } else if (root.kind === 'array') {
    const p = `${prefix}[]`;
    out.set(p, root.element);
    flattenSchemaTree(root.element, p, out, depth + 1);
  }
  return out;
}

export function describeNode(node) {
  if (!node) return '?';
  switch (node.kind) {
    case 'object':
      return `object{${node.children.size}}`;
    case 'record':
      return node.keyEnum ? `record<${node.keyEnum.length} khóa>` : 'record';
    case 'array':
      return 'array';
    case 'enum':
      return `enum[${node.values.length}]`;
    case 'leaf':
      return node.type;
    default:
      return '?';
  }
}
