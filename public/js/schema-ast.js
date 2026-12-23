/**
 * Đọc schema Zod 4 / MVU bằng AST (không chạy code).
 *
 * Hiểu được: helper tự viết (`const Obj = (shape) => z.object(shape).prefault({})`), hàm dựng schema
 * (`buildSchema(z)`), hằng dùng chung, spread `...Base.shape`, `.extend/.merge/.pick/.omit`,
 * `Object.fromEntries(KEYS.map((k) => [k, …]))`, enum lấy từ mảng / Object.keys(MAP).
 *
 * Cây trả về cùng dạng với schema-parser.js; riêng enum có thêm `strict`:
 *   strict=true  → không có preprocess đứng trước: giá trị ngoài enum chắc chắn bị loại.
 */
import { analyzeJs, DYN } from './js-ast.js';

const UNKNOWN = { kind: 'unknown' };
const MAX_DEPTH = 60;

const STRING_FNS = new Set(['string', 'email', 'url', 'uuid', 'templateLiteral', 'guid', 'iso']);
const NUMBER_FNS = new Set(['number', 'int', 'bigint', 'int32', 'float64']);

class ZodReader {
  constructor(js) {
    this.js = js;
    this.budget = 60000;
  }

  /* ---------- hằng số có xét tham số hàm (env: Map<binding, {node, env}>) ---------- */

  resolve(node, env, depth = 0) {
    let cur = node;
    let e = env;
    for (let i = 0; i < 20 && cur?.type === 'Identifier'; i++) {
      const b = this.js.bindingOf(cur);
      if (!b) break;
      if (e.has(b)) {
        const hit = e.get(b);
        cur = hit.node;
        e = hit.env;
        continue;
      }
      if (b.fnNode) return { node: b.fnNode, env: e };
      if (b.writes.length || b.opaque || !b.init || b.path?.length !== 0) break;
      cur = b.init;
    }
    if (cur?.type === 'CallExpression' && cur.callee.type === 'MemberExpression' && cur.callee.property.name === 'freeze' && depth < 5) return this.resolve(cur.arguments[0], e, depth + 1);
    return { node: cur, env: e };
  }

  constOf(node, env) {
    if (!node) return undefined;
    const r = this.resolve(node, env);
    const n = r.node;
    if (!n) return undefined;
    if (n.type === 'TemplateLiteral' && n.expressions.length) {
      let s = n.quasis[0].value.cooked ?? '';
      for (let i = 0; i < n.expressions.length; i++) {
        const v = this.constOf(n.expressions[i], r.env);
        if (v === undefined) return undefined;
        s += v + (n.quasis[i + 1].value.cooked ?? '');
      }
      return s;
    }
    if (n.type === 'BinaryExpression' && n.operator === '+') {
      const a = this.constOf(n.left, r.env);
      const b = this.constOf(n.right, r.env);
      return a === undefined || b === undefined ? undefined : a + b;
    }
    if (n.type === 'MemberExpression') {
      const t = this.member(n, r.env);
      return t ? this.constOf(t.node, t.env) : undefined;
    }
    return this.js.constOf(n);
  }

  /** OBJ.key / OBJ['key'] → node của giá trị */
  member(n, env) {
    const key = n.computed ? this.constOf(n.property, env) : n.property.name;
    if (key === undefined) return null;
    const o = this.resolve(n.object, env);
    if (o.node?.type === 'MemberExpression') {
      const t = this.member(o.node, o.env);
      if (!t) return null;
      o.node = this.resolve(t.node, t.env).node;
      o.env = t.env;
    }
    if (o.node?.type === 'ArrayExpression') return o.node.elements[key] ? { node: o.node.elements[key], env: o.env } : null;
    if (o.node?.type !== 'ObjectExpression') return null;
    const p = o.node.properties.find((x) => x.type === 'Property' && !x.computed && String(x.key.name ?? x.key.value) === String(key));
    return p ? { node: p.value, env: o.env } : null;
  }

