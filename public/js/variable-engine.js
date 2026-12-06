/**
 * MVU + Zod 4 + EJS (ST-Prompt-Template) + Keyword Trigger Simulation Engine
 */

import {
  deepClone,
  getByPath,
  setByPath,
  deleteByPath,
  hasPath,
  flattenPaths,
  createMiniLodash,
  escapeHtml,
  estimateTokens,
} from './utils.js';
import { parseInitvarYaml } from './yaml-parser.js';

/**
 * Locate the [initvar] entry in character_book (or fallback <initvar> in first_mes)
 */
export function findInitvarSource(cardState) {
  const entries = cardState?.data?.character_book?.entries || [];
  const initEntry = entries.find((e) => {
    const c = (e.comment || '').toLowerCase();
    return c.includes('[initvar]') || c === 'initvar' || /^\s*<initvar>/i.test(e.content || '');
  });
  if (initEntry) {
    return {
      source: 'worldbook',
      entry: initEntry,
      raw: initEntry.content || '',
      enabledWarning: Boolean(initEntry.enabled),
    };
  }
  const firstMes = cardState?.data?.first_mes || '';
  if (/<initvar>[\s\S]*?<\/initvar>/i.test(firstMes)) {
    return {
      source: 'first_mes',
      entry: null,
      raw: firstMes,
      enabledWarning: false,
    };
  }
  return { source: 'none', entry: null, raw: '', enabledWarning: false };
}

/**
 * Parse [initvar] YAML and produce initial stat_data + diagnostics
 */
export function initializeVariablesFromCard(cardState) {
  const found = findInitvarSource(cardState);
  if (found.source === 'none') {
    return {
      source: 'none',
      entryId: null,
      entryComment: null,
      statData: {},
      warnings: [{ severity: 'MINOR', message: 'Không tìm thấy entry [initvar] trong Worldbook hoặc <initvar> trong first_mes.' }],
      errors: [],
    };
  }

  const parsed = parseInitvarYaml(found.raw);
  const warnings = [...parsed.warnings];
  if (found.enabledWarning) {
    warnings.unshift({
      type: 'INITVAR_ENABLED',
      severity: 'CRITICAL',
      message: `Entry "${found.entry.comment}" đang bật (enabled: true)! Bắt buộc đặt enabled: false để không bơm nguyên file YAML vào prompt.`,
    });
  }

  // If root has single `stat_data` wrapper, unwrap to statData
  let statData = parsed.data || {};
  if (statData && typeof statData === 'object' && 'stat_data' in statData && Object.keys(statData).length === 1) {
    statData = statData.stat_data || {};
  }

  return {
    source: found.source,
    entryId: found.entry?.id ?? null,
    entryComment: found.entry?.comment ?? 'first_mes',
    statData,
    warnings,
    errors: parsed.errors,
  };
}

/**
 * Extract Zod schema keys, enums, and banned patterns from tavern_helper scripts
 */
