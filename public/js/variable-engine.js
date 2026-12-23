/**
 * MVU + Zod 4 + EJS (ST-Prompt-Template) + Keyword Trigger Simulation Engine
 *
 * Behaviour mirrors the real runtimes as closely as possible:
 *  - MagVarUpdate 4.8.x: reads EVERY lorebook entry whose comment contains "[initvar]"
 *    (case-insensitive), unwraps <initvar>/```fences```, parses YAML and deep-merges them;
 *    JSONPatch ops: replace | delta | insert (alias add) | remove | move (path ?? to);
 *    tags <JSONPatch> / <json_patch>; legacy _.set/_.add/_.insert/_.remove commands.
 *  - ST-Prompt-Template: getvar(path, { defaults }), setvar(path, value, flags|options),
 *    print(), await getwi(title) / getwi(book, title) / getwi(title, data), activewi(), decorators.
 */

import { thScriptList } from './th-scripts.js';
import {
  deepClone,
  getByPath,
  setByPath,
  deleteByPath,
  hasPath,
  flattenPaths,
  splitPath,
  createMiniLodash,
  escapeHtml,
  estimateTokens,
} from './utils.js';
import { parseInitvarYaml } from './yaml-parser.js';
import { parseSchemaFromScripts, resolveSchemaPath } from './schema-parser.js';
import { compileEjs, parseDecoratorHeader, lintEjsEntryCached, isEjsContent, extractVarRefs } from './ejs-lint.js';
import { maskNonCode, findMatching, splitTopLevel, parseLiteral, fuzzyKey } from './js-scan.js';

/* ================================================================== */
/* [initvar]                                                           */
/* ================================================================== */

const isInitvarComment = (comment) => String(comment || '').toLowerCase().includes('[initvar]');

/**
 * All [initvar] sources, in the order MVU reads them.
 */