  /** Danh sách giá trị hằng: [...], [...A, 'x'], Object.keys(MAP), new Set([...]), A.concat(B) */
  list(node, env, depth = 0) {
    if (!node || depth > 12) return null;
    const r = this.resolve(node, env);
    const n = r.node;
    if (!n) return null;
    if (n.type === 'ArrayExpression') {
      const out = [];
      for (const el of n.elements) {
        if (!el) continue;
        if (el.type === 'SpreadElement') {
          const sub = this.list(el.argument, r.env, depth + 1);
          if (!sub) return null;
          out.push(...sub);
        } else {
          const v = this.constOf(el, r.env);
          if (v === undefined) return null;
          out.push(v);
        }
      }
      return out;
    }
    if (n.type === 'NewExpression' && n.callee.name === 'Set') return this.list(n.arguments[0], r.env, depth + 1);
    if (n.type === 'MemberExpression') {
      if (!n.computed && n.property.name === 'options') {
        const z = this.schema(n.object, r.env, depth + 1);
        return z.kind === 'enum' ? z.values : null;
      }
      const t = this.member(n, r.env);
      return t ? this.list(t.node, t.env, depth + 1) : null;
    }
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed) {
      const m = n.callee.property.name;
      const objName = n.callee.object.name;
      if (objName === 'Object' && (m === 'keys' || m === 'values')) {
        const o = this.objectNode(n.arguments[0], r.env);
        if (!o || o.node.properties.some((p) => p.type !== 'Property' || p.computed)) return null;
        return o.node.properties.map((p) => (m === 'keys' ? String(p.key.name ?? p.key.value) : this.constOf(p.value, o.env)));
      }
      if (objName === 'Array' && m === 'from') return this.list(n.arguments[0], r.env, depth + 1);
      if (m === 'concat') {
        const parts = [n.callee.object, ...n.arguments].map((x) => this.list(x, r.env, depth + 1));
        return parts.every(Boolean) ? parts.flat() : null;
      }
      if (m === 'slice' || m === 'flat') return this.list(n.callee.object, r.env, depth + 1);
      if (m === 'split') {
        const s = this.constOf(n.callee.object, r.env);
        const sep = this.constOf(n.arguments[0], r.env);
        return typeof s === 'string' && typeof sep === 'string' ? s.split(sep) : null;
      }
      if (m === 'map' && n.arguments[0]?.params) {
        const src = this.list(n.callee.object, r.env, depth + 1);
        const fn = n.arguments[0];
        if (!src || fn.body.type === 'BlockStatement') return null;
        const out = src.map((v) => this.constOf(fn.body, this.bind(fn, [{ type: 'Literal', value: v }], r.env, r.env)));
        return out.every((v) => v !== undefined) ? out : null;
      }
    }
    return null;
  }

  objectNode(node, env) {
    const r = this.resolve(node, env);
    if (r.node?.type === 'ObjectExpression') return r;
    if (r.node?.type === 'MemberExpression') {
      const t = this.member(r.node, r.env);
      return t ? this.objectNode(t.node, t.env) : null;
    }
    return null;
  }

  /** Gắn đối số vào tham số của hàm. */
  bind(fn, args, argEnv, closureEnv) {
    const env = new Map(closureEnv);
    fn.params.forEach((p, i) => {
      const id = p.type === 'AssignmentPattern' ? p.left : p;
      if (id.type !== 'Identifier') return;
      const b = fn._scope?.vars.get(id.name);
      if (!b) return;
      const a = args[i];
      if (a && !(a.type === 'Identifier' && a.name === 'undefined')) env.set(b, { node: a, env: argEnv });
      else if (p.type === 'AssignmentPattern') env.set(b, { node: p.right, env });
      else env.delete(b);
    });
    return env;
  }

  /* ---------- schema ---------- */

  schema(node, env, depth = 0) {
    if (!node || depth > MAX_DEPTH || --this.budget < 0) return UNKNOWN;
    switch (node.type) {
      case 'Identifier': {
        const b = this.js.bindingOf(node);
        if (!b) return UNKNOWN;
        if (env.has(b)) {
          const hit = env.get(b);
          return this.schema(hit.node, hit.env, depth + 1);
        }
        if (b.writes.length || b.opaque || !b.init || b.path?.length !== 0) return UNKNOWN;
        return this.schema(b.init, env, depth + 1);
      }
      case 'ObjectExpression':
        return this.shape(node, env, depth + 1);
      case 'ConditionalExpression':
        return this.firstKnown([node.consequent, node.alternate], env, depth);
      case 'LogicalExpression':
        return this.firstKnown([node.left, node.right], env, depth);
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return node.params.length === 0 ? this.returns(node, env, depth + 1) : UNKNOWN;
      case 'MemberExpression': {
        const name = node.computed ? null : node.property.name;
        if (name === 'shape') return this.schema(node.object, env, depth + 1);
        if (name === 'element') {
          const a = this.schema(node.object, env, depth + 1);
          return a.kind === 'array' ? a.element : UNKNOWN;
        }
        const t = this.member(node, env);
        if (t) return this.schema(t.node, t.env, depth + 1);
        // Base.shape.Khóa / Base.shape['Khóa']
        const key = node.computed ? this.constOf(node.property, env) : name;
        const o = this.schema(node.object, env, depth + 1);
        return (o.kind === 'object' && key !== undefined && o.children.get(String(key))) || UNKNOWN;
      }
      case 'CallExpression':
        return this.call(node, env, depth);
      default:
        return UNKNOWN;
    }
  }

  firstKnown(nodes, env, depth) {
    for (const n of nodes) {
      const s = this.schema(n, env, depth + 1);
      if (s.kind !== 'unknown') return s;
    }
    return UNKNOWN;
  }

  returns(fn, env, depth) {
    const rets = this.js.returnsOf(fn).filter(Boolean);
    // return nằm cuối hàm là schema chính; các return sớm thường là nhánh phụ
    rets.sort((a, b) => b.start - a.start);
    return this.firstKnown(rets, env, depth);
  }

  zodName(callee, env) {
    // z.object · z.coerce.number — z là global, import hoặc tham số
    const parts = [];
    let n = callee;
    while (n.type === 'MemberExpression' && !n.computed) {
      parts.unshift(n.property.name);
      n = n.object;
    }
    if (n.type !== 'Identifier' || !parts.length) return null;
    if (n.name === 'z' || n.name === 'zod') return parts.join('.');
    const r = this.resolve(n, env);
    return r.node?.type === 'Identifier' && (r.node.name === 'z' || r.node.name === 'zod') ? parts.join('.') : null;
  }

  call(node, env, depth) {
    const { callee, arguments: args } = node;
    const zn = this.zodName(callee, env);
    if (zn && !(zn.includes('.') && !zn.startsWith('coerce.') && !zn.startsWith('iso.'))) return this.zod(zn, args, env, depth + 1);

    if (callee.type === 'MemberExpression' && !callee.computed) {
      const m = callee.property.name;
      if (callee.object.name === 'Object') {
        if (m === 'freeze') return this.schema(args[0], env, depth + 1);
        if (m === 'fromEntries') return this.fromEntries(args[0], env, depth + 1);
        if (m === 'assign') return this.mergeAll(args, env, depth + 1);
      }
      const base = this.schema(callee.object, env, depth + 1);
      if (base.kind !== 'unknown') return this.modifier(base, m, args, env, depth + 1);
    }

    // helper: const Obj = (shape) => …
    const target = callee.type === 'Identifier' ? this.resolve(callee, env) : callee.type === 'MemberExpression' ? this.member(callee, env) || { node: null, env } : { node: callee, env };
    const fnRef = target.node ? this.resolve(target.node, target.env) : null;
    const fn = fnRef?.node;
    if (fn && (fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression' || fn.type === 'FunctionDeclaration')) {
      const inner = this.bind(fn, args, env, fnRef.env);
      const res = this.returns(fn, inner, depth + 1);
      if (res.kind !== 'unknown') return res;
      // helper bọc: pre(fn, schema) / clamp(schema, …) — nhận ra schema trong đối số
      for (let i = args.length - 1; i >= 0; i--) {
        const s = this.schema(args[i], env, depth + 1);
        if (s.kind !== 'unknown' && args[i].type === 'CallExpression') return this.loosen(s);
      }
    }
    return UNKNOWN;
  }

  loosen(s) {
    return s.kind === 'enum' ? { ...s, strict: false } : s;
  }

  modifier(base, m, args, env, depth) {
    switch (m) {
      case 'extend':
      case 'safeExtend':
      case 'merge': {
        const extra = this.schema(args[0], env, depth);
        if (base.kind !== 'object' || extra.kind !== 'object') return base;
        return { kind: 'object', children: new Map([...base.children, ...extra.children]) };
      }
      case 'pick':
      case 'omit': {
        const o = this.objectNode(args[0], env);
        if (base.kind !== 'object' || !o) return base;
        const names = new Set(o.node.properties.filter((p) => p.type === 'Property').map((p) => String(p.key.name ?? p.key.value)));
        return { kind: 'object', children: new Map([...base.children].filter(([k]) => names.has(k) === (m === 'pick'))) };
      }
      case 'array':
        return { kind: 'array', element: base };
      case 'or': {
        const o = this.schema(args[0], env, depth);
        return mergeUnion([base, o]);
      }
      case 'and': {
        const o = this.schema(args[0], env, depth);
        return o.kind === 'object' && base.kind === 'object' ? { kind: 'object', children: new Map([...base.children, ...o.children]) } : base;
      }
      case 'pipe': {
        const o = this.schema(args[0], env, depth);
        return o.kind === 'unknown' ? base : this.loosen(o);
      }
      case 'transform':
        // sau transform giá trị có thể đổi tùy ý
        return base.kind === 'enum' ? { ...base, transformed: true } : base;
      default:
        return base;
    }
  }

  zod(fn, args, env, depth) {
    const a = args;
    if (fn === 'object' || fn === 'strictObject' || fn === 'looseObject') {
      const s = a[0] ? this.schema(a[0], env, depth) : { kind: 'object', children: new Map() };
      return s.kind === 'object' ? (fn === 'looseObject' ? { ...s, loose: true } : s) : UNKNOWN;
    }
    if (fn === 'record' || fn === 'partialRecord') {
      const node = { kind: 'record', value: this.schema(a[a.length - 1], env, depth) };
      if (a.length >= 2) {
        const k = this.schema(a[0], env, depth);
        if (k.kind === 'enum') node.keyEnum = k.values.map(String);
      }
      return node;
    }
    if (fn === 'map') return { kind: 'record', value: this.schema(a[1], env, depth) };
    if (fn === 'array' || fn === 'set') return { kind: 'array', element: this.schema(a[0], env, depth) };
    if (fn === 'tuple') return { kind: 'array', element: UNKNOWN };
    if (fn === 'enum' || fn === 'nativeEnum') {
      const o = this.objectNode(a[0], env);
      const vals = o ? o.node.properties.map((p) => (p.type === 'Property' ? this.constOf(p.value, o.env) : undefined)) : this.list(a[0], env);
      return vals && vals.every((v) => v !== undefined) ? { kind: 'enum', values: [...new Set(vals)], strict: true } : { kind: 'leaf', type: 'string' };
    }
    if (fn === 'literal') {
      const list = this.list(a[0], env);
      const v = list || [this.constOf(a[0], env)];
      return v.every((x) => x !== undefined) ? { kind: 'enum', values: v, strict: true } : UNKNOWN;
    }
    if (fn === 'union' || fn === 'discriminatedUnion' || fn === 'xor') {
      const r = this.resolve(fn === 'discriminatedUnion' ? a[1] : a[0], env);
      return r.node?.type === 'ArrayExpression' ? mergeUnion(r.node.elements.filter(Boolean).map((x) => this.schema(x, r.env, depth))) : UNKNOWN;
    }
    if (fn === 'intersection') {
      const l = this.schema(a[0], env, depth);
      const r = this.schema(a[1], env, depth);
      return l.kind === 'object' && r.kind === 'object' ? { kind: 'object', children: new Map([...l.children, ...r.children]) } : l.kind === 'unknown' ? r : l;
    }
    if (fn === 'preprocess' || fn === 'pipe') return this.loosen(this.schema(a[a.length - 1], env, depth));
    if (['lazy', 'optional', 'nullable', 'nullish', 'default', '_default', 'prefault', 'catch', 'readonly', 'nonoptional'].includes(fn)) return this.schema(a[0], env, depth);
    if (STRING_FNS.has(fn) || fn.startsWith('iso.') || fn === 'coerce.string') return { kind: 'leaf', type: 'string' };
    if (NUMBER_FNS.has(fn) || fn === 'coerce.number' || fn === 'coerce.bigint') return { kind: 'leaf', type: 'number' };
    if (fn === 'boolean' || fn === 'coerce.boolean' || fn === 'stringbool') return { kind: 'leaf', type: 'boolean' };
    if (fn === 'any' || fn === 'unknown' || fn === 'json' || fn === 'custom' || fn.startsWith('coerce.')) return { kind: 'leaf', type: 'any' };
    return UNKNOWN;
  }

  shape(node, env, depth) {
    const children = new Map();
    for (const p of node.properties) {
      if (p.type === 'SpreadElement') {
        const s = this.schema(p.argument, env, depth + 1);
        if (s.kind === 'object') for (const [k, v] of s.children) children.set(k, v);
        else children._partial = true;
        continue;
      }
      const key = p.computed ? this.constOf(p.key, env) : String(p.key.name ?? p.key.value);
      if (key === undefined) {
        children._partial = true;
        continue;
      }
      children.set(String(key), this.schema(p.value, env, depth + 1));
    }
    const out = { kind: 'object', children };
    if (children._partial) out.partial = true; // có khóa không đọc được → không kết luận "thiếu khóa"
    delete children._partial;
    return out;
  }

  fromEntries(node, env, depth) {
    const r = this.resolve(node, env);
    const n = r.node;
    if (n?.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.property.name !== 'map') return UNKNOWN;
    const fn = n.arguments[0];
    if (!fn?.params) return UNKNOWN;
    const src = this.list(n.callee.object, r.env);
    if (!src) return UNKNOWN;
    const body = this.js.returnsOf(fn)[0];
    if (body?.type !== 'ArrayExpression' || body.elements.length < 2) return UNKNOWN;
    const children = new Map();
    for (const v of src) {
      const inner = this.bind(fn, [{ type: 'Literal', value: v }], r.env, r.env);
      const k = this.constOf(body.elements[0], inner);
      if (k === undefined) return UNKNOWN;
      children.set(String(k), this.schema(body.elements[1], inner, depth + 1));
    }
    return { kind: 'object', children };
  }

  mergeAll(nodes, env, depth) {
    const children = new Map();
    for (const n of nodes) {
      const s = this.schema(n, env, depth);
      if (s.kind !== 'object') return UNKNOWN;
      for (const [k, v] of s.children) children.set(k, v);
    }
    return { kind: 'object', children };
  }
}

