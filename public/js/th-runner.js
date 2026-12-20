/**
 * Chạy thử script Tavern Helper của card trong iframe cách ly (sandbox="allow-scripts",
 * không same-origin → script không đọc được dữ liệu của app), mỗi script một iframe như TH.
 * Thu về: lỗi khi chạy, sự kiện đăng ký, global khởi tạo, log, và schema Zod thật
 * (registerMvuSchema) kèm kết quả validate [initvar].
 */
import { TH_API } from './th-api.js';
import { thCardData, thScriptEntries, prepareThCode, escapeInlineScript, isMvuFrameworkLoader, thImports, thShimMain, zodToSchemaJson, reviveSchemaNode } from './th-scripts.js';

const BROWSER_GLOBALS = new Set(['require', 'module', 'exports', 'process', 'global', 'Buffer', '__dirname']);

let LIBS_PROMISE = null;
/**
 * Nội dung vendor/th-libs.js (z, _, YAML, jQuery). Iframe sandbox không cùng origin nên không tự tải
 * được file của app → nạp ở đây rồi nhúng thẳng (chạy được cả khi offline).
 */
export function loadThLibs() {
  if (!LIBS_PROMISE) {
    LIBS_PROMISE = fetch(new URL('vendor/th-libs.js', document.baseURI))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((t) => escapeInlineScript(t))
      .catch((err) => {
        LIBS_PROMISE = null;
        throw err;
      });
  }
  return LIBS_PROMISE;
}

function buildSrcdoc(code, cfg, libsText) {
  const shim = `(${thShimMain.toString()})(${JSON.stringify(cfg).replace(/</g, '\\u003c')}, ${zodToSchemaJson.toString()});`;
  const head = `<!DOCTYPE html><html><head><meta charset="utf-8"><script>${libsText}</script><script>${escapeInlineScript(shim)}</script></head><body>\n<script type="module">\n`;
  return { html: `${head}${code}\n</script></body></html>`, lineOffset: head.split('\n').length - 1 };
}

function classifyError(err) {
  const msg = String(err.message || '');
  const ref = err.name === 'ReferenceError' || /is not defined/.test(msg) ? msg.match(/([\p{L}_$][\p{L}\p{N}_$]*) is not defined/u)?.[1] : null;
  if (/Failed to fetch|import(ing)? (a )?(dynamically imported )?module|NetworkError|Load failed|ERR_/i.test(msg)) return { kind: 'network', ref };
  if (err.name === 'SyntaxError') return { kind: 'syntax', ref };
  if (ref && !TH_API.globals.includes(ref) && !TH_API.libs.includes(ref) && !BROWSER_GLOBALS.has(ref)) return { kind: 'undefined', ref };
  if (ref && BROWSER_GLOBALS.has(ref)) return { kind: 'node-only', ref };
  if (/SecurityError|cross-origin|Blocked a frame/i.test(`${err.name} ${msg}`)) return { kind: 'sandbox', ref };
  return { kind: 'runtime', ref };
}