export function findInitvarSources(cardState) {
  const entries = cardState?.data?.character_book?.entries || [];
  const sources = entries.filter((e) => isInitvarComment(e.comment));
  // Entries that LOOK like initvar but MVU will never read (comment lacks "[initvar]")
  const looksLikeYaml = (txt) => /^\s*(?:<initvar>|```ya?ml|[\p{L}_$"'][^\n:]*:\s*(?:$|\S))/u.test(String(txt || ''));
  const lookalikes = entries.filter(
    (e) =>
      !isInitvarComment(e.comment) &&
      (/^\s*<initvar>/i.test(e.content || '') || (/init\s*_?var/i.test(e.comment || '') && looksLikeYaml(e.content)))
  );
  return { sources, lookalikes };
}

/** Backwards compatible single-source accessor */
export function findInitvarSource(cardState) {
  const { sources } = findInitvarSources(cardState);
  if (sources.length) {
    return { source: 'worldbook', entry: sources[0], raw: sources[0].content || '', enabledWarning: Boolean(sources[0].enabled) };
  }
  const firstMes = cardState?.data?.first_mes || '';
  if (/<initvar>[\s\S]*?<\/initvar>/i.test(firstMes)) {
    return { source: 'first_mes', entry: null, raw: firstMes, enabledWarning: false };
  }
  return { source: 'none', entry: null, raw: '', enabledWarning: false };
}

function deepMerge(target, src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return target;
  for (const [k, v] of Object.entries(src)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      deepMerge(target[k], v);
    } else {
      target[k] = deepClone(v);
    }
  }
  return target;
}

/**
 * Parse every [initvar] source and produce initial stat_data + diagnostics.
 * Each warning/error carries `entryId` so the UI can jump to the right entry.
 */
export function initializeVariablesFromCard(cardState) {
  const { sources, lookalikes } = findInitvarSources(cardState);
  const warnings = [];
  const errors = [];
  let statData = {};
  const used = [];

  for (const e of lookalikes) {
    warnings.push({
      type: 'INITVAR_NOT_DETECTED',
      severity: 'BLOCKER',
      entryId: e.id,
      message: `Entry "${e.comment}" trông giống biến khởi tạo nhưng comment không chứa "[initvar]" — MVU sẽ KHÔNG đọc entry này.`,
    });
  }

  for (const e of sources) {
    used.push({ id: e.id, comment: e.comment, enabled: e.enabled });
    if (e.enabled) {
      warnings.push({
        type: 'INITVAR_ENABLED',
        severity: 'MAJOR',
        entryId: e.id,
        message: `Entry "${e.comment}" đang bật (enabled: true)! Phải đặt enabled: false, nếu không nguyên khối YAML sẽ bị bơm vào prompt mỗi lượt.`,
      });
    }
    if (!String(e.content || '').trim()) {
      warnings.push({ type: 'INITVAR_EMPTY', severity: 'MAJOR', entryId: e.id, message: `Entry "${e.comment}" rỗng.` });
      continue;
    }
    const parsed = parseInitvarYaml(e.content);
    for (const w of parsed.warnings) warnings.push({ ...w, entryId: e.id });
    for (const er of parsed.errors) errors.push({ ...er, entryId: e.id });
    let data = parsed.data || {};
    if (data && typeof data === 'object' && Object.keys(data).length === 1 && 'stat_data' in data) {
      warnings.push({
        type: 'INITVAR_STAT_DATA_WRAPPER',
        severity: 'MAJOR',
        entryId: e.id,
        message: `Entry "${e.comment}" bọc toàn bộ biến trong khóa "stat_data:" — MVU đã tự đặt [initvar] vào stat_data nên dữ liệu sẽ thành stat_data.stat_data.*. Bỏ tầng "stat_data:" ngoài cùng.`,
      });
      data = data.stat_data || {};
    }
    deepMerge(statData, data);
  }

  if (!sources.length) {
    const firstMes = cardState?.data?.first_mes || '';
    if (/<initvar>[\s\S]*?<\/initvar>/i.test(firstMes)) {
      const parsed = parseInitvarYaml(firstMes);
      for (const w of parsed.warnings) warnings.push({ ...w, entryId: null });
      for (const er of parsed.errors) errors.push({ ...er, entryId: null });
      statData = parsed.data || {};
      return {
        source: 'first_mes',
        entryId: null,
        entryComment: 'first_mes <initvar>',
        sources: [],
        statData,
        warnings,
        errors,
      };
    }
    warnings.push({ type: 'INITVAR_MISSING', severity: 'MINOR', entryId: null, message: 'Không tìm thấy entry [initvar] trong Worldbook hoặc <initvar> trong first_mes.' });
    return { source: 'none', entryId: null, entryComment: null, sources: [], statData: {}, warnings, errors };
  }

  return {
    source: 'worldbook',
    entryId: sources[0].id,
    entryComment: sources.map((s) => s.comment).join(' + '),
    sources: used,
    statData,
    warnings,
    errors,
  };
}

/* ================================================================== */
/* Zod schema                                                          */
/* ================================================================== */

/**
 * Inspect TavernHelper scripts: full-path schema tree + rule violations from
 * card/Hướng dẫn MVU_ZOD.md and the MVU Zod 4 reference.
 */
export function inspectZodSchemas(cardState) {
  const scripts = thScriptList(cardState?.data?.extensions?.tavern_helper?.scripts || []);
  const tree = parseSchemaFromScripts(scripts);
  const schemaScripts = scripts.filter((s) => /registerMvuSchema|z\.object|z\.record/i.test(s.content || ''));
  const keys = new Set();
  const recordKeys = new Set();
  const enums = new Map();
  const issues = [];
  let hasRecordAnywhere = false;

  const push = (severity, script, rule, message, suggestion) =>
    issues.push({ severity, scriptId: script.id, scriptName: script.name || 'Unnamed Script', rule, message, suggestion });

  for (const script of schemaScripts) {
    const code = script.content || '';
    const masked = maskNonCode(code);

    if (/z\s*\.\s*coerce\s*\.\s*boolean\s*\(/.test(masked)) {
      push('MAJOR', script, 'ZOD_COERCE_BOOL', 'Dùng z.coerce.boolean() bị cấm: Boolean("false") === true nên chuỗi "false" AI viết ra bị đảo thành true.', "Dùng z.boolean() hoặc z.preprocess(v => v === 'false' ? false : v === 'true' ? true : v, z.boolean()).");
    }
    if (/\.\s*strict\s*\(\s*\)/.test(masked)) {
      push('MAJOR', script, 'ZOD_STRICT', 'Dùng .strict() — không tồn tại/không được hỗ trợ trong MVU Zod, làm gãy schema.', 'Xóa .strict().');
    }
    if (/\.\s*passthrough\s*\(\s*\)/.test(masked)) {
      push('MAJOR', script, 'ZOD_PASSTHROUGH', 'Dùng .passthrough() — không được hỗ trợ trong MVU Zod và làm rò khóa rác AI tự bịa vào stat_data.', 'Xóa .passthrough(); khai báo khóa cần thiết hoặc dùng z.record().');
    }
    if (/\bimport\s+(?:\{[^}]*\bz\b[^}]*\}|z|\*\s+as\s+z)\s+from\s+['"][^'"]*zod/.test(code) || /\bimport\s+_\s+from\s+['"]lodash/.test(code)) {
      push('MAJOR', script, 'ZOD_IMPORT', 'Tự import z (zod) hoặc _ (lodash) — MVU đã cung cấp sẵn toàn cục, import lại sẽ gây xung đột.', "Chỉ import registerMvuSchema từ 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js'.");
    }
    if (/\.\s*transform\s*\(\s*(?:async\s*)?\(\s*[\p{L}_$][\p{L}\p{N}_$]*\s*,\s*[\p{L}_$][\p{L}\p{N}_$]*\s*\)\s*=>/u.test(masked)) {
      push('MAJOR', script, 'ZOD_TRANSFORM_CTX', 'z.transform nhận 2 tham số (value, ctx) — trong MVU Zod transform chỉ nhận 1 tham số.', 'Viết .transform(v => …) với đúng một tham số.');
    }
    if (/\.\s*default\s*\(/.test(masked)) {
      push('MINOR', script, 'ZOD_DEFAULT', 'Dùng .default(...) — MVU ZOD khuyến nghị .prefault(...) để giá trị mặc định đi qua transform/validate.', 'Đổi .default(x) thành .prefault(x).');
    }
    if (/z\s*\.\s*(?:coerce\s*\.\s*)?number\s*\(\s*\)\s*\.\s*(?:min|max)\s*\(/.test(masked)) {
      push('MINOR', script, 'ZOD_MINMAX', 'Giới hạn số bằng .min()/.max() — giá trị vượt ngưỡng sẽ bị LOẠI BỎ thay vì được sửa.', 'Dùng .transform(v => _.clamp(v, min, max)).');
    }
    if (/export\s+const\s+Schema\b/.test(masked) && !/registerMvuSchema\s*\(/.test(masked)) {
      push('MAJOR', script, 'ZOD_NOT_REGISTERED', 'Có khai báo Schema nhưng không gọi registerMvuSchema(Schema) — MVU sẽ không dùng schema này.', 'Thêm $(() => { registerMvuSchema(Schema); });');
    }
    if (/z\.record\s*\(/.test(code)) hasRecordAnywhere = true;
  }

  // Legacy leaf-key view (fallback when the tree cannot be built)
  for (const script of schemaScripts) {
    const code = script.content || '';
    const keyRe = /(?:['"`]([^'"`\n]+)['"`]|([\p{L}_$][\p{L}\p{N}_$]*))\s*:\s*(z\.[\w.]+|[\p{L}_$][\p{L}\p{N}_$]*\s*\()/gu;
    let m;
    while ((m = keyRe.exec(code)) !== null) {
      const k = m[1] || m[2];
      if (!k) continue;
      keys.add(k);
      if ((m[3] || '').startsWith('z.record')) recordKeys.add(k);
    }
    const enumRe = /(?:['"`]([^'"`\n]+)['"`]|([\p{L}_$][\p{L}\p{N}_$]*))\s*:\s*z\.enum\s*\(\s*\[([^\]]+)\]/gu;
    while ((m = enumRe.exec(code)) !== null) {
      const k = m[1] || m[2];
      const vals = [...m[3].matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]);
      if (k && vals.length) enums.set(k, vals);
    }
  }

  return {
    hasSchema: schemaScripts.length > 0,
    runtime: Boolean(tree.runtime),
    rootScriptId: tree.rootScriptId,
    tree: tree.root,
    treeConfident: Boolean(tree.root && tree.confident),
    rootScriptName: tree.rootScriptName,
    hasRecordAnywhere,
    recordKeys,
    scriptCount: schemaScripts.length,
    keys,
    enums,
    issues,
  };
}

/* ================================================================== */
/* [mvu_update] rules                                                  */
/* ================================================================== */

/**
 * Scan rule entries/scripts for JSONPatch paths and hardcoded values.
 * Returns { paths:Set(dot), pathRefs:[{path, value, op, entryId, comment}], badStatDataPrefix, ruleEntries }
 */
export function extractMvuRulePaths(cardState) {
  const entries = cardState?.data?.character_book?.entries || [];
  const scripts = thScriptList(cardState?.data?.extensions?.tavern_helper?.scripts || []);
  const ruleEntries = entries.filter((e) => {
    const c = (e.comment || '').toLowerCase();
    const body = e.content || '';
    return (
      c.includes('mvu_update') ||
      c.includes('[mvu') ||
      /<\s*json_?patch\s*>|<UpdateVariable>/i.test(body) ||
      /"op"\s*:\s*"(?:replace|delta|insert|add|remove|move)"/.test(body)
    );
  });

  const paths = new Set();
  const pathRefs = [];
  const badStatDataPrefix = [];

  const scan = (body, owner) => {
    let m;
    // cú pháp cũ: _.set('Nhân vật.HP', 10, 12); // lý do
    for (m of body.matchAll(/_\.(set|add|insert|assign|remove|unset|delete)\s*\(\s*(['"])([^'"\n]+)\2(?:\s*,\s*([^\n]*?))?\)\s*;?/g)) {
      const dot = m[3].replace(/^stat_data\./, '');
      if (isPlaceholderPath(dot)) continue;
      paths.add(dot);
      const lit = m[1] === 'set' && m[4] ? parseLiteral(splitTopLevel(m[4]).pop()?.text?.trim() || '') : null;
      pathRefs.push({ ...owner, path: dot, segs: splitPath(dot), op: m[1] === 'set' ? 'replace' : m[1], value: lit?.ok ? lit.value : undefined, pos: m.index, len: m[0].length });
    }
    const opRe = /\{[^{}]*?"op"\s*:\s*"([a-zA-Z]+)"[^{}]*?\}/g;
    while ((m = opRe.exec(body)) !== null) {
      const objText = m[0];
      const pm = objText.match(/"(?:path|to)"\s*:\s*"(\/[^"]*)"/);
      if (!pm) continue;
      const p = pm[1];
      if (isPlaceholderPath(p)) continue;
      const pos = m.index + objText.indexOf(pm[0]);
      if (p === '/stat_data' || p.startsWith('/stat_data/')) badStatDataPrefix.push({ ...owner, path: p, pos, len: pm[0].length });
      const dot = jsonPointerToDot(p);
      if (!dot) continue;
      paths.add(dot);
      let value;
      const vm = objText.match(/"value"\s*:\s*("(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?|true|false|null)/);
      if (vm) {
        try {
          value = JSON.parse(vm[1]);
        } catch {
          value = undefined;
        }
      }
      pathRefs.push({ ...owner, path: dot, segs: pointerSegs(p), op: m[1], value, pos: vm && value !== undefined && typeof value === 'string' ? m.index + objText.indexOf(vm[0]) : pos, len: (vm && typeof value === 'string' ? vm[0] : pm[0]).length });
    }
  };

  for (const e of ruleEntries) scan(e.content || '', { entryId: e.id, comment: e.comment, source: 'entry' });
  for (const s of scripts) {
    if (/mvu_update/i.test(s.name || '') || /<\s*json_?patch\s*>/i.test(s.content || '')) {
      scan(s.content || '', { scriptId: s.id, comment: s.name, source: 'script' });
    }
  }
  return { paths, pathRefs, badStatDataPrefix, ruleEntries };
}

/** Đường dẫn mẫu trong phần hướng dẫn: /<tên>/…, /path/to/x, ${…}, {{…}} */
function isPlaceholderPath(p) {
  return /\$\{|\{\{|[<>…]|\.\.\.|\bpath\b|Đường[ _]?\/?dẫn|\bXXX?\b/i.test(p);
}

function pointerSegs(p) {
  return String(p)
    .replace(/^\/stat_data(?=\/|$)/, '')
    .replace(/^\//, '')
    .replace(/\/-$/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

const jsonPointerToDot = (p) => pointerSegs(p).join('.');

/* ================================================================== */
/* EJS variable references                                             */
/* ================================================================== */

/**
 * Scan all EJS entries for getvar()/setvar()/... references.
 * Returns Map<dotPathRelativeToStatData, Set<entryComment>> (legacy) — use extractEjsVariableRefDetails for more.
 */
export function extractEjsVariableRefs(cardState) {
  const refs = new Map();
  for (const r of extractEjsVariableRefDetails(cardState)) {
    if (!r.statPath) continue;
    if (!refs.has(r.statPath)) refs.set(r.statPath, new Set());
    refs.get(r.statPath).add(r.comment);
  }
  return refs;
}

/**
 * Detailed EJS variable references (one per call site).
 * [{ entryId, comment, fn, path, statPath, prefixed, hasDefault, line }]
 */
export function extractEjsVariableRefDetails(cardState) {
  const entries = cardState?.data?.character_book?.entries || [];
  const out = [];
  for (const e of entries) {
    const content = e.content || '';
    if (!/getvar|setvar|incvar|decvar|insvar|delvar|_\.get|\{\{getvar::|format_message_variable/.test(content)) continue;
    const lint = isEjsContent(content) ? lintEjsEntryCached(content) : null;
    const refs = lint ? lint.varRefs : extractVarRefs(content);
    for (const r of refs) {
      if (!r.path || r.dynamic || r.path.includes('${')) continue;
      const p = r.path.trim();
      const prefixed = p === 'stat_data' || p.startsWith('stat_data.') || p.startsWith('stat_data[');
      out.push({
        entryId: e.id,
        comment: e.comment || `#${e.id}`,
        fn: r.fn,
        path: p,
        statPath: prefixed ? p.replace(/^stat_data\.?/, '') : null,
        prefixed,
        hasDefault: r.hasDefault,
        line: r.line ?? null,
      });
    }
  }
  return out;
}