export function mergeUnion(options) {
  const objs = options.filter((o) => o.kind === 'object');
  const enums = options.filter((o) => o.kind === 'enum');
  if (objs.length) {
    const children = new Map();
    for (const o of objs) for (const [k, v] of o.children) if (!children.has(k)) children.set(k, v);
    return { kind: 'object', children, union: true };
  }
  if (enums.length && enums.length === options.length) return { kind: 'enum', values: [...new Set(enums.flatMap((e) => e.values))], strict: enums.every((e) => e.strict) };
  if (enums.length) return { kind: 'leaf', type: 'any' };
  return options.find((o) => o.kind === 'record') || options.find((o) => o.kind === 'array') || options[0] || UNKNOWN;
}

const CACHE = new Map();

/**
 * @returns {{ root: object|null, strings: Set<string>, js: JsAnalysis|null }}
 */
export function readSchemaScript(code) {
  const src = String(code || '');
  if (CACHE.has(src)) return CACHE.get(src);
  const res = { root: null, strings: new Set(), js: null };
  const { js } = analyzeJs(src);
  if (js) {
    res.js = js;
    for (const s of js.strings()) if (s.value.length <= 200) res.strings.add(s.value);
    for (const n of js.nodes) if (n.type === 'Property' && !n.computed) res.strings.add(String(n.key.name ?? n.key.value));
    const reader = new ZodReader(js);
    const env = new Map();
    const candidates = js.calls.filter((c) => js.apiName(c.callee) === 'registerMvuSchema' || c.callee.name === 'registerMvuSchema' || c.callee.property?.name === 'registerMvuSchema').map((c) => c.arguments[0]);
    const named = js.root.vars.get('Schema');
    if (named?.init) candidates.push(named.init);
    for (const c of candidates) {
      if (!c) continue;
      const root = reader.schema(c, env);
      if (root.kind === 'object' && root.children.size) {
        res.root = root;
        break;
      }
    }
  }
  if (CACHE.size > 20) CACHE.delete(CACHE.keys().next().value);
  CACHE.set(src, res);
  return res;
}

export { DYN };
