/**
 * Phân tích JavaScript bằng cây cú pháp (AST) — nền cho engine QA.
 *
 * Không chạy code của card. Từ một đoạn JS (script Tavern Helper, <script> trong regex UI, EJS)
 * module này trả lời được:
 *  - code có lỗi cú pháp không, sai ở đúng ký tự nào;
 *  - biến nào bị đọc trước khi khai báo (TDZ) — theo phạm vi thật, không so tên;
 *  - code đang đọc/ghi đường dẫn stat_data nào, kể cả qua biến trung gian
 *    (`const d = _.cloneDeep(getMessageVar('stat_data')); _.get(d, 'A.B')` → stat_data.A.B);
 *  - so sánh / gán giá trị nào vào từng đường dẫn (đối chiếu enum);
 *  - tra worldbook theo tên nào, đọc khóa cấu hình `data` nào, nghe nút nào;
 *  - hàm trả về object có khóa gì và chỗ dùng đọc khóa gì.
 *
 * Nguyên tắc: chỉ kết luận khi suy ra chắc chắn; không chắc thì trả về "không biết" (null).
 */
import { parse } from '../vendor/acorn.js';

/** Đoạn đường dẫn không biết trước lúc phân tích tĩnh (biến, chỉ số…). */
export const DYN = '\u0000*';

/* ------------------------------------------------------------------ */
/* Parse                                                               */
/* ------------------------------------------------------------------ */

const ERROR_VI = [
  [/^Unterminated string constant/, 'Chuỗi chưa đóng dấu nháy'],
  [/^Unterminated template/, 'Chuỗi template `…` chưa đóng'],
  [/^Unterminated comment/, 'Ghi chú /* … chưa đóng'],
  [/^Unterminated regular expression/, 'Biểu thức /regex/ chưa đóng'],
  [/^Identifier '(.+)' has already been declared/, (m) => `Tên "${m[1]}" bị khai báo hai lần trong cùng phạm vi`],
  [/^Unexpected character '(.+)'/, (m) => `Ký tự lạ "${m[1]}" không hợp lệ trong code`],
  [/^Unexpected keyword '(.+)'/, (m) => `Từ khóa "${m[1]}" đặt sai chỗ`],
  [/^Invalid regular expression: (.+)/, (m) => `Regex không hợp lệ: ${m[1]}`],
  [/^Invalid regular expression flag/, 'Cờ (flag) của regex không hợp lệ'],
  [/^Assigning to rvalue/, 'Gán giá trị vào một biểu thức không gán được'],
  [/^'return' outside of function/, '"return" nằm ngoài hàm'],
  [/^'import' and 'export'/, 'import/export chỉ được đặt ở cấp cao nhất'],
  [/^Unexpected token/, 'Sai cú pháp tại vị trí này'],
];

function viError(message) {
  const raw = String(message || '').replace(/\s*\(\d+:\d+\)\s*$/, '');
  for (const [re, out] of ERROR_VI) {
    const m = raw.match(re);
    if (m) return typeof out === 'function' ? out(m) : out;
  }
  return raw;
}

/**
 * @returns {{ast: object|null, error: null|{message, raw, pos, atEnd}}}
 */
export function parseJs(code, { sourceType = 'module', allowReturn = sourceType !== 'module' } = {}) {
  const src = String(code ?? '');
  try {
    const ast = parse(src, {
      ecmaVersion: 'latest',
      sourceType,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: allowReturn,
      allowHashBang: true,
      allowSuperOutsideMethod: false,
    });
    return { ast, error: null };
  } catch (err) {
    const pos = typeof err.pos === 'number' ? err.pos : 0;
    const raw = String(err.message || '').replace(/\s*\(\d+:\d+\)\s*$/, '');
    const atEnd = pos >= src.trimEnd().length;
    return { ast: null, error: { message: atEnd && /^Unexpected token/.test(raw) ? 'Code kết thúc giữa chừng (thiếu ngoặc đóng hoặc bị cắt)' : viError(raw), raw, pos, atEnd } };
  }
}

/* ------------------------------------------------------------------ */
/* Vị trí → dòng, trích đoạn                                            */
/* ------------------------------------------------------------------ */

export function lineIndex(text) {
  const src = String(text ?? '');
  const starts = [0];
  for (let i = src.indexOf('\n'); i !== -1; i = src.indexOf('\n', i + 1)) starts.push(i + 1);
  return {
    starts,
    lineAt(pos) {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    },
  };
}

/** Trích một dòng quanh vị trí lỗi: { line, pre, hit, post } — đủ để UI tô sáng đúng chỗ. */
export function excerptAt(text, pos, len = 1, line = null, span = 70) {
  const src = String(text ?? '');
  const p = Math.max(0, Math.min(pos ?? 0, src.length));
  let from = src.lastIndexOf('\n', p - 1) + 1;
  let to = src.indexOf('\n', p);
  if (to === -1) to = src.length;
  // vị trí rơi vào dòng trống (thường là cuối file) → lùi về dòng có nội dung gần nhất
  if (!src.slice(from, to).trim() && from > 0) {
    const kept = src.slice(0, from).trimEnd().length;
    from = src.lastIndexOf('\n', kept - 1) + 1;
    to = kept;
    return { line: line ?? lineIndex(src).lineAt(from), pre: clipLeft(src.slice(from, to), span), hit: '', post: '' };
  }
  const end = Math.min(to, p + Math.max(1, len));
  const hit = src.slice(p, end);
  return {
    line: line ?? lineIndex(src).lineAt(p),
    pre: clipLeft(src.slice(from, p).replace(/^\s+/, ''), span),
    hit: hit.length > 160 ? `${hit.slice(0, 157)}…` : hit,
    post: clipRight(src.slice(end, to).trimEnd(), span),
  };
}
const clipLeft = (s, n) => (s.length > n ? `…${s.slice(-n)}` : s);
const clipRight = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/* ------------------------------------------------------------------ */
/* Duyệt cây + phạm vi                                                  */
/* ------------------------------------------------------------------ */

const FN_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const isFn = (n) => Boolean(n) && FN_TYPES.has(n.type);
const BLOCK_SCOPES = new Set(['BlockStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'SwitchStatement', 'CatchClause', 'StaticBlock']);

/** Duyệt trước (pre-order) bằng ngăn xếp tường minh — không tràn stack với code sinh tự động. */
export function walkAst(root, visit) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    visit(node);
    const kids = [];
    for (const key in node) {
      if (key === 'type' || key === 'start' || key === 'end' || key.charCodeAt(0) === 95) continue;
      const v = node[key];
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === 'string') kids.push(c);
      } else if (typeof v.type === 'string') kids.push(v);
    }
    for (let i = kids.length - 1; i >= 0; i--) {
      kids[i]._parent = node;
      stack.push(kids[i]);
    }
  }
}

class Scope {
  constructor(node, parent, isFunction) {
    this.node = node;
    this.parent = parent;
    this.isFunction = isFunction;
    this.vars = new Map();
  }
  get fn() {
    let s = this;
    while (s && !s.isFunction) s = s.parent;
    return s;
  }
  lookup(name) {
    for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name);
    return null;
  }
}

/** Liệt kê tên trong pattern: [{ id, path }] — path = null khi không suy ra được. */
function patternNames(pattern, path = [], out = []) {
  if (!pattern) return out;
  switch (pattern.type) {
    case 'Identifier':
      out.push({ id: pattern, path });
      break;
    case 'AssignmentPattern':
      patternNames(pattern.left, path, out);
      break;
    case 'RestElement':
      patternNames(pattern.argument, null, out);
      break;
    case 'ObjectPattern':
      for (const p of pattern.properties) {
        if (p.type === 'RestElement') {
          patternNames(p.argument, null, out);
          continue;
        }
        const key = !p.computed ? (p.key.type === 'Identifier' ? p.key.name : String(p.key.value)) : DYN;
        patternNames(p.value, path ? [...path, key] : null, out);
      }
      break;
    case 'ArrayPattern':
      pattern.elements.forEach((el, i) => el && patternNames(el, path ? [...path, String(i)] : null, out));
      break;
    default:
      break;
  }
  return out;
}

const ARRAY_CB = new Set(['map', 'forEach', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'flatMap', 'sort', 'toSorted']);
const LODASH_CB = new Set(['map', 'forEach', 'each', 'filter', 'find', 'findKey', 'some', 'every', 'sortBy', 'orderBy', 'mapValues', 'pickBy', 'omitBy', 'groupBy', 'keyBy', 'reject', 'partition', 'sumBy', 'maxBy', 'minBy', 'flatMap']);
const SAME_SEQ = new Set(['filter', 'slice', 'sort', 'reverse', 'toSorted', 'toReversed', 'concat']);
const CLONE_FN = new Set(['cloneDeep', 'clone', 'structuredClone', 'klona', 'deepClone', 'toRaw', 'reactive', 'ref', 'readonly']);