/* ================================================================== */
/* Reconciliation                                                      */
/* ================================================================== */

function isMetaOrInternalPath(dotPath) {
  return dotPath.split('.').some((seg) => seg.startsWith('$') || seg.startsWith('_'));
}

/**
 * 4-way reconciliation: [initvar] ↔ [SCHEMA] ↔ [mvu_update] ↔ [EJS getvar]
 * Uses the full-path schema tree when available (no more leaf-name collisions).
 *
 * Row statuses:
 *   OK | CASE_MISMATCH | NOT_IN_SCHEMA | ENUM_MISMATCH | NO_PREFIX | RUNTIME_UNDEFINED | UNVERIFIED
 */
export function buildFourWayReconciliation(cardState, liveStatData) {
  const flatLive = flattenPaths(liveStatData || {});
  const schemaInfo = inspectZodSchemas(cardState);
  const mvuRules = extractMvuRulePaths(cardState);
  const ejsDetails = extractEjsVariableRefDetails(cardState);
  const tree = schemaInfo.treeConfident ? schemaInfo.tree : null;

  const ejsByPath = new Map();
  const noPrefix = [];
  for (const r of ejsDetails) {
    if (!r.prefixed) {
      noPrefix.push(r);
      continue;
    }
    if (!r.statPath) continue;
    if (!ejsByPath.has(r.statPath)) ejsByPath.set(r.statPath, []);
    ejsByPath.get(r.statPath).push(r);
  }

  const allPaths = new Set([...flatLive.keys(), ...mvuRules.paths, ...ejsByPath.keys()]);
  const rows = [];

  const schemaCheck = (dotPath) => {
    if (!schemaInfo.hasSchema) return { inSchema: null };
    if (isMetaOrInternalPath(dotPath)) return { inSchema: true, meta: true };
    if (tree) {
      const res = resolveSchemaPath(tree, splitPath(dotPath));
      if (res.status === 'ok' || res.status === 'dynamic') return { inSchema: true, node: res.node, dynamic: res.status === 'dynamic' };
      if (res.status === 'mismatch') return { inSchema: false, mismatch: res.suggestion, failedAt: res.failedAt };
      if (res.status === 'unknown') return { inSchema: null, node: res.node };
      return { inSchema: false, failedAt: res.failedAt, tooDeep: res.status === 'too_deep' };
    }
    const leaf = dotPath.split('.').pop();
    const inDyn = dotPath.split('.').slice(0, -1).some((s) => schemaInfo.recordKeys.has(s));
    if (schemaInfo.keys.has(leaf) || inDyn || schemaInfo.hasRecordAnywhere) return { inSchema: true };
    return { inSchema: false };
  };

  for (const dotPath of [...allPaths].sort()) {
    const segs = splitPath(dotPath);
    const leafKey = segs[segs.length - 1];
    const inInitvar = flatLive.has(dotPath);
    const value = inInitvar ? flatLive.get(dotPath) : undefined;
    const isContainer = value !== null && typeof value === 'object' && !Array.isArray(value);
    const isMeta = isMetaOrInternalPath(dotPath);
    const sc = schemaCheck(dotPath);
    const inMvuRules = mvuRules.paths.has(dotPath);
    const ejsRefs = ejsByPath.get(dotPath) || [];
    const ejsEntries = [...new Set(ejsRefs.map((r) => r.comment))];
    const inEjs = ejsEntries.length > 0;

    let status = 'OK';
    let severity = null;
    let note = isMeta ? 'Meta/Nội bộ' : sc.dynamic ? 'z.record()/mảng động' : 'Đồng bộ';

    // Enum check (initvar value vs schema enum at this exact path)
    let enumVals = null;
    if (sc.node?.kind === 'enum') enumVals = sc.node.values;
    else if (!tree && schemaInfo.enums.has(leafKey)) enumVals = schemaInfo.enums.get(leafKey);

    const sources = [inInitvar && '[initvar]', inMvuRules && '[mvu_update]', inEjs && 'EJS'].filter(Boolean).join(', ');

    if (sc.mismatch) {
      status = 'CASE_MISMATCH';
      severity = 'MAJOR';
      note = `Khóa "${segs[sc.failedAt]}" (${sources}) lệch hoa-thường/khoảng trắng so với Schema "${sc.mismatch}" — Zod sẽ strip dữ liệu.`;
    } else if (sc.inSchema === false && !isMeta) {
      status = 'NOT_IN_SCHEMA';
      severity = 'MAJOR';
      note = sc.tooDeep
        ? `Đường dẫn đi sâu hơn kiểu dữ liệu Schema tại "${segs.slice(0, sc.failedAt).join('.')}" (${sources}).`
        : `Khóa "${segs[sc.failedAt ?? segs.length - 1]}" có trong ${sources} nhưng không tồn tại trong Schema — Zod sẽ tự xóa (strip) khóa này.`;
    } else if (inInitvar && enumVals && typeof value === 'string' && !enumVals.includes(value)) {
      status = 'ENUM_MISMATCH';
      severity = 'MAJOR';
      note = `Giá trị [initvar] "${value}" không nằm trong enum [${enumVals.join(', ')}].`;
    } else if (!inInitvar && inEjs && !isContainer) {
      const withoutDefault = ejsRefs.filter((r) => r.fn === 'getvar' && !r.hasDefault);
      if (withoutDefault.length && !(sc.inSchema && sc.node && sc.node.kind !== 'unknown')) {
        status = 'RUNTIME_UNDEFINED';
        severity = 'MAJOR';
        note = `EJS đọc biến (${ejsEntries.join(', ')}) không có trong [initvar] và không có { defaults: … } → undefined khi chạy.`;
      } else if (withoutDefault.length) {
        status = 'RUNTIME_UNDEFINED';
        severity = 'MINOR';
        note = `EJS đọc biến chưa có trong [initvar] và không có { defaults: … } — chỉ an toàn nếu Schema có prefault.`;
      } else {
        note = 'Chưa có trong [initvar] nhưng EJS có fallback defaults (hợp lệ)';
      }
    } else if (sc.inSchema === null && schemaInfo.hasSchema && !isMeta) {
      status = 'UNVERIFIED';
      note = 'Không xác định được kiểu tại đây (helper/z.any) — bỏ qua đối chiếu';
    }

    rows.push({
      path: dotPath,
      leafKey,
      value,
      isContainer,
      isMeta,
      inInitvar,
      inSchema: sc.inSchema,
      inMvuRules,
      inEjs,
      ejsEntries,
      enumValues: enumVals,
      suggestion: sc.mismatch || null,
      status,
      severity,
      note,
    });
  }

  const realIssues = rows.filter((r) => r.severity);

  return {
    rows,
    schemaInfo,
    mvuRules,
    ejsDetails,
    noPrefix,
    summary: {
      total: rows.length,
      ok: rows.length - realIssues.length,
      warnings: realIssues.length,
    },
  };
}