export function inspectZodSchemas(cardState) {
  const scripts = cardState?.data?.extensions?.tavern_helper?.scripts || [];
  const schemaScripts = scripts.filter((s) => /registerMvuSchema|z\.object/i.test(s.content || ''));
  const keys = new Set();
  const enums = new Map();
  const issues = [];

  for (const script of schemaScripts) {
    const code = script.content || '';
    const name = script.name || 'Unnamed Script';

    if (/z\.coerce\.boolean\s*\(/.test(code)) {
      issues.push({
        severity: 'CRITICAL',
        scriptId: script.id,
        message: `[${name}] Phát hiện z.coerce.boolean() bị cấm! Boolean("false") === true sẽ đảo ngược biến.`,
      });
    }
    if (/\.strict\s*\(\s*\)/.test(code)) {
      issues.push({
        severity: 'MAJOR',
        scriptId: script.id,
        message: `[${name}] Phát hiện .strict() — có thể làm gãy Zod 4 MVU khi có trường meta (_ / $).`,
      });
    }
    if (/\.passthrough\s*\(\s*\)/.test(code)) {
      issues.push({
        severity: 'MAJOR',
        scriptId: script.id,
        message: `[${name}] Phát hiện .passthrough() — dễ làm rò khóa rác AI tự bịa vào stat_data.`,
      });
    }
    if (/=>\s*\{[^}]*\bthis\b/.test(code)) {
      issues.push({
        severity: 'MAJOR',
        scriptId: script.id,
        message: `[${name}] Phát hiện arrow function dùng "this" — sẽ làm mất ngữ cảnh trong callback.`,
      });
    }

    // Extract keys declared inside z.object({ ... })
    const keyRe = /(?:['"`]([^'"`\n]+)['"`]|([\p{L}_$][\p{L}\p{N}_$]*))\s*:\s*z\./gu;
    let m;
    while ((m = keyRe.exec(code)) !== null) {
      const k = m[1] || m[2];
      if (k) keys.add(k);
    }

    // Extract z.enum([...]) definitions
    const enumRe = /(?:['"`]([^'"`\n]+)['"`]|([\p{L}_$][\p{L}\p{N}_$]*))\s*:\s*z\.enum\s*\(\s*\[([^\]]+)\]/gu;
    while ((m = enumRe.exec(code)) !== null) {
      const k = m[1] || m[2];
      const vals = [...m[3].matchAll(/['"`]([^'"`]+)['"`]/g)].map((x) => x[1]);
      if (k && vals.length) enums.set(k, vals);
    }
  }

  return {
    hasSchema: schemaScripts.length > 0,
    scriptCount: schemaScripts.length,
    keys,
    enums,
    issues,
  };
}

/**
 * Scan [mvu_update] / rules entries for referenced JSON Patch paths
 */
export function extractMvuRulePaths(cardState) {
  const entries = cardState?.data?.character_book?.entries || [];
  const ruleEntries = entries.filter((e) => {
    const c = (e.comment || '').toLowerCase();
    const body = e.content || '';
    return c.includes('mvu') || c.includes('biến') || body.includes('<JSONPatch>') || body.includes('<UpdateVariable>');
  });

  const paths = new Set();
  const badStatDataPrefix = [];

  for (const e of ruleEntries) {
    const body = e.content || '';
    const pathRe = /"path"\s*:\s*"(\/[^"]+)"/g;
    let m;
    while ((m = pathRe.exec(body)) !== null) {
      const p = m[1];
      if (p.startsWith('/stat_data/')) {
        badStatDataPrefix.push({ entryId: e.id, comment: e.comment, path: p });
      }
      const cleanDot = p
        .replace(/^\/stat_data\//, '')
        .replace(/^\//, '')
        .replace(/\/-$/, '')
        .replace(/\//g, '.');
      if (cleanDot) paths.add(cleanDot);
    }
  }

  return { paths, badStatDataPrefix, ruleEntries };
}

/**
 * Scan all EJS entries for getvar / setvar / incvar / decvar references
 */
export function extractEjsVariableRefs(cardState) {
  const entries = cardState?.data?.character_book?.entries || [];
  const refs = new Map(); // dotPath -> Set of entry comments
  const varCallRe = /\b(?:getvar|setvar|incvar|decvar|insvar|delvar)\s*\(\s*['"`]([^'"`]+)['"`]/g;

  for (const e of entries) {
    const body = e.content || '';
    let m;
    while ((m = varCallRe.exec(body)) !== null) {
      let p = m[1].trim();
      if (p.startsWith('stat_data.')) p = p.slice('stat_data.'.length);
      if (p === 'stat_data') continue;
      if (!refs.has(p)) refs.set(p, new Set());
      refs.get(p).add(e.comment || `#${e.id}`);
    }
  }
  return refs;
}

/**
 * Build 4-Way Variable Reconciliation Matrix:
 * [initvar] <-> [SCHEMA] <-> [mvu_update] <-> [EJS getvar]
 */
export function buildFourWayReconciliation(cardState, liveStatData) {
  const flatLive = flattenPaths(liveStatData || {});
  const schemaInfo = inspectZodSchemas(cardState);
  const mvuRules = extractMvuRulePaths(cardState);
  const ejsRefs = extractEjsVariableRefs(cardState);

  const allPaths = new Set([
    ...flatLive.keys(),
    ...mvuRules.paths,
    ...ejsRefs.keys(),
  ]);

  const rows = [];
  for (const dotPath of [...allPaths].sort()) {
    const leafKey = dotPath.split('.').pop();
    const inInitvar = flatLive.has(dotPath);
    const value = inInitvar ? flatLive.get(dotPath) : undefined;
    const isContainer = value !== null && typeof value === 'object' && !Array.isArray(value);
    const inSchema = schemaInfo.hasSchema ? schemaInfo.keys.has(leafKey) : null;
    const inMvuRules = mvuRules.paths.has(dotPath);
    const ejsEntries = ejsRefs.has(dotPath) ? [...ejsRefs.get(dotPath)] : [];
    const inEjs = ejsEntries.length > 0;

    // Enum check
    let enumMismatch = null;
    if (inInitvar && schemaInfo.enums.has(leafKey) && typeof value === 'string') {
      const allowed = schemaInfo.enums.get(leafKey);
      if (!allowed.includes(value)) {
        enumMismatch = `Giá trị "${value}" không nằm trong enum [${allowed.join(', ')}]`;
      }
    }

    let status = 'OK';
    let note = 'Đồng bộ';
    if (!inInitvar && inEjs) {
      status = 'MISSING_INITVAR';
      note = `EJS gọi biến này (${ejsEntries.join(', ')}) nhưng không có trong [initvar]!`;
    } else if (!inInitvar && inMvuRules) {
      status = 'MISSING_INITVAR';
      note = 'Có trong [mvu_update] nhưng chưa khai báo ở [initvar]';
    } else if (enumMismatch) {
      status = 'ENUM_MISMATCH';
      note = enumMismatch;
    } else if (schemaInfo.hasSchema && inInitvar && !inSchema && !leafKey.startsWith('_') && !leafKey.startsWith('$')) {
      status = 'MISSING_SCHEMA';
      note = 'Có trong [initvar] nhưng chưa thấy trong registerMvuSchema';
    }

    rows.push({
      path: dotPath,
      leafKey,
      value,
      isContainer,
      inInitvar,
      inSchema,
      inMvuRules,
      inEjs,
      ejsEntries,
      status,
      note,
    });
  }

  return {
    rows,
    schemaInfo,
    mvuRules,
    summary: {
      total: rows.length,
      ok: rows.filter((r) => r.status === 'OK').length,
      warnings: rows.filter((r) => r.status !== 'OK').length,
    },
  };
}

/**
 * Apply <UpdateVariable><JSONPatch>[...]</JSONPatch></UpdateVariable> (5 MVU ops)
 * Returns before/after diff + detailed diagnostics
 */
export function applyUpdateVariableBlock(rawText, currentStatData) {
  const errors = [];
  const warnings = [];
  const appliedOps = [];
  const before = deepClone(currentStatData || {});
  const next = deepClone(currentStatData || {});

  const input = String(rawText || '').trim();
  if (!input) {
    return { ok: false, nextData: before, diff: [], appliedOps, errors: ['Chưa nhập nội dung JSON Patch / <UpdateVariable>.'], warnings };
  }

  // Check unclosed tag (streaming truncation guard!)
  if (/<UpdateVariable>/i.test(input) && !/<\/UpdateVariable>/i.test(input)) {
    errors.push('Phát hiện thẻ <UpdateVariable> chưa đóng (</UpdateVariable> bị thiếu — giống lỗi đứt stream). Đã cách ly, không áp dụng patch!');
    return { ok: false, nextData: before, diff: [], appliedOps, errors, warnings };
  }

  let jsonCandidate = input;
  const patchTag = input.match(/<JSONPatch>([\s\S]*?)<\/JSONPatch>/i);
  if (patchTag) {
    jsonCandidate = patchTag[1].trim();
  } else {
    const uvTag = input.match(/<UpdateVariable>([\s\S]*?)<\/UpdateVariable>/i);
    if (uvTag) jsonCandidate = uvTag[1].trim();
  }

  let ops;
  try {
    ops = JSON.parse(jsonCandidate);
  } catch (e) {
    errors.push(`Lỗi cú pháp JSON trong <JSONPatch>: ${e.message}`);
    return { ok: false, nextData: before, diff: [], appliedOps, errors, warnings };
  }

  if (!Array.isArray(ops)) {
    errors.push('<JSONPatch> phải là một mảng JSON `[ ... ]`.');
    return { ok: false, nextData: before, diff: [], appliedOps, errors, warnings };
  }

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    if (!item || typeof item !== 'object') {
      errors.push(`Op #${i + 1}: Không phải object hợp lệ.`);
      continue;
    }
    const op = String(item.op || '').toLowerCase();
    const path = String(item.path || '');

    if (!path.startsWith('/')) {
      errors.push(`Op #${i + 1} (${op}): "path" phải bắt đầu bằng "/" (hiện tại: "${path}").`);
      continue;
    }
    if (path === '/stat_data' || path.startsWith('/stat_data/')) {
      errors.push(`Op #${i + 1} (${op}): Lỗi đường dẫn "${path}"! Gốc "/" của MVU đã nằm sẵn bên trong stat_data, KHÔNG viết tiền tố "/stat_data/".`);
      continue;
    }

    const oldVal = getByPath(next, path);

    if (op === 'replace' || op === 'add') {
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
      if (oldVal === undefined) {
        warnings.push(`Op #${i + 1} (delta): "${path}" chưa tồn tại trước đó, mặc định cộng từ 0.`);
      }
      const computed = Math.round((baseNum + deltaNum) * 1e6) / 1e6;
      setByPath(next, path, computed);
      appliedOps.push({ index: i + 1, op, path, oldVal, newVal: computed, delta: deltaNum });
    } else if (op === 'insert') {
      const keys = path.replace(/^\//, '').split('/');
      const last = keys[keys.length - 1];
      const parentPath = '/' + keys.slice(0, -1).join('/');
      const parentObj = keys.length === 1 ? next : getByPath(next, parentPath);
      if (Array.isArray(parentObj)) {
        if (last === '-') {
          parentObj.push(deepClone(item.value));
        } else {
          const idx = Number(last);
          if (!Number.isNaN(idx)) parentObj.splice(idx, 0, deepClone(item.value));
          else parentObj.push(deepClone(item.value));
        }
      } else {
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
    } else {
      errors.push(`Op #${i + 1}: Phép toán "${op}" không nằm trong 5 phép chuẩn MVU (replace, delta, insert, remove, move).`);
    }
  }

  // Compute human-readable diff
  const flatBefore = flattenPaths(before);
  const flatAfter = flattenPaths(next);
  const allDiffKeys = new Set([...flatBefore.keys(), ...flatAfter.keys()]);
  const diff = [];
  for (const k of [...allDiffKeys].sort()) {
    const a = flatBefore.get(k);
    const b = flatAfter.get(k);
    const isObjA = a !== null && typeof a === 'object' && !Array.isArray(a);
    const isObjB = b !== null && typeof b === 'object' && !Array.isArray(b);
    if (isObjA && isObjB) continue; // compare leaves
    if (!flatBefore.has(k) && flatAfter.has(k)) {
      diff.push({ type: 'added', path: k, before: undefined, after: b });
    } else if (flatBefore.has(k) && !flatAfter.has(k)) {
      diff.push({ type: 'removed', path: k, before: a, after: undefined });
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      diff.push({ type: 'changed', path: k, before: a, after: b });
    }
  }

  return {
    ok: errors.length === 0,
    nextData: next,
    diff,
    appliedOps,
    errors,
    warnings,
  };
}

/**
 * Compile and evaluate a single ST-Prompt-Template (EJS) string asynchronously
 */
export async function evaluateEjsTemplate(rawTemplate, ctx) {
  const pulledEntries = [];
  const mutatedVars = [];
  const warnings = [];
  const _ = createMiniLodash();

  // Strip ST-Prompt-Template @@decorator lines at top before EJS compilation
  const decoratorLines = [];
  const bodyLines = [];
  let inHeader = true;
  for (const line of String(rawTemplate || '').replace(/\r\n/g, '\n').split('\n')) {
    if (inHeader && /^\s*@@[a-z_]+/i.test(line)) {
      decoratorLines.push(line.trim());
    } else {
      if (line.trim() !== '') inHeader = false;
      bodyLines.push(line);
    }
  }

  // Handle <#escape-ejs>...</#escape-ejs>
  const escapedBlocks = [];
  let src = bodyLines.join('\n').replace(/<#escape-ejs>([\s\S]*?)<\/#escape-ejs>/gi, (_, inner) => {
    const token = `__ST_ESC_${escapedBlocks.length}__`;
    escapedBlocks.push(inner);
    return token;
  });

  // Compile EJS tags to async JS function body
  const codeParts = ['let __out = "";\n'];
  const tagRe = /<%([_=#-]?)([\s\S]*?)([_-]?)%>/g;
  let lastIndex = 0;
  let match;

  while ((match = tagRe.exec(src)) !== null) {
    let textChunk = src.slice(lastIndex, match.index);
    const openFlag = match[1];
    const jsBody = match[2];
    const closeFlag = match[3];

    if (openFlag === '_') {
      textChunk = textChunk.replace(/[ \t]+$/, '');
    }
    if (textChunk) {
      codeParts.push(`__out += ${JSON.stringify(textChunk)};\n`);
    }

    if (openFlag === '#') {
      // comment
    } else if (openFlag === '=') {
      codeParts.push(`__out += __escape(${jsBody});\n`);
    } else if (openFlag === '-') {
      codeParts.push(`__out += __raw(${jsBody});\n`);
    } else {
      codeParts.push(`${jsBody}\n`);
    }

    lastIndex = tagRe.lastIndex;
    if (closeFlag === '_' || closeFlag === '-') {
      // slurp trailing single newline or spaces
      const rest = src.slice(lastIndex);
      const slurp = rest.match(/^[ \t]*\r?\n/);
      if (slurp) lastIndex += slurp[0].length;
    }
  }

  const tail = src.slice(lastIndex);
  if (tail) {
    codeParts.push(`__out += ${JSON.stringify(tail)};\n`);
  }
  codeParts.push('return __out;');

  const varsRoot = ctx.variables; // { stat_data: ... }
  const definedGlobals = ctx.definedGlobals || {};

  const getvar = (path, fallback = undefined) => {
    if (!path) return varsRoot;
    if (hasPath(varsRoot, path)) return getByPath(varsRoot, path);
    if (!path.startsWith('stat_data.') && hasPath(varsRoot.stat_data, path)) {
      return getByPath(varsRoot.stat_data, path);
    }
    return fallback;
  };

  const setvar = (path, value, flags = '') => {
    const exists = hasPath(varsRoot, path);
    const curVal = exists ? getByPath(varsRoot, path) : undefined;
    if (flags.includes('nx') && exists) return curVal;
    if (flags.includes('n') && curVal !== null && curVal !== undefined) return curVal;
    if (flags.includes('xx') && !exists) return undefined;
    setByPath(varsRoot, path, deepClone(value));
    mutatedVars.push({ path, value });
    return value;
  };

  const incvar = (path, by = 1) => setvar(path, (Number(getvar(path, 0)) || 0) + Number(by));
  const decvar = (path, by = 1) => setvar(path, (Number(getvar(path, 0)) || 0) - Number(by));
  const delvar = (path) => deleteByPath(varsRoot, path);
  const define = (name, val) => {
    definedGlobals[name] = val;
  };

  const getwi = async (bookName, commentTitle) => {
    const targetTitle = commentTitle !== undefined ? commentTitle : bookName;
    if (commentTitle === undefined) {
      warnings.push(`getwi("${bookName}") chỉ truyền 1 tham số — chuẩn khuyến nghị là await getwi(charLoreBook, "${bookName}").`);
    }
    const entries = ctx.entries || [];
    const exact = entries.find((e) => (e.comment || '') === targetTitle);
    if (!exact) {
      const ci = entries.find((e) => (e.comment || '').toLowerCase() === String(targetTitle).toLowerCase());
      if (ci) {
        warnings.push(`getwi("${targetTitle}") không khớp chữ hoa-thường! Entry thật là "${ci.comment}".`);
      } else {
        warnings.push(`getwi("${targetTitle}") không tìm thấy entry nào khớp trong Worldbook.`);
      }
      return '';
    }
    if (exact.enabled) {
      warnings.push(`getwi target "${exact.comment}" đang enabled: true — có thể bị kích hoạt kép bởi World Info!`);
    }
    pulledEntries.push({ id: exact.id, comment: exact.comment, tokens: estimateTokens(exact.content) });
    return exact.content || '';
  };

  const __raw = (v) => (v === null || v === undefined ? '' : String(v));
  const __escape = (v) => escapeHtml(__raw(v));

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const argNames = [
    'variables',
    'stat_data',
    'getvar',
    'setvar',
    'incvar',
    'decvar',
    'delvar',
    'define',
    'getwi',
    'charLoreBook',
    'runType',
    'lastMessageId',
    '_',
    '__raw',
    '__escape',
    ...Object.keys(definedGlobals),
  ];
  const argVals = [
    varsRoot,
    varsRoot.stat_data,
    getvar,
    setvar,
    incvar,
    decvar,
    delvar,
    define,
    getwi,
    ctx.charLoreBook || '',
    'generate',
    1,
    _,
    __raw,
    __escape,
    ...Object.values(definedGlobals),
  ];

  try {
    const fn = new AsyncFunction(...argNames, codeParts.join(''));
    let output = await fn(...argVals);

    // Restore escaped blocks
    escapedBlocks.forEach((inner, idx) => {
      output = output.replace(`__ST_ESC_${idx}__`, inner);
    });

    if (/\[object Promise\]/.test(output)) {
      warnings.push('Kết quả chứa "[object Promise]" — có thể bạn quên từ khóa `await` trước `getwi(...)`!');
    }

    return {
      ok: true,
      output: output.trim(),
      decorators: decoratorLines,
      pulledEntries,
      mutatedVars,
      warnings,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      output: '',
      decorators: decoratorLines,
      pulledEntries,
      mutatedVars,
      warnings,
      error: `${err.name}: ${err.message}`,
    };
  }
}

/**
 * Check ST-Prompt-Template decorator lifecycle rules on an entry
 */
export function inspectEjsDecorators(content) {
  const issues = [];
  const text = String(content || '');
  const hasLifecycle = /@@(?:preprocessing|generate_before|generate_after|initial_variables|render_before|render_after)/i.test(text);
  const hasAlwaysEnabled = /@@always_enabled/i.test(text);
  const hasPre = /@@preprocessing/i.test(text);
  const hasGen = /@@generate_(?:before|after)/i.test(text);

  if (hasPre && hasGen) {
    issues.push({
      severity: 'CRITICAL',
      message: 'Cấm gộp @@preprocessing với @@generate_before/after trong cùng một entry (Hotfix 2026-09-03)!',
    });
  }

  if (hasLifecycle && !hasAlwaysEnabled) {
    issues.push({
      severity: 'CRITICAL',
      message: 'Entry dùng decorator vòng đời nhưng thiếu @@always_enabled — sẽ bị ST-Prompt-Template bỏ qua âm thầm!',
    });
  } else if (hasLifecycle && hasAlwaysEnabled) {
    // Check adjacency (no blank line between @@always_enabled and next @@decorator)
    if (/@@always_enabled[^\n]*\n\s*\n\s*@@/i.test(text) || /@@(?:preprocessing|generate_before|generate_after|initial_variables|render_before|render_after)[^\n]*\n\s*\n\s*@@always_enabled/i.test(text)) {
      issues.push({
        severity: 'CRITICAL',
        message: 'Có dòng trống xen giữa @@always_enabled và decorator vòng đời — phải đặt liền kề nhau!',
      });
    }
  }

  // Missing await before getwi
  if (/(?<!await\s)getwi\s*\(/.test(text)) {
    issues.push({
      severity: 'MAJOR',
      message: 'Phát hiện gọi getwi(...) không có `await` phía trước — có thể in ra "[object Promise]".',
    });
  }

  return issues;
}

/**
 * Evaluate ALL EJS entries across the card in lifecycle order
 */
export async function evaluateAllEjsEntries(cardState, liveStatData) {
  const entries = cardState?.data?.character_book?.entries || [];
  const charLoreBook = cardState?.data?.character_book?.name || cardState?.data?.extensions?.world || '';
  const ejsEntries = entries.filter((e) => /<%|@@(?:preprocessing|generate_before|always_enabled|initial_variables)/i.test(e.content || ''));

  // Sort by lifecycle phase: initial_variables -> preprocessing -> normal -> generate_before
  const phaseRank = (e) => {
    const c = e.content || '';
    if (/@@initial_variables/i.test(c)) return 0;
    if (/@@preprocessing/i.test(c)) return 1;
    if (/@@generate_before/i.test(c)) return 3;
    return 2;
  };
  const ordered = [...ejsEntries].sort((a, b) => phaseRank(a) - phaseRank(b) || (a.insertion_order - b.insertion_order));

  const workingVars = { stat_data: deepClone(liveStatData || {}) };
  const definedGlobals = {};
  const results = [];

  for (const entry of ordered) {
    const decIssues = inspectEjsDecorators(entry.content);
    const evalRes = await evaluateEjsTemplate(entry.content, {
      entries,
      charLoreBook,
      variables: workingVars,
      definedGlobals,
    });
    results.push({
      id: entry.id,
      comment: entry.comment,
      enabled: entry.enabled,
      constant: entry.constant,
      phase: phaseRank(entry),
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

/**
 * Simulate Native ST checkWorldInfo keyword matching on a sample chat text
 */
export function simulateKeywordTriggers(cardState, sampleText) {
  const entries = cardState?.data?.character_book?.entries || [];
  const text = String(sampleText || '');
  const lower = text.toLowerCase();

  const matchesKey = (k, corpus, corpusLower) => {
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
    return corpusLower.includes(key.toLowerCase());
  };

  const triggered = [];
  const triggeredIds = new Set();

  // Pass 1: constant + direct keyword match
  for (const e of entries) {
    if (!e.enabled) continue;
    if (e.constant) {
      triggered.push({ entry: e, reason: 'constant', matchedKeys: [] });
      triggeredIds.add(e.id);
      continue;
    }
    const matchedPrimary = (e.keys || []).filter((k) => matchesKey(k, text, lower));
    if (!matchedPrimary.length) continue;

    const sec = (e.secondary_keys || []).filter((k) => k.trim());
    let secOk = true;
    if (e.selective && sec.length > 0) {
      const logic = e.extensions?.selectiveLogic ?? 0;
      const hits = sec.filter((k) => matchesKey(k, text, lower));
      if (logic === 0) secOk = hits.length > 0; // AND ANY
      else if (logic === 1) secOk = hits.length < sec.length; // NOT ALL
      else if (logic === 2) secOk = hits.length === 0; // NOT ANY
      else if (logic === 3) secOk = hits.length === sec.length; // AND ALL
    }

    if (secOk) {
      triggered.push({ entry: e, reason: 'keyword', matchedKeys: matchedPrimary });
      triggeredIds.add(e.id);
    }
  }

  // Pass 2: 1-hop recursion check (respecting prevent_recursion & exclude_recursion)
  if (cardState?.data?.character_book?.recursive_scanning) {
    const recCorpus = triggered
      .filter((t) => !t.entry.extensions?.prevent_recursion)
      .map((t) => t.entry.content || '')
      .join('\n');
    const recLower = recCorpus.toLowerCase();

    for (const e of entries) {
      if (!e.enabled || triggeredIds.has(e.id) || e.extensions?.exclude_recursion) continue;
      const matchedPrimary = (e.keys || []).filter((k) => matchesKey(k, recCorpus, recLower));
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