/** Thuộc tính có sẵn của Object/Array/String/Number — không phải khóa dữ liệu. */
export const BUILTIN_PROPS = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  ...Object.getOwnPropertyNames(Array.prototype),
  ...Object.getOwnPropertyNames(String.prototype),
  ...Object.getOwnPropertyNames(Number.prototype),
  ...Object.getOwnPropertyNames(Map.prototype),
  ...Object.getOwnPropertyNames(Set.prototype),
  ...Object.getOwnPropertyNames(Promise.prototype),
  ...Object.getOwnPropertyNames(Function.prototype),
]);

/** Các hàm TH / MVU / ST-Prompt-Template mà bộ phân tích hiểu ý nghĩa. */
const API_NAMES = new Set([
  'getVariables', 'getAllVariables', 'getMvuData', 'getvar', 'getLocalVar', 'getMessageVar', 'getChatVar', 'getGlobalVar',
  'setvar', 'setLocalVar', 'setMessageVar', 'setChatVar', 'setGlobalVar', 'incvar', 'decvar', 'insvar', 'delvar',
  'getWorldbook', 'getLorebookEntries', 'updateWorldbookWith', 'updateLorebookEntriesWith', 'getwi', 'getWorldInfo', 'activewi', 'activateWorldInfo',
  'insertOrAssignVariables', 'insertVariables', 'replaceVariables', 'updateVariablesWith', 'deleteVariable',
  'getButtonEvent', 'eventOnButton', 'registerMvuSchema', 'setMvuVariable', 'getMvuVariable',
]);

const GETVAR_FNS = new Set(['getvar', 'getLocalVar', 'getMessageVar', 'getChatVar', 'getGlobalVar']);
const SETVAR_FNS = new Set(['setvar', 'setLocalVar', 'setMessageVar', 'setChatVar', 'setGlobalVar', 'incvar', 'decvar', 'insvar', 'delvar']);
const WI_FNS = new Set(['getwi', 'getWorldInfo', 'activewi', 'activateWorldInfo']);