function runOne(entry, ctx) {
  const s = entry.script;
  const base = { id: s.id ?? null, name: s.name || '(không tên)', folder: entry.folder, active: entry.active, imports: thImports(s.content), errors: [], logs: [], events: [], globals: [], waits: [], schemas: [], calls: {} };
  const code = String(s.content || '');
  if (!entry.active) return Promise.resolve({ ...base, status: 'off' });
  if (!code.trim()) return Promise.resolve({ ...base, status: 'empty' });
  if (isMvuFrameworkLoader(code)) return Promise.resolve({ ...base, status: 'mvu-framework' });

  const channel = `th-${Math.random().toString(36).slice(2)}`;
  const cfg = {
    channel,
    api: { version: TH_API.version, globals: TH_API.globals, tavern_events: TH_API.tavern_events, iframe_events: TH_API.iframe_events },
    script: { id: s.id ?? channel, name: base.name, info: s.info || '', buttons: s.button?.buttons || [] },
    statData: ctx.statData || {},
    characterVars: ctx.characterVars || {},
    card: ctx.card,
    charName: ctx.charName,
    userName: 'User',
    firstMes: ctx.firstMes,
  };
  const { html, lineOffset } = buildSrcdoc(prepareThCode(code), cfg, ctx.libsText);
  const result = { ...base, status: 'ok' };

  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    iframe.style.cssText = 'position:fixed;left:-12000px;top:0;width:900px;height:700px;border:0;visibility:hidden;pointer-events:none';
    let settleTimer = null;
    let done = false;
    let booted = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(settleTimer);
      clearTimeout(hardTimer);
      window.removeEventListener('message', onMsg);
      setTimeout(() => iframe.remove(), 60);
      if (!booted) {
        // shim không gửi được tin nào: khung chạy thử bị treo (thường do một script khác lặp vô hạn
        // trong cùng tiến trình iframe) → không có kết quả, đừng báo nhầm là OK
        result.status = 'timeout';
        return resolve(result);
      }
      result.status = result.errors.some((e) => e.kind !== 'network' && e.kind !== 'sandbox') ? 'error' : result.errors.length ? 'warn' : 'ok';
      resolve(result);
    };
    const settle = (ms) => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        try {
          iframe.contentWindow?.postMessage({ __thRunCollect: channel }, '*');
        } catch {
          /* iframe đã đóng */
        }
        setTimeout(finish, 120);
      }, ms);
    };
    const onMsg = (e) => {
      const d = e.data;
      if (!d || d.__thRun !== channel || e.source !== iframe.contentWindow) return;
      const p = d.payload;
      booted = true;
      if (d.type === 'boot') return;
      if (d.type === 'error') {
        const line = p.uncaught && p.line ? Math.max(1, p.line - lineOffset) : null;
        const c = classifyError(p);
        if (result.errors.length < 30 && !result.errors.some((x) => x.message === p.message)) result.errors.push({ ...p, ...c, line });
      } else if (d.type === 'log' && result.logs.length < 60) result.logs.push(p);
      else if (d.type === 'event') result.events.push(p);
      else if (d.type === 'global') result.globals.push(p);
      else if (d.type === 'wait') result.waits.push(p);
      else if (d.type === 'schema') {
        result.schemas.push(p);
        settle(400);
      } else if (d.type === 'calls') result.calls = p || {};
    };
    window.addEventListener('message', onMsg);
    const hardTimer = setTimeout(finish, ctx.timeoutMs);
    iframe.addEventListener('load', () => settle(ctx.settleMs));
    iframe.srcdoc = html;
    (ctx.host || document.body).appendChild(iframe);
  });
}

/**
 * Chạy thử toàn bộ script TH đang bật của card.
 * @returns {Promise<{ version, ranAt, scripts:[], schema:{tree, scriptName, via, ok, issues, stripped}|null }>}
 */
export async function runThRuntime(cardState, { statData = {}, timeoutMs = 20000, settleMs = 1800, concurrency = 2, onProgress } = {}) {
  const d = cardState?.data || {};
  const entries = thScriptEntries(d.extensions?.tavern_helper?.scripts || []);
  const ctx = {
    libsText: await loadThLibs(),
    statData,
    characterVars: d.extensions?.tavern_helper?.variables || {},
    card: thCardData(d),
    charName: d.name || 'Char',
    firstMes: d.first_mes || '',
    timeoutMs,
    settleMs,
  };
  const results = new Array(entries.length);
  let finished = 0;
  const runAt = async (i) => {
    results[i] = await runOne(entries[i], ctx);
    onProgress?.(++finished, entries.length, results[i]);
  };
  // Script đăng ký schema chạy TRƯỚC và MỘT MÌNH: các script giao diện nặng (cả MB) chạy cùng
  // luồng sẽ tranh CPU làm nó hết giờ trước khi kịp gọi registerMvuSchema.
  const owns = (e) => /register(?:Mvu|Variable)Schema\s*\(/.test(String(e.script.content || ''));
  const first = entries.map((e, i) => i).filter((i) => owns(entries[i]));
  const rest = entries.map((e, i) => i).filter((i) => !owns(entries[i]));
  for (const i of first) await runAt(i);
  let next = 0;
  const worker = async () => {
    while (next < rest.length) await runAt(rest[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rest.length) }, worker));

  let schema = null;
  for (const r of results) {
    const sc = r?.schemas?.find((x) => x.stat !== false && x.tree && x.tree.kind === 'object');
    if (sc) {
      schema = { ...sc, scriptId: r.id, scriptName: r.name };
      break;
    }
  }
  return { version: TH_API.version, ranAt: Date.now(), scripts: results, schema };
}

/** Cây schema (dạng Map) để đưa vào parseSchemaFromScripts. */
export function runtimeSchemaResult(report) {
  if (!report?.schema?.tree) return null;
  return {
    hasSchema: true,
    root: reviveSchemaNode(report.schema.tree),
    rootScriptId: report.schema.scriptId,
    rootScriptName: report.schema.scriptName,
    confident: true,
    runtime: true,
  };
}