/* ================================================================== */
/* JSONPatch / UpdateVariable simulator                                */
/* ================================================================== */

const MVU_OPS = new Set(['replace', 'delta', 'insert', 'add', 'remove', 'move']);

function parseLegacyCommands(text) {
  // _.set('path', [old,] new); _.add('path', delta); _.insert('path', [key,] value); _.remove/_.unset/_.delete('path')
  const ops = [];
  const masked = maskNonCode(text);
  const re = /_\.(set|add|insert|assign|remove|unset|delete)\s*\(/g;
  let m;
  while ((m = re.exec(masked)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = findMatching(text, open);
    if (close === -1) continue;
    const args = splitTopLevel(text.slice(open + 1, close)).map((a) => a.text.trim());
    const pathLit = parseLiteral(args[0] || '');
    if (!pathLit.ok || typeof pathLit.value !== 'string') continue;
    const ptr = '/' + splitPath(pathLit.value.replace(/^stat_data\./, '')).map((s) => s.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
    const val = (a) => {
      if (a === undefined) return undefined;
      const lit = parseLiteral(a);
      if (lit.ok) return lit.value;
      try {
        return JSON.parse(a);
      } catch {
        return a;
      }
    };
    const fn = m[1];
    if (fn === 'set') ops.push({ op: 'replace', path: ptr, value: val(args[args.length - 1]), legacy: `_.set` });
    else if (fn === 'add') ops.push({ op: 'delta', path: ptr, value: val(args[1]), legacy: '_.add' });
    else if (fn === 'insert' || fn === 'assign') {
      if (args.length >= 3) ops.push({ op: 'insert', path: `${ptr}/${String(val(args[1]))}`, value: val(args[2]), legacy: `_.${fn}` });
      else ops.push({ op: 'insert', path: `${ptr}/-`, value: val(args[1]), legacy: `_.${fn}` });
    } else ops.push({ op: 'remove', path: ptr, legacy: `_.${fn}` });
  }
  return ops;
}

/**
 * Apply <UpdateVariable><JSONPatch>[...]</JSONPatch></UpdateVariable> exactly like MVU.
 * Optional `schemaTree` enables path validation against the Zod schema.
 */
export function applyUpdateVariableBlock(rawText, currentStatData, options = {}) {
  const errors = [];
  const warnings = [];
  const appliedOps = [];
  const before = deepClone(currentStatData || {});
  const next = deepClone(currentStatData || {});

  const input = String(rawText || '').trim();
  if (!input) {
    return { ok: false, nextData: before, diff: [], appliedOps, errors: ['Chưa nhập nội dung JSON Patch / <UpdateVariable>.'], warnings };
  }

  if (/<UpdateVariable>/i.test(input) && !/<\/UpdateVariable>/i.test(input)) {
    errors.push('Thẻ <UpdateVariable> chưa đóng (</UpdateVariable> bị thiếu — giống lỗi đứt stream). Đã cách ly, không áp dụng patch!');
    return { ok: false, nextData: before, diff: [], appliedOps, errors, warnings };
  }

  // Collect every <JSONPatch>/<json_patch> block (MVU reads all of them)
  let ops = [];
  const blockRe = /<(json_?patch)>(?:\s*```[^\n]*)?([\s\S]*?)(?:```\s*)?<\/\1>/gi;
  const blocks = [...input.matchAll(blockRe)];
  const parseJsonArray = (txt, label) => {
    try {
      const v = JSON.parse(txt);
      if (!Array.isArray(v)) {
        errors.push(`${label} phải là một mảng JSON "[ ... ]".`);
        return [];
      }
      return v;
    } catch (e) {
      errors.push(`Lỗi cú pháp JSON trong ${label}: ${e.message}`);
      return [];
    }
  };
  if (blocks.length) {
    blocks.forEach((b, i) => {
      ops.push(...parseJsonArray(b[2].trim(), blocks.length > 1 ? `<JSONPatch> #${i + 1}` : '<JSONPatch>'));
    });
  } else {
    const uv = input.match(/<UpdateVariable>([\s\S]*?)<\/UpdateVariable>/i);
    const body = (uv ? uv[1] : input).trim();
    if (/^\s*\[/.test(body)) ops = parseJsonArray(body, 'JSON Patch');
    else {
      ops = parseLegacyCommands(body);
      if (!ops.length) errors.push('Không tìm thấy <JSONPatch> hay lệnh _.set/_.add/_.insert/_.remove nào.');
      else warnings.push(`Đang dùng cú pháp lệnh cũ (${[...new Set(ops.map((o) => o.legacy))].join(', ')}) — MVU vẫn hỗ trợ nhưng nên dùng <JSONPatch>.`);
    }
  }
  if (errors.length) return { ok: false, nextData: before, diff: [], appliedOps, errors, warnings };

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    if (!item || typeof item !== 'object') {
      errors.push(`Op #${i + 1}: Không phải object hợp lệ.`);
      continue;
    }
    const rawOp = String(item.op ?? '');
    const op = rawOp.toLowerCase();
    if (!MVU_OPS.has(op)) {
      errors.push(`Op #${i + 1}: Phép "${rawOp}" không thuộc các phép MVU (replace, delta, insert/add, remove, move) — MVU bỏ qua.`);
      continue;
    }
    if (rawOp !== op) {
      errors.push(`Op #${i + 1}: "op": "${rawOp}" viết hoa — MVU so khớp phân biệt hoa-thường nên sẽ BỎ QUA thao tác này. Viết "${op}".`);
      continue;
    }
    const path = String(item.path ?? item.to ?? '');
    if (!path.startsWith('/')) {
      errors.push(`Op #${i + 1} (${op}): "path" phải bắt đầu bằng "/" (hiện tại: "${path}").`);
      continue;
    }
    if (path === '/stat_data' || path.startsWith('/stat_data/')) {
      errors.push(`Op #${i + 1} (${op}): Đường dẫn "${path}" thừa tiền tố "/stat_data/" — gốc "/" của JSONPatch đã nằm trong stat_data.`);
      continue;
    }
    if (options.schemaTree && op !== 'remove') {
      const segs = path.replace(/^\//, '').split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
      const res = resolveSchemaPath(options.schemaTree, segs[segs.length - 1] === '-' ? segs.slice(0, -1).concat('0') : segs);
      if (res.status === 'mismatch') warnings.push(`Op #${i + 1}: Khóa "${segs[res.failedAt]}" lệch so với Schema "${res.suggestion}" — Zod sẽ strip.`);
      else if (res.status === 'missing') warnings.push(`Op #${i + 1}: "${path}" không có trong Schema — Zod sẽ strip sau khi cập nhật.`);
      else if (res.node?.kind === 'enum' && op === 'replace' && !res.node.values.includes(item.value)) {
        warnings.push(`Op #${i + 1}: Giá trị "${item.value}" không nằm trong enum [${res.node.values.join(', ')}].`);
      }
    }

    const oldVal = getByPath(next, path);

    if (op === 'replace') {
      if (oldVal === undefined) warnings.push(`Op #${i + 1} (replace): "${path}" chưa tồn tại — MVU vẫn tạo mới nhưng nên dùng "insert" cho khóa mới.`);
      setByPath(next, path, deepClone(item.value));
      appliedOps.push({ index: i + 1, op, path, oldVal, newVal: item.value });
    } else if (op === 'delta') {
      const deltaNum = Number(item.value);
      if (Number.isNaN(deltaNum)) {
        errors.push(`Op #${i + 1} (delta): value "${item.value}" không phải số.`);
        continue;
      }
      const baseNum = oldVal === undefined ? 0 : Number(oldVal);
      if (Number.isNaN(baseNum)) {
        errors.push(`Op #${i + 1} (delta): giá trị hiện tại tại "${path}" ("${oldVal}") không phải số.`);
        continue;
      }
      if (oldVal === undefined) warnings.push(`Op #${i + 1} (delta): "${path}" chưa tồn tại trước đó, mặc định cộng từ 0.`);
      const computed = Math.round((baseNum + deltaNum) * 1e6) / 1e6;
      setByPath(next, path, computed);
      appliedOps.push({ index: i + 1, op, path, oldVal, newVal: computed, delta: deltaNum });
    } else if (op === 'insert' || op === 'add') {
      const keys = path.replace(/^\//, '').split('/');
      const last = keys[keys.length - 1];
      const parentPath = '/' + keys.slice(0, -1).join('/');
      const parentObj = keys.length === 1 ? next : getByPath(next, parentPath);
      if (Array.isArray(parentObj)) {
        if (last === '-') parentObj.push(deepClone(item.value));
        else {
          const idx = Number(last);
          if (!Number.isNaN(idx)) parentObj.splice(idx, 0, deepClone(item.value));
          else parentObj.push(deepClone(item.value));
        }
      } else {
        if (oldVal !== undefined) warnings.push(`Op #${i + 1} (${op}): "${path}" đã tồn tại — insert sẽ ghi đè.`);
        setByPath(next, path, deepClone(item.value));
      }
      appliedOps.push({ index: i + 1, op, path, oldVal, newVal: item.value });
    } else if (op === 'remove') {
      if (!hasPath(next, path)) {
        warnings.push(`Op #${i + 1} (remove): Không tìm thấy khóa "${path}" để xóa.`);
      } else {
        deleteByPath(next, path);
        appliedOps.push({ index: i + 1, op, path, oldVal, newVal: undefined });
      }
    } else if (op === 'move') {
      const from = String(item.from || '');
      if (!from.startsWith('/')) {
        errors.push(`Op #${i + 1} (move): Thiếu "from" bắt đầu bằng "/".`);
        continue;
      }
      if (!hasPath(next, from)) {
        errors.push(`Op #${i + 1} (move): Không tìm thấy nguồn "${from}".`);
        continue;
      }
      const movedVal = deepClone(getByPath(next, from));
      deleteByPath(next, from);
      setByPath(next, path, movedVal);
      appliedOps.push({ index: i + 1, op, from, path, oldVal: movedVal, newVal: movedVal });
    }
  }

  const flatBefore = flattenPaths(before);
  const flatAfter = flattenPaths(next);
  const allDiffKeys = new Set([...flatBefore.keys(), ...flatAfter.keys()]);
  const diff = [];
  for (const k of [...allDiffKeys].sort()) {
    const a = flatBefore.get(k);
    const b = flatAfter.get(k);
    const isObjA = a !== null && typeof a === 'object' && !Array.isArray(a);
    const isObjB = b !== null && typeof b === 'object' && !Array.isArray(b);
    if (isObjA && isObjB) continue;
    if (!flatBefore.has(k) && flatAfter.has(k)) diff.push({ type: 'added', path: k, before: undefined, after: b });
    else if (flatBefore.has(k) && !flatAfter.has(k)) diff.push({ type: 'removed', path: k, before: a, after: undefined });
    else if (JSON.stringify(a) !== JSON.stringify(b)) diff.push({ type: 'changed', path: k, before: a, after: b });
  }

  return { ok: errors.length === 0, nextData: next, diff, appliedOps, errors, warnings };
}

/* ================================================================== */
/* EJS runtime simulation                                              */
/* ================================================================== */

function parseVarOptions(opt) {
  if (opt === undefined || opt === null) return {};
  if (typeof opt === 'string') {
    if (['global', 'local', 'message', 'cache', 'initial', 'chat'].includes(opt)) return { scope: opt };
    return { flags: opt };
  }
  if (typeof opt === 'object') return opt;
  return {};
}

/**
 * Compile and evaluate a single ST-Prompt-Template (EJS) string asynchronously.
 * NOTE: runs card code in the page (needed to simulate). Only load cards you trust.
 */
export async function evaluateEjsTemplate(rawTemplate, ctx) {
  const pulledEntries = [];
  const activated = [];
  const mutatedVars = [];
  const warnings = [];
  const _ = createMiniLodash();

  const header = parseDecoratorHeader(rawTemplate);
  const decoratorLines = header.decorators.map((d) => `@@${d.name}${d.arg ? ` ${d.arg}` : ''}`);
  const compiled = compileEjs(rawTemplate);
  if (compiled.errors.length) {
    return { ok: false, output: '', decorators: decoratorLines, pulledEntries, activated, mutatedVars, warnings, error: compiled.errors.map((e) => e.message).join(' ') };
  }

  const varsRoot = ctx.variables;
  const definedGlobals = ctx.definedGlobals || {};
  const warnOnce = new Set();
  const warn = (msg) => {
    if (!warnOnce.has(msg)) {
      warnOnce.add(msg);
      warnings.push(msg);
    }
  };

  const getvar = (path, options) => {
    const opt = parseVarOptions(options);
    const fallback = 'defaults' in opt ? opt.defaults : undefined;
    if (path === undefined || path === null || path === '') return varsRoot;
    if (hasPath(varsRoot, path)) return getByPath(varsRoot, path);
    if (!String(path).startsWith('stat_data') && varsRoot.stat_data && hasPath(varsRoot.stat_data, path)) {
      warn(`getvar('${path}') thiếu tiền tố "stat_data." — trên SillyTavern sẽ trả về undefined. Viết getvar('stat_data.${path}').`);
    }
    return fallback;
  };

  const setvar = (path, value, options) => {
    const opt = parseVarOptions(options);
    const flags = String(opt.flags || '');
    const exists = hasPath(varsRoot, path);
    const curVal = exists ? getByPath(varsRoot, path) : undefined;
    if (/nx/.test(flags) && exists) return curVal;
    if (/xx/.test(flags) && !exists) return undefined;
    if (/^n$/.test(flags) && curVal !== null && curVal !== undefined) return curVal;
    setByPath(varsRoot, path, deepClone(value));
    mutatedVars.push({ path, value });
    return value;
  };

  const clampOpt = (v, opt) => {
    let n = v;
    if (typeof opt.min === 'number') n = Math.max(opt.min, n);
    if (typeof opt.max === 'number') n = Math.min(opt.max, n);
    return n;
  };
  const incvar = (path, by = 1, options) => setvar(path, clampOpt((Number(getvar(path, { defaults: 0 })) || 0) + Number(by), parseVarOptions(options)), options);
  const decvar = (path, by = 1, options) => setvar(path, clampOpt((Number(getvar(path, { defaults: 0 })) || 0) - Number(by), parseVarOptions(options)), options);
  const delvar = (path) => deleteByPath(varsRoot, path);
  const insvar = (path, value, index) => {
    const arr = getvar(path);
    if (Array.isArray(arr)) {
      if (typeof index === 'number') arr.splice(index, 0, deepClone(value));
      else arr.push(deepClone(value));
      mutatedVars.push({ path, value });
    } else setvar(path, [value]);
  };
  const patchVariables = (path, changes) => {
    const res = applyUpdateVariableBlock(JSON.stringify(changes), getvar(path, { defaults: {} }));
    setvar(path, res.nextData);
  };
  const define = (name, val) => {
    definedGlobals[name] = val;
  };

  const lookupEntry = (title) => {
    const entries = ctx.entries || [];
    if (typeof title === 'number') return entries.find((e) => Number(e.id) === title);
    if (title instanceof RegExp) return entries.find((e) => title.test(e.comment || ''));
    return entries.find((e) => (e.comment || '') === title);
  };

  const getwi = async (a, b, c) => {
    // getwi(title) | getwi(title, data) | getwi(book, title[, data])
    let title = a;
    let book = null;
    if (b !== undefined && (typeof b === 'string' || typeof b === 'number' || b instanceof RegExp)) {
      book = a;
      title = b;
    }
    void c;
    if (book && ctx.charLoreBook && book !== ctx.charLoreBook && book !== null) {
      warn(`getwi("${book}", …) đọc từ worldbook khác "${ctx.charLoreBook}" — studio chỉ mô phỏng được worldbook của card.`);
    }
    const exact = lookupEntry(title);
    if (!exact) {
      const ci = typeof title === 'string' ? (ctx.entries || []).find((e) => (e.comment || '').toLowerCase() === title.toLowerCase()) : null;
      warn(ci ? `getwi("${title}") không khớp chữ hoa-thường! Entry thật là "${ci.comment}".` : `getwi("${title}") không tìm thấy entry nào khớp comment trong Worldbook.`);
      return '';
    }
    pulledEntries.push({ id: exact.id, comment: exact.comment, tokens: estimateTokens(exact.content) });
    const content = exact.content || '';
    if (/<%/.test(content) && (ctx.depth || 0) < 4) {
      const nested = await evaluateEjsTemplate(content, { ...ctx, depth: (ctx.depth || 0) + 1 });
      nested.warnings.forEach(warn);
      pulledEntries.push(...nested.pulledEntries);
      return nested.output;
    }
    return content;
  };

  const activewi = async (a, b, c) => {
    const title = typeof b === 'string' ? b : a;
    void c;
    const e = lookupEntry(title);
    if (!e) warn(`activewi("${title}") không tìm thấy entry.`);
    else activated.push({ id: e.id, comment: e.comment });
    return Boolean(e);
  };

  const card = ctx.card || {};
  const runtime = {
    variables: varsRoot,
    stat_data: varsRoot.stat_data,
    getvar,
    setvar,
    incvar,
    decvar,
    delvar,
    insvar,
    patchVariables,
    define,
    getwi,
    activewi,
    getchar: async () => card.description || '',
    getCharData: async () => card,
    getpreset: async () => '',
    getqr: async () => '',
    evalTemplate: async (content) => (await evaluateEjsTemplate(content, ctx)).output,
    execute: async () => '',
    parseJSON: (t) => {
      try {
        return JSON.parse(t);
      } catch {
        return null;
      }
    },
    jsonPatch: (dest, changes) => applyUpdateVariableBlock(JSON.stringify(changes), dest).nextData,
    getChatMessage: () => '',
    getChatMessages: () => [],
    matchChatMessages: () => false,
    injectPrompt: () => undefined,
    getPromptsInjected: () => '',
    hasPromptsInjected: () => false,
    activateRegex: () => undefined,
    getWorldInfoData: async () => ctx.entries || [],
    getEnabledWorldInfoEntries: async () => (ctx.entries || []).filter((e) => e.enabled),
    activateWorldInfoByKeywords: async () => [],
    charLoreBook: ctx.charLoreBook || '',
    userLoreBook: '',
    chatLoreBook: '',
    runType: 'generate',
    lastMessageId: 1,
    is_user: false,
    is_system: false,
    SillyTavern: {},
    YAML: { stringify: (v) => JSON.stringify(v, null, 2), parse: (t) => JSON.parse(t) },
    faker: {},
    _,
    __raw: (v) => (v === null || v === undefined ? '' : String(v)),
    __escape: (v) => escapeHtml(v === null || v === undefined ? '' : String(v)),
    ...definedGlobals,
  };

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  try {
    const names = Object.keys(runtime);
    const fn = new AsyncFunction(...names, compiled.code);
    let output = await fn(...names.map((n) => runtime[n]));
    compiled.escaped.forEach((inner, idx) => {
      output = output.replace(`\u0000ESC${idx}\u0000`, inner);
    });
    if (/\[object Promise\]/.test(output)) warn('Kết quả chứa "[object Promise]" — quên "await" trước getwi(...)/activewi(...)!');
    if (/\[object Object\]/.test(output)) warn('Kết quả chứa "[object Object]" — đang in thẳng một object; dùng JSON.stringify(...) hoặc đọc đúng khóa con.');
    return { ok: true, output: output.trim(), decorators: decoratorLines, pulledEntries, activated, mutatedVars, warnings, error: null };
  } catch (err) {
    return { ok: false, output: '', decorators: decoratorLines, pulledEntries, activated, mutatedVars, warnings, error: `${err.name}: ${err.message}` };
  }
}

/**
 * Decorator/structure issues for one entry (kept for backwards compatibility).
 */
export function inspectEjsDecorators(content) {
  return lintEjsEntryCached(content)
    .issues.filter((i) => i.rule.startsWith('DEC') || i.rule === '5d' || i.rule === '5a')
    .map((i) => ({ severity: i.severity, message: i.message, rule: i.rule }));
}

const PHASE_ORDER = { initial_variables: 0, preprocessing: 1, normal: 2, generate_before: 3, generate_after: 4, render_before: 5, render_after: 6 };

function entryPhase(content) {
  const names = parseDecoratorHeader(content).decorators.map((d) => d.name);
  for (const p of ['initial_variables', 'preprocessing', 'generate_before', 'generate_after', 'render_before', 'render_after']) {
    if (names.includes(p)) return p;
  }
  return 'normal';
}

export async function evaluateAllEjsEntries(cardState, liveStatData) {
  const entries = cardState?.data?.character_book?.entries || [];
  const charLoreBook = cardState?.data?.character_book?.name || cardState?.data?.extensions?.world || '';
  const ejsEntries = entries.filter((e) => isEjsContent(e.content));

  const ordered = [...ejsEntries].sort(
    (a, b) => PHASE_ORDER[entryPhase(a.content)] - PHASE_ORDER[entryPhase(b.content)] || (a.insertion_order ?? 100) - (b.insertion_order ?? 100)
  );

  const workingVars = { stat_data: deepClone(liveStatData || {}) };
  const definedGlobals = {};
  const results = [];

  for (const entry of ordered) {
    const phase = entryPhase(entry.content);
    const lint = lintEjsEntryCached(entry.content);
    const decIssues = lint.issues
      .filter((i) => i.severity !== 'MINOR')
      .map((i) => ({ severity: i.severity, message: `${i.line ? `Dòng ${i.line}: ` : ''}${i.message}`, rule: i.rule }));
    let evalRes;
    if (phase === 'initial_variables') {
      evalRes = { ok: true, output: '(@@initial_variables — nội dung là dữ liệu khởi tạo, không chạy như template)', decorators: lint.decorators, pulledEntries: [], activated: [], mutatedVars: [], warnings: [], error: null };
    } else {
      evalRes = await evaluateEjsTemplate(entry.content, {
        entries,
        charLoreBook,
        variables: workingVars,
        definedGlobals,
        card: cardState?.data,
      });
    }
    results.push({
      id: entry.id,
      comment: entry.comment,
      enabled: entry.enabled,
      constant: entry.constant,
      phase,
      phaseRank: PHASE_ORDER[phase],
      decoratorIssues: decIssues,
      ...evalRes,
      tokens: estimateTokens(evalRes.output),
    });
  }

  return {
    results,
    updatedStatData: workingVars.stat_data,
    passed: results.filter((r) => r.ok && r.decoratorIssues.length === 0).length,
    failed: results.filter((r) => !r.ok || r.decoratorIssues.length > 0).length,
  };
}

/* ================================================================== */
/* Keyword trigger simulation                                          */
/* ================================================================== */

export function simulateKeywordTriggers(cardState, sampleText) {
  const entries = cardState?.data?.character_book?.entries || [];
  const text = String(sampleText || '');
  const lower = text.toLowerCase();

  const matchesKey = (k, corpus, corpusLower, entry) => {
    const key = String(k || '').trim();
    if (!key) return false;
    if (key.startsWith('/') && /\/[gimsuyd]*$/.test(key)) {
      try {
        const m = key.match(/^\/([\s\S]*)\/([gimsuyd]*)$/);
        return new RegExp(m[1], m[2]).test(corpus);
      } catch {
        return false;
      }
    }
    const caseSensitive = entry?.extensions?.case_sensitive === true;
    const whole = entry?.extensions?.match_whole_words === true;
    const hay = caseSensitive ? corpus : corpusLower;
    const needle = caseSensitive ? key : key.toLowerCase();
    if (!whole) return hay.includes(needle);
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${esc}(?:$|[^\\p{L}\\p{N}_])`, caseSensitive ? 'u' : 'iu').test(corpus);
  };

  const triggered = [];
  const triggeredIds = new Set();

  for (const e of entries) {
    const decs = parseDecoratorHeader(e.content).decorators.map((d) => d.name);
    if (decs.includes('dont_activate')) continue;
    if (!e.enabled) continue;
    if (e.constant || decs.includes('activate')) {
      triggered.push({ entry: e, reason: e.constant ? 'constant' : '@@activate', matchedKeys: [] });
      triggeredIds.add(e.id);
      continue;
    }
    const matchedPrimary = (e.keys || []).filter((k) => matchesKey(k, text, lower, e));
    if (!matchedPrimary.length) continue;

    const sec = (e.secondary_keys || []).filter((k) => String(k).trim());
    let secOk = true;
    if (e.selective && sec.length > 0) {
      const logic = e.extensions?.selectiveLogic ?? 0;
      const hits = sec.filter((k) => matchesKey(k, text, lower, e));
      if (logic === 0) secOk = hits.length > 0;
      else if (logic === 1) secOk = hits.length < sec.length;
      else if (logic === 2) secOk = hits.length === 0;
      else if (logic === 3) secOk = hits.length === sec.length;
    }

    if (secOk) {
      triggered.push({ entry: e, reason: 'keyword', matchedKeys: matchedPrimary });
      triggeredIds.add(e.id);
    }
  }

  if (cardState?.data?.character_book?.recursive_scanning) {
    const recCorpus = triggered
      .filter((t) => !t.entry.extensions?.prevent_recursion)
      .map((t) => t.entry.content || '')
      .join('\n');
    const recLower = recCorpus.toLowerCase();

    for (const e of entries) {
      if (!e.enabled || triggeredIds.has(e.id) || e.extensions?.exclude_recursion) continue;
      const matchedPrimary = (e.keys || []).filter((k) => matchesKey(k, recCorpus, recLower, e));
      if (matchedPrimary.length) {
        triggered.push({ entry: e, reason: 'recursion', matchedKeys: matchedPrimary });
        triggeredIds.add(e.id);
      }
    }
  }

  const totalTokens = triggered.reduce((sum, t) => sum + estimateTokens(t.entry.content), 0);
  const budget = cardState?.data?.character_book?.token_budget || 2048;

  return {
    triggered: triggered.sort((a, b) => (a.entry.insertion_order ?? 100) - (b.entry.insertion_order ?? 100)),
    totalTokens,
    budget,
    overBudget: totalTokens > budget,
  };
}

export { fuzzyKey };