const splitDots = (s) =>
  String(s)
    .replace(/\[(?:'([^']*)'|"([^"]*)"|([^\]]*))\]/g, (_, a, b, c) => `.${a ?? b ?? c}`)
    .split('.')
    .filter((x) => x !== '');

const sameVal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ------------------------------------------------------------------ */
/* Bộ phân tích                                                        */
/* ------------------------------------------------------------------ */

export class JsAnalysis {
  /**
   * @param {string} code
   * @param {{ast: object, ejs?: boolean}} opts ejs=true: `variables`, `stat_data` là biến có sẵn
   */
  constructor(code, { ast, ejs = false } = {}) {
    this.code = code;
    this.ast = ast;
    this.ejs = ejs;
    this.nodes = [];
    this.idRefs = [];
    this.calls = [];
    this.members = [];
    this.root = new Scope(ast, null, true);
    this._val = new Map();
    this._const = new Map();
    this._build();
  }

  /* ---------------- phạm vi ---------------- */

  _build() {
    this.ast._scope = this.root;
    walkAst(this.ast, (node) => {
      this.nodes.push(node);
      const outer = node === this.ast ? this.root : this.scopeAt(node._parent);
      if (isFn(node)) {
        if (node.type === 'FunctionDeclaration' && node.id) this._declare(outer, node.id, 'function', { fnNode: node });
        const s = new Scope(node, outer, true);
        node._scope = s;
        if (node.type === 'FunctionExpression' && node.id) this._declare(s, node.id, 'function', { fnNode: node });
        node.params.forEach((p, index) => {
          for (const { id, path } of patternNames(p)) this._declare(s, id, 'param', { param: { fn: node, index: p.type === 'RestElement' ? -1 : index, path } });
        });
      } else if (BLOCK_SCOPES.has(node.type) && !(node.type === 'BlockStatement' && isFn(node._parent))) {
        node._scope = new Scope(node, outer, false);
        if (node.type === 'CatchClause' && node.param) for (const { id } of patternNames(node.param)) this._declare(node._scope, id, 'catch', {});
      } else if (node.type === 'VariableDeclaration') {
        const loop = node._parent;
        const inLoop = (loop.type === 'ForOfStatement' || loop.type === 'ForInStatement') && loop.left === node;
        for (const d of node.declarations) {
          for (const { id, path } of patternNames(d.id)) {
            this._declare(node.kind === 'var' ? outer.fn : outer, id, node.kind, {
              path,
              init: inLoop ? null : d.init,
              iter: inLoop ? { node: loop.right, of: loop.type === 'ForOfStatement' } : null,
              readyAt: inLoop ? loop.right.end : d.end,
              noInit: !inLoop && !d.init,
            });
          }
        }
      } else if (node.type === 'ClassDeclaration' && node.id) {
        this._declare(outer, node.id, 'class', { readyAt: node.end });
      } else if (node.type === 'ImportDeclaration') {
        for (const sp of node.specifiers) this._declare(this.root, sp.local, 'import', { imported: sp.imported?.name || null });
      } else if (node.type === 'CallExpression' || node.type === 'NewExpression') this.calls.push(node);
      else if (node.type === 'MemberExpression') this.members.push(node);
      else if (node.type === 'Identifier') this.idRefs.push(node);
    });
    // tham chiếu
    const refs = [];
    for (const id of this.idRefs) {
      const role = this._idRole(id);
      if (!role) continue;
      const scope = this.scopeAt(id._parent);
      const b = scope.lookup(id.name);
      id._binding = b;
      if (b) {
        if (role === 'write' || role === 'readwrite') b.writes.push(id);
        if (role !== 'write') b.refs.push(id);
      }
      refs.push(id);
    }
    this.idRefs = refs;
  }

  scopeAt(node) {
    let n = node;
    while (n && !n._scope) n = n._parent;
    return n ? n._scope : this.root;
  }

  _declare(scope, id, kind, extra) {
    id._decl = true;
    const prev = scope.vars.get(id.name);
    if (prev) {
      // `var x` lặp lại / function trùng tên: coi như có thêm một lần gán
      if (extra.init) prev.extraInits.push({ init: extra.init, path: extra.path });
      else if (extra.iter || extra.param || extra.fnNode) prev.opaque = true;
      return;
    }
    scope.vars.set(id.name, { name: id.name, kind, id, scope, refs: [], writes: [], extraInits: [], path: [], ...extra });
  }

  /** null = không phải tham chiếu biến (khóa object, nhãn, khai báo…) */
  _idRole(id) {
    if (id._decl) return null;
    const p = id._parent;
    if (!p) return null;
    switch (p.type) {
      case 'MemberExpression':
        return p.property === id && !p.computed ? null : 'read';
      case 'Property':
        if (p.key === id && !p.computed) return null;
        if (p._parent?.type === 'ObjectPattern') return 'write';
        return 'read';
      case 'MethodDefinition':
      case 'PropertyDefinition':
        return p.key === id && !p.computed ? null : 'read';
      case 'LabeledStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'ImportSpecifier':
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
      case 'ImportAttribute':
      case 'MetaProperty':
        return null;
      case 'ExportSpecifier':
        return p.local === id ? 'read' : null;
      case 'AssignmentExpression':
        return p.left === id ? (p.operator === '=' ? 'write' : 'readwrite') : 'read';
      case 'UpdateExpression':
        return 'readwrite';
      case 'ForInStatement':
      case 'ForOfStatement':
        return p.left === id ? 'write' : 'read';
      case 'ArrayPattern':
      case 'RestElement':
        return 'write';
      case 'AssignmentPattern':
        return p.left === id ? 'write' : 'read';
      default:
        return 'read';
    }
  }

  /** let/const/class bị đọc trước khi khai báo, cùng hàm → ReferenceError chắc chắn khi chạy tới. */
  findTdz() {
    const out = [];
    const seen = new Set();
    for (const id of this.idRefs) {
      const b = id._binding;
      if (!b || !['let', 'const', 'class'].includes(b.kind) || !b.readyAt) continue;
      if (id.start >= b.readyAt) continue;
      if (this.scopeAt(id._parent).fn !== b.scope.fn) continue;
      if (seen.has(b)) continue;
      seen.add(b);
      out.push({ name: id.name, kind: b.kind, pos: id.start, declPos: b.id.start });
    }
    return out;
  }

  topLevelDecls() {
    return [...this.root.vars.values()].filter((b) => ['let', 'const', 'class'].includes(b.kind)).map((b) => b.name);
  }

  /* ---------------- hằng số ---------------- */

  /** Giá trị chuỗi/số/bool biết chắc, hoặc undefined. */
  constOf(node, depth = 0) {
    if (!node || depth > 12) return undefined;
    switch (node.type) {
      case 'Literal':
        return node.regex ? undefined : node.value;
      case 'TemplateLiteral': {
        let s = node.quasis[0].value.cooked ?? '';
        for (let i = 0; i < node.expressions.length; i++) {
          const v = this.constOf(node.expressions[i], depth + 1);
          if (v === undefined || v === null) return undefined;
          s += String(v) + (node.quasis[i + 1].value.cooked ?? '');
        }
        return s;
      }
      case 'BinaryExpression': {
        if (node.operator !== '+') return undefined;
        const a = this.constOf(node.left, depth + 1);
        if (a === undefined) return undefined;
        const b = this.constOf(node.right, depth + 1);
        return b === undefined ? undefined : a + b;
      }
      case 'UnaryExpression': {
        const v = this.constOf(node.argument, depth + 1);
        return node.operator === '-' && typeof v === 'number' ? -v : undefined;
      }
      case 'Identifier': {
        const b = this.bindingOf(node);
        if (!b || b.writes.length || b.extraInits.length || b.opaque || !b.init || !b.path || b.path.length) return undefined;
        if (this._const.has(b)) return this._const.get(b);
        this._const.set(b, undefined);
        const v = this.constOf(b.init, depth + 1);
        this._const.set(b, v);
        return v;
      }
      case 'MemberExpression': {
        const obj = this.constObject(node.object);
        if (!obj) return undefined;
        const key = this.keyOf(node);
        const prop = key === DYN ? null : obj.properties.find((p) => p.type === 'Property' && !p.computed && (p.key.name ?? String(p.key.value)) === key);
        return prop ? this.constOf(prop.value, depth + 1) : undefined;
      }
      default:
        return undefined;
    }
  }

  /** Object literal hằng mà node trỏ tới (const X = {...} / Object.freeze({...})). */
  constObject(node, depth = 0) {
    if (!node || depth > 6) return null;
    if (node.type === 'ObjectExpression') return node;
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'freeze') return this.constObject(node.arguments[0], depth + 1);
    if (node.type === 'Identifier') {
      const b = this.bindingOf(node);
      if (b && b.init && !b.writes.length && !b.extraInits.length && b.path?.length === 0) return this.constObject(b.init, depth + 1);
    }
    return null;
  }

  /** Mảng hằng chuỗi (kể cả new Set([...]), Object.freeze([...])). */
  constList(node, depth = 0) {
    if (!node || depth > 6) return null;
    if (node.type === 'ArrayExpression') {
      const vals = node.elements.map((e) => (e ? this.constOf(e) : undefined));
      return vals.every((v) => v !== undefined) ? vals : null;
    }
    if (node.type === 'NewExpression' && node.callee.name === 'Set') return this.constList(node.arguments[0], depth + 1);
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'freeze') return this.constList(node.arguments[0], depth + 1);
    if (node.type === 'Identifier') {
      const b = this.bindingOf(node);
      if (b && b.init && !b.writes.length && !b.extraInits.length && b.path?.length === 0) return this.constList(b.init, depth + 1);
    }
    return null;
  }

  bindingOf(id) {
    return id._binding ?? null;
  }

  keyOf(member) {
    if (!member.computed) return member.property.name;
    const v = this.constOf(member.property);
    return v === undefined || v === null ? DYN : String(v);
  }

  /** 'a.b' | `a.${x}.b` | ['a', x] | 'a.' + x → mảng đoạn (có DYN), hoặc null. */
  pathArg(node) {
    if (!node) return null;
    const c = this.constOf(node);
    if (c !== undefined) return typeof c === 'string' || typeof c === 'number' ? splitDots(c) : null;
    if (node.type === 'ArrayExpression') {
      return node.elements.map((e) => {
        const v = e && e.type !== 'SpreadElement' ? this.constOf(e) : undefined;
        return v === undefined ? DYN : String(v);
      });
    }
    const flat = this._concat(node);
    if (flat === null) return null;
    const segs = splitDots(flat).map((s) => (s.includes(DYN) ? DYN : s));
    return segs.length && segs[0] !== DYN ? segs : null;
  }

  _concat(node, depth = 0) {
    if (depth > 20) return null;
    const c = this.constOf(node);
    if (c !== undefined && c !== null) return String(c);
    if (node.type === 'TemplateLiteral') {
      let s = node.quasis[0].value.cooked ?? '';
      node.expressions.forEach((e, i) => {
        s += (this._concat(e, depth + 1) ?? DYN) + (node.quasis[i + 1].value.cooked ?? '');
      });
      return s;
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      return (this._concat(node.left, depth + 1) ?? DYN) + (this._concat(node.right, depth + 1) ?? DYN);
    }
    return DYN;
  }

  /* ---------------- tên API ---------------- */

  /** Tên hàm TH/EJS mà callee trỏ tới: getVariables, TavernHelper.getVariables, need('getVariables')… */
  apiName(node, depth = 0) {
    if (!node || depth > 5) return null;
    switch (node.type) {
      case 'Identifier': {
        const b = this.bindingOf(node);
        if (!b || b.kind === 'import') return API_NAMES.has(node.name) ? node.name : null;
        if (b.kind === 'function' || b.kind === 'param') return null;
        const last = b.path?.[b.path.length - 1];
        if (last && API_NAMES.has(last)) return last;
        if (b.init && !b.path?.length) return this.apiName(b.init, depth + 1);
        return null;
      }
      case 'MemberExpression': {
        const k = this.keyOf(node);
        return API_NAMES.has(k) ? k : null;
      }
      case 'CallExpression': {
        // need('getVariables') · pickHelper('getVariables') · fn.bind(x)
        if (node.callee.type === 'MemberExpression' && node.callee.property.name === 'bind') return this.apiName(node.callee.object, depth + 1);
        const a = node.arguments.length <= 2 ? this.constOf(node.arguments[0]) : undefined;
        return typeof a === 'string' && API_NAMES.has(a) ? a : null;
      }
      case 'LogicalExpression':
        return this.apiName(node.left, depth + 1) || this.apiName(node.right, depth + 1);
      case 'ConditionalExpression':
        return this.apiName(node.consequent, depth + 1) || this.apiName(node.alternate, depth + 1);
      case 'ChainExpression':
        return this.apiName(node.expression, depth + 1);
      default:
        return null;
    }
  }

  /** Tên hàm lodash nếu callee là _.fn */
  lodashFn(callee) {
    return callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier' && (callee.object.name === '_' || callee.object.name === 'lodash') ? callee.property.name : null;
  }

  _varScopeType(optNode) {
    if (!optNode) return 'message';
    if (optNode.type === 'ObjectExpression') {
      const p = optNode.properties.find((x) => x.type === 'Property' && (x.key.name || x.key.value) === 'type');
      const v = p ? this.constOf(p.value) : undefined;
      return p ? v ?? null : 'message';
    }
    const obj = this.constObject(optNode);
    return obj ? this._varScopeType(obj) : null;
  }

  /* ---------------- giá trị trừu tượng ---------------- */

  /**
   * k: 'vars' (object chứa stat_data) | 'stat' (p) | 'script' (p) | 'wb' | 'wbe' | 'wbname'
   *    | 'seq' (el) | 'pair' (v) | null
   */
  valueOf(node) {
    if (!node) return null;
    if (this._val.has(node)) return this._val.get(node);
    this._val.set(node, null); // chặn vòng lặp
    const v = this._eval(node);
    this._val.set(node, v);
    return v;
  }

  _eval(node) {
    switch (node.type) {
      case 'Identifier': {
        const b = this.bindingOf(node);
        if (!b) {
          if (this.ejs && node.name === 'variables') return { k: 'vars' };
          if (this.ejs && node.name === 'stat_data') return { k: 'stat', p: [] };
          return null;
        }
        return this._bindingValue(b);
      }
      case 'AwaitExpression':
        return this.valueOf(node.argument);
      case 'ChainExpression':
        return this.valueOf(node.expression);
      case 'SequenceExpression':
        return this.valueOf(node.expressions[node.expressions.length - 1]);
      case 'AssignmentExpression':
        return node.operator === '=' ? this.valueOf(node.right) : null;
      case 'LogicalExpression': {
        if (node.operator === '&&') return this.valueOf(node.right);
        return this._join([node.left, node.right]);
      }
      case 'ConditionalExpression':
        return this._join([node.consequent, node.alternate]);
      case 'ObjectExpression':
        return node.properties.length === 1 && node.properties[0].type === 'SpreadElement' ? this.valueOf(node.properties[0].argument) : null;
      case 'ArrayExpression':
        if (node.elements.length === 1 && node.elements[0]?.type === 'SpreadElement') {
          const v = this.valueOf(node.elements[0].argument);
          return v && (v.k === 'seq' || v.k === 'wb') ? v : v?.k === 'stat' ? { k: 'seq', el: { k: 'stat', p: [...v.p, DYN] } } : null;
        }
        return null;
      case 'MemberExpression':
        return this._step(this.valueOf(node.object), this.keyOf(node));
      case 'CallExpression':
        return this._evalCall(node);
      default:
        return null;
    }
  }

  /** Các nhánh rỗng ({}, [], null, '') không mang thông tin; các nhánh còn lại phải giống nhau. */
  _join(nodes) {
    let val = null;
    for (const n of nodes) {
      if (!n || this._isEmptyValue(n)) continue;
      const v = this.valueOf(n);
      if (!v) return null;
      if (val && !sameVal(val, v)) return null;
      val = v;
    }
    return val;
  }

  _isEmptyValue(n) {
    if (n.type === 'Literal') return !n.regex;
    if (n.type === 'ObjectExpression') return n.properties.length === 0;
    if (n.type === 'ArrayExpression') return n.elements.length === 0;
    if (n.type === 'Identifier') return n.name === 'undefined';
    if (n.type === 'LogicalExpression') return this._isEmptyValue(n.left) && this._isEmptyValue(n.right);
    return false;
  }

  _step(v, key) {
    if (!v) return null;
    switch (v.k) {
      case 'vars':
        return key === 'stat_data' ? { k: 'stat', p: [] } : null;
      case 'stat':
      case 'script':
        if (key !== DYN && BUILTIN_PROPS.has(key)) return null;
        return { k: v.k, p: [...v.p, key] };
      case 'seq':
        return key === DYN || /^\d+$/.test(key) ? v.el : null;
      case 'wb':
        return key === DYN || /^\d+$/.test(key) ? { k: 'wbe' } : null;
      case 'pair':
        return key === '1' ? v.v : null;
      case 'wbe':
        return key === 'name' || key === 'comment' ? { k: 'wbname' } : null;
      default:
        return null;
    }
  }

  _walkPath(v, path) {
    let cur = v;
    for (const seg of path || []) cur = this._step(cur, seg);
    return path ? cur : null;
  }

  _elem(v) {
    if (!v) return null;
    if (v.k === 'seq') return v.el;
    if (v.k === 'wb') return { k: 'wbe' };
    if (v.k === 'stat') return { k: 'stat', p: [...v.p, DYN] };
    return null;
  }

  _bindingValue(b) {
    if (b._valDone) return b._val;
    b._valDone = true;
    b._val = null;
    b._val = this._computeBinding(b);
    return b._val;
  }

  _computeBinding(b) {
    if (b.opaque || !b.path) return null;
    if (b.param) return b.writes.length || !b.param.path ? null : this._walkPath(this._paramValue(b.param.fn, b.param.index), b.param.path);
    if (b.iter) {
      if (b.writes.length || !b.iter.of) return null;
      return this._walkPath(this._elem(this.valueOf(b.iter.node)), b.path);
    }
    if (!['let', 'const', 'var'].includes(b.kind)) return null;
    const vals = [];
    const add = (init, path) => {
      if (!init || this._isEmptyValue(init)) return true;
      const v = this._walkPath(this.valueOf(init), path);
      if (!v) return false;
      vals.push(v);
      return true;
    };
    if (!add(b.init, b.path)) return null;
    for (const e of b.extraInits) if (!add(e.init, e.path)) return null;
    for (const w of b.writes) {
      const p = w._parent;
      if (p.type !== 'AssignmentExpression' || p.left !== w || p.operator !== '=') return null;
      if (!add(p.right, [])) return null;
    }
    return vals.length && vals.every((v) => sameVal(v, vals[0])) ? vals[0] : null;
  }

  /** Giá trị truyền vào tham số thứ index của hàm fn — từ callback quen thuộc hoặc từ mọi chỗ gọi. */
  _paramValue(fn, index) {
    if (index < 0) return null;
    const p = fn._parent;
    if (p?.type === 'CallExpression' && p.arguments.includes(fn)) {
      const argIdx = p.arguments.indexOf(fn);
      const callee = p.callee;
      const lo = this.lodashFn(callee);
      if (lo) return LODASH_CB.has(lo) && argIdx === 1 && index === 0 ? this._elem(this.valueOf(p.arguments[0])) : null;
      const api = this.apiName(callee);
      if (api === 'updateWorldbookWith' || api === 'updateLorebookEntriesWith') return argIdx === 1 && index === 0 ? { k: 'wb' } : null;
      if (api === 'updateVariablesWith' && argIdx === 0 && index === 0) {
        const t = this._varScopeType(p.arguments[1]);
        return t === 'script' ? { k: 'script', p: [] } : t === 'message' || t === 'chat' ? { k: 'vars' } : null;
      }
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const name = callee.property.name;
        const base = this.valueOf(callee.object);
        if (ARRAY_CB.has(name) && argIdx === 0) return index === 0 || ((name === 'sort' || name === 'toSorted') && index === 1) ? this._elem(base) : null;
        if (name === 'reduce' && argIdx === 0) return index === 1 ? this._elem(base) : null;
        if (name === 'then' && argIdx === 0) return index === 0 ? base : null;
      }
      const evName = callee.type === 'Identifier' ? callee.name : callee.property?.name;
      if (/^(eventOn|eventMakeFirst|eventMakeLast|eventOnce|on|bind|listen)$/.test(evName || '') && argIdx >= 1) {
        const txt = this.code.slice(p.arguments[0].start, Math.min(p.arguments[0].end, p.arguments[0].start + 120));
        if (/VARIABLE_UPDATE_ENDED|mag_variable_update_ended/.test(txt)) return index <= 1 ? { k: 'vars' } : null;
        if (/VARIABLE_(INITIALIZED|UPDATE_STARTED)|mag_variable_(initialized|update_started)|COMMAND_PARSED|mag_command_parsed/i.test(txt)) return index === 0 ? { k: 'vars' } : null;
      }
      return null;
    }
    // hàm có tên: mọi chỗ dùng phải là lời gọi trực tiếp
    const b = this._fnBinding(fn);
    if (!b || b.writes.length || !b.refs.length) return null;
    let val = null;
    for (const r of b.refs) {
      const call = r._parent;
      if (call?.type !== 'CallExpression' || call.callee !== r) return null;
      if (call.arguments.slice(0, index + 1).some((a) => a.type === 'SpreadElement')) return null;
      const arg = call.arguments[index];
      if (!arg || this._isEmptyValue(arg)) continue;
      const v = this.valueOf(arg);
      if (!v || (val && !sameVal(val, v))) return null;
      val = v;
    }
    return val;
  }

  /** binding mà một hàm được đặt tên (function f(){} / const f = () => …) */
  _fnBinding(fn) {
    if (fn.type === 'FunctionDeclaration') return this.scopeAt(fn._parent).lookup(fn.id?.name);
    const p = fn._parent;
    if (p?.type === 'VariableDeclarator' && p.init === fn && p.id.type === 'Identifier') {
      return this.scopeAt(p._parent).lookup(p.id.name);
    }
    return null;
  }

  /** node hàm mà callee gọi tới (khi biết chắc) */
  calledFn(callee) {
    if (isFn(callee)) return callee;
    if (callee.type !== 'Identifier') return null;
    const b = this.bindingOf(callee);
    if (!b || b.writes.length || b.opaque || b.extraInits.length) return null;
    if (b.fnNode) return b.fnNode;
    return b.init && isFn(b.init) && b.path?.length === 0 ? b.init : null;
  }

  returnsOf(fn) {
    if (fn._returns) return fn._returns;
    const out = [];
    if (fn.body.type !== 'BlockStatement') out.push(fn.body);
    else {
      const stack = [fn.body];
      while (stack.length) {
        const n = stack.pop();
        if (n.type === 'ReturnStatement') {
          out.push(n.argument);
          continue;
        }
        for (const key in n) {
          if (key === 'type' || key.charCodeAt(0) === 95) continue;
          const v = n[key];
          for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string' && !isFn(c)) stack.push(c);
        }
      }
    }
    fn._returns = out;
    return out;
  }

  _evalCall(node) {
    const { callee, arguments: args } = node;
    const lo = this.lodashFn(callee);
    if (lo === 'get') return this._walkPath(this.valueOf(args[0]), this.pathArg(args[1]));
    if (lo === 'values') return this._seqOf(this.valueOf(args[0]), false);
    if (lo === 'entries' || lo === 'toPairs') return this._seqOf(this.valueOf(args[0]), true);
    if (lo && CLONE_FN.has(lo)) return this.valueOf(args[0]);
    if (lo) return null;

    const api = this.apiName(callee);
    if (api) {
      if (api === 'getVariables') {
        const t = this._varScopeType(args[0]);
        return t === 'script' ? { k: 'script', p: [] } : t === 'message' || t === 'chat' ? { k: 'vars' } : null;
      }
      if (api === 'getAllVariables' || api === 'getMvuData') return { k: 'vars' };
      if (GETVAR_FNS.has(api)) {
        const p = this.pathArg(args[0]);
        return p && p[0] === 'stat_data' ? { k: 'stat', p: p.slice(1) } : null;
      }
      if (api === 'getWorldbook' || api === 'getLorebookEntries') return { k: 'wb' };
      return null;
    }

    if (callee.type === 'Identifier' && CLONE_FN.has(callee.name)) return this.valueOf(args[0]);
    if (callee.type === 'MemberExpression' && !callee.computed) {
      const name = callee.property.name;
      const objName = callee.object.type === 'Identifier' ? callee.object.name : '';
      if (objName === 'JSON' && name === 'parse' && args[0]?.type === 'CallExpression') {
        const c = args[0].callee;
        if (c.type === 'MemberExpression' && c.object.name === 'JSON' && c.property.name === 'stringify') return this.valueOf(args[0].arguments[0]);
      }
      if (objName === 'Object' && name === 'values') return this._seqOf(this.valueOf(args[0]), false);
      if (objName === 'Object' && name === 'entries') return this._seqOf(this.valueOf(args[0]), true);
      if (objName === 'Object' && name === 'assign' && args.length === 2 && this._isEmptyValue(args[0])) return this.valueOf(args[1]);
      if (CLONE_FN.has(name)) return this.valueOf(args[0]);
      const base = this.valueOf(callee.object);
      if (base) {
        if (SAME_SEQ.has(name)) return base.k === 'stat' ? { k: 'seq', el: this._elem(base) } : base.k === 'wb' || base.k === 'seq' ? base : null;
        if (name === 'find' || name === 'findLast' || name === 'at' || name === 'pop' || name === 'shift') return this._elem(base);
        if (name === 'catch' || name === 'finally') return base;
        return null;
      }
    }
    const fn = this.calledFn(callee);
    if (fn && !fn.generator) return this._join(this.returnsOf(fn).filter(Boolean));
    return null;
  }

  _seqOf(v, pairs) {
    if (!v || v.k !== 'stat') return null;
    const el = { k: 'stat', p: [...v.p, DYN] };
    return { k: 'seq', el: pairs ? { k: 'pair', v: el } : el };
  }

  /* ---------------- thu thập ---------------- */

  /**
   * Mọi chỗ chạm vào biến MVU:
   * [{ path: string[], pos, len, mode: 'read'|'write'|'delete'|'test', fallback, fn, hasDefault, prefixed }]
   * prefixed=false: getvar('A.B') không có "stat_data." ở đầu.
   */
  varAccesses() {
    if (this._accesses) return this._accesses;
    const out = [];
    const push = (node, path, mode, extra = {}) =>
      out.push({ node, path, pos: node.start, len: Math.min(node.end - node.start, 200), mode, fallback: this._inFallback(node), hasDefault: false, fn: 'member', prefixed: true, ...extra });

    for (const m of this.members) {
      const v = this.valueOf(m);
      if (!v || v.k !== 'stat' || !v.p.length) continue;
      push(m, v.p, this._accessMode(m), { dictKey: true });
    }
    for (const c of this.calls) {
      const { callee, arguments: args } = c;
      const lo = c.type === 'CallExpression' ? this.lodashFn(callee) : null;
      if (lo && ['get', 'has', 'set', 'unset', 'update'].includes(lo) && args.length >= 2) {
        const base = this.valueOf(args[0]);
        const p = base && this.pathArg(args[1]);
        const full = p && this._walkPath(base, p);
        if (full?.k === 'stat' && full.p.length) {
          push(c, full.p, lo === 'get' ? 'read' : lo === 'has' ? 'test' : lo === 'unset' ? 'delete' : 'write', { fn: `_.${lo}`, hasDefault: lo === 'get' && args.length >= 3, value: lo === 'set' ? this.constOf(args[2]) : undefined });
        }
        continue;
      }
      const api = c.type === 'CallExpression' ? this.apiName(callee) : null;
      if (api && (GETVAR_FNS.has(api) || SETVAR_FNS.has(api)) && args.length) {
        const p = this.pathArg(args[0]);
        if (!p || !p.length) continue;
        const isGet = GETVAR_FNS.has(api);
        const opt = args[1];
        const hasDefault = isGet && ((opt?.type === 'ObjectExpression' && opt.properties.some((x) => (x.key?.name || x.key?.value) === 'defaults' || x.type === 'SpreadElement')) || (opt && opt.type !== 'ObjectExpression'));
        const prefixed = p[0] === 'stat_data';
        if (prefixed && p.length === 1) continue;
        push(c, prefixed ? p.slice(1) : p, isGet ? 'read' : api === 'delvar' ? 'delete' : 'write', { fn: api, hasDefault, prefixed, value: !isGet && api.startsWith('set') ? this.constOf(args[1]) : undefined });
      } else if (api === 'setMvuVariable' && args.length >= 3) {
        const p = this.pathArg(args[1]);
        if (p?.length) push(c, p[0] === 'stat_data' ? p.slice(1) : p, 'write', { fn: api, value: this.constOf(args[2]) });
      } else if (api === 'getMvuVariable' && args.length >= 2) {
        const p = this.pathArg(args[1]);
        if (p?.length) push(c, p[0] === 'stat_data' ? p.slice(1) : p, 'read', { fn: api, hasDefault: args.length >= 3 });
      }
    }
    // const { A, B: { C } } = stat
    for (const n of this.nodes) {
      if (n.type !== 'VariableDeclarator' || n.id.type !== 'ObjectPattern' || !n.init) continue;
      const base = this.valueOf(n.init);
      if (base?.k !== 'stat') continue;
      for (const { id, path } of patternNames(n.id)) {
        if (!path?.length) continue;
        const v = this._walkPath(base, path);
        if (v?.k === 'stat') push(id, v.p, 'read', { hasDefault: id._parent?.type === 'AssignmentPattern', fn: 'destructure' });
      }
    }
    // leaf=false: đoạn giữa của một truy cập dài hơn (data['A'] trong data['A']['B'])
    const byNode = new Map(out.map((a) => [a.node, a]));
    for (const a of out) {
      a.leaf = true;
      if (a.mode === 'read' && !a.hasDefault) a.hasDefault = this._hasFallbackValue(a.node);
    }
    for (const a of out) {
      let base = a.node.type === 'MemberExpression' ? a.node.object : a.node.type === 'CallExpression' && a.fn.startsWith('_.') ? a.node.arguments[0] : null;
      while (base?.type === 'ChainExpression') base = base.expression;
      const b = base && byNode.get(base);
      if (b) b.leaf = false;
    }
    out.sort((a, b) => a.pos - b.pos);
    this._accesses = out;
    return out;
  }

  /** x ?? y · x || y → có giá trị dự phòng */
  _hasFallbackValue(node) {
    let n = node;
    let p = n._parent;
    while (p?.type === 'ChainExpression') {
      n = p;
      p = p._parent;
    }
    return p?.type === 'LogicalExpression' && p.operator !== '&&' && p.left === n;
  }

  _accessMode(m) {
    let n = m;
    let p = n._parent;
    while (p?.type === 'ChainExpression') {
      n = p;
      p = p._parent;
    }
    if (p?.type === 'AssignmentExpression' && p.left === n) return 'write';
    if (p?.type === 'UnaryExpression' && p.operator === 'delete') return 'delete';
    if (p?.type === 'BinaryExpression' && p.operator === 'in') return 'test';
    return 'read';
  }

  /**
   * Biểu thức nằm trong chuỗi dự phòng (a ?? b, a || b, x !== undefined ? x : y)? Code cố ý thử nhiều khóa
   * (tương thích bản cũ) thì không coi khóa thiếu là lỗi.
   */
  _inFallback(node) {
    let n = node;
    for (let p = n._parent, i = 0; p && i < 6; n = p, p = p._parent, i++) {
      if (p.type === 'LogicalExpression' && (p.operator === '??' || p.operator === '||')) {
        const other = p.left === n ? p.right : p.left;
        if (!this._isEmptyValue(other)) return true;
      }
      if (p.type === 'ConditionalExpression') return true;
      // gộp nhiều nguồn: Object.assign({}, _.get(d,'cũ'), _.get(d,'mới')) · [d.cũ, d.mới].find(…)
      if (p.type === 'ArrayExpression' && p.elements.length > 1) return true;
      if (p.type === 'CallExpression' && p.arguments.includes(n) && ['assign', 'merge', 'defaults', 'defaultTo', 'concat', 'firstDefined', 'pickFirst'].includes(p.callee.property?.name || p.callee.name)) return true;
      if (['ExpressionStatement', 'VariableDeclarator', 'ReturnStatement', 'BlockStatement', 'IfStatement'].includes(p.type)) return false;
    }
    return false;
  }

  /** [{ path, value, pos, len, alt }] — so sánh một biến MVU với hằng; alt=true khi nằm trong chuỗi a||b. */
  enumComparisons() {
    const out = [];
    const add = (subject, values, node, alt = false) => {
      const v = this.valueOf(subject);
      if (v?.k !== 'stat' || !v.p.length) return;
      for (const { value, at } of values) if (typeof value === 'string' && value !== '') out.push({ path: v.p, value, pos: at.start, len: at.end - at.start, node, alt });
    };
    const inOr = (n) => n._parent?.type === 'LogicalExpression' && n._parent.operator === '||';
    for (const n of this.nodes) {
      if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator)) {
        const l = this.constOf(n.left);
        const r = this.constOf(n.right);
        if (r !== undefined && l === undefined) add(n.left, [{ value: r, at: n.right }], n, inOr(n));
        else if (l !== undefined && r === undefined) add(n.right, [{ value: l, at: n.left }], n, inOr(n));
      } else if (n.type === 'SwitchStatement') {
        add(n.discriminant, n.cases.filter((c) => c.test).map((c) => ({ value: this.constOf(c.test), at: c.test })), n, true);
      } else if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && ['includes', 'has', 'indexOf'].includes(n.callee.property.name) && n.arguments.length >= 1) {
        const list = n.callee.object;
        const vals = list.type === 'ArrayExpression' ? list.elements.filter(Boolean).map((e) => ({ value: this.constOf(e), at: e })) : (this.constList(list) || []).map((value) => ({ value, at: n }));
        if (vals.length) add(n.arguments[0], vals, n, true);
      }
    }
    return out;
  }

  /** Gán hằng vào biến MVU: [{ path, value, pos, len }] */
  literalWrites() {
    const out = [];
    for (const a of this.varAccesses()) {
      if (a.mode !== 'write') continue;
      let value = a.value;
      let node = a.node;
      if (a.fn === 'member') {
        const p = a.node._parent;
        if (p?.type !== 'AssignmentExpression' || p.operator !== '=') continue;
        value = this.constOf(p.right);
        node = p.right;
      }
      if (value !== undefined) out.push({ path: a.path, value, pos: node.start, len: Math.min(node.end - node.start, 200), prefixed: a.prefixed });
    }
    return out;
  }

  /**
   * Tra cứu worldbook: getwi()/getWorldInfo()/activewi() và so sánh entry.name/comment trong script TH.
   * [{ fn, kind: 'title'|'uid'|'regex'|'dynamic'|'prefix', title, book, bookDynamic, awaited, pos, len }]
   */
  worldbookLookups() {
    const out = [];
    const at = (n) => ({ pos: n.start, len: Math.min(n.end - n.start, 200) });
    for (const c of this.calls) {
      if (c.type !== 'CallExpression') continue;
      const api = this.apiName(c.callee);
      if (WI_FNS.has(api)) {
        const args = c.arguments;
        if (!args.length) continue;
        let titleNode = args[0];
        let bookNode = null;
        const second = args[1];
        const secondIsData = !second || second.type === 'ObjectExpression' || typeof this.constOf(second) === 'boolean' || (args.length === 2 && this.valueOf(second) !== null);
        if (!secondIsData) {
          bookNode = args[0];
          titleNode = second;
        }
        const title = this.constOf(titleNode);
        const book = bookNode ? this.constOf(bookNode) : null;
        const ref = { fn: api, node: c, book: typeof book === 'string' ? book : null, bookDynamic: Boolean(bookNode) && book === undefined, awaited: this._isAwaited(c), ...at(c) };
        if (typeof title === 'string') out.push({ ...ref, kind: 'title', title, titleNode });
        else if (typeof title === 'number') out.push({ ...ref, kind: 'uid', title, titleNode });
        else if (titleNode.type === 'Literal' && titleNode.regex) out.push({ ...ref, kind: 'regex', title: `/${titleNode.regex.pattern}/${titleNode.regex.flags}`, titleNode });
        else out.push({ ...ref, kind: 'dynamic', title: null, titleNode, literals: this._possibleTitles(titleNode) });
        continue;
      }
      // ['A','B'].includes(e.name) · SET.has(e.comment) · e.name.startsWith('X') · e.name.includes('X')
      if (c.callee.type === 'MemberExpression' && !c.callee.computed && c.arguments.length === 1) {
        const m = c.callee.property.name;
        if ((m === 'includes' || m === 'has') && this.valueOf(c.arguments[0])?.k === 'wbname') {
          for (const t of this.constList(c.callee.object) || []) if (typeof t === 'string') out.push({ fn: `.${m}(entry.name)`, kind: 'title', title: t, awaited: true, ...at(c) });
        } else if (['startsWith', 'endsWith', 'includes'].includes(m) && this.valueOf(c.callee.object)?.k === 'wbname') {
          const t = this.constOf(c.arguments[0]);
          if (typeof t === 'string' && t) out.push({ fn: `entry.name.${m}`, kind: 'part', how: m, title: t, awaited: true, ...at(c) });
        }
      }
    }
    for (const n of this.nodes) {
      if (n.type !== 'BinaryExpression' || !/^[!=]==?$/.test(n.operator)) continue;
      const [a, b] = this.valueOf(n.left)?.k === 'wbname' ? [n.left, n.right] : this.valueOf(n.right)?.k === 'wbname' ? [n.right, n.left] : [];
      if (!a) continue;
      const t = this.constOf(b);
      if (typeof t === 'string' && t) out.push({ fn: 'entry.name ===', kind: 'title', title: t, awaited: true, ...at(n) });
    }
    return out;
  }

  /** Các tên có thể có của getwi(cond ? 'A' : 'B') / getwi(MAP[x]) */
  _possibleTitles(node, depth = 0) {
    if (!node || depth > 5) return [];
    const c = this.constOf(node);
    if (typeof c === 'string') return [c];
    if (node.type === 'ConditionalExpression') return [...this._possibleTitles(node.consequent, depth + 1), ...this._possibleTitles(node.alternate, depth + 1)];
    if (node.type === 'LogicalExpression') return [...this._possibleTitles(node.left, depth + 1), ...this._possibleTitles(node.right, depth + 1)];
    if (node.type === 'MemberExpression') {
      const obj = this.constObject(node.object);
      if (obj) return obj.properties.filter((p) => p.type === 'Property').map((p) => this.constOf(p.value)).filter((v) => typeof v === 'string');
      const list = this.constList(node.object);
      if (list) return list.filter((v) => typeof v === 'string');
    }
    return [];
  }

  _isAwaited(call) {
    let n = call;
    for (let p = n._parent, i = 0; p && i < 8; n = p, p = p._parent, i++) {
      if (p.type === 'AwaitExpression') return true;
      if (p.type === 'MemberExpression' && p.object === n && ['then', 'catch', 'finally'].includes(p.property.name)) return true;
      if (p.type === 'ReturnStatement' || (p.type === 'ArrowFunctionExpression' && p.body === n)) return true; // trả Promise cho nơi gọi
      if (p.type === 'ArrayExpression' || (p.type === 'CallExpression' && p.callee.type === 'MemberExpression' && p.callee.object.name === 'Promise')) {
        continue; // Promise.all([...]) — xét tiếp phía ngoài
      }
      if (!['ChainExpression', 'ConditionalExpression', 'LogicalExpression', 'SequenceExpression', 'SpreadElement'].includes(p.type)) return false;
    }
    return false;
  }

  /** Khóa cấu hình script (getVariables({type:'script'})) mà code đọc / ghi. */
  scriptConfigKeys() {
    const reads = new Set();
    const writes = new Set();
    let dynamic = false;
    let used = false;
    for (const m of this.members) {
      const v = this.valueOf(m);
      if (v?.k !== 'script' || v.p.length !== 1) continue;
      if (v.p[0] === DYN) dynamic = true;
      else (this._accessMode(m) === 'write' ? writes : reads).add(v.p[0]);
    }
    for (const c of this.calls) {
      if (c.type !== 'CallExpression') continue;
      const lo = this.lodashFn(c.callee);
      if (lo && c.arguments.length && this.valueOf(c.arguments[0])?.k === 'script') {
        const p = lo === 'get' || lo === 'has' || lo === 'set' ? this.pathArg(c.arguments[1]) : null;
        if (p && p[0] !== DYN) (lo === 'set' ? writes : reads).add(p[0]);
        else dynamic = true;
      }
      const api = this.apiName(c.callee);
      if (['getVariables', 'insertOrAssignVariables', 'insertVariables', 'replaceVariables', 'updateVariablesWith'].includes(api)) {
        const optNode = api === 'getVariables' ? c.arguments[0] : c.arguments[1];
        if (this._varScopeType(optNode) !== 'script' || !optNode) continue;
        used = true;
        if (api !== 'getVariables') {
          const obj = this.constObject(c.arguments[0]);
          if (!obj) dynamic = dynamic || api !== 'updateVariablesWith';
          else for (const p of obj.properties) if (p.type === 'Property') writes.add(p.computed ? String(this.constOf(p.key) ?? DYN) : String(p.key.name ?? p.key.value));
        }
      }
    }
    // const { a, b } = getVariables({ type: 'script' })
    for (const n of this.nodes) {
      if (n.type === 'VariableDeclarator' && n.id.type === 'ObjectPattern' && n.init && this.valueOf(n.init)?.k === 'script') {
        for (const { path } of patternNames(n.id)) if (path?.[0] && path[0] !== DYN) reads.add(path[0]);
      }
    }
    return { used, reads, writes, dynamic };
  }

  /** Tên nút script lắng nghe bằng chuỗi hằng: getButtonEvent('X') */
  buttonNames() {
    const out = new Set();
    for (const c of this.calls) {
      if (c.type === 'CallExpression' && this.apiName(c.callee) === 'getButtonEvent') {
        const v = this.constOf(c.arguments[0]);
        if (typeof v === 'string') out.add(v);
      }
    }
    return out;
  }

  /** Mọi chuỗi trong code (đã giải mã \uXXXX) kèm node. */
  strings() {
    if (this._strings) return this._strings;
    const out = [];
    for (const n of this.nodes) {
      if (n.type === 'Literal' && typeof n.value === 'string') out.push({ value: n.value, node: n });
      else if (n.type === 'TemplateLiteral') for (const q of n.quasis) if (q.value.cooked) out.push({ value: q.value.cooked, node: q, template: n });
    }
    this._strings = out;
    return out;
  }

  /**
   * Toán tử JS bị công cụ dịch gộp vào tên khóa: act['id in done'] (đúng ra act['id'] in done).
   * [{ pos, len, text, fixed, start, end }]
   */
  brokenOperators() {
    const out = [];
    for (const m of this.members) {
      if (!m.computed || m.property.type !== 'Literal' || typeof m.property.value !== 'string') continue;
      const raw = m.property.value;
      const mm = raw.match(/^([\p{L}_$][\p{L}\p{N}_$]*)\s+(in|instanceof)\s+([\p{L}_$][\p{L}\p{N}_$.]*)$/u) || raw.match(/^([\p{L}_$][\p{L}\p{N}_$]*)\s*(===?|!==?|&&|\|\||\?\?|>=?|<=?)\s*(.+)$/u);
      if (!mm) continue;
      const [, left, op, right] = mm;
      // vế phải của in/instanceof phải là tên đang tồn tại trong phạm vi → chắc chắn là code, không phải tên khóa
      if (/^in/.test(op) && !this.scopeAt(m).lookup(right.split('.')[0]) && !/^[A-Z]/.test(right)) continue;
      const obj = this.code.slice(m.object.start, m.object.end);
      const key = /^[A-Za-z_$][\w$]*$/.test(left) ? `.${left}` : `['${left}']`;
      const fixed = `(${obj}${key} ${op} ${right})`;
      out.push({ pos: m.start, len: m.end - m.start, start: m.start, end: m.end, text: this.code.slice(m.start, m.end), fixed });
    }
    return out;
  }

  /** `this` trong arrow function ở cấp module (không có `this` hữu ích bao ngoài). */
  arrowThis() {
    const out = [];
    for (const n of this.nodes) {
      if (n.type !== 'ThisExpression') continue;
      let p = n._parent;
      let arrow = null;
      let bound = false;
      while (p) {
        if (p.type === 'ArrowFunctionExpression') arrow = arrow || p;
        else if (p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' || p.type === 'PropertyDefinition' || p.type === 'StaticBlock') {
          bound = true;
          break;
        }
        p = p._parent;
      }
      if (arrow && !bound) out.push({ pos: n.start, len: 4, node: n });
    }
    return out;
  }

  /* ---------------- hình dạng object (hạng mục 6b) ---------------- */

  /** { keys:Set, open } — open: có khóa không liệt kê được. null: không phải object biết chắc. */
  shapeOf(node, depth = 0) {
    if (!node || depth > 8) return null;
    switch (node.type) {
      case 'ObjectExpression': {
        const keys = new Set();
        let open = false;
        for (const p of node.properties) {
          if (p.type === 'SpreadElement') {
            const s = this.shapeOf(p.argument, depth + 1);
            if (!s || s.open) open = true;
            else s.keys.forEach((k) => keys.add(k));
          } else if (p.computed) {
            const k = this.constOf(p.key);
            if (k === undefined) open = true;
            else keys.add(String(k));
          } else keys.add(String(p.key.name ?? p.key.value));
        }
        return { keys, open };
      }
      case 'AwaitExpression':
        return this.shapeOf(node.argument, depth + 1);
      case 'ChainExpression':
        return this.shapeOf(node.expression, depth + 1);
      case 'Identifier': {
        const b = this.bindingOf(node);
        return b ? this._bindingShape(b, depth + 1) : null;
      }
      case 'CallExpression': {
        const fn = this.calledFn(node.callee);
        if (!fn || fn.generator) return null;
        return this._unionShapes(this.returnsOf(fn).filter((r) => r && !this._isNullish(r)), depth + 1);
      }
      case 'LogicalExpression':
      case 'ConditionalExpression': {
        const list = node.type === 'LogicalExpression' ? [node.left, node.right] : [node.consequent, node.alternate];
        return this._unionShapes(list.filter((n) => !this._isNullish(n)), depth + 1);
      }
      default:
        return null;
    }
  }

  _isNullish(n) {
    return (n.type === 'Literal' && !n.regex) || (n.type === 'Identifier' && n.name === 'undefined') || (n.type === 'UnaryExpression' && n.operator === 'void');
  }

  _unionShapes(nodes, depth) {
    if (!nodes.length) return null;
    const keys = new Set();
    let open = false;
    for (const n of nodes) {
      const s = this.shapeOf(n, depth);
      if (!s) return null;
      s.keys.forEach((k) => keys.add(k));
      open = open || s.open;
    }
    return { keys, open };
  }

  _bindingShape(b, depth) {
    if (b._shapeDone) return b._shape;
    b._shapeDone = true;
    b._shape = null;
    let base = null;
    if (b.param) {
      if (b.param.path?.length !== 0 || b.writes.length) return null;
      const f = this._fnBinding(b.param.fn);
      if (!f || f.writes.length || !f.refs.length || f.opaque) return null;
      const args = [];
      for (const r of f.refs) {
        const call = r._parent;
        if (call?.type !== 'CallExpression' || call.callee !== r) return null;
        if (call.arguments.slice(0, b.param.index + 1).some((a) => a.type === 'SpreadElement')) return null;
        const a = call.arguments[b.param.index];
        if (a && !this._isNullish(a)) args.push(a);
      }
      base = this._unionShapes(args, depth);
    } else if (['const', 'let', 'var'].includes(b.kind) && b.path?.length === 0 && !b.extraInits.length && !b.opaque && !b.iter) {
      const inits = [b.init, ...b.writes.map((w) => (w._parent.type === 'AssignmentExpression' && w._parent.operator === '=' ? w._parent.right : undefined))];
      if (inits.some((x) => x === undefined)) return null;
      base = this._unionShapes(inits.filter((x) => x && !this._isNullish(x)), depth);
    }
    if (!base) return null;
    const shape = { keys: new Set(base.keys), open: base.open };
    // khóa được thêm sau khi tạo + object bị đưa ra ngoài tầm theo dõi
    for (const r of b.refs) {
      const p = r._parent;
      if (p.type === 'MemberExpression' && p.object === r) {
        if (this._accessMode(p) === 'write') {
          const k = this.keyOf(p);
          if (k === DYN) shape.open = true;
          else shape.keys.add(k);
        }
      } else if (p.type === 'CallExpression' && p.arguments.includes(r)) {
        const fn = this.calledFn(p.callee);
        const idx = p.arguments.indexOf(r);
        const target = fn?.params[idx];
        const pb = target?.type === 'Identifier' ? fn._scope.vars.get(target.name) : null;
        if (!pb) {
          const lo = this.lodashFn(p.callee);
          const name = p.callee.type === 'MemberExpression' ? p.callee.property.name : p.callee.name;
          const readOnly = (lo && !['set', 'assign', 'merge', 'defaults', 'unset', 'update'].includes(lo)) || ['stringify', 'keys', 'values', 'entries', 'log', 'warn', 'error', 'push', 'cloneDeep', 'structuredClone', 'freeze', 'resolve'].includes(name);
          if (!readOnly) shape.open = true;
        } else {
          // hàm nội bộ: thêm khóa mà hàm đó gán vào tham số
          for (const pr of pb.refs) {
            const pp = pr._parent;
            if (pp.type === 'MemberExpression' && pp.object === pr) {
              if (this._accessMode(pp) === 'write') {
                const k = this.keyOf(pp);
                if (k === DYN) shape.open = true;
                else shape.keys.add(k);
              }
            } else if (pp.type === 'CallExpression' && pp.arguments.includes(pr)) shape.open = shape.open || !/^(stringify|keys|values|entries|log|warn|error)$/.test(pp.callee.property?.name || '');
          }
        }
      }
    }
    b._shape = shape;
    return shape;
  }

  /**
   * Chỗ đọc khóa mà nơi tạo object không hề có: plan['Đến từ'] trong khi hàm trả { 'Từ': … }.
   * Chỉ trả về khi object đã biết hết khóa. [{ key, keys, unread, pos, len, guarded, objText }]
   */
  shapeMismatches() {
    const out = [];
    const groups = new Map();
    for (const m of this.members) {
      if (m.object.type !== 'Identifier' && m.object.type !== 'CallExpression') continue;
      const key = this.keyOf(m);
      if (key === DYN || BUILTIN_PROPS.has(key)) continue;
      const mode = this._accessMode(m);
      const s = this.shapeOf(m.object);
      if (!s || s.open || !s.keys.size) continue;
      const sig = [...s.keys].sort().join('\u0001');
      if (!groups.has(sig)) groups.set(sig, { keys: s.keys, read: new Set(), misses: [] });
      const g = groups.get(sig);
      if (mode === 'read') g.read.add(key);
      if (mode === 'read' && !s.keys.has(key)) g.misses.push({ key, node: m });
    }
    for (const g of groups.values()) {
      if (!g.misses.length) continue;
      const unread = [...g.keys].filter((k) => !g.read.has(k));
      for (const { key, node } of g.misses) {
        out.push({ key, keys: [...g.keys], unread, pos: node.start, len: node.end - node.start, guarded: this._isGuarded(node), objText: this.code.slice(node.object.start, Math.min(node.object.end, node.object.start + 60)) });
      }
    }
    return out;
  }

  _isGuarded(node) {
    if (node.optional) return true;
    let n = node;
    for (let p = n._parent, i = 0; p && i < 4; n = p, p = p._parent, i++) {
      if (p.type === 'LogicalExpression' || (p.type === 'ConditionalExpression' && p.test === n) || (p.type === 'IfStatement' && p.test === n)) return true;
      if (p.type === 'UnaryExpression' || p.type === 'ChainExpression' || p.type === 'BinaryExpression') {
        if (p.type === 'BinaryExpression' && /null|undefined/.test(this.code.slice(p.start, p.end))) return true;
        continue;
      }
      return p.type === 'CallExpression' && p.callee.name === 'Boolean';
    }
    return false;
  }

  /* ---------------- code lồng trong chuỗi ---------------- */

  /**
   * Chuỗi được CHẠY như code: new Function(CODE), eval(CODE), script.textContent = CODE, Blob JS.
   * [{ code, pos, name, sourceType }]
   */
  nestedCode() {
    const out = [];
    const seen = new Set();
    const add = (node, sourceType) => {
      const src = this._stringSource(node);
      if (!src || seen.has(src.node)) return;
      seen.add(src.node);
      if (src.value.trim().length > 20) out.push({ code: src.value, pos: src.node.start, node: src.node, name: src.name, sourceType });
    };
    const runners = new Map(); // hàm nội bộ nhận code qua tham số: runInPage(code)
    for (const c of this.calls) {
      const cal = c.callee;
      const name = cal.type === 'Identifier' ? cal.name : cal.type === 'MemberExpression' && !cal.computed ? cal.property.name : null;
      if ((name === 'Function' || name === 'AsyncFunction' || name === 'eval') && c.arguments.length) {
        const arg = c.arguments[c.arguments.length - 1];
        add(arg, 'script');
        const b = arg.type === 'Identifier' ? this.bindingOf(arg) : null;
        if (b?.param) runners.set(b.param.fn, b.param.index);
      }
      if (name === 'Blob' && c.arguments[1] && /javascript/.test(this.code.slice(c.arguments[1].start, c.arguments[1].end)) && c.arguments[0]?.type === 'ArrayExpression') {
        for (const e of c.arguments[0].elements) if (e) add(e, 'script');
      }
    }
    for (const [fn, index] of runners) {
      const b = this._fnBinding(fn);
      const callsTo = (nameOrBinding) =>
        this.calls.filter((c) => (nameOrBinding && c.callee.type === 'Identifier' && this.bindingOf(c.callee) === nameOrBinding) || (c.callee.type === 'MemberExpression' && !c.callee.computed && fn.id && c.callee.property.name === fn.id.name));
      for (const c of callsTo(b)) if (c.arguments[index]) add(c.arguments[index], 'script');
    }
    for (const n of this.nodes) {
      if (n.type !== 'AssignmentExpression' || n.left.type !== 'MemberExpression') continue;
      if (!['textContent', 'text', 'innerHTML', 'innerText'].includes(n.left.property.name)) continue;
      const o = n.left.object;
      const b = o.type === 'Identifier' ? this.bindingOf(o) : null;
      if (b?.init && /createElement\(\s*['"`]script['"`]\s*\)/.test(this.code.slice(b.init.start, b.init.end))) add(n.right, 'script');
    }
    return out;
  }

  /** Chuỗi hằng đứng sau node: literal, hằng, hoặc PREFIX + CODE (lấy phần dài nhất). */
  _stringSource(node, name = null, depth = 0) {
    if (!node || depth > 6) return null;
    if (node.type === 'Literal' && typeof node.value === 'string') return { value: node.value, node, name };
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return { value: node.quasis[0].value.cooked ?? '', node, name };
    if (node.type === 'Identifier') {
      const b = this.bindingOf(node);
      return b?.init && !b.writes.length && b.path?.length === 0 ? this._stringSource(b.init, node.name, depth + 1) : null;
    }
    return null;
  }

  /** Code đã nén (thư viện đóng gói): phần lớn cú pháp nằm trên các dòng rất dài. */
  isMinified() {
    if (this._min !== undefined) return this._min;
    const lines = lineIndex(this.code).starts;
    let long = 0;
    let li = 0;
    let count = 0;
    for (const n of this.nodes) {
      // nodes theo thứ tự duyệt gần đúng tăng dần; dò lại từ đầu khi lùi
      if (li > 0 && n.start < lines[li]) li = 0;
      while (li + 1 < lines.length && lines[li + 1] <= n.start) li++;
      const len = (lines[li + 1] ?? this.code.length) - lines[li];
      // dòng dài vì chứa một chuỗi dài (base64, HTML) không tính là nén: chỉ đếm node code
      if (len > 1500 && n.type !== 'Literal') long++;
      if (n.type !== 'Literal') count++;
    }
    this._min = count > 400 && long / count > 0.6;
    return this._min;
  }

  text(node, max = 120) {
    const s = this.code.slice(node.start, Math.min(node.end, node.start + max));
    return node.end - node.start > max ? `${s}…` : s;
  }
}

/** Phân tích một đoạn code; analysis=null khi có lỗi cú pháp. */
export function analyzeJs(code, opts = {}) {
  const src = String(code ?? '');
  const { ast, error } = parseJs(src, opts);
  return { code: src, error, js: ast ? new JsAnalysis(src, { ast, ejs: opts.ejs }) : null };
}

/* ------------------------------------------------------------------ */
/* EJS → JS giữ nguyên vị trí                                           */
/* ------------------------------------------------------------------ */

/**
 * Đổi nội dung entry EJS thành JS có CÙNG độ dài: chữ ngoài thẻ thành khoảng trắng, thẻ thành cú pháp JS.
 * Vị trí trong AST = vị trí trong entry, nên lỗi chỉ được đúng ký tự.
 */
export function ejsToInplaceJs(content) {
  const src = String(content ?? '');
  const out = new Array(src.length);
  const blank = (from, to) => {
    for (let i = from; i < to; i++) out[i] = src[i] === '\n' ? '\n' : ' ';
  };
  let pos = 0;
  while (pos < src.length) {
    let open = src.indexOf('<%', pos);
    while (open !== -1 && src[open + 2] === '%') open = src.indexOf('<%', open + 3);
    const textEnd = open === -1 ? src.length : open;
    blank(pos, textEnd);
    if (open === -1) break;
    const flag = '_=-#'.includes(src[open + 2]) ? src[open + 2] : '';
    // chữ thật (không chỉ khoảng trắng bị cắt bởi _%>) tương đương một câu lệnh in ra
    if (/\S/.test(src.slice(pos, textEnd)) && textEnd > pos) {
      let k = pos;
      while (k < textEnd && src[k] === '\n') k++;
      out[k] = ';';
    }
    const bodyStart = open + 2 + (flag ? 1 : 0);
    let close = src.indexOf('%>', bodyStart);
    if (close === -1) {
      blank(open, src.length);
      break;
    }
    let jsEnd = close;
    if ((src[close - 1] === '_' || src[close - 1] === '-') && close - 1 >= bodyStart) jsEnd = close - 1;
    blank(open, bodyStart);
    if (flag === '#') blank(bodyStart, close + 2);
    else {
      let body = src.slice(bodyStart, jsEnd);
      const output = flag === '=' || flag === '-';
      if (output) {
        out[open] = ';';
        out[open + 2] = '(';
        if (!body.trim()) body = `0${body.slice(1)}`;
        // ghi chú // ở cuối thẻ in sẽ nuốt mất ")" → bỏ ghi chú
        body = body.replace(/\/\/[^\n'"`]*$/, (m) => ' '.repeat(m.length));
      }
      for (let i = 0; i < body.length; i++) out[bodyStart + i] = body[i];
      blank(jsEnd, close + 2);
      if (output) {
        out[close] = ')';
        out[close + 1] = ';';
      } else out[close] = '\u2028'; // kết thúc ghi chú // ở cuối thẻ
    }
    pos = close + 2;
  }
  return out.join('');
}

/** Bỏ khối decorator @@… ở đầu entry nhưng giữ nguyên vị trí. */
export function blankHeader(content, bodyStartLine) {
  const src = String(content ?? '');
  let idx = 0;
  for (let l = 1; l < bodyStartLine; l++) {
    const nl = src.indexOf('\n', idx);
    if (nl === -1) return src.replace(/[^\n]/g, ' ');
    idx = nl + 1;
  }
  return src.slice(0, idx).replace(/[^\n]/g, ' ') + src.slice(idx);
}
