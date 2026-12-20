/**
 * ST Card Studio — Main Application Controller
 */

import {
  escapeHtml,
  deepClone,
  estimateTokens,
  formatNumber,
  downloadTextFile,
} from './utils.js';
import {
  normalizeCardData,
  parsePngCardBuffer,
  parseCharxBuffer,
  exportCardV3Json,
  exportStandaloneWorldbookJson,
  POSITION_LABELS,
  SELECTIVE_LOGIC_LABELS,
} from './card-parser.js';
import { parseInitvarYaml } from './yaml-parser.js';
import {
  initializeVariablesFromCard,
  buildFourWayReconciliation,
  applyUpdateVariableBlock,
  evaluateEjsTemplate,
  evaluateAllEjsEntries,
  simulateKeywordTriggers,
} from './variable-engine.js';
import {
  discoverUiRegexWidgets,
  runRegexPipeline,
  extractRenderBlocks,
  renderSafeProseHtml,
  buildInteractiveIframeSrcdoc,
  setThLibsInline,
} from './preview-engine.js';
import { runFullQaAudit, QA_CATEGORIES, applySafeFixes, formatQaMarkdownReport } from './qa-engine.js';
import { parseSchemaFromScripts, setRuntimeSchema } from './schema-parser.js';
import { thScriptList, thScriptEntries, thFolders, thScriptsSignature } from './th-scripts.js';
import { runThRuntime, runtimeSchemaResult, loadThLibs } from './th-runner.js';
import { buildStChatSrcdoc, stBootUrl } from './st-chat-preview.js';
import { TH_API } from './th-api.js';
import { Translator } from './translator.js';
import { planCardTranslation, applyCardTranslation } from './card-translate.js';
import { splitChapters, buildStoryEntries } from './story-import.js';
import { listDictionaries, saveDictionary, deleteDictionary, listSavedPresets, savePresetFile, deletePresetFile, clearPresetFiles } from './dict-store.js';
import { parsePreset, checkPreset, isChatCompletionPreset, pairPrompts, normalizePromptName, textSimilarity, compareSettings, compareTexts, compareRegex, diffLines, diffWords, PRESET_CHECK_GROUPS } from './preset-engine.js';
import { embedCardInPng, listCardChunks } from './png-card.js';
import { prepareCardImage } from './card-image.js';
import { createDemoCard } from './demo-card.js';

const state = {
  card: null,
  liveStatData: {},
  liveVarsViewMode: 'pretty',
  customPreviewMessage: `<thought>\nKiểm tra trạng thái thương cảng sau cơn mưa lớn.\n</thought>\n\n<content>\nTiếng bước chân vang lên trên bến gỗ §h#d4a853Thương Cảng Ánh Trăng§h. Thuyền trưởng §nCassian|Chỉ huy tàu tuần tra Hắc Ưng§n ngẩng đầu nhìn bóng người vừa bước ra khỏi quán rượu.\n</content>\n\n<UpdateVariable>\n<JSONPatch>\n[\n  {"op": "delta", "path": "/Nhân_vật/HP", "value": -10},\n  {"op": "replace", "path": "/Thế_giới/Năm_AN", "value": 990},\n  {"op": "insert", "path": "/Nhân_vật/Túi_đồ/-", "value": "Giấy thông hành dấu sáp đỏ"}\n]\n</JSONPatch>\n</UpdateVariable>`,
  selectedPreviewSource: 'first_mes',
  discoveredWidgets: [],
  selectedEntryId: null,
  entryViewMode: 'read',
  entrySettingsOpen: false,
  wbSidebarCollapsed: false,
  wbFilter: 'all',
  wbSearch: '',
  reconFilter: 'issues',
  reconSearch: '',
  bridgeLogs: [],
  activeBridgeIds: new Map(),
  lastQa: null,
  qaSeverity: 'all',
  qaSearch: '',
  qaCollapsed: new Set(),
};

let qaTimer = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function toast(msg, type = 'info') {
  const wrap = $('#toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  if (type === 'err') el.style.borderLeftColor = 'var(--err)';
  if (type === 'ok') el.style.borderLeftColor = 'var(--ok)';
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function switchTab(tabName) {
  $$('.nav-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  if (tabName === 'preview') renderPreview();
  if (tabName === 'worldbook') renderWorldbook();
  if (tabName === 'variables') renderVariableLab();
  if (tabName === 'meta') renderMetaWorkspace();
  if (tabName === 'qa') renderQaDashboard();
  if (tabName === 'import') renderImportTab();
  if (tabName === 'preset') ensurePresetsLoaded().then(renderPresetTab);
}

function loadCard(rawJson, sourceMeta = {}) {
  state.card = normalizeCardData(rawJson, sourceMeta);
  const initRes = initializeVariablesFromCard(state.card);
  state.liveStatData = deepClone(initRes.statData);
  state.discoveredWidgets = discoverUiRegexWidgets(state.card.data.extensions?.regex_scripts || []);
  state.selectedPreviewSource = 'first_mes';
  const entries = state.card.data.character_book?.entries || [];
  state.selectedEntryId = entries.length ? entries[0].id : null;
  state.bridgeLogs = [];

  updateHeaderBadges();
  clearTimeout(qaTimer);
  refreshQa();
  renderPreview();
  renderWorldbook();
  renderVariableLab();
  renderMetaWorkspace();
  renderQaDashboard(false);
  startThRuntime();
}

function updateHeaderBadges(immediate = false) {
  const d = state.card.data;
  const entries = d.character_book?.entries || [];
  $('#card-badge').textContent = `${d.name}`;
  $('#count-entries').textContent = entries.length;
  $('#count-vars').textContent = Object.keys(state.liveStatData || {}).length;
  $('#count-regex').textContent = (d.extensions?.regex_scripts || []).length;
  $('#count-scripts').textContent = thScriptList(d.extensions?.tavern_helper?.scripts || []).length;

  // QA quét toàn card (~0.5–2s với card lớn) → gom các lần gõ phím liên tiếp lại.
  clearTimeout(qaTimer);
  qaTimer = setTimeout(() => {
    refreshQa();
    if ($('#tab-qa')?.classList.contains('active')) renderQaDashboard(false);
  }, immediate ? 0 : 400);
}

function refreshQa() {
  if (!state.card) return null;
  const qa = runFullQaAudit(state.card, state.liveStatData);
  state.lastQa = qa;
  const qaPill = $('#count-qa');
  const totalBad = qa.counts.CRITICAL + qa.counts.MAJOR;
  qaPill.textContent = totalBad > 0 ? `${totalBad}` : 'OK';
  qaPill.className = `pill ${qa.counts.CRITICAL > 0 ? 'pill-err' : qa.counts.MAJOR > 0 ? 'pill-warn' : 'pill-ok'}`;
  return qa;
}

/* ==========================================
   HUMAN-READABLE STRUCTURED VARIABLE CARDS
   ========================================== */

function formatReadableValue(val) {
  if (val === null || val === undefined) return '<span class="hint-text">—</span>';
  if (typeof val === 'boolean') return val ? '✅ Có' : '▫️ Không';
  if (Array.isArray(val)) {
    if (!val.length) return '<span class="hint-text">(trống)</span>';
    return `<div class="var-val-list">${val
      .slice(0, 12)
      .map((item) => `<span class="var-chip">${escapeHtml(typeof item === 'object' ? JSON.stringify(item) : String(item))}</span>`)
      .join('')}${val.length > 12 ? `<span class="var-chip">+${val.length - 12} mục</span>` : ''}</div>`;
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val);
    if (!entries.length) return '<span class="hint-text">(trống)</span>';
    return entries
      .slice(0, 8)
      .map(([k, v]) => `<div><span class="var-key">${escapeHtml(k.replace(/_/g, ' '))}:</span> ${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : String(v))}</div>`)
      .join('') + (entries.length > 8 ? `<div class="hint-text">… +${entries.length - 8} mục</div>` : '');
  }
  return escapeHtml(String(val));
}

function renderStructuredVarCards(obj) {
  const entries = Object.entries(obj || {});
  if (!entries.length) {
    return '<div class="empty-muted">Chưa có biến trạng thái nào.</div>';
  }

  const rootScalars = [];
  const groups = [];

  for (const [k, v] of entries) {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      groups.push([k, v]);
    } else {
      rootScalars.push([k, v]);
    }
  }

  const htmlParts = [];

  for (const [groupName, groupObj] of groups) {
    const rows = Object.entries(groupObj)
      .map(
        ([k, v]) => `<div class="var-kv-row">
          <span class="var-key">${escapeHtml(k.replace(/_/g, ' '))}</span>
          <span class="var-val">${formatReadableValue(v)}</span>
        </div>`
      )
      .join('');
    htmlParts.push(`<div class="var-group-card">
      <div class="var-group-title">${escapeHtml(groupName.replace(/_/g, ' '))}</div>
      ${rows}
    </div>`);
  }

  if (rootScalars.length) {
    const rows = rootScalars
      .map(
        ([k, v]) => `<div class="var-kv-row">
          <span class="var-key">${escapeHtml(k.replace(/_/g, ' '))}</span>
          <span class="var-val">${formatReadableValue(v)}</span>
        </div>`
      )
      .join('');
    htmlParts.push(`<div class="var-group-card">
      <div class="var-group-title">Thông tin khác</div>
      ${rows}
    </div>`);
  }

  return htmlParts.join('');
}

/* ===========================
   TAB 1: LIVE PREVIEW ENGINE
   =========================== */

function populatePreviewSources() {
  const sel = $('#preview-source-select');
  const d = state.card.data;
  state.discoveredWidgets = discoverUiRegexWidgets(d.extensions?.regex_scripts || []);

  const opts = [
    { value: 'first_mes', label: '🏠 first_mes (Mở đầu / StarterUI)' },
    ...state.discoveredWidgets.map((w) => ({
      value: w.key,
      label: `🎮 Bảng HUD / UI: ${w.name}`,
    })),
    ...(d.alternate_greetings || []).map((_, idx) => ({
      value: `alt_${idx}`,
      label: `alternate_greetings[${idx}]`,
    })),
    { value: 'custom', label: '✏️ Tin nhắn Test (Văn Sắc / Patch)' },
  ];

  sel.innerHTML = opts.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
  if (opts.some((o) => o.value === state.selectedPreviewSource)) {
    sel.value = state.selectedPreviewSource;
  } else {
    state.selectedPreviewSource = 'first_mes';
    sel.value = 'first_mes';
  }

  // Render quick 1-click switcher bar for StarterUI vs In-Game MVU-Zod HUDs
  const hudBar = $('#preview-hud-bar');
  if (state.discoveredWidgets.length > 0) {
    hudBar.hidden = false;
    hudBar.innerHTML = `
      <span class="inline-label">Chuyển nhanh UI:</span>
      <button class="filter-chip ${state.selectedPreviewSource === 'first_mes' ? 'active' : ''}" data-src="first_mes">🏠 Mở đầu (first_mes)</button>
      ${state.discoveredWidgets
        .map(
          (w) => `<button class="filter-chip ${state.selectedPreviewSource === w.key ? 'active' : ''}" data-src="${w.key}">🎮 ${escapeHtml(w.name)}</button>`
        )
        .join('')}
    `;
    hudBar.querySelectorAll('.filter-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedPreviewSource = btn.dataset.src;
        renderPreview();
      });
    });
  } else {
    hudBar.hidden = true;
  }
}

function getPreviewSourceText() {
  const d = state.card.data;
  if (state.selectedPreviewSource === 'first_mes') return d.first_mes || '';
  if (state.selectedPreviewSource.startsWith('hud_')) {
    const widget = state.discoveredWidgets.find((w) => w.key === state.selectedPreviewSource);
    if (!widget) return '';
    return widget.sampleTrigger === '__DIRECT_REGEX_HTML__' ? widget.replaceString : widget.sampleTrigger;
  }
  if (state.selectedPreviewSource.startsWith('alt_')) {
    const idx = Number(state.selectedPreviewSource.slice(4));
    return (d.alternate_greetings || [])[idx] || '';
  }
  return state.customPreviewMessage || '';
}

function setPreviewSourceText(val) {
  const d = state.card.data;
  if (state.selectedPreviewSource === 'first_mes') d.first_mes = val;
  else if (state.selectedPreviewSource.startsWith('alt_')) {
    const idx = Number(state.selectedPreviewSource.slice(4));
    d.alternate_greetings[idx] = val;
  } else {
    state.customPreviewMessage = val;
  }
}

function renderPreview() {
  if (!state.card) return;
  populatePreviewSources();

  const d = state.card.data;
  $('#preview-char-name').textContent = d.nickname || d.name || 'Character';
  $('#preview-char-meta').textContent = `${state.card.spec} · Worldbook: ${d.extensions?.world || '(chưa liên kết)'}`;

  const avatarEl = $('#preview-avatar');
  if (state.card.avatarUrl) {
    avatarEl.innerHTML = `<img src="${state.card.avatarUrl}" alt="Avatar" />`;
  } else {
    avatarEl.textContent = (d.name || 'ST').slice(0, 2).toUpperCase();
  }

  const rawText = getPreviewSourceText();
  $('#preview-raw-textarea').value = rawText;

  const regexScripts = d.extensions?.regex_scripts || [];
  const simDomPurify = $('#chk-dompurify').checked;
  let rxRes = runRegexPipeline(rawText, regexScripts, { plane: 'display', placement: 2, depth: 0 });
  let { blocks, rawScriptWarnings } = extractRenderBlocks(rxRes.text);

  // Fallback for complex HUD regexes whose findRegex has lookaheads/anchors: render replaceString HTML directly
  if (state.selectedPreviewSource.startsWith('hud_') && !blocks.some((b) => b.type === 'html_iframe')) {
    const widget = state.discoveredWidgets.find((w) => w.key === state.selectedPreviewSource);
    if (widget) {
      const directExtracted = extractRenderBlocks(widget.replaceString);
      if (directExtracted.blocks.some((b) => b.type === 'html_iframe')) {
        blocks = directExtracted.blocks;
      } else if (/<html|<!doctype|<div|<style/i.test(widget.replaceString)) {
        blocks = [{ type: 'html_iframe', content: widget.replaceString }];
      }
    }
  }

  const allWarnings = [...rxRes.warnings, ...rawScriptWarnings];
  $('#preview-warnings').innerHTML = allWarnings
    .map((w) => `<div class="alert alert-warn">⚠️ ${escapeHtml(w)}</div>`)
    .join('');

  const outEl = $('#preview-render-output');
  outEl.innerHTML = '';
  state.activeBridgeIds.clear();
  state.thPreview = null;

  if (useThPreview()) {
    renderThPreview(outEl);
  } else if (blocks.length === 0) {
    outEl.innerHTML = '<div class="empty-muted">Nội dung trống. Bấm "✏️ Sửa nguồn" hoặc chọn nguồn khác để xem trước.</div>';
  } else {
    blocks.forEach((blk, idx) => {
      if (blk.type === 'prose') {
        const div = document.createElement('div');
        div.innerHTML = renderSafeProseHtml(blk.content, { simulateDomPurify: simDomPurify });
        outEl.appendChild(div);
      } else if (blk.type === 'html_iframe') {
        const bridgeId = `bridge_${Date.now()}_${idx}`;
        const wrap = document.createElement('div');
        wrap.className = 'st-iframe-wrap';
        const iframe = document.createElement('iframe');
        iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
        iframe.srcdoc = buildInteractiveIframeSrcdoc(blk.content, state.liveStatData, bridgeId);
        wrap.appendChild(iframe);
        outEl.appendChild(wrap);
        state.activeBridgeIds.set(bridgeId, iframe);
      }
    });
  }

  const traceEl = $('#preview-regex-trace');
  if (rxRes.trace.length === 0) {
    traceEl.innerHTML = '<div class="empty-muted">Không có Regex display nào đang bật.</div>';
  } else {
    traceEl.innerHTML = rxRes.trace
      .map(
        (t) => `<div class="trace-row">
          <span>${t.changed ? '✅' : '▫️'} ${escapeHtml(t.name)}</span>
          <span class="pill ${t.elapsedMs > 50 ? 'pill-err' : ''}">${t.elapsedMs}ms</span>
        </div>`
      )
      .join('');
  }

  renderLiveVarsBox();
  renderBridgeLog();
}

/* ---------- Preview "như SillyTavern + Tavern Helper" ---------- */

function hasActiveThScripts() {
  const tree = state.card?.data?.extensions?.tavern_helper?.scripts || [];
  return thScriptEntries(tree).some((e) => e.active && String(e.script.content || '').trim());
}

function useThPreview() {
  const chip = $('#th-preview-chip');
  const has = hasActiveThScripts();
  if (chip) chip.hidden = !has;
  return has && $('#chk-th-preview')?.checked && !state.selectedPreviewSource.startsWith('hud_');
}

/** Chat giả: tin 0 = first_mes + alternate_greetings (swipe), "Tin nhắn Test" thành tin 1. */
function thPreviewMessages() {
  const d = state.card.data;
  const swipes = [d.first_mes || '', ...(d.alternate_greetings || [])];
  const src = state.selectedPreviewSource;
  const swipe_id = src.startsWith('alt_') ? Number(src.slice(4)) + 1 : 0;
  const msgs = [{ name: d.name || 'Char', is_user: false, swipes, swipe_id }];
  if (src === 'custom' && state.customPreviewMessage) msgs.push({ name: d.name || 'Char', is_user: false, swipes: [state.customPreviewMessage], swipe_id: 0 });
  return msgs;
}

function thPreviewRegex(text, isUser, depth) {
  const regexScripts = state.card.data.extensions?.regex_scripts || [];
  return runRegexPipeline(String(text ?? ''), regexScripts, { plane: 'display', placement: isUser ? 1 : 2, depth }).text;
}

async function renderThPreview(outEl) {
  const token = (state.thPreviewToken = (state.thPreviewToken || 0) + 1);
  const wrap = document.createElement('div');
  wrap.className = 'st-iframe-wrap th-st-wrap';
  wrap.innerHTML = '<div class="empty-muted">⏳ Đang dựng trang SillyTavern giả và nạp script Tavern Helper…</div>';
  outEl.appendChild(wrap);
  let libsText = '';
  try {
    libsText = await loadThLibs();
  } catch (err) {
    wrap.innerHTML = `<div class="alert alert-warn">Không tải được thư viện Tavern Helper (vendor/th-libs.js): ${escapeHtml(err.message)}</div>`;
    return;
  }
  if (token !== state.thPreviewToken) return;
  const d = state.card.data;
  const messages = thPreviewMessages();
  const display = messages.map((m, i) => thPreviewRegex(m.swipes[m.swipe_id], m.is_user, messages.length - 1 - i));
  const channel = `thp-${Math.random().toString(36).slice(2)}`;
  const built = buildStChatSrcdoc({ channel, messages, display, scripts: d.extensions?.tavern_helper?.scripts || [], statData: state.liveStatData, characterVars: d.extensions?.tavern_helper?.variables || {}, charName: d.name || 'Char', userName: 'User', libsText, cardData: d });
  const iframe = document.createElement('iframe');
  // allow-same-origin + URL data: → origin riêng (không phải của app), iframe script con cùng origin với nó
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups');
  wrap.innerHTML = '';
  wrap.appendChild(iframe);
  state.thPreview = { channel, iframe, html: built.html, scripts: built.scripts, buttons: built.buttons, errors: 0 };
  iframe.src = stBootUrl(channel);
}

/** Chẩn đoán từ console: await window.__thInspect('.mes_text') */
window.__thInspect = (selector, max) =>
  new Promise((resolve) => {
    const tp = state.thPreview;
    if (!tp) return resolve(null);
    state.thPreviewInspect = null;
    tp.iframe.contentWindow.postMessage({ __thHost: tp.channel, type: 'inspect', selector, max }, '*');
    setTimeout(() => resolve(state.thPreviewInspect), 400);
  });

function onThPreviewMessage(event) {
  const tp = state.thPreview;
  const msg = event.data;
  if (!tp || !msg || event.source !== tp.iframe.contentWindow) return false;
  if (msg.__stBootReady === tp.channel) {
    tp.iframe.contentWindow.postMessage({ __stBoot: tp.channel, html: tp.html }, '*');
    return true;
  }
  if (msg.__thRun !== tp.channel) return false;
  const p = msg.payload || {};
  const reply = (data) => tp.iframe.contentWindow?.postMessage({ __thHost: tp.channel, ...data }, '*');
  if (msg.type === 'scripts') {
    reply({ type: 'scripts', scripts: tp.scripts });
    addBridgeLog('info', `Trang ST giả: chạy ${tp.scripts.length} script Tavern Helper${tp.buttons.length ? ` · nút: ${tp.buttons.join(', ')}` : ''}`);
  } else if (msg.type === 'digest') {
    // trang ST giả không có crypto.subtle (không phải secure context) → app tính hộ
    Promise.resolve()
      .then(() => crypto.subtle.digest(p.alg || 'SHA-256', p.data))
      .then((data) => reply({ type: 'digested', req: p.req, data }))
      .catch((err) => reply({ type: 'digested', req: p.req, error: String(err?.message || err) }));
  } else if (msg.type === 'regex') {
    reply({ type: 'regexed', req: p.req, text: thPreviewRegex(p.text, p.is_user, p.depth || 0) });
  } else if (msg.type === 'fence') {
    const bridgeId = `bridge_th_${Date.now()}_${p.key}`;
    const meta = JSON.stringify({ id: `fence-${p.key}`, name: `Khối html · tin #${p.mesid ?? '?'}`, fence: true, messageId: p.mesid ?? 0 }).replace(/</g, '\\u003c');
    const bind = `<script>try{parent.__thCore&&parent.__thCore.bindScript(window,${meta})}catch(e){}</script>`;
    reply({ type: 'fenceDoc', key: p.key, srcdoc: buildInteractiveIframeSrcdoc(p.html, state.liveStatData, bridgeId, bind) });
  } else if (msg.type === 'vars') {
    state.liveStatData = deepClone(p.stat_data || {});
    renderLiveVarsBox();
    addBridgeLog('ok', 'Script Tavern Helper cập nhật biến');
  } else if (msg.type === 'error') {
    if (tp.errors++ > 40) return true;
    addBridgeLog('err', `${p.script ? `[${p.script}${p.line ? ` · dòng ${p.line}` : ''}] ` : ''}${p.name || 'Error'}: ${p.message}`);
  } else if (msg.type === 'log') {
    if (/error|warn|toast/.test(p.level || '')) addBridgeLog(/error/.test(p.level) ? 'err' : 'info', `${p.script ? `[${p.script}] ` : ''}${p.level}: ${p.msg}`);
  } else if (msg.type === 'inspect') {
    state.thPreviewInspect = p;
  } else if (msg.type === 'ready') {
    addBridgeLog('ok', `Trang ST giả sẵn sàng (${p.messages} tin nhắn, ${p.scripts} script) — bấm thử giao diện bên trái`);
  }
  return true;
}

function renderLiveVarsBox() {
  const pretty = JSON.stringify(state.liveStatData || {}, null, 2);
  $('#live-vars-pretty').innerHTML = renderStructuredVarCards(state.liveStatData);
  $('#live-vars-preview').textContent = pretty;

  const showJson = state.liveVarsViewMode === 'json';
  $('#live-vars-pretty').hidden = showJson;
  $('#live-vars-preview').hidden = !showJson;

  const editor = $('#varlab-json-editor');
  if (editor && document.activeElement !== editor) {
    editor.value = pretty;
  }
  $('#count-vars').textContent = Object.keys(state.liveStatData || {}).length;
}

function addBridgeLog(level, message) {
  const time = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  state.bridgeLogs.unshift({ time, level, message });
  if (state.bridgeLogs.length > 40) state.bridgeLogs.pop();
  renderBridgeLog();
}

function renderBridgeLog() {
  const el = $('#bridge-log');
  if (!state.bridgeLogs.length) {
    el.innerHTML = '<div class="empty-muted">Chưa có tương tác từ giao diện...</div>';
    return;
  }
  el.innerHTML = state.bridgeLogs
    .map((item) => `<div class="log-item ${item.level}"><strong>[${item.time}]</strong> ${escapeHtml(item.message)}</div>`)
    .join('');
}

window.addEventListener('message', (event) => {
  if (onThPreviewMessage(event)) return;
  const msg = event.data;
  if (!msg || !msg.__stStudioBridge) return;
  const iframe = state.activeBridgeIds.get(msg.bridgeId);

  if (msg.type === 'resize' && iframe && msg.payload?.height) {
    iframe.style.height = `${msg.payload.height}px`;
  } else if (msg.type === 'vars_updated') {
    state.liveStatData = deepClone(msg.payload.stat_data || {});
    renderLiveVarsBox();
    addBridgeLog('ok', `${msg.payload.api}() cập nhật biến thành công!`);
    toast('Biến đã được cập nhật từ giao diện tương tác!', 'ok');
    const tp = state.thPreview;
    if (tp) tp.iframe.contentWindow?.postMessage({ __thHost: tp.channel, type: 'setVars', stat_data: state.liveStatData }, '*');
  } else if (msg.type === 'slash') {
    addBridgeLog('ok', `triggerSlash: ${msg.payload.cmd}`);
  } else if (msg.type === 'chat_op') {
    addBridgeLog('ok', `${msg.payload.api}(${msg.payload.count} tin nhắn)`);
  } else if (msg.type === 'log') {
    addBridgeLog(msg.payload.level || 'info', msg.payload.msg);
  }
});

/* ==================================================
   TAB 2: WORLDBOOK CLEAN READER & SPACIOUS EDITOR
   ================================================== */

function renderCleanEntryHtml(entry) {
  const raw = String(entry.content || '').trim();
  if (!raw) {
    return '<div class="empty-muted">Entry này chưa có nội dung. Chuyển sang tab <strong>✏️ Sửa nội dung</strong> để viết.</div>';
  }

  const cLower = (entry.comment || '').toLowerCase();
  if (cLower.includes('[initvar]') || cLower === 'initvar' || /^\s*<initvar>/i.test(raw)) {
    const parsed = parseInitvarYaml(raw);
    if (parsed.errors.length === 0 && Object.keys(parsed.data || {}).length > 0) {
      return `
        <div class="hint-text" style="margin-bottom:12px">Hiển thị dạng bảng dễ đọc từ <code>[initvar]</code> (bấm <strong>✏️ Sửa nội dung</strong> nếu cần sửa YAML gốc):</div>
        <div class="reader-kv-grid">${renderStructuredVarCards(parsed.data)}</div>
      `;
    }
  }

  const logicBlocks = [];
  let text = raw.replace(/\r\n/g, '\n');

  const decorators = [];
  text = text.replace(/^(?:@@[a-z_]+[^\n]*\n?)+/i, (m) => {
    decorators.push(m.trim());
    return '';
  });

  text = text.replace(/<%[_=#-]?[\s\S]*?[_-]?%>/g, (m) => {
    const idx = logicBlocks.length;
    logicBlocks.push({ label: 'Khối logic EJS', code: m.trim() });
    return `\n__READER_FOLD_${idx}__\n`;
  });

  text = text.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, (m) => {
    const idx = logicBlocks.length;
    logicBlocks.push({ label: 'Ví dụ mẫu <UpdateVariable> (ẩn bớt JSON)', code: m.trim() });
    return `\n__READER_FOLD_${idx}__\n`;
  });

  text = text.replace(/```json\s*\n([\s\S]*?)```/gi, (_, inner) => {
    const idx = logicBlocks.length;
    logicBlocks.push({ label: 'Khối dữ liệu JSON (bấm để mở)', code: inner.trim() });
    return `\n__READER_FOLD_${idx}__\n`;
  });

  let html = escapeHtml(text.trim());
  html = html.replace(/^\[STAGE\s+(\d+)\][^\n]*/gim, (m) => `<div class="reader-stage-banner">📖 ${m}</div>`);
  html = html
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');

  const chunks = html.split(/\n{2,}/);
  html = chunks
    .map((block) => {
      const b = block.trim();
      if (!b) return '';
      if (/^<(?:h[1-3]|blockquote|div)|^__READER_FOLD_\d+__$/.test(b)) return b;
      const lines = b.split('\n');
      if (lines.every((l) => /^[-*•]\s+/.test(l.trim()))) {
        return `<ul>${lines.map((l) => `<li>${l.trim().replace(/^[-*•]\s+/, '')}</li>`).join('')}</ul>`;
      }
      return `<p>${b.replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');

  logicBlocks.forEach((blk, idx) => {
    const fold = `<details class="reader-logic-fold"><summary>⚙️ ${escapeHtml(blk.label)}</summary><pre>${escapeHtml(blk.code)}</pre></details>`;
    html = html.replace(`__READER_FOLD_${idx}__`, fold);
  });

  const decBar = decorators.length
    ? `<div style="margin-bottom:12px">${decorators
        .join('\n')
        .split('\n')
        .map((d) => `<span class="pill pill-accent" style="margin-right:6px">${escapeHtml(d)}</span>`)
        .join('')}</div>`
    : '';

  return decBar + (html || '<div class="empty-muted">Entry này chỉ chứa mã logic EJS — mở mục phía trên hoặc bấm <strong>⚡ Xem EJS</strong> để xem nội dung sinh ra.</div>');
}

function getFilteredEntries() {
  const entries = state.card?.data?.character_book?.entries || [];
  const q = state.wbSearch.trim().toLowerCase();

  return entries
    .filter((e) => {
      if (state.wbFilter === 'enabled' && !e.enabled) return false;
      if (state.wbFilter === 'disabled' && e.enabled) return false;
      if (state.wbFilter === 'constant' && !e.constant) return false;
      if (state.wbFilter === 'ejs' && !/<%|@@(?:preprocessing|generate_before|always_enabled)/i.test(e.content || '')) return false;
      if (state.wbFilter === 'depth01' && !(e.extensions?.position === 4 && (e.extensions?.depth === 0 || e.extensions?.depth === 1))) return false;
      if (state.wbFilter === 'initvar' && !(e.comment || '').toLowerCase().includes('initvar')) return false;

      if (!q) return true;
      return (
        String(e.id).includes(q) ||
        (e.comment || '').toLowerCase().includes(q) ||
        (e.keys || []).some((k) => k.toLowerCase().includes(q)) ||
        (e.content || '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => (a.insertion_order ?? 100) - (b.insertion_order ?? 100));
}

function renderWorldbook() {
  if (!state.card) return;
  $('#wb-layout').classList.toggle('sidebar-collapsed', state.wbSidebarCollapsed);

  const allEntries = state.card.data.character_book?.entries || [];
  const filtered = getFilteredEntries();
  const constTokens = allEntries
    .filter((e) => e.enabled && e.constant)
    .reduce((sum, e) => sum + estimateTokens(e.content), 0);
  const budget = state.card.data.character_book?.token_budget || 2048;

  $('#wb-stats-bar').innerHTML = `
    <span>${filtered.length}/${allEntries.length} entries</span>
    <span>Const: <strong>${formatNumber(constTokens)}</strong> / ${formatNumber(budget)}t</span>
  `;

  const listEl = $('#wb-entry-list');
  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty-muted">Không có entry nào khớp bộ lọc.</div>';
  } else {
    listEl.innerHTML = filtered
      .map((e) => {
        const isEjs = /<%|@@(?:preprocessing|generate_before|always_enabled)/i.test(e.content || '');
        const isD01 = e.extensions?.position === 4 && (e.extensions?.depth === 0 || e.extensions?.depth === 1);
        const tok = estimateTokens(e.content);
        const active = e.id === state.selectedEntryId ? 'active' : '';
        return `<button class="wb-item ${active}" data-id="${escapeHtml(String(e.id))}">
          <div class="wb-item-top">
            <span class="dot ${e.enabled ? 'dot-on' : 'dot-off'}"></span>
            <span class="wb-item-title">${escapeHtml(e.comment || `Entry #${e.id}`)}</span>
          </div>
          <div class="wb-item-meta">
            <span class="mini-badge">#${escapeHtml(String(e.id))}</span>
            <span class="mini-badge">ord:${e.insertion_order ?? 100}</span>
            ${e.constant ? '<span class="mini-badge const">CONST</span>' : ''}
            ${isEjs ? '<span class="mini-badge ejs">EJS</span>' : ''}
            ${isD01 ? `<span class="mini-badge depth">@D${e.extensions.depth}</span>` : ''}
            <span class="mini-badge">${tok}t</span>
          </div>
        </button>`;
      })
      .join('');

    listEl.querySelectorAll('.wb-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idStr = btn.dataset.id;
        const found = allEntries.find((x) => String(x.id) === idStr);
        if (found) {
          state.selectedEntryId = found.id;
          renderWorldbook();
        }
      });
    });
  }

  renderWorldbookEditor();
}

function renderWorldbookEditor() {
  const pane = $('#wb-editor-pane');
  const entries = state.card.data.character_book?.entries || [];
  const entry = entries.find((e) => e.id === state.selectedEntryId);

  if (!entry) {
    pane.innerHTML = '<div class="empty-state">Chọn một Entry bên trái để đọc sạch hoặc chỉnh sửa.</div>';
    return;
  }

  const pos = entry.extensions?.position ?? 0;
  const depth = entry.extensions?.depth ?? 4;
  const role = entry.extensions?.role ?? 0;
  const selLogic = entry.extensions?.selectiveLogic ?? 0;
  const tok = estimateTokens(entry.content);
  const isCodeEntry = /<%|@@|registerMvuSchema|<JSONPatch>/i.test(entry.content || '') || (entry.comment || '').toLowerCase().includes('initvar');

  pane.innerHTML = `
    <div class="entry-topbar">
      <div class="entry-title-group">
        <button class="btn btn-xs btn-secondary" id="btn-toggle-wb-sidebar" title="Mở rộng / thu gọn danh sách entry">
          ${state.wbSidebarCollapsed ? '▶ Danh sách' : '◀ Mở rộng'}
        </button>
        <h2 class="entry-heading">${escapeHtml(entry.comment || `Entry #${entry.id}`)}</h2>
      </div>
      <div class="toolbar-group">
        <div class="segmented" id="entry-mode-switcher">
          <button class="seg-btn ${state.entryViewMode === 'read' ? 'active' : ''}" data-mode="read">📖 Đọc sạch</button>
          <button class="seg-btn ${state.entryViewMode === 'edit' ? 'active' : ''}" data-mode="edit">✏️ Sửa nội dung</button>
          <button class="seg-btn ${state.entryViewMode === 'ejs' ? 'active' : ''}" data-mode="ejs">⚡ Xem EJS</button>
        </div>
        <button class="btn btn-xs ${state.entrySettingsOpen ? 'btn-primary' : 'btn-secondary'}" id="btn-toggle-entry-settings">
          ⚙️ Cài đặt
        </button>
      </div>
    </div>

    <div class="entry-summary-pills">
      <label class="toggle-chip" style="color:var(--text)">
        <input type="checkbox" id="quick-enabled" ${entry.enabled ? 'checked' : ''} />
        <span><strong>${entry.enabled ? '🟢 Đang bật' : '⚪ Đang tắt (getwi)'}</strong></span>
      </label>
      <span class="pill">${POSITION_LABELS[pos] || pos}${pos === 4 ? ` · D${depth}` : ''}</span>
      <span class="pill">Order: ${entry.insertion_order ?? 100}</span>
      ${entry.constant ? '<span class="pill pill-accent">Constant</span>' : ''}
      ${entry.keys?.length ? `<span class="pill">Từ khóa: ${escapeHtml(entry.keys.slice(0, 4).join(', '))}${entry.keys.length > 4 ? '…' : ''}</span>` : ''}
      <span class="pill" style="margin-left:auto">${formatNumber(tok)} tokens</span>
    </div>

    <div class="entry-settings-drawer" id="entry-settings-drawer" ${state.entrySettingsOpen ? '' : 'hidden'}>
      <div class="entry-form-grid">
        <div class="field-group" style="grid-column: span 2">
          <label>Tên Entry (comment — dùng cho getwi)</label>
          <input type="text" id="ed-comment" value="${escapeHtml(entry.comment || '')}" />
        </div>
        <div class="field-group">
          <label>Position</label>
          <select id="ed-position">
            ${[0, 1, 2, 3, 4, 5, 6, 7]
              .map((p) => `<option value="${p}" ${pos === p ? 'selected' : ''}>${POSITION_LABELS[p]}</option>`)
              .join('')}
          </select>
        </div>
        <div class="field-group">
          <label>Order</label>
          <input type="number" id="ed-order" value="${entry.insertion_order ?? 100}" />
        </div>
        <div class="field-group">
          <label>Depth (@D)</label>
          <input type="number" id="ed-depth" value="${depth}" min="0" />
        </div>
        <div class="field-group">
          <label>Role</label>
          <select id="ed-role">
            <option value="0" ${role === 0 || role === 'system' ? 'selected' : ''}>system (0)</option>
            <option value="1" ${role === 1 || role === 'user' ? 'selected' : ''}>user (1)</option>
            <option value="2" ${role === 2 || role === 'assistant' ? 'selected' : ''}>assistant (2)</option>
          </select>
        </div>
        <div class="field-group">
          <label>Selective Logic</label>
          <select id="ed-sel-logic">
            ${[0, 1, 2, 3]
              .map((l) => `<option value="${l}" ${selLogic === l ? 'selected' : ''}>${SELECTIVE_LOGIC_LABELS[l]}</option>`)
              .join('')}
          </select>
        </div>
      </div>

      <div class="entry-form-grid">
        <div class="field-group">
          <label>Từ khóa chính (keys — cách nhau bằng dấu phẩy)</label>
          <input type="text" id="ed-keys" value="${escapeHtml((entry.keys || []).join(', '))}" />
        </div>
        <div class="field-group">
          <label>Từ khóa phụ (secondary_keys)</label>
          <input type="text" id="ed-sec-keys" value="${escapeHtml((entry.secondary_keys || []).join(', '))}" />
        </div>
      </div>

      <div class="checkbox-row">
        <label><input type="checkbox" id="ed-constant" ${entry.constant ? 'checked' : ''} /> Constant</label>
        <label><input type="checkbox" id="ed-selective" ${entry.selective ? 'checked' : ''} /> Selective</label>
        <label><input type="checkbox" id="ed-ignore-budget" ${entry.extensions?.ignore_budget ? 'checked' : ''} /> ignoreBudget</label>
        <label><input type="checkbox" id="ed-prev-rec" ${entry.extensions?.prevent_recursion ? 'checked' : ''} /> prevent_recursion</label>
        <label><input type="checkbox" id="ed-excl-rec" ${entry.extensions?.exclude_recursion ? 'checked' : ''} /> exclude_recursion</label>
        <div style="margin-left:auto;display:flex;gap:6px">
          <button class="btn btn-xs btn-secondary" id="btn-dup-entry">Nhân bản</button>
          <button class="btn btn-xs btn-danger" id="btn-del-entry">Xóa Entry</button>
        </div>
      </div>
    </div>

    <div class="entry-body-scroll" id="entry-body-scroll">
      ${
        state.entryViewMode === 'read'
          ? `<article class="entry-reader-card">${renderCleanEntryHtml(entry)}</article>`
          : state.entryViewMode === 'edit'
            ? `<div style="max-width:960px;margin:0 auto">
                <textarea id="ed-content" class="prose-textarea ${isCodeEntry ? 'is-code' : ''}" spellcheck="false" placeholder="Nhập nội dung entry tại đây...">${escapeHtml(entry.content || '')}</textarea>
              </div>`
            : `<div id="entry-ejs-preview" style="max-width:880px;margin:0 auto"><div class="empty-muted">Đang chạy thử EJS với bộ biến hiện tại...</div></div>`
      }
    </div>
  `;

  $('#btn-toggle-wb-sidebar').addEventListener('click', () => {
    state.wbSidebarCollapsed = !state.wbSidebarCollapsed;
    $('#wb-layout').classList.toggle('sidebar-collapsed', state.wbSidebarCollapsed);
    $('#btn-toggle-wb-sidebar').textContent = state.wbSidebarCollapsed ? '▶ Danh sách' : '◀ Mở rộng';
  });

  $$('#entry-mode-switcher .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.entryViewMode = btn.dataset.mode;
      renderWorldbookEditor();
    });
  });

  $('#btn-toggle-entry-settings').addEventListener('click', () => {
    state.entrySettingsOpen = !state.entrySettingsOpen;
    renderWorldbookEditor();
  });

  $('#quick-enabled').addEventListener('change', (e) => {
    entry.enabled = e.target.checked;
    updateHeaderBadges();
    renderWorldbook();
  });

  const syncSettings = () => {
    entry.comment = $('#ed-comment').value;
    const newPos = Number($('#ed-position').value);
    entry.extensions.position = newPos;
    entry.position = newPos === 1 ? 'after_char' : 'before_char';
    entry.insertion_order = Number($('#ed-order').value) || 0;
    entry.extensions.depth = Number($('#ed-depth').value) || 0;
    entry.extensions.role = Number($('#ed-role').value) || 0;
    entry.extensions.selectiveLogic = Number($('#ed-sel-logic').value) || 0;
    entry.keys = $('#ed-keys').value.split(',').map((s) => s.trim()).filter(Boolean);
    entry.secondary_keys = $('#ed-sec-keys').value.split(',').map((s) => s.trim()).filter(Boolean);
    entry.constant = $('#ed-constant').checked;
    entry.selective = $('#ed-selective').checked;
    entry.extensions.ignore_budget = $('#ed-ignore-budget').checked;
    entry.extensions.prevent_recursion = $('#ed-prev-rec').checked;
    entry.extensions.exclude_recursion = $('#ed-excl-rec').checked;
    $('.entry-heading').textContent = entry.comment || `Entry #${entry.id}`;
    updateHeaderBadges();
    renderWorldbookListOnly();
  };

  ['#ed-comment', '#ed-position', '#ed-order', '#ed-depth', '#ed-role', '#ed-sel-logic', '#ed-keys', '#ed-sec-keys', '#ed-constant', '#ed-selective', '#ed-ignore-budget', '#ed-prev-rec', '#ed-excl-rec'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', syncSettings);
  });

  const contentTa = $('#ed-content');
  if (contentTa) {
    contentTa.addEventListener('input', () => {
      entry.content = contentTa.value;
      updateHeaderBadges();
      renderWorldbookListOnly();
    });
  }

  if (state.entryViewMode === 'ejs') {
    const outBox = $('#entry-ejs-preview');
    const charLoreBook = state.card.data.character_book?.name || state.card.data.extensions?.world || '';
    evaluateEjsTemplate(entry.content, {
      entries: state.card.data.character_book?.entries || [],
      charLoreBook,
      variables: { stat_data: deepClone(state.liveStatData) },
    }).then((res) => {
      if (!outBox) return;
      outBox.innerHTML = `
        <div class="entry-reader-card">
          <div class="section-head">
            <span><strong>${res.ok ? '✅ Kết quả sau khi chạy EJS' : '❌ Lỗi thực thi EJS'}</strong></span>
            <span class="pill">${estimateTokens(res.output)} tokens</span>
          </div>
          ${res.error ? `<div class="alert alert-err">${escapeHtml(res.error)}</div>` : ''}
          ${res.warnings.map((w) => `<div class="alert alert-warn">⚠️ ${escapeHtml(w)}</div>`).join('')}
          ${res.pulledEntries.length ? `<div class="hint-text">Đã kéo qua <code>getwi()</code>: ${res.pulledEntries.map((p) => `<span class="pill pill-accent">${escapeHtml(p.comment)}</span>`).join(' ')}</div>` : ''}
          <div style="margin-top:12px;white-space:pre-wrap">${escapeHtml(res.output || '(Không xuất nội dung với bộ biến hiện tại — thử đổi biến trong tab Test Biến)')}</div>
        </div>
      `;
    });
  }

  $('#btn-dup-entry')?.addEventListener('click', () => {
    const copy = deepClone(entry);
    const maxId = entries.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
    copy.id = maxId + 1;
    copy.comment = `${copy.comment} (Copy)`;
    entries.push(copy);
    state.selectedEntryId = copy.id;
    updateHeaderBadges();
    renderWorldbook();
    toast('Đã nhân bản entry.', 'ok');
  });

  $('#btn-del-entry')?.addEventListener('click', () => {
    const idx = entries.findIndex((x) => x.id === entry.id);
    if (idx !== -1) {
      entries.splice(idx, 1);
      state.selectedEntryId = entries[0]?.id ?? null;
      updateHeaderBadges();
      renderWorldbook();
      toast('Đã xóa entry.');
    }
  });
}

function renderWorldbookListOnly() {
  const allEntries = state.card.data.character_book?.entries || [];
  const filtered = getFilteredEntries();
  const listEl = $('#wb-entry-list');
  listEl.querySelectorAll('.wb-item').forEach((btn) => {
    const found = filtered.find((x) => String(x.id) === btn.dataset.id);
    if (found) {
      btn.querySelector('.wb-item-title').textContent = found.comment || `Entry #${found.id}`;
      btn.querySelector('.dot').className = `dot ${found.enabled ? 'dot-on' : 'dot-off'}`;
    }
  });
  const constTokens = allEntries
    .filter((e) => e.enabled && e.constant)
    .reduce((sum, e) => sum + estimateTokens(e.content), 0);
  const budget = state.card.data.character_book?.token_budget || 2048;
  $('#wb-stats-bar').innerHTML = `
    <span>${filtered.length}/${allEntries.length} entries</span>
    <span>Const: <strong>${formatNumber(constTokens)}</strong> / ${formatNumber(budget)}t</span>
  `;
}

/* ===========================
   TAB 3: VARIABLE TEST LAB
   =========================== */

const RECON_LABEL = {
  CASE_MISMATCH: 'Lệch hoa-thường',
  NOT_IN_SCHEMA: 'Không có trong Schema',
  ENUM_MISMATCH: 'Ngoài enum',
  RUNTIME_UNDEFINED: 'Undefined khi chạy',
  UNVERIFIED: 'Chưa xác minh',
};

/** Cây Schema Zod (đọc tĩnh) để kiểm tra đường dẫn JSONPatch; null nếu không chắc chắn. */
function currentSchemaTree() {
  const res = parseSchemaFromScripts(thScriptList(state.card?.data?.extensions?.tavern_helper?.scripts || []));
  return res.confident ? res.root : null;
}

function renderVariableLab() {
  if (!state.card) return;
  const initRes = initializeVariablesFromCard(state.card);

  const diagEl = $('#initvar-diagnostics');
  const msgs = [];
  const sourceNames = (initRes.sources || []).map((src) => `<strong>${escapeHtml(src.comment || 'initvar')}</strong>`);
  if (initRes.errors.length === 0 && initRes.warnings.length === 0) {
    msgs.push(
      sourceNames.length
        ? `<div class="alert alert-ok">✅ Parse YAML sạch từ ${sourceNames.join(', ')} (không lỗi Colon Trap, entry đã tắt).</div>`
        : `<div class="alert alert-ok">✅ Không lỗi khởi tạo biến.</div>`
    );
  } else if (sourceNames.length > 1) {
    msgs.push(`<div class="alert alert-ok">ℹ️ MVU gộp ${sourceNames.length} entry [initvar]: ${sourceNames.join(', ')}</div>`);
  }
  const where = (x) => (x.entryId !== undefined && x.entryId !== null ? ` <span class="hint-text">(Entry #${escapeHtml(String(x.entryId))})</span>` : '');
  initRes.errors.forEach((e) => msgs.push(`<div class="alert alert-err">❌ ${escapeHtml(e.message)}${where(e)}</div>`));
  initRes.warnings.forEach((w) => msgs.push(`<div class="alert ${w.severity === 'CRITICAL' ? 'alert-err' : 'alert-warn'}">⚠️ ${escapeHtml(w.message)}${where(w)}</div>`));
  diagEl.innerHTML = msgs.join('');

  $('#varlab-json-editor').value = JSON.stringify(state.liveStatData, null, 2);

  const recon = buildFourWayReconciliation(state.card, state.liveStatData);
  $('#recon-summary').innerHTML = `
    <div class="kpi-card"><div class="kpi-val">${recon.summary.total}</div><div class="kpi-lbl">Tổng đường dẫn</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:var(--ok)">${recon.summary.ok}</div><div class="kpi-lbl">Hợp lệ / Đồng bộ</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:${recon.summary.warnings ? 'var(--warn)' : 'var(--ok)'}">${recon.summary.warnings}</div><div class="kpi-lbl">Lệch / Thiếu thật</div></div>
    <div class="kpi-card"><div class="kpi-val">${recon.schemaInfo.hasSchema ? (recon.schemaInfo.hasRecordAnywhere ? 'Zod + record' : 'Zod 4') : 'Không'}</div><div class="kpi-lbl">Schema</div></div>
  `;

  const q = state.reconSearch.trim().toLowerCase();
  let rows = recon.rows;
  if (state.reconFilter === 'issues') rows = rows.filter((r) => r.severity);
  else if (state.reconFilter === 'ejs') rows = rows.filter((r) => r.inEjs);
  if (q) rows = rows.filter((r) => r.path.toLowerCase().includes(q));

  const tbody = $('#recon-table tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-muted">${state.reconFilter === 'issues' ? '✅ Không có biến nào bị lệch hay thiếu!' : 'Không tìm thấy biến khớp bộ lọc.'}</td></tr>`;
  } else {
    tbody.innerHTML = rows
      .slice(0, 250)
      .map((r) => {
        const valPreview = r.isContainer
          ? '{...}'
          : r.value === undefined
            ? '—'
            : String(Array.isArray(r.value) ? `[${r.value.length}]` : r.value).slice(0, 24);
        const badgeCls = r.severity === 'CRITICAL' ? 'pill-err' : r.severity === 'MAJOR' ? 'pill-warn' : r.status === 'OK' ? 'pill-ok' : '';
        const label = r.status === 'OK' ? r.note : `${RECON_LABEL[r.status] || r.status}`;
        return `<tr>
          <td><code style="word-break:break-all">${escapeHtml(r.path)}</code></td>
          <td>${escapeHtml(valPreview)}</td>
          <td>${r.inInitvar ? '✅' : '❌'}</td>
          <td>${r.inSchema === null ? '—' : r.inSchema ? '✅' : '⚠️'}</td>
          <td>${r.inEjs ? `✅(${r.ejsEntries.length})` : '▫️'}</td>
          <td><span class="pill ${badgeCls}" title="${escapeHtml(r.note)}">${escapeHtml(label)}</span>${r.status !== 'OK' ? `<div class="hint-text recon-note">${escapeHtml(r.note)}</div>` : ''}</td>
        </tr>`;
      })
      .join('') + (rows.length > 250 ? `<tr><td colspan="6" class="empty-muted">Đang hiển thị 250/${rows.length} dòng — dùng ô tìm kiếm để lọc nhanh.</td></tr>` : '');
  }
}

async function runBatchEjsTest() {
  const outEl = $('#ejs-batch-results');
  const res = await evaluateAllEjsEntries(state.card, state.liveStatData);
  if (!res.results.length) {
    outEl.innerHTML = '<div class="empty-muted">Card này không có entry EJS nào.</div>';
    return res;
  }

  outEl.innerHTML = res.results
    .map((r) => {
      const ok = r.ok && r.decoratorIssues.length === 0;
      return `<div class="result-item">
        <div class="result-item-head">
          <span>${ok ? '✅' : '❌'} ${escapeHtml(r.comment)}</span>
          <div class="toolbar-group">
            ${r.phase && r.phase !== 'normal' ? `<span class="pill" title="Thứ tự chạy theo decorator">@@${escapeHtml(r.phase)}</span>` : ''}
            ${r.pulledEntries.length ? `<span class="pill pill-accent">getwi: ${r.pulledEntries.length}</span>` : ''}
            <span class="pill">${r.tokens} tok</span>
          </div>
        </div>
        ${r.decoratorIssues.map((d) => `<div class="alert alert-err" style="margin-top:6px">🚫 ${escapeHtml(d.message)}</div>`).join('')}
        ${r.error ? `<div class="alert alert-err" style="margin-top:6px">❌ ${escapeHtml(r.error)}</div>` : ''}
        ${r.warnings.map((w) => `<div class="alert alert-warn" style="margin-top:6px">⚠️ ${escapeHtml(w)}</div>`).join('')}
        ${r.pulledEntries.length ? `<div class="hint-text" style="margin-top:6px">Đã kéo: ${r.pulledEntries.map((p) => `<code>${escapeHtml(p.comment)}</code> (${p.tokens}t)`).join(', ')}</div>` : ''}
        <div class="result-output">${escapeHtml(r.output || '(Không xuất nội dung với bộ biến hiện tại)')}</div>
      </div>`;
    })
    .join('');

  return res;
}

function runKeywordSim() {
  const text = $('#kw-sim-input').value;
  const res = simulateKeywordTriggers(state.card, text);
  const el = $('#kw-sim-results');
  if (!res.triggered.length) {
    el.innerHTML = '<div class="empty-muted">Không có entry Worldbook nào được kích hoạt bởi câu mẫu này.</div>';
    return;
  }
  el.innerHTML = `
    <div class="alert ${res.overBudget ? 'alert-warn' : 'alert-ok'}">
      Kích hoạt <strong>${res.triggered.length}</strong> entries · Tổng ước tính: <strong>${formatNumber(res.totalTokens)}</strong> / ${formatNumber(res.budget)} tokens
    </div>
    ${res.triggered
      .map(
        (t) => `<div class="trace-row">
          <span><strong>${escapeHtml(t.entry.comment)}</strong> ${t.matchedKeys.length ? `<span class="hint-text">(${escapeHtml(t.matchedKeys.join(', '))})</span>` : ''}</span>
          <span class="pill ${t.reason === 'constant' ? 'pill-accent' : 'pill-ok'}">${t.reason} · ${estimateTokens(t.entry.content)}t</span>
        </div>`
      )
      .join('')}
  `;
}

/* ===========================
   TAB 4: META, REGEX & SCRIPTS
   =========================== */

function renderMetaWorkspace() {
  if (!state.card) return;
  const d = state.card.data;
  const bookName = d.character_book?.name || '';
  const mismatchWorld = bookName && d.extensions?.world !== bookName;

  $('#sub-meta-card').innerHTML = `
    <div class="card-box" style="max-width:960px">
      <div class="section-head">
        <h3>Thông Tin Cốt Lõi Character Card (${escapeHtml(state.card.spec)})</h3>
        ${mismatchWorld ? `<button class="btn btn-xs btn-accent" id="btn-sync-world">⚡ Đồng bộ extensions.world = "${escapeHtml(bookName)}"</button>` : ''}
      </div>
      <div class="entry-form-grid">
        <div class="field-group"><label>Tên nhân vật (name)</label><input type="text" id="meta-name" value="${escapeHtml(d.name || '')}" /></div>
        <div class="field-group"><label>Biệt danh V3 (nickname)</label><input type="text" id="meta-nick" value="${escapeHtml(d.nickname || '')}" /></div>
        <div class="field-group"><label>Tác giả (creator)</label><input type="text" id="meta-creator" value="${escapeHtml(d.creator || '')}" /></div>
        <div class="field-group"><label>Phiên bản (character_version)</label><input type="text" id="meta-ver" value="${escapeHtml(d.character_version || '')}" /></div>
        <div class="field-group"><label>extensions.world</label><input type="text" id="meta-ext-world" value="${escapeHtml(d.extensions?.world || '')}" /></div>
        <div class="field-group"><label>character_book.name</label><input type="text" id="meta-book-name" value="${escapeHtml(bookName)}" /></div>
      </div>
      <div class="field-group" style="margin-top:10px"><label>Description</label><textarea id="meta-desc" class="code-textarea" rows="5">${escapeHtml(d.description || '')}</textarea></div>
      <div class="field-group" style="margin-top:10px"><label>Personality</label><textarea id="meta-pers" class="code-textarea" rows="3">${escapeHtml(d.personality || '')}</textarea></div>
      <div class="field-group" style="margin-top:10px"><label>Scenario</label><textarea id="meta-scen" class="code-textarea" rows="3">${escapeHtml(d.scenario || '')}</textarea></div>
      <div class="field-group" style="margin-top:10px"><label>Creator Notes</label><textarea id="meta-notes" class="code-textarea" rows="4">${escapeHtml(d.creator_notes || '')}</textarea></div>
    </div>
  `;

  if (mismatchWorld) {
    $('#btn-sync-world').addEventListener('click', () => {
      d.extensions.world = bookName;
      updateHeaderBadges();
      renderMetaWorkspace();
      toast('Đã đồng bộ extensions.world khớp với character_book.name!', 'ok');
    });
  }

  const bindMeta = (id, fn) => $(id).addEventListener('input', (e) => { fn(e.target.value); updateHeaderBadges(); });
  bindMeta('#meta-name', (v) => (d.name = v));
  bindMeta('#meta-nick', (v) => (d.nickname = v));
  bindMeta('#meta-creator', (v) => (d.creator = v));
  bindMeta('#meta-ver', (v) => (d.character_version = v));
  bindMeta('#meta-ext-world', (v) => (d.extensions.world = v));
  bindMeta('#meta-book-name', (v) => (d.character_book.name = v));
  bindMeta('#meta-desc', (v) => (d.description = v));
  bindMeta('#meta-pers', (v) => (d.personality = v));
  bindMeta('#meta-scen', (v) => (d.scenario = v));
  bindMeta('#meta-notes', (v) => (d.creator_notes = v));

  const regexScripts = d.extensions?.regex_scripts || [];
  $('#sub-meta-regex').innerHTML = `
    <div class="varlab-grid" style="padding:0;height:auto">
      <div class="varlab-col">
        <div class="card-box">
          <div class="section-head">
            <h3>Danh Sách Regex Gắn Kèm Card (${regexScripts.length})</h3>
            <button class="btn btn-xs btn-primary" id="btn-add-regex">+ Thêm Regex</button>
          </div>
          <div class="stack-list" id="regex-list-editor">
            ${
              regexScripts.length
                ? regexScripts
                    .map(
                      (r, idx) => `<div class="result-item">
                        <div class="result-item-head">
                          <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                            <input type="checkbox" class="rx-toggle" data-idx="${idx}" ${!r.disabled ? 'checked' : ''} />
                            <span>${escapeHtml(r.scriptName || `Regex #${idx + 1}`)}</span>
                          </label>
                          <div class="toolbar-group">
                            <span class="pill ${r.promptOnly ? 'pill-accent' : ''}">${r.promptOnly ? 'promptOnly' : ''}${r.markdownOnly ? ' markdownOnly' : ''}</span>
                            <button class="btn btn-xs btn-danger rx-del" data-idx="${idx}">Xóa</button>
                          </div>
                        </div>
                        <div class="field-group" style="margin-top:8px">
                          <label>findRegex</label>
                          <input type="text" class="rx-find" data-idx="${idx}" value="${escapeHtml(r.findRegex || '')}" />
                        </div>
                        <div class="field-group" style="margin-top:6px">
                          <label>replaceString</label>
                          <textarea class="code-textarea rx-rep" data-idx="${idx}" rows="3">${escapeHtml(r.replaceString || '')}</textarea>
                        </div>
                      </div>`
                    )
                    .join('')
                : '<div class="empty-muted">Chưa có Regex nào trong Card.</div>'
            }
          </div>
        </div>
      </div>

      <div class="varlab-col">
        <div class="card-box">
          <div class="section-head">
            <h3>So Sánh Hai Mặt Phẳng (Prompt Plane vs Display Plane)</h3>
            <button class="btn btn-xs btn-accent" id="btn-test-dual-regex">▶ Chạy So Sánh</button>
          </div>
          <textarea id="dual-regex-input" class="code-textarea" rows="6">${escapeHtml(state.customPreviewMessage)}</textarea>
          <div id="dual-regex-output" class="result-box"></div>
        </div>
      </div>
    </div>
  `;

  $('#btn-add-regex').addEventListener('click', () => {
    regexScripts.push({
      id: `rx-${Date.now()}`,
      scriptName: 'Regex mới',
      findRegex: '/<example>[\\s\\S]*?<\\/example>/gi',
      replaceString: '',
      trimStrings: [],
      placement: [2],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      substituteRegex: 0,
      minDepth: 0,
      maxDepth: null,
    });
    updateHeaderBadges();
    renderMetaWorkspace();
  });

  $$('.rx-toggle').forEach((el) =>
    el.addEventListener('change', () => {
      regexScripts[Number(el.dataset.idx)].disabled = !el.checked;
      updateHeaderBadges();
    })
  );
  $$('.rx-find').forEach((el) =>
    el.addEventListener('input', () => {
      regexScripts[Number(el.dataset.idx)].findRegex = el.value;
    })
  );
  $$('.rx-rep').forEach((el) =>
    el.addEventListener('input', () => {
      regexScripts[Number(el.dataset.idx)].replaceString = el.value;
    })
  );
  $$('.rx-del').forEach((el) =>
    el.addEventListener('click', () => {
      regexScripts.splice(Number(el.dataset.idx), 1);
      updateHeaderBadges();
      renderMetaWorkspace();
    })
  );

  $('#btn-test-dual-regex').addEventListener('click', () => {
    const sample = $('#dual-regex-input').value;
    const promptRes = runRegexPipeline(sample, regexScripts, { plane: 'prompt', placement: 2, depth: 0 });
    const displayRes = runRegexPipeline(sample, regexScripts, { plane: 'display', placement: 2, depth: 0 });
    $('#dual-regex-output').innerHTML = `
      <div class="result-item">
        <div class="result-item-head"><span>🧠 Prompt Plane (Gửi lên LLM)</span><span class="pill">${estimateTokens(promptRes.text)} tok</span></div>
        <div class="result-output">${escapeHtml(promptRes.text)}</div>
      </div>
      <div class="result-item">
        <div class="result-item-head"><span>👁 Display Plane (Hiển thị cho người chơi)</span><span class="pill">${estimateTokens(displayRes.text)} tok</span></div>
        <div class="result-output">${escapeHtml(displayRes.text)}</div>
      </div>
    `;
  });

  renderThScriptsPanel();
}

/* ===========================
   TAVERN HELPER — SCRIPT & CHẠY THỬ
   =========================== */

const fmtKB = (n) => (n >= 1024 ? `${formatNumber(Math.round(n / 1024))} KB` : `${n} B`);

function thStatusHtml() {
  const card = state.card;
  if (!card) return '';
  const tree = card.data.extensions?.tavern_helper?.scripts || [];
  if (!thScriptList(tree).length) return '';
  const run = state.thRun;
  if (run?.running) return `<span class="pill pill-accent">⏳ Đang chạy thử ${run.done}/${run.total} script…</span>`;
  const rt = card.thRuntime;
  if (!rt) return '<span class="hint-text">Chưa chạy thử.</span>';
  if (rt.error) return `<span class="pill pill-err">Không chạy thử được: ${escapeHtml(rt.error)}</span>`;
  if (rt.signature !== thScriptsSignature(tree)) return '<span class="pill pill-warn">Script đã sửa — bấm "Chạy thử lại" để cập nhật kết quả</span>';
  const ran = rt.scripts.filter((r) => r && !['off', 'empty', 'mvu-framework'].includes(r.status));
  const bad = ran.filter((r) => r.status === 'error').length;
  const stuck = ran.filter((r) => r.status === 'timeout').length;
  const parts = [`<span class="pill ${bad ? 'pill-err' : 'pill-ok'}">${bad ? `✗ ${bad}/${ran.length} script lỗi khi chạy` : `✓ ${ran.length - stuck} script chạy không lỗi`}</span>`];
  if (stuck) parts.push(`<span class="pill pill-warn">⌛ ${stuck} script không phản hồi — tải lại trang rồi bấm "Chạy thử lại"</span>`);
  if (rt.schema) {
    const keys = rt.schema.tree?.children?.length ?? 0;
    parts.push(`<span class="pill ${rt.schema.ok === false ? 'pill-err' : 'pill-ok'}">Schema thật từ "${escapeHtml(rt.schema.scriptName)}" · ${keys} nhánh gốc · [initvar] ${rt.schema.ok === false ? `${rt.schema.issues.length} lỗi` : 'hợp lệ'}</span>`);
  } else if (tree.length && thScriptList(tree).some((s) => /registerMvuSchema/.test(s.content || ''))) {
    parts.push('<span class="pill pill-warn">Không bắt được schema khi chạy thử — dùng phân tích tĩnh</span>');
  }
  return parts.join(' ');
}

function renderThRunStatus() {
  const el = $('#th-run-status');
  if (el) el.innerHTML = thStatusHtml();
}

const TH_STATUS_LABEL = {
  ok: ['pill-ok', '✓ chạy OK'],
  warn: ['pill-warn', '⚠ có cảnh báo'],
  error: ['pill-err', '✗ lỗi khi chạy'],
  off: ['', '⏸ tắt'],
  empty: ['', 'rỗng'],
  'mvu-framework': ['pill-accent', 'nạp MVU (app giả lập)'],
  timeout: ['pill-warn', '⌛ không phản hồi'],
};

function thResultHtml(r) {
  if (!r || ['off', 'empty', 'mvu-framework'].includes(r.status)) return '';
  if (r.status === 'timeout') return '<div class="th-err th-err-network">Khung chạy thử không phản hồi (trình duyệt bận hoặc một script lặp vô hạn). Tải lại trang rồi bấm "Chạy thử lại".</div>';
  const errs = r.errors
    .map((e) => `<div class="th-err th-err-${e.kind}"><strong>${escapeHtml(e.kind === 'undefined' ? `Thiếu "${e.ref}"` : e.kind === 'network' ? 'Không tải được' : e.kind === 'syntax' ? 'Lỗi cú pháp' : e.name || 'Lỗi')}</strong>${e.line ? ` · dòng ${e.line}` : ''}: ${escapeHtml(e.message)}</div>`)
    .join('');
  const list = (label, arr) => (arr.length ? `<div class="th-meta"><span class="qa-meta-lbl">${label}</span><span>${arr.map((x) => `<code>${escapeHtml(x)}</code>`).join(' ')}</span></div>` : '');
  const sch = r.schemas.map((s) => `<div class="th-meta"><span class="qa-meta-lbl">${escapeHtml(s.via)}</span><span>${s.tree?.kind === 'object' ? `${s.tree.children.length} nhánh gốc` : 'schema'} · [initvar] ${s.ok === false ? `<strong style="color:var(--err)">${s.issues.length} lỗi</strong>: ${escapeHtml(s.issues.slice(0, 3).map((i) => `${i.path || '(gốc)'} — ${i.message}`).join(' · '))}` : 'hợp lệ'}</span></div>`).join('');
  const calls = Object.entries(r.calls || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([k, n]) => `${k}${n > 1 ? `×${n}` : ''}`);
  const logs = r.logs.filter((l) => /error|warn/.test(l.level)).slice(0, 8);
  return `<details class="th-run-details"${r.status === 'error' ? ' open' : ''}><summary>Kết quả chạy thử · ${r.events.length} sự kiện · ${r.errors.length} lỗi</summary>
    ${errs}${sch}${list('Sự kiện đăng ký', [...new Set(r.events)].slice(0, 24))}${list('Global khởi tạo', r.globals)}${list('Chờ global', r.waits)}${list('API đã gọi', calls)}${list('Import', r.imports)}
    ${logs.length ? `<div class="th-meta"><span class="qa-meta-lbl">Console</span><span>${logs.map((l) => `<div class="th-log th-log-${escapeHtml(l.level)}">${escapeHtml(l.msg)}</div>`).join('')}</span></div>` : ''}
  </details>`;
}

function renderThScriptsPanel() {
  const d = state.card.data;
  const tree = d.extensions?.tavern_helper?.scripts || [];
  const entries = thScriptEntries(tree);
  const folders = thFolders(tree);
  const rt = state.card.thRuntime;
  const fresh = rt && rt.signature === thScriptsSignature(tree);
  const resultOf = (s) => (fresh ? rt.scripts.find((r) => r && (r.id ?? null) === (s.id ?? null) && r.name === (s.name || '(không tên)')) : null);
  let lastFolder;
  const rows = entries
    .map((e, idx) => {
      const s = e.script;
      const head =
        e.folder !== lastFolder && e.folder
          ? (() => {
              const f = folders.find((x) => x.name === e.folder);
              return `<div class="th-folder"><label class="check-inline"><input type="checkbox" class="th-folder-toggle" data-folder="${escapeHtml(e.folder)}" ${f?.enabled !== false ? 'checked' : ''}/> 📁 <strong>${escapeHtml(e.folder)}</strong></label>${f?.enabled === false ? ' <span class="pill">thư mục tắt — script bên trong không chạy</span>' : ''}</div>`;
            })()
          : '';
      lastFolder = e.folder;
      const r = resultOf(s);
      const [cls, label] = r ? TH_STATUS_LABEL[r.status] || ['', r.status] : e.active ? ['', ''] : TH_STATUS_LABEL.off;
      const btns = (s.button?.buttons || []).filter((b) => b?.name);
      const size = String(s.content || '').length;
      return `${head}<div class="result-item th-script ${e.folder ? 'in-folder' : ''} ${e.active ? '' : 'is-off'}">
        <div class="result-item-head">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;min-width:0">
            <input type="checkbox" class="th-toggle" data-idx="${idx}" ${s.enabled !== false ? 'checked' : ''} />
            <strong class="th-name">${escapeHtml(s.name || `Script #${idx + 1}`)}</strong>
          </label>
          <span class="toolbar-group">${label ? `<span class="pill ${cls}">${label}</span>` : ''}<span class="pill">${fmtKB(size)}</span></span>
        </div>
        ${s.info ? `<div class="hint-text th-info">${escapeHtml(String(s.info).slice(0, 300))}</div>` : ''}
        ${btns.length ? `<div class="th-buttons">${btns.map((b) => `<span class="pill ${b.visible === false ? '' : 'pill-accent'}" title="${b.visible === false ? 'Nút đang ẩn' : 'Nút hiện trên thanh công cụ'}">🔘 ${escapeHtml(b.name)}</span>`).join('')}</div>` : ''}
        ${r ? thResultHtml(r) : ''}
        <details class="th-code-details" data-idx="${idx}"><summary>Xem / sửa code (${fmtKB(size)})</summary></details>
      </div>`;
    })
    .join('');

  $('#sub-meta-scripts').innerHTML = `
    <div class="card-box" style="max-width:1080px">
      <div class="section-head">
        <div><h3>Tavern Helper Scripts (${entries.length}${folders.length ? ` · ${folders.length} thư mục` : ''})</h3>
          <p class="hint-text">Danh mục API theo Tavern Helper ${escapeHtml(TH_API.version)}. App chạy thử từng script đang bật trong khung cách ly (giả lập TH: biến, sự kiện, MVU, zod, lodash, jQuery) để bắt lỗi khi chạy và lấy Schema Zod thật.</p></div>
        <button class="btn btn-sm btn-accent" id="th-rerun" ${entries.length ? '' : 'disabled'}>▶ Chạy thử lại</button>
      </div>
      <div id="th-run-status" class="toolbar-group" style="flex-wrap:wrap;margin-bottom:10px">${thStatusHtml()}</div>
      <div class="stack-list">${rows || '<div class="empty-muted">Card này không chứa TavernHelper script nào.</div>'}</div>
    </div>
  `;

  $('#th-rerun')?.addEventListener('click', () => startThRuntime({ force: true }));
  $$('.th-toggle').forEach((el) =>
    el.addEventListener('change', () => {
      entries[Number(el.dataset.idx)].script.enabled = el.checked;
      updateHeaderBadges();
      renderThRunStatus();
    })
  );
  $$('.th-folder-toggle').forEach((el) =>
    el.addEventListener('change', () => {
      const f = folders.find((x) => x.name === el.dataset.folder);
      if (f) f.enabled = el.checked;
      updateHeaderBadges();
      renderThScriptsPanel();
    })
  );
  // code lớn (cả MB) chỉ dựng textarea khi mở ra
  $$('.th-code-details').forEach((el) =>
    el.addEventListener('toggle', () => {
      if (!el.open || el.querySelector('textarea')) return;
      const s = entries[Number(el.dataset.idx)].script;
      const ta = document.createElement('textarea');
      ta.className = 'code-textarea th-code';
      ta.rows = 16;
      ta.spellcheck = false;
      ta.style.marginTop = '8px';
      ta.value = s.content || '';
      ta.addEventListener('input', () => {
        s.content = ta.value;
        updateHeaderBadges();
        renderThRunStatus();
      });
      el.appendChild(ta);
    })
  );
}

let thRunToken = 0;

/** Chạy thử script TH của card hiện tại (tự gọi khi mở card; force = chạy lại dù script chưa đổi). */
async function startThRuntime({ force = false } = {}) {
  const card = state.card;
  if (!card) return;
  const tree = card.data.extensions?.tavern_helper?.scripts || [];
  const list = thScriptList(tree);
  const signature = thScriptsSignature(tree);
  if (!list.length) {
    card.thRuntime = null;
    setRuntimeSchema(list, null);
    return;
  }
  if (!force && card.thRuntime?.signature === signature) return;
  const token = ++thRunToken;
  state.thRun = { running: true, done: 0, total: thScriptEntries(tree).length };
  renderThRunStatus();
  let report;
  try {
    const statData = initializeVariablesFromCard(card).statData;
    report = await runThRuntime(card, {
      statData,
      onProgress: (done, total) => {
        if (token !== thRunToken) return;
        state.thRun = { running: true, done, total };
        renderThRunStatus();
      },
    });
  } catch (err) {
    report = { version: TH_API.version, scripts: [], schema: null, error: err.message };
  }
  if (token !== thRunToken || state.card !== card) return;
  report.signature = signature;
  card.thRuntime = report;
  state.thRun = { running: false };
  setRuntimeSchema(list, runtimeSchemaResult(report));
  refreshQa();
  renderVariableLab();
  renderThScriptsPanel();
  if ($('#tab-qa')?.classList.contains('active')) renderQaDashboard(false);
}

/* ===========================
   TAB 5: QA 0..7 DASHBOARD
   =========================== */

const SEV_ORDER = { CRITICAL: 0, MAJOR: 1, MINOR: 2 };
const FIX_LABEL = {
  always_enabled: 'Thêm @@always_enabled',
  world_link: 'Đồng bộ extensions.world',
  initvar_disable: 'Tắt entry [initvar]',
};

function jumpToTarget(target) {
  if (!target) return;
  if (target.type === 'entry') {
    state.selectedEntryId = target.id;
    state.entryViewMode = 'edit';
    switchTab('worldbook');
  } else if (target.type === 'variables') {
    switchTab('variables');
  } else if (target.type === 'regex') {
    switchTab('meta');
    activateMetaSubtab('meta-regex');
  } else if (target.type === 'scripts') {
    switchTab('meta');
    activateMetaSubtab('meta-scripts');
  } else if (target.type === 'meta') {
    switchTab('meta');
    activateMetaSubtab('meta-card');
  } else if (target.type === 'worldbook') {
    switchTab('worldbook');
  }
}

function afterCardMutation(msg) {
  renderWorldbook();
  renderMetaWorkspace();
  renderVariableLab();
  clearTimeout(qaTimer);
  refreshQa();
  renderQaDashboard(false);
  if (msg) toast(msg, 'ok');
}

function renderQaDashboard(recompute = true) {
  if (!state.card) return;
  const qa = recompute || !state.lastQa ? refreshQa() : state.lastQa;
  const fixable = qa.issues.filter((i) => i.fix);

  $('#qa-summary').innerHTML = `
    <div class="kpi-card"><div class="kpi-val" style="color:${qa.passed ? 'var(--ok)' : 'var(--err)'}">${qa.passed ? 'PASS' : 'CẦN SỬA'}</div><div class="kpi-lbl">Trạng thái tổng</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:var(--err)">${qa.counts.CRITICAL}</div><div class="kpi-lbl">CRITICAL</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:var(--warn)">${qa.counts.MAJOR}</div><div class="kpi-lbl">MAJOR</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:var(--text-muted)">${qa.counts.MINOR}</div><div class="kpi-lbl">MINOR</div></div>
    <div class="kpi-card"><div class="kpi-val">${qa.stats.ejsEntries}/${qa.stats.entries}</div><div class="kpi-lbl">Entry EJS / tổng</div></div>
    <div class="kpi-card"><div class="kpi-val">${qa.stats.getwiCalls}</div><div class="kpi-lbl">Lệnh getwi đã dò</div></div>
  `;

  const sevBtn = (val, label) => `<button class="btn btn-xs ${state.qaSeverity === val ? 'btn-accent' : 'btn-secondary'} qa-sev" data-sev="${val}">${label}</button>`;
  $('#qa-toolbar').innerHTML = `
    <div class="toolbar-group">
      ${sevBtn('all', 'Tất cả')}
      ${sevBtn('CRITICAL', `CRITICAL (${qa.counts.CRITICAL})`)}
      ${sevBtn('MAJOR', `MAJOR (${qa.counts.MAJOR})`)}
      ${sevBtn('MINOR', `MINOR (${qa.counts.MINOR})`)}
      <input type="search" id="qa-search" class="qa-search" placeholder="Lọc theo entry, biến, mô tả…" value="${escapeHtml(state.qaSearch)}" />
    </div>
    <div class="toolbar-group">
      <button class="btn btn-xs btn-secondary" id="btn-qa-copy-md" title="Sao chép báo cáo theo định dạng card/QA.md">📋 Copy báo cáo</button>
      <button class="btn btn-xs btn-secondary" id="btn-qa-dl-md">⬇ Tải .md</button>
      <button class="btn btn-xs btn-accent" id="btn-qa-autofix" ${fixable.length ? '' : 'disabled'} title="Chỉ sửa lỗi cơ học an toàn: @@always_enabled, extensions.world, tắt entry [initvar]">🛠 Tự sửa an toàn (${fixable.length})</button>
    </div>
  `;

  const q = state.qaSearch.trim().toLowerCase();
  const visible = qa.issues
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => state.qaSeverity === 'all' || item.severity === state.qaSeverity)
    .filter(({ item }) => !q || [item.title, item.detail, item.location, item.suggestion].some((t) => String(t || '').toLowerCase().includes(q)));

  const renderIssue = ({ item, idx }) => {
    const cls = item.severity === 'CRITICAL' ? 'pill-err' : item.severity === 'MAJOR' ? 'pill-warn' : '';
    return `<div class="result-item qa-issue sev-${item.severity.toLowerCase()}">
      <div class="result-item-head">
        <div class="qa-issue-title">
          <span class="pill ${cls}">${item.severity}</span>
          <strong>${escapeHtml(item.title)}</strong>
        </div>
        <div class="toolbar-group">
          ${item.fix ? `<button class="btn btn-xs btn-accent qa-fix" data-idx="${idx}">🛠 ${escapeHtml(FIX_LABEL[item.fix.kind] || 'Sửa')}</button>` : ''}
          ${item.target ? `<button class="btn btn-xs btn-secondary qa-jump" data-idx="${idx}">Đi tới →</button>` : ''}
        </div>
      </div>
      ${item.location ? `<div class="qa-meta"><span class="qa-meta-lbl">Vị trí</span><code>${escapeHtml(item.location)}</code></div>` : ''}
      <div class="qa-meta"><span class="qa-meta-lbl">Mô tả</span><span>${escapeHtml(item.detail)}</span></div>
      ${item.suggestion ? `<div class="qa-meta"><span class="qa-meta-lbl">Đề xuất</span><span>${escapeHtml(item.suggestion)}</span></div>` : ''}
    </div>`;
  };

  const groups = QA_CATEGORIES.map((cat) => {
    const all = qa.issues.filter((i) => i.category === cat.id);
    const shown = visible
      .filter(({ item }) => item.category === cat.id)
      .sort((a, b) => SEV_ORDER[a.item.severity] - SEV_ORDER[b.item.severity]);
    const key = String(cat.id);
    const collapsed = state.qaCollapsed.has(key);
    const worst = all.reduce((w, i) => Math.min(w, SEV_ORDER[i.severity]), 3);
    const headCls = worst === 0 ? 'pill-err' : worst === 1 ? 'pill-warn' : '';
    const label = cat.id === 'X' ? 'Bổ sung' : `Hạng mục ${cat.id}`;
    const desc = escapeHtml(cat.title.replace(/^.*?—\s*/, ''));
    if (!all.length) {
      return `<div class="qa-group qa-group-clean"><div class="qa-group-head"><span class="pill pill-ok">✓</span><strong>[${label}]</strong><span class="hint-text">${desc} — Không phát hiện lỗi.</span></div></div>`;
    }
    const body = collapsed
      ? ''
      : shown.length
        ? `<div class="stack-list">${shown.map(renderIssue).join('')}</div>`
        : '<div class="empty-muted">Không có mục nào khớp bộ lọc.</div>';
    return `<div class="qa-group">
      <button class="qa-group-head qa-group-toggle" data-key="${key}">
        <span class="pill ${headCls}">${all.length}</span>
        <strong>[${label}]</strong>
        <span class="hint-text">${desc}</span>
        <span class="qa-caret">${collapsed ? '▸' : '▾'}</span>
      </button>
      ${cat.id === 1 ? '<div class="qa-group-action"><button class="btn btn-xs btn-accent qa-goto-translate">🈯 Dịch phần chữ Hán bằng từ điển →</button></div>' : ''}
      ${body}
    </div>`;
  });

  const listEl = $('#qa-issue-list');
  listEl.innerHTML = (qa.issues.length ? '' : '<div class="alert alert-ok">🛡 Không phát hiện lỗi nào trong 8 hạng mục QA 0–7.</div>') + groups.join('');

  const reportText = () => formatQaMarkdownReport(state.card, qa, { includeMinor: true });
  $$('.qa-sev').forEach((b) =>
    b.addEventListener('click', () => {
      state.qaSeverity = b.dataset.sev;
      renderQaDashboard(false);
    })
  );
  const search = $('#qa-search');
  search.addEventListener('input', () => {
    clearTimeout(search._t);
    search._t = setTimeout(() => {
      state.qaSearch = search.value;
      renderQaDashboard(false);
      const el = $('#qa-search');
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 200);
  });
  $('#btn-qa-copy-md').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(reportText());
      toast('Đã copy báo cáo QA (Markdown)!', 'ok');
    } catch {
      toast('Trình duyệt chặn clipboard — hãy dùng nút Tải .md', 'err');
    }
  });
  $('#btn-qa-dl-md').addEventListener('click', () => {
    const slug = (state.card.data.name || 'card').replace(/[^\p{L}\p{N}_-]+/gu, '_');
    downloadTextFile(`${slug}_QA.md`, reportText(), 'text/markdown;charset=utf-8');
  });
  $('#btn-qa-autofix').addEventListener('click', () => {
    const kinds = [...new Set(fixable.map((i) => i.fix.kind))];
    const changes = applySafeFixes(state.card, kinds);
    afterCardMutation(changes.length ? `Đã tự sửa ${changes.length} chỗ (${kinds.map((k) => FIX_LABEL[k] || k).join(', ')}).` : 'Không có gì để sửa.');
  });
  listEl.querySelectorAll('.qa-group-toggle').forEach((btn) =>
    btn.addEventListener('click', () => {
      const key = btn.dataset.key;
      if (state.qaCollapsed.has(key)) state.qaCollapsed.delete(key);
      else state.qaCollapsed.add(key);
      renderQaDashboard(false);
    })
  );
  listEl.querySelectorAll('.qa-jump').forEach((btn) => btn.addEventListener('click', () => jumpToTarget(qa.issues[Number(btn.dataset.idx)].target)));
  listEl.querySelectorAll('.qa-goto-translate').forEach((btn) => btn.addEventListener('click', () => switchTab('import')));
  listEl.querySelectorAll('.qa-fix').forEach((btn) =>
    btn.addEventListener('click', () => {
      const fix = qa.issues[Number(btn.dataset.idx)].fix;
      const changes = applySafeFixes(state.card, [fix.kind], fix.entryId ?? null);
      afterCardMutation(changes.length ? `Đã sửa: ${FIX_LABEL[fix.kind] || fix.kind}` : 'Không có gì để sửa.');
    })
  );
}

function activateMetaSubtab(name) {
  $$('.subtab').forEach((b) => b.classList.toggle('active', b.dataset.subtab === name));
  $$('.subpanel').forEach((p) => p.classList.toggle('active', p.id === `sub-${name}`));
}

/* ===========================
   TAB 6: NHẬP TRUYỆN & DỊCH CARD
   =========================== */

const translator = new Translator();
const importState = {
  dictLoading: null,
  dicts: [], // { name, kind, size, builtin }
  plan: null,
  selected: new Set(),
  undo: null,
  chapters: [],
};

/** Nạp từ điển phiên âm có sẵn + từ điển người dùng đã lưu (một lần). */
function ensureDictionaries() {
  if (importState.dictLoading) return importState.dictLoading;
  importState.dictLoading = (async () => {
    try {
      const res = await fetch('/dict/phienam.txt');
      if (res.ok) {
        const size = translator.addDictionary('Phiên âm Hán-Việt (có sẵn)', await res.text(), 'phienam');
        importState.dicts.push({ name: 'Phiên âm Hán-Việt (có sẵn)', kind: 'phienam', size, builtin: true });
      }
    } catch {
      /* offline: vẫn dùng được từ điển người dùng */
    }
    for (const d of await listDictionaries()) {
      const size = translator.addDictionary(d.name, d.text, d.kind);
      importState.dicts.push({ name: d.name, kind: d.kind, size, builtin: false });
    }
    renderDictStatus();
    return translator;
  })();
  return importState.dictLoading;
}

const DICT_KIND_LABEL = { names: 'Names', vietphrase: 'VietPhrase', phienam: 'Phiên âm' };

function renderDictStatus() {
  const el = $('#dict-status');
  if (!el) return;
  if (!importState.dicts.length) {
    el.innerHTML = '<span class="hint-text">Đang nạp từ điển…</span>';
    return;
  }
  el.innerHTML = importState.dicts
    .map(
      (d) => `<span class="dict-chip" title="${escapeHtml(d.name)}">
        <span class="pill ${d.kind === 'names' ? 'pill-accent' : d.kind === 'vietphrase' ? 'pill-ok' : ''}">${DICT_KIND_LABEL[d.kind] || d.kind}</span>
        ${escapeHtml(d.name)} · ${formatNumber(d.size)} mục
        ${d.builtin ? '' : `<button class="btn-link dict-del" data-name="${escapeHtml(d.name)}" title="Xóa từ điển này">✕</button>`}
      </span>`
    )
    .join('');
  el.querySelectorAll('.dict-del').forEach((b) =>
    b.addEventListener('click', async () => {
      const name = b.dataset.name;
      translator.removeDictionary(name);
      importState.dicts = importState.dicts.filter((d) => d.name !== name);
      await deleteDictionary(name).catch(() => {});
      renderDictStatus();
      toast(`Đã xóa từ điển "${name}"`);
    })
  );
}

function renderImportTab() {
  renderDictStatus();
  ensureDictionaries();
}

function truncateMiddle(s, n = 220) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** Đoạn trích quanh chữ Hán đầu tiên để xem trước trước/sau. */
function cjkSnippet(before, after) {
  const chars = [...before];
  const i = Math.max(0, chars.findIndex((c) => /[㐀-鿿぀-ヿ]/u.test(c)));
  const from = Math.max(0, i - 40);
  return { b: chars.slice(from, from + 200).join(''), a: [...after].slice(from, from + 260).join('') };
}

function renderTranslatePlan() {
  const plan = importState.plan;
  const sumEl = $('#translate-summary');
  const listEl = $('#translate-list');
  if (!plan) {
    sumEl.innerHTML = '';
    listEl.innerHTML = '';
    return;
  }
  if (!plan.items.length) {
    sumEl.innerHTML = '<div class="alert alert-ok">✅ Không còn chữ Hán/Kana nào cần dịch ở các mục an toàn.</div>';
    listEl.innerHTML = '';
    return;
  }
  const sel = importState.selected;
  sumEl.innerHTML = `
    <div class="alert alert-ok">
      Tìm thấy <strong>${plan.items.length}</strong> mục · ${formatNumber(plan.totals.cjkBefore)} ký tự CJK → còn ${formatNumber(plan.totals.cjkAfter)} sau dịch
      · giữ nguyên ${formatNumber(plan.protectedCount)} tên biến/enum/comment
      ${plan.skipped.scripts ? ` · bỏ qua ${plan.skipped.scripts} script` : ''}${plan.skipped.dataEntries ? ` · ${plan.skipped.dataEntries} entry [initvar]` : ''}${plan.skipped.comments ? ` · ${plan.skipped.comments} comment` : ''}
    </div>
    <div class="toolbar-group" style="margin:8px 0">
      <button class="btn btn-xs btn-secondary" id="tr-sel-default">Chọn mặc định</button>
      <button class="btn btn-xs btn-secondary" id="tr-sel-all">Chọn tất cả</button>
      <button class="btn btn-xs btn-secondary" id="tr-sel-none">Bỏ chọn</button>
      <button class="btn btn-xs btn-accent" id="tr-apply">✅ Áp dụng ${sel.size} mục đã chọn</button>
    </div>`;
  listEl.innerHTML = plan.items
    .slice(0, 400)
    .map((it, idx) => {
      const { b, a } = cjkSnippet(it.before, it.after);
      return `<div class="result-item tr-item">
        <label class="result-item-head" style="cursor:pointer">
          <span><input type="checkbox" class="tr-check" data-idx="${idx}" ${sel.has(it.id) ? 'checked' : ''} />
            <span class="pill">${escapeHtml(it.group)}</span> <strong>${escapeHtml(truncateMiddle(it.label, 90))}</strong></span>
          <span class="pill ${it.cjkAfter ? 'pill-warn' : 'pill-ok'}">CJK ${it.cjkBefore} → ${it.cjkAfter}</span>
        </label>
        ${it.note ? `<div class="hint-text" style="margin-top:4px">⚠️ ${escapeHtml(it.note)}</div>` : ''}
        <div class="tr-diff"><div class="tr-before">${escapeHtml(b)}</div><div class="tr-after">${escapeHtml(a)}</div></div>
      </div>`;
    })
    .join('') + (plan.items.length > 400 ? `<div class="empty-muted">Hiển thị 400/${plan.items.length} mục — các mục còn lại vẫn được áp dụng theo lựa chọn mặc định.</div>` : '');

  const setSel = (fn) => {
    importState.selected = new Set(plan.items.filter(fn).map((i) => i.id));
    renderTranslatePlan();
  };
  $('#tr-sel-default').addEventListener('click', () => setSel((i) => i.defaultOn));
  $('#tr-sel-all').addEventListener('click', () => setSel(() => true));
  $('#tr-sel-none').addEventListener('click', () => setSel(() => false));
  $('#tr-apply').addEventListener('click', () => applyTranslation([...importState.selected]));
  listEl.querySelectorAll('.tr-check').forEach((c) =>
    c.addEventListener('change', () => {
      const id = plan.items[Number(c.dataset.idx)].id;
      if (c.checked) sel.add(id);
      else sel.delete(id);
      $('#tr-apply').textContent = `✅ Áp dụng ${sel.size} mục đã chọn`;
    })
  );
}

async function buildTranslatePlan() {
  if (!state.card) return null;
  await ensureDictionaries();
  if (!translator.ready) {
    toast('Chưa có từ điển nào — hãy nạp file từ điển .txt', 'err');
    return null;
  }
  const plan = planCardTranslation(state.card, translator, { includeComments: $('#tr-include-comments').checked });
  importState.plan = plan;
  importState.selected = new Set(plan.items.filter((i) => i.defaultOn).map((i) => i.id));
  return plan;
}

function applyTranslation(ids) {
  const plan = importState.plan;
  if (!plan || !ids.length) {
    toast('Chưa chọn mục nào để dịch.', 'err');
    return;
  }
  importState.undo = deepClone(state.card.data);
  const n = applyCardTranslation(state.card, plan.items, ids);
  $('#btn-translate-undo').disabled = false;
  importState.plan = null;
  renderTranslatePlan();
  afterCardMutation(`Đã dịch ${n} mục. Có thể bấm "Hoàn tác" nếu chưa ưng.`);
  renderPreview();
  updateHeaderBadges(true);
}

/* ---------- Nhập truyện ---------- */

function storyOptions() {
  return {
    storyTitle: $('#story-title').value.trim(),
    prefix: $('#story-prefix').value.trim(),
    mode: $('#story-mode').value,
    enabled: $('#story-enabled').checked,
    maxChars: Math.max(500, Number($('#story-maxchars').value) || 6000),
    translate: $('#story-translate').checked,
  };
}

function renderStoryPreview() {
  const el = $('#story-preview');
  const chapters = importState.chapters;
  $('#btn-story-add').disabled = !chapters.length;
  if (!chapters.length) {
    el.innerHTML = '';
    return;
  }
  const totalTokens = chapters.reduce((n, c) => n + c.tokens, 0);
  el.innerHTML = `<div class="alert alert-ok">Tách được <strong>${chapters.length}</strong> phần · ≈ ${formatNumber(totalTokens)} tokens. Bỏ chọn chương không muốn nhập.</div>
    ${chapters
      .map(
        (c, i) => `<label class="trace-row" style="cursor:pointer">
          <span><input type="checkbox" class="story-check" data-idx="${i}" checked /> <strong>${escapeHtml(truncateMiddle(c.title, 80))}</strong>
          <span class="hint-text">${escapeHtml(truncateMiddle(c.body.replace(/\s+/g, ' '), 90))}</span></span>
          <span class="pill">${formatNumber(c.chars)} ký tự · ${formatNumber(c.tokens)}t</span>
        </label>`
      )
      .join('')}`;
}

function splitStoryInput() {
  const opts = storyOptions();
  importState.chapters = splitChapters($('#story-input').value, { maxChars: opts.maxChars });
  renderStoryPreview();
  if (!importState.chapters.length) toast('Chưa có nội dung để tách.', 'err');
}

async function addStoryToWorldbook() {
  if (!state.card) return;
  const opts = storyOptions();
  const picked = [...document.querySelectorAll('.story-check')].filter((c) => c.checked).map((c) => importState.chapters[Number(c.dataset.idx)]);
  if (!picked.length) {
    toast('Chưa chọn chương nào.', 'err');
    return;
  }
  let transform = (s) => s;
  if (opts.translate) {
    await ensureDictionaries();
    if (translator.ready) transform = (s) => translator.convert(s).text;
  }
  const book = state.card.data.character_book || (state.card.data.character_book = { name: state.card.data.name || 'Worldbook', entries: [] });
  book.entries = book.entries || [];
  const created = buildStoryEntries(picked, book.entries, { ...opts, transform });
  book.entries.push(...created);
  state.selectedEntryId = created[0]?.id ?? state.selectedEntryId;
  importState.chapters = [];
  renderStoryPreview();
  updateHeaderBadges();
  afterCardMutation(`Đã thêm ${created.length} entry "${opts.prefix}" vào Worldbook${opts.enabled ? '' : ' (đang tắt)'}.`);
}

function wireImportTab() {
  $('#dict-file').addEventListener('change', async (e) => {
    const kind = $('#dict-kind').value;
    for (const file of e.target.files) {
      const text = await file.text();
      const name = `${file.name}`;
      const size = translator.addDictionary(name, text, kind);
      if (!size) {
        toast(`"${file.name}" không có dòng dạng 中文=nghĩa nào.`, 'err');
        translator.removeDictionary(name);
        continue;
      }
      importState.dicts = importState.dicts.filter((d) => d.name !== name).concat({ name, kind, size, builtin: false });
      await saveDictionary({ name, kind, text }).catch(() => toast('Không lưu được vào trình duyệt — từ điển chỉ dùng trong phiên này.', 'err'));
      toast(`Đã nạp ${formatNumber(size)} mục từ "${file.name}" (${DICT_KIND_LABEL[kind]})`, 'ok');
    }
    e.target.value = '';
    renderDictStatus();
  });
  $('#btn-translate-plan').addEventListener('click', async () => {
    if (await buildTranslatePlan()) renderTranslatePlan();
  });
  $('#btn-translate-quick').addEventListener('click', async () => {
    const plan = await buildTranslatePlan();
    if (!plan) return;
    if (!plan.items.length) {
      renderTranslatePlan();
      toast('Không còn chữ Hán/Kana nào cần dịch.', 'ok');
      return;
    }
    applyTranslation([...importState.selected]);
  });
  $('#btn-translate-undo').addEventListener('click', () => {
    if (!importState.undo) return;
    state.card.data = importState.undo;
    importState.undo = null;
    $('#btn-translate-undo').disabled = true;
    afterCardMutation('Đã hoàn tác lần dịch gần nhất.');
    renderPreview();
    updateHeaderBadges(true);
  });

  $('#btn-story-paste').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        toast('Clipboard đang trống.', 'err');
        return;
      }
      const box = $('#story-input');
      box.value = box.value.trim() ? `${box.value.trimEnd()}\n\n${text}` : text;
      splitStoryInput();
    } catch {
      toast('Trình duyệt chặn đọc clipboard — hãy bấm vào ô và Ctrl+V.', 'err');
    }
  });
  $('#story-file').addEventListener('change', async (e) => {
    const parts = [];
    for (const file of [...e.target.files].sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }))) parts.push(await file.text());
    const box = $('#story-input');
    box.value = [box.value.trim(), ...parts].filter(Boolean).join('\n\n');
    e.target.value = '';
    splitStoryInput();
  });
  $('#btn-story-clear').addEventListener('click', () => {
    $('#story-input').value = '';
    importState.chapters = [];
    renderStoryPreview();
  });
  $('#btn-story-split').addEventListener('click', splitStoryInput);
  $('#btn-story-add').addEventListener('click', addStoryToWorldbook);
}

/* ===========================
   XUẤT CARD THÀNH ẢNH PNG
   =========================== */

const pngExport = {
  source: null, // Blob ảnh nền; null = ảnh bìa tự tạo
  sourceLabel: '',
  previewUrl: null,
  result: null, // { bytes, width, height }
  seq: 0,
};

async function openPngModal() {
  if (!state.card) return;
  pngExport.source = null;
  pngExport.sourceLabel = 'Ảnh bìa tự tạo (card chưa có ảnh)';
  if (state.card.avatarUrl) {
    try {
      pngExport.source = await (await fetch(state.card.avatarUrl)).blob();
      pngExport.sourceLabel = 'Ảnh/avatar hiện tại của card';
    } catch {
      /* blob URL đã bị thu hồi → dùng ảnh tự tạo */
    }
  }
  $('#png-size').value = pngExport.source ? 'original' : '512x768';
  $('#png-modal').hidden = false;
  refreshPngPreview();
}

function closePngModal() {
  $('#png-modal').hidden = true;
}

async function refreshPngPreview() {
  const seq = ++pngExport.seq;
  const info = $('#png-info');
  info.textContent = 'Đang dựng ảnh…';
  $('#png-download').disabled = true;
  $('#png-source-label').textContent = pngExport.sourceLabel;
  try {
    const d = state.card.data;
    const img = await prepareCardImage({
      source: pngExport.source,
      size: $('#png-size').value,
      fit: $('#png-fit').value,
      name: d.nickname || d.name || 'Character',
      subtitle: d.creator ? `by ${d.creator}` : '',
    });
    const bytes = embedCardInPng(img.bytes, exportCardV3Json(state.card), { includeV2: $('#png-include-v2').checked });
    // tự kiểm: đọc lại đúng như lúc nhập card
    const check = parsePngCardBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const okName = check.json?.data?.name === d.name;
    const okEntries = (check.json?.data?.character_book?.entries || []).length === (d.character_book?.entries || []).length;
    if (seq !== pngExport.seq) return; // đã có lần dựng mới hơn
    pngExport.result = { bytes, width: img.width, height: img.height };
    if (pngExport.previewUrl) URL.revokeObjectURL(pngExport.previewUrl);
    pngExport.previewUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    $('#png-preview').src = pngExport.previewUrl;
    info.innerHTML = `${img.width} × ${img.height}px · ${formatNumber(Math.round(bytes.length / 1024))} KB · chunk: ${listCardChunks(bytes).join(' + ')}${img.reencoded ? '' : ' · giữ nguyên ảnh gốc'}<br>${
      okName && okEntries ? '✅ Đã đọc lại thử: dữ liệu card nguyên vẹn' : '⚠️ Đọc lại không khớp — hãy báo lỗi'
    }`;
    $('#png-download').disabled = false;
  } catch (err) {
    if (seq !== pngExport.seq) return;
    info.textContent = `❌ ${err.message}`;
  }
}

function wirePngExport() {
  $('#btn-export-png').addEventListener('click', openPngModal);
  $('#png-close').addEventListener('click', closePngModal);
  $('#png-modal').addEventListener('click', (e) => {
    if (e.target.id === 'png-modal') closePngModal();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#png-modal').hidden) closePngModal();
  });
  ['#png-size', '#png-fit', '#png-include-v2'].forEach((sel) => $(sel).addEventListener('change', refreshPngPreview));
  $('#png-image-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    pngExport.source = file;
    pngExport.sourceLabel = `Ảnh đã chọn: ${file.name}`;
    if ($('#png-set-avatar').checked) {
      state.card.avatarUrl = URL.createObjectURL(file);
      renderPreview();
    }
    refreshPngPreview();
  });
  $('#png-use-generated').addEventListener('click', () => {
    pngExport.source = null;
    pngExport.sourceLabel = 'Ảnh bìa tự tạo';
    if ($('#png-size').value === 'original') $('#png-size').value = '512x768';
    refreshPngPreview();
  });
  $('#png-download').addEventListener('click', () => {
    if (!pngExport.result) return;
    const slug = (state.card.data.name || 'card').replace(/[^\p{L}\p{N}_-]+/gu, '_');
    downloadTextFile(`${slug}.png`, pngExport.result.bytes, 'image/png');
    toast('Đã xuất Card thành ảnh PNG!', 'ok');
  });
}

/* ===========================
   TAB PRESET — KIỂM TRA & SO SÁNH NHIỀU PRESET
   =========================== */

const presetUi = {
  items: [], // { name, size, preset, check, inCompare }
  baseName: null,
  activeName: null,
  view: 'check',
  sev: 'all',
  search: '',
  promptFilter: 'enabled',
  selectedPrompt: null,
  onlyDiff: true,
  cmpSearch: '',
  selectedRow: null,
  detailMode: 'split', // split | unified | full
  cmpA: null, // tên preset bên trái
  cmpB: null, // tên preset bên phải
  manualPairs: (() => {
    try {
      return JSON.parse(localStorage.getItem('preset-manual-pairs') || '{}') || {};
    } catch {
      return {};
    }
  })(),
  collapse: true,
  cmpCache: null,
  listWidth: (() => {
    try {
      const w = Number(localStorage.getItem('preset-list-width'));
      return w >= 220 ? w : null;
    } catch {
      return null;
    }
  })(),
  selectedRegex: null,
  loaded: false,
};

const SEV_PILL = { CRITICAL: 'pill-err', MAJOR: 'pill-warn', MINOR: '', INFO: 'pill-accent' };
const SEV_RANK = { CRITICAL: 0, MAJOR: 1, MINOR: 2, INFO: 3 };

async function ensurePresetsLoaded() {
  if (presetUi.loaded) return;
  presetUi.loaded = true;
  const saved = await listSavedPresets();
  for (const s of saved) {
    try {
      addPresetText(s.name, s.text, { persist: false });
    } catch {
      /* file lưu cũ hỏng — bỏ qua */
    }
  }
  renderPresetTab();
}

function addPresetText(name, text, { persist = true } = {}) {
  const json = JSON.parse(text);
  const preset = parsePreset(json, name);
  const check = checkPreset(preset);
  const item = { name, size: text.length, preset, check, inCompare: true };
  const at = presetUi.items.findIndex((x) => x.name === name);
  if (at >= 0) presetUi.items[at] = item;
  else presetUi.items.push(item);
  if (!presetUi.baseName) presetUi.baseName = name;
  presetUi.activeName = name;
  if (persist) savePresetFile(name, text).catch(() => toast('Không lưu được preset vào trình duyệt (bộ nhớ đầy?) — vẫn dùng được trong phiên này.', 'warn'));
  return item;
}

async function handlePresetFiles(files) {
  let ok = 0;
  for (const file of files) {
    try {
      addPresetText(file.name.replace(/\.json$/i, ''), await file.text());
      ok++;
    } catch (err) {
      toast(`"${file.name}": ${err.message}`, 'err');
    }
  }
  if (ok) toast(`Đã nạp ${ok} preset.`, 'ok');
  renderPresetTab();
}

function removePreset(name) {
  presetUi.items = presetUi.items.filter((x) => x.name !== name);
  deletePresetFile(name).catch(() => {});
  if (presetUi.baseName === name) presetUi.baseName = presetUi.items[0]?.name || null;
  if (presetUi.activeName === name) presetUi.activeName = presetUi.items[0]?.name || null;
  renderPresetTab();
}

const presetItem = (name) => presetUi.items.find((x) => x.name === name) || null;

/** Preset đang tham gia so sánh, preset gốc đứng đầu. */
function comparedPresets() {
  const list = presetUi.items.filter((x) => x.inCompare);
  const bi = list.findIndex((x) => x.name === presetUi.baseName);
  if (bi > 0) list.unshift(list.splice(bi, 1)[0]);
  return list;
}

function renderPresetTab() {
  const root = $('#preset-body');
  if (!root) return;
  // Giữ nguyên vị trí cuộn của trang và của từng khung cuộn (danh sách prompt, khung nội dung) khi vẽ lại
  const scroller = root.closest('.qa-container');
  const pageTop = scroller ? scroller.scrollTop : 0;
  const keep = new Map();
  root.querySelectorAll('[data-scroll-key]').forEach((el) => keep.set(el.dataset.scrollKey, [el.scrollTop, el.scrollLeft]));
  if (!presetUi.items.length) {
    root.innerHTML = `<div class="empty-state">Chưa có preset nào. Bấm <strong>📂 Nạp preset</strong> (chọn được nhiều file một lúc) hoặc kéo thả file preset <code>.json</code> vào đây.<br>Preset được lưu trong trình duyệt, lần sau mở app vẫn còn.</div>`;
    return;
  }
  if (!presetItem(presetUi.activeName)) presetUi.activeName = presetUi.items[0].name;
  const cards = presetUi.items
    .map((it) => {
      const t = it.preset.totals;
      const c = it.check.counts;
      const isBase = it.name === presetUi.baseName;
      return `<div class="preset-card ${it.name === presetUi.activeName ? 'active' : ''} ${isBase ? 'is-base' : ''}" data-act="activate" data-name="${escapeHtml(it.name)}">
        <div class="preset-card-head">
          <strong title="${escapeHtml(it.name)}">${isBase ? '⭐ ' : ''}${escapeHtml(it.name)}</strong>
          <button class="btn btn-icon btn-xs" data-act="remove" data-name="${escapeHtml(it.name)}" title="Bỏ preset này">✕</button>
        </div>
        <div class="preset-card-stats">${t.enabled}/${t.inOrder} prompt bật · ≈${formatNumber(t.enabledTokens)} tokens<br>regex ${t.regexOn}/${it.preset.regex.length} · script ${t.scriptsOn}/${it.preset.scripts.length} · ${formatNumber(Math.round(it.size / 1024))} KB</div>
        <div class="preset-card-foot">
          <span class="pill ${c.CRITICAL ? 'pill-err' : c.MAJOR ? 'pill-warn' : 'pill-ok'}">${c.CRITICAL || c.MAJOR ? `${c.CRITICAL} CRIT · ${c.MAJOR} MAJOR` : 'PASS'}</span>
          <span class="pill">${c.MINOR} MINOR</span>
          <label class="check-inline" title="Đưa vào bảng so sánh"><input type="checkbox" data-act="toggle-compare" data-name="${escapeHtml(it.name)}" ${it.inCompare ? 'checked' : ''}/> So sánh</label>
          ${isBase ? '' : `<button class="btn btn-xs btn-secondary" data-act="set-base" data-name="${escapeHtml(it.name)}" title="Dùng làm mốc so sánh">⭐ Làm gốc</button>`}
        </div>
      </div>`;
    })
    .join('');
  const viewBtn = (v, label) => `<button class="btn btn-sm ${presetUi.view === v ? 'btn-accent' : 'btn-secondary'}" data-act="view" data-view="${v}">${label}</button>`;
  root.innerHTML = `<div class="preset-cards">${cards}</div>
    <div id="preset-view-anchor"></div>
    <div class="toolbar-group preset-views">
      ${viewBtn('check', '🛡 Kiểm tra')}${viewBtn('compare', '⚖ So sánh prompt')}${viewBtn('settings', '⚙ Thông số')}${viewBtn('regex', '🧩 Regex')}
      <span class="hint-text">${presetUi.view === 'check' ? `Đang xem: <strong>${escapeHtml(presetUi.activeName)}</strong> (bấm thẻ để đổi)` : `${presetUi.view === 'compare' ? 'Mỗi bên một preset — chọn ở thanh công cụ dưới' : `So sánh ${comparedPresets().length} preset · mốc ⭐ ${escapeHtml(presetUi.baseName || '')}`}`}</span>
    </div>
    <div id="preset-view"></div>`;
  const view = { check: renderPresetCheckView, compare: renderPresetCompareView, settings: renderPresetSettingsView, regex: renderPresetRegexView }[presetUi.view];
  $('#preset-view').innerHTML = view();
  fitPresetSplit();
  if (scroller) scroller.scrollTop = pageTop;
  root.querySelectorAll('[data-scroll-key]').forEach((el) => {
    const s = keep.get(el.dataset.scrollKey);
    if (s) {
      el.scrollTop = s[0];
      el.scrollLeft = s[1];
    }
  });
}

/** Khung chia đôi: danh sách bên trái (cuộn riêng), nội dung bên phải (cuộn riêng), kéo thanh giữa để đổi độ rộng. */
function presetSplit(listKey, listHtml, detailHtml, { tools = '', defaultWidth = 460 } = {}) {
  return `<div class="pv-split" style="--pv-list-w:${presetUi.listWidth ?? defaultWidth}px">
    <div class="pv-list-pane">${tools ? `<div class="pv-list-tools">${tools}</div>` : ''}<div class="pv-list" data-scroll-key="${listKey}">${listHtml}</div></div>
    <div class="pv-resizer" title="Kéo để đổi độ rộng"></div>
    <div class="pv-detail">${detailHtml}</div>
  </div>`;
}

/** Cho khung chia đôi cao vừa khít màn hình (dưới hàng nút chế độ), để cả hai bên luôn thấy trọn. */
function fitPresetSplit() {
  const scroller = $('#tab-preset .qa-container');
  if (!scroller) return;
  const viewsRow = scroller.querySelector('.preset-views');
  const reserve = (viewsRow?.offsetHeight || 40) + 34;
  scroller.querySelectorAll('.pv-split').forEach((el) => {
    el.style.height = `${Math.max(420, scroller.clientHeight - reserve)}px`;
  });
}

/** Cuộn khung danh sách (không cuộn cả trang) sao cho dòng đang chọn nằm trong tầm nhìn. */
function revealSelectedRow() {
  const list = $('#tab-preset .pv-list');
  const row = list?.querySelector('tr.row-sel');
  if (!list || !row) return;
  const lr = list.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  const headH = list.querySelector('thead')?.offsetHeight || 0;
  if (rr.top < lr.top + headH) list.scrollTop -= lr.top + headH - rr.top + 4;
  else if (rr.bottom > lr.bottom) list.scrollTop += rr.bottom - lr.bottom + 4;
}

/** Chuyển sang dòng trước/sau trong danh sách đang hiện (phím ↑/↓, nút ◀ ▶). */
function navPresetList(dir) {
  const rows = [...document.querySelectorAll('#tab-preset .pv-list tbody tr[data-act]')];
  if (!rows.length) return;
  const cur = rows.findIndex((r) => r.classList.contains('row-sel'));
  const nextIdx = cur < 0 ? (dir > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, cur + dir));
  if (nextIdx === cur) return;
  rows[nextIdx].click();
  revealSelectedRow();
}

const navButtons = () => `<button class="btn btn-xs btn-secondary" data-act="nav" data-dir="-1" title="Prompt trước (↑)">▲</button><button class="btn btn-xs btn-secondary" data-act="nav" data-dir="1" title="Prompt sau (↓)">▼</button>`;

/* ---------- Kiểm tra 1 preset ---------- */

function renderPresetCheckView() {
  const it = presetItem(presetUi.activeName);
  if (!it) return '';
  const { preset, check } = it;
  const s = preset.settings;
  const kpi = (val, lbl, color = '') => `<div class="kpi-card"><div class="kpi-val" ${color ? `style="color:${color}"` : ''}>${val}</div><div class="kpi-lbl">${lbl}</div></div>`;
  const q = presetUi.search.trim().toLowerCase();
  const visible = check.issues
    .filter((i) => presetUi.sev === 'all' || i.severity === presetUi.sev)
    .filter((i) => !q || [i.title, i.detail, i.location].some((t) => String(t || '').toLowerCase().includes(q)));
  const sevBtn = (v, l) => `<button class="btn btn-xs ${presetUi.sev === v ? 'btn-accent' : 'btn-secondary'}" data-act="sev" data-sev="${v}">${l}</button>`;
  const groups = PRESET_CHECK_GROUPS.map((g) => {
    const rows = visible.filter((i) => i.group === g.id).sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]);
    const all = check.issues.filter((i) => i.group === g.id);
    const worst = all.reduce((w, i) => Math.min(w, SEV_RANK[i.severity]), 9);
    const head = `<div class="qa-group-head"><span class="pill ${worst === 0 ? 'pill-err' : worst === 1 ? 'pill-warn' : all.length ? '' : 'pill-ok'}">${all.length ? all.length : '✓'}</span> <strong>${g.title}</strong></div>`;
    const body = rows.length
      ? rows
          .map(
            (i) => `<div class="result-item qa-issue sev-${i.severity.toLowerCase()}">
          <div class="result-item-head">
            <div class="qa-issue-title"><span class="pill ${SEV_PILL[i.severity]}">${i.severity}</span> <strong>${escapeHtml(i.title)}</strong></div>
            ${i.promptId && preset.prompts.has(i.promptId) ? `<button class="btn btn-xs btn-secondary" data-act="show-prompt" data-jump="1" data-id="${escapeHtml(i.promptId)}">Xem prompt →</button>` : ''}
          </div>
          ${i.location ? `<div class="qa-meta"><span class="qa-meta-lbl">Vị trí</span><code>${escapeHtml(i.location)}</code></div>` : ''}
          <div class="qa-meta"><span class="qa-meta-lbl">Mô tả</span><span>${escapeHtml(i.detail)}</span></div>
          ${i.suggestion ? `<div class="qa-meta"><span class="qa-meta-lbl">Đề xuất</span><span>${escapeHtml(i.suggestion)}</span></div>` : ''}
        </div>`
          )
          .join('')
      : `<div class="hint-text" style="padding:4px 0 8px">${all.length ? 'Đã ẩn theo bộ lọc.' : 'Không phát hiện lỗi.'}</div>`;
    return `<div class="qa-group">${head}<div class="stack-list">${body}</div></div>`;
  }).join('');

  const chIdx = preset.ordered.find((o) => o.identifier === 'chatHistory')?.index ?? Infinity;
  const plist = preset.ordered.filter((o) => presetUi.promptFilter === 'all' || (o.enabled && !o.missing));
  const rows = plist
    .map((o) => {
      const pos = o.marker ? 'marker' : o.position === 'depth' ? `depth ${o.depth}` : 'thứ tự';
      return `<tr class="${o.enabled ? '' : 'row-off'} ${o.identifier === presetUi.selectedPrompt ? 'row-sel' : ''} ${o.marker ? 'row-marker' : ''}" data-act="show-prompt" data-id="${escapeHtml(o.identifier)}">
        <td>${o.index + 1}</td><td>${o.missing ? '⚠' : o.enabled ? '●' : '○'}</td>
        <td class="pc-name" title="${escapeHtml(o.name)}">${escapeHtml(o.name)}${o.index > chIdx && !o.marker ? ' <span class="pill pill-accent">sau lịch sử</span>' : ''}</td>
        <td>${escapeHtml(o.role)}</td><td>${pos}</td><td class="num">${o.tokens ? formatNumber(o.tokens) : ''}</td></tr>`;
    })
    .join('');
  const sel = preset.ordered.find((o) => o.identifier === presetUi.selectedPrompt) || null;
  const selPrompt = sel || (presetUi.selectedPrompt && preset.prompts.get(presetUi.selectedPrompt));
  const detail = selPrompt
    ? `<div class="pv-detail-head">
        <div class="pv-title"><div class="pv-title-text"><strong title="${escapeHtml(selPrompt.name || presetUi.selectedPrompt)}">${escapeHtml(selPrompt.name || presetUi.selectedPrompt)}</strong>
          <div class="hint-text"><code>${escapeHtml(presetUi.selectedPrompt)}</code> · role ${escapeHtml(selPrompt.role || 'system')}${sel ? ` · ${sel.enabled ? 'đang bật' : 'đang tắt'} · ≈${formatNumber(sel.tokens)} tokens` : ' · không nằm trong prompt_order'}</div></div></div>
        <div class="toolbar-group">${navButtons()}<button class="btn btn-xs btn-secondary" data-act="copy-prompt">📋 Copy</button></div>
      </div>
      <div class="pv-detail-body" data-scroll-key="chk|${escapeHtml(presetUi.activeName)}|${escapeHtml(presetUi.selectedPrompt)}"><pre class="preset-pre flat">${escapeHtml(selPrompt.content || (sel?.marker ? '(marker — ST tự điền nội dung)' : '(rỗng)'))}</pre></div>`
    : `<div class="pv-empty">Bấm một prompt bên trái để xem nội dung. Dùng phím ↑ / ↓ để chuyển nhanh giữa các prompt.</div>`;

  return `<div class="kpi-row">
      ${kpi(check.passed ? 'PASS' : 'CẦN SỬA', 'Trạng thái', check.passed ? 'var(--ok)' : 'var(--err)')}
      ${kpi(check.counts.CRITICAL, 'CRITICAL', 'var(--err)')}${kpi(check.counts.MAJOR, 'MAJOR', 'var(--warn)')}${kpi(check.counts.MINOR, 'MINOR', 'var(--text-muted)')}
      ${kpi(`${preset.totals.enabled}/${preset.totals.inOrder}`, 'Prompt bật / trong thứ tự')}
      ${kpi(`≈${formatNumber(preset.totals.enabledTokens)}`, `Tokens prompt bật${s.openai_max_context ? ` / ${formatNumber(s.openai_max_context)}` : ''}`)}
    </div>
    <div class="qa-toolbar toolbar-group" style="justify-content:space-between;flex-wrap:wrap;margin:12px 0">
      <div class="toolbar-group">${sevBtn('all', 'Tất cả')}${sevBtn('CRITICAL', 'CRITICAL')}${sevBtn('MAJOR', 'MAJOR')}${sevBtn('MINOR', 'MINOR')}${sevBtn('INFO', 'INFO')}
        <input type="search" class="qa-search" id="preset-search" placeholder="Lọc lỗi…" value="${escapeHtml(presetUi.search)}" /></div>
      <button class="btn btn-xs btn-secondary" data-act="copy-report">📋 Copy báo cáo</button>
    </div>
    ${groups}
    <div class="card-box" style="margin-top:18px" id="preset-prompt-section">
      <div class="section-head"><div><h3>📜 Prompt theo thứ tự gửi</h3><p class="hint-text">Thứ tự lấy từ <code>prompt_order</code> (character_id ${escapeHtml(String(preset.orderCharacterId ?? '—'))}). Bấm một dòng để xem nội dung bên phải · ↑/↓ để chuyển prompt.</p></div>
        <div class="toolbar-group">
          <button class="btn btn-xs ${presetUi.promptFilter === 'enabled' ? 'btn-accent' : 'btn-secondary'}" data-act="pfilter" data-v="enabled">Chỉ prompt bật</button>
          <button class="btn btn-xs ${presetUi.promptFilter === 'all' ? 'btn-accent' : 'btn-secondary'}" data-act="pfilter" data-v="all">Tất cả</button>
        </div></div>
      ${presetSplit(`chk-list|${escapeHtml(presetUi.activeName)}|${presetUi.promptFilter}`, `<table class="preset-table"><thead><tr><th>#</th><th></th><th>Tên prompt</th><th>Role</th><th>Vị trí</th><th class="num">Tokens</th></tr></thead><tbody>${rows}</tbody></table>`, detail, { defaultWidth: 520 })}
    </div>`;
}

function formatPresetReport(it) {
  const { check, preset } = it;
  const lines = [`# Báo cáo kiểm tra preset: ${it.name}`, '', `- Trạng thái: **${check.passed ? 'PASS' : 'CẦN SỬA'}** — ${check.counts.CRITICAL} CRITICAL · ${check.counts.MAJOR} MAJOR · ${check.counts.MINOR} MINOR`, `- Prompt bật: ${preset.totals.enabled}/${preset.totals.inOrder} · ≈${preset.totals.enabledTokens} tokens · regex bật ${preset.totals.regexOn} · script bật ${preset.totals.scriptsOn}`, ''];
  for (const g of PRESET_CHECK_GROUPS) {
    const rows = check.issues.filter((i) => i.group === g.id);
    lines.push(`## ${g.title}`, '');
    if (!rows.length) lines.push('Không phát hiện lỗi.', '');
    rows.forEach((i) => lines.push(`- **[${i.severity}]** ${i.title}${i.location ? ` — \`${i.location}\`` : ''}`, `  - ${i.detail}`));
    if (rows.length) lines.push('');
  }
  return lines.join('\n');
}

/* ---------- So sánh prompt: trái ↔ phải ---------- */

/** Preset hai bên. Mặc định: trái = gốc ⭐, phải = preset khác đầu tiên đang tick "So sánh". */
function cmpPair() {
  const names = presetUi.items.map((x) => x.name);
  const A = presetItem(presetUi.cmpA) ? presetUi.cmpA : presetItem(presetUi.baseName) ? presetUi.baseName : names[0];
  const others = [...comparedPresets().map((x) => x.name), ...names].filter((n) => n !== A);
  const B = presetItem(presetUi.cmpB) && presetUi.cmpB !== A ? presetUi.cmpB : others[0] ?? null;
  presetUi.cmpA = A;
  presetUi.cmpB = B;
  return [presetItem(A), B ? presetItem(B) : null];
}

/* Ghép tay lưu theo cặp tên preset (không phụ thuộc bên nào trái/phải), nhớ qua các lần mở app. */
const manualKey = (a, b) => (a < b ? [`${a}\u0000${b}`, false] : [`${b}\u0000${a}`, true]);
function getManual(a, b) {
  const [k, flip] = manualKey(a, b);
  const m = presetUi.manualPairs[k] || { links: [], none1: [], none2: [] };
  return flip ? { links: m.links.map(([x, y]) => [y, x]), noneA: m.none2, noneB: m.none1 } : { links: m.links, noneA: m.none1, noneB: m.none2 };
}
function setManual(a, b, mm) {
  const [k, flip] = manualKey(a, b);
  const empty = !mm.links.length && !mm.noneA.length && !mm.noneB.length;
  if (empty) delete presetUi.manualPairs[k];
  else presetUi.manualPairs[k] = flip ? { links: mm.links.map(([x, y]) => [y, x]), none1: mm.noneB, none2: mm.noneA } : { links: mm.links, none1: mm.noneA, none2: mm.noneB };
  try {
    localStorage.setItem('preset-manual-pairs', JSON.stringify(presetUi.manualPairs));
  } catch {
    /* không lưu được cũng không sao */
  }
}

/** Ghép prompt hai bên — nhớ kết quả cho tới khi đổi preset hoặc đổi ghép tay. */
function getCompareRows(A, B) {
  const manual = getManual(A.name, B.name);
  const sig = JSON.stringify(manual);
  const c = presetUi.cmpCache;
  if (c && c.a === A.preset && c.b === B.preset && c.sig === sig) return c.rows;
  const rows = pairPrompts(A.preset, B.preset, manual);
  presetUi.cmpCache = { a: A.preset, b: B.preset, sig, rows };
  return rows;
}

/** Ghép tay: dòng `row` ghép với prompt `targetId` của bên kia ('' = tách ra, không ghép). */
function applyManualPair(row, targetId) {
  const [A, B] = cmpPair();
  if (!A || !B || !row) return null;
  const m = getManual(A.name, B.name);
  const mm = { links: [...m.links], noneA: [...m.noneA], noneB: [...m.noneB] };
  const drop = (arr, v) => arr.filter((x) => x !== v);
  let idA = row.a?.identifier ?? null;
  let idB = row.b?.identifier ?? null;
  if (row.a) {
    if (targetId) idB = targetId;
  } else if (targetId) idA = targetId;
  if (!targetId) {
    // tách: cả hai prompt đứng riêng, không tự ghép lại
    if (idA) {
      mm.links = mm.links.filter(([x]) => x !== idA);
      mm.noneA = [...drop(mm.noneA, idA), idA];
    }
    if (idB) {
      mm.links = mm.links.filter(([, y]) => y !== idB);
      mm.noneB = [...drop(mm.noneB, idB), idB];
    }
  } else {
    mm.links = [...mm.links.filter(([x, y]) => x !== idA && y !== idB), [idA, idB]];
    mm.noneA = drop(mm.noneA, idA);
    mm.noneB = drop(mm.noneB, idB);
  }
  setManual(A.name, B.name, mm);
  return idA ? `a:${idA}` : `b:${idB}`;
}

const MATCH_LABEL = {
  manual: ['✋', 'Ghép tay'],
  id: ['=', 'Cùng identifier'],
  name: ['≈ tên', 'Tên giống nhau'],
  content: ['', 'Ghép theo nội dung giống nhau'],
  fuzzy: ['~ tên', 'Tên gần giống, nội dung khác nhiều — nên xem lại cặp này'],
};
const matchBadge = (r) => {
  if (!r.a || !r.b) return '';
  const [txt, tip] = MATCH_LABEL[r.match] || ['', ''];
  const pct = `${Math.round((r.score || 0) * 100)}%`;
  const same = r.a.content === r.b.content;
  return `<span class="pm pm-${r.match}" title="${tip} · nội dung giống ${same ? '100' : pct.replace('%', '')}%">${r.match === 'content' ? `~${pct}` : txt}</span>`;
};

function renderPresetCompareView() {
  if (presetUi.items.length < 2) return `<div class="empty-state">Cần nạp ít nhất <strong>2 preset</strong> để so sánh.</div>`;
  const [A, B] = cmpPair();
  const cmp = getCompareRows(A, B);
  const q = presetUi.cmpSearch.trim().toLowerCase();
  const rows = cmp.filter((r) => (!presetUi.onlyDiff || r.differs) && (!q || `${r.a?.name || ''} ${r.b?.name || ''} ${r.a?.identifier || ''} ${r.b?.identifier || ''}`.toLowerCase().includes(q)));
  if (!cmp.some((r) => r.key === presetUi.selectedRow)) presetUi.selectedRow = rows[0]?.key ?? null;
  const stats = {
    paired: cmp.filter((r) => r.a && r.b).length,
    differs: cmp.filter((r) => r.differs).length,
    onlyA: cmp.filter((r) => !r.b).length,
    onlyB: cmp.filter((r) => !r.a).length,
  };
  const dot = (c) => (c ? `<span class="${c.enabled ? 'pc-on' : 'pc-off'}">${c.enabled ? '●' : '○'}</span> <span class="pc-tok">${formatNumber(c.tokens)}</span>` : '<span class="pc-absent">—</span>');
  const nameCell = (c, other) => {
    if (!c) return '<td class="pc-name pc-absent">—</td>';
    const dim = other && normalizePromptName(other.name) === normalizePromptName(c.name);
    return `<td class="pc-name ${dim ? 'pc-same-name' : ''}" title="${escapeHtml(c.name)} · ${escapeHtml(c.identifier)}">${escapeHtml(c.name)}</td>`;
  };
  const body = rows
    .map((r) => {
      const changed = r.a && r.b && r.a.content !== r.b.content;
      const cls = [r.key === presetUi.selectedRow ? 'row-sel' : '', r.marker ? 'row-marker' : '', changed ? 'row-changed' : '', !r.a ? 'row-only-b' : !r.b ? 'row-only-a' : ''].join(' ');
      return `<tr class="${cls}" data-act="select-row" data-key="${escapeHtml(r.key)}">${nameCell(r.a, r.b)}<td class="pc">${dot(r.a)}</td><td class="pc pc-match">${r.a && r.b ? `${changed ? '<b>≠</b> ' : ''}${matchBadge(r)}` : !r.b ? '<span class="pm pm-only" title="Chỉ có bên trái">◀</span>' : '<span class="pm pm-only" title="Chỉ có bên phải">▶</span>'}</td><td class="pc">${dot(r.b)}</td>${nameCell(r.b, r.a)}</tr>`;
    })
    .join('');
  const table = `<table class="preset-table cmp2"><thead><tr><th title="${escapeHtml(A.name)}">◀ ${escapeHtml(A.name)}</th><th class="pc"></th><th class="pc">ghép</th><th class="pc"></th><th title="${escapeHtml(B.name)}">${escapeHtml(B.name)} ▶</th></tr></thead>
      <tbody><tr class="row-total"><td><strong>Tổng tokens bật</strong></td><td class="pc num"><strong>≈${formatNumber(A.preset.totals.enabledTokens)}</strong></td><td></td><td class="pc num"><strong>≈${formatNumber(B.preset.totals.enabledTokens)}</strong></td><td></td></tr>
      ${body || `<tr><td colspan="5" class="hint-text">Không có prompt nào khớp bộ lọc.</td></tr>`}</tbody></table>`;
  const opts = (sel, other) => presetUi.items.map((x) => `<option value="${escapeHtml(x.name)}" ${x.name === sel ? 'selected' : ''} ${x.name === other ? 'disabled' : ''}>${x.name === presetUi.baseName ? '⭐ ' : ''}${escapeHtml(x.name)}</option>`).join('');
  const hasManual = Boolean(presetUi.manualPairs[manualKey(A.name, B.name)[0]]);
  const tools = `<div class="cmp-sides toolbar-group">
        <span class="hint-text">Trái</span><select class="qa-search cmp-side" data-cmp-side="a">${opts(A.name, B.name)}</select>
        <button class="btn btn-xs btn-secondary" data-act="swap" title="Đổi bên">⇄</button>
        <span class="hint-text">Phải</span><select class="qa-search cmp-side" data-cmp-side="b">${opts(B.name, A.name)}</select>
        ${hasManual ? '<button class="btn btn-xs btn-secondary" data-act="reset-pairs" title="Bỏ mọi ghép tay của cặp preset này">↺ Ghép tự động lại</button>' : ''}
      </div>
      <input type="search" class="qa-search" id="preset-cmp-search" placeholder="Tìm prompt… (vd: cot, suy nghĩ)" value="${escapeHtml(presetUi.cmpSearch)}" />
      <label class="check-inline"><input type="checkbox" data-act="only-diff" ${presetUi.onlyDiff ? 'checked' : ''}/> Chỉ prompt khác nhau</label>
      <div class="pv-legend hint-text"><strong>${stats.paired}</strong> cặp ghép được (<strong>${stats.differs}</strong> dòng khác nhau) · <strong>${stats.onlyA}</strong> chỉ bên trái · <strong>${stats.onlyB}</strong> chỉ bên phải · ghép theo <b>=</b> identifier, <b>≈ tên</b>, <b>~%</b> nội dung giống, <b>✋</b> ghép tay · ↑/↓ chuyển prompt</div>`;
  const sel = cmp.find((r) => r.key === presetUi.selectedRow);
  return presetSplit(`cmp-list|${escapeHtml(A.name)}|${escapeHtml(B.name)}`, table, sel ? renderCompareDetail(sel, A, B) : '<div class="pv-empty">Bấm một prompt bên trái để so sánh nội dung.</div>', { tools, defaultWidth: 640 });
}

const wordsHtml = (parts, tag) => parts.map((p) => (p.changed ? `<${tag} class="dw">${escapeHtml(p.text)}</${tag}>` : escapeHtml(p.text))).join('');

/** Gom các cụm thay đổi (xóa/thêm xen kẽ) giữa hai đoạn giống nhau. */
function diffHunks(a, b) {
  const ops = diffLines(a, b);
  const hunks = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === 'same') {
      const run = [];
      while (i < ops.length && ops[i].type === 'same') run.push(ops[i++].text);
      hunks.push({ same: run });
    } else {
      const del = [];
      const add = [];
      while (i < ops.length && ops[i].type !== 'same') (ops[i].type === 'del' ? del : add).push(ops[i++].text);
      hunks.push({ del, add });
    }
  }
  return hunks;
}

function renderDiffHtml(a, b, { collapse = true } = {}) {
  const hunks = diffHunks(a, b);
  const out = [];
  let adds = 0;
  let dels = 0;
  const line = (type, inner) => `<div class="dl${type ? ` dl-${type}` : ''}"><span class="dl-sign">${type === 'add' ? '+' : type === 'del' ? '−' : ' '}</span>${inner || '&nbsp;'}</div>`;
  hunks.forEach((h, hi) => {
    if (!h.same) {
      dels += h.del.length;
      adds += h.add.length;
      const wd = h.del.map((t, k) => (k < h.add.length ? diffWords(t, h.add[k]) : null));
      h.del.forEach((t, k) => out.push(line('del', wd[k] ? wordsHtml(wd[k].a, 'del') : escapeHtml(t))));
      h.add.forEach((t, k) => out.push(line('add', wd[k] ? wordsHtml(wd[k].b, 'ins') : escapeHtml(t))));
      return;
    }
    const run = h.same;
    const keepHead = hi === 0 ? 0 : 3;
    const keepTail = hi === hunks.length - 1 ? 0 : 3;
    if (collapse && run.length > keepHead + keepTail + 2) {
      run.slice(0, keepHead).forEach((t) => out.push(line('', escapeHtml(t))));
      out.push(`<div class="dl dl-skip" data-act="expand" title="Bấm để hiện toàn bộ">… ${run.length - keepHead - keepTail} dòng giống nhau — bấm để hiện …</div>`);
      run.slice(run.length - keepTail).forEach((t) => out.push(line('', escapeHtml(t))));
    } else run.forEach((t) => out.push(line('', escapeHtml(t))));
  });
  return { html: out.join(''), adds, dels };
}

/** Diff 2 cột: trái = preset A, phải = preset B, các dòng thẳng hàng nên cuộn cùng nhau. */
function renderSplitDiffHtml(a, b, { collapse = true } = {}) {
  const hunks = diffHunks(a, b);
  const out = [];
  let ln = 0;
  let rn = 0;
  let adds = 0;
  let dels = 0;
  const cell = (side, type, num, html) => `<div class="sd sd-${side}${type ? ` sd-${type}` : ''}"><span class="sd-n">${num ?? ''}</span><span class="sd-t">${html || (type === 'empty' ? '' : '&nbsp;')}</span></div>`;
  const same = (t) => {
    const h = escapeHtml(t);
    out.push(cell('l', '', ++ln, h), cell('r', '', ++rn, h));
  };
  hunks.forEach((h, hi) => {
    if (!h.same) {
      dels += h.del.length;
      adds += h.add.length;
      const n = Math.max(h.del.length, h.add.length);
      for (let k = 0; k < n; k++) {
        const d = h.del[k];
        const ad = h.add[k];
        const wd = d !== undefined && ad !== undefined ? diffWords(d, ad) : null;
        out.push(d !== undefined ? cell('l', 'del', ++ln, wd ? wordsHtml(wd.a, 'del') : escapeHtml(d)) : cell('l', 'empty', '', ''));
        out.push(ad !== undefined ? cell('r', 'add', ++rn, wd ? wordsHtml(wd.b, 'ins') : escapeHtml(ad)) : cell('r', 'empty', '', ''));
      }
      return;
    }
    const run = h.same;
    const keepHead = hi === 0 ? 0 : 3;
    const keepTail = hi === hunks.length - 1 ? 0 : 3;
    if (collapse && hunks.length > 1 && run.length > keepHead + keepTail + 2) {
      run.slice(0, keepHead).forEach(same);
      const hidden = run.length - keepHead - keepTail;
      ln += hidden;
      rn += hidden;
      out.push(`<div class="sd-skip" data-act="expand" title="Bấm để hiện toàn bộ">… ${hidden} dòng giống nhau — bấm để hiện …</div>`);
      run.slice(run.length - keepTail).forEach(same);
    } else run.forEach(same);
  });
  return { html: out.join(''), adds, dels };
}

function renderCompareDetail(row, A, B) {
  const cl = row.a;
  const cr = row.b;
  const mode = presetUi.detailMode;
  const modeBtn = (m, l, t) => `<button class="btn btn-xs ${mode === m ? 'btn-accent' : 'btn-secondary'}" data-act="detail-mode" data-mode="${m}" title="${t}">${l}</button>`;
  const meta = (c) => (c ? `${c.enabled ? '● bật' : '○ tắt'} · ≈${formatNumber(c.tokens)} tokens` : 'không có prompt tương ứng');
  const head = (side, pr, c) => `<div class="sd-head sd-${side}" title="${escapeHtml(pr.name)}${c ? ` · ${escapeHtml(c.name)}` : ''}">${side === 'l' ? '◀' : '▶'} ${escapeHtml(pr.name)} <span class="hint-text">· ${c ? `<strong>${escapeHtml(c.name)}</strong> · ` : ''}${meta(c)}</span></div>`;
  let body = '';
  let stats = '';
  const bodyKey = `cmp|${row.key}|${mode}|${presetUi.collapse ? 1 : 0}|${A.name}|${B.name}`;
  const identical = cl && cr && cl.content === cr.content;
  if (mode === 'full' || !cl || !cr) {
    body = `<div class="pv-full" style="grid-template-columns:repeat(2, minmax(0, 1fr))">${[
      ['l', A, cl],
      ['r', B, cr],
    ]
      .map(([side, pr, c]) => `<div class="pv-col"><div class="pv-col-head">${side === 'l' ? '◀' : '▶'} ${escapeHtml(pr.name)} <span class="hint-text">· ${c ? `<strong>${escapeHtml(c.name)}</strong> · ` : ''}${meta(c)}</span></div><pre class="preset-pre flat">${c ? escapeHtml(c.content || (c.marker ? '(marker — ST tự điền nội dung)' : '(rỗng)')) : '<span class="hint-text">— Preset này không có prompt tương ứng. Chọn ở ô "Ghép với" phía trên nếu prompt nằm dưới tên khác. —</span>'}</pre></div>`)
      .join('')}</div>`;
  } else if (mode === 'unified') {
    const d = renderDiffHtml(cl.content, cr.content, { collapse: presetUi.collapse && !identical });
    stats = `<span class="pill pill-err">−${d.dels}</span><span class="pill pill-ok">+${d.adds}</span>`;
    body = `<div class="preset-diff flat">${d.html}</div>`;
  } else {
    const d = renderSplitDiffHtml(cl.content, cr.content, { collapse: presetUi.collapse && !identical });
    stats = `<span class="pill pill-err">−${d.dels}</span><span class="pill pill-ok">+${d.adds}</span>`;
    body = `<div class="sdiff">${head('l', A, cl)}${head('r', B, cr)}${d.html}</div>`;
  }
  if (identical) stats = '<span class="pill pill-ok">Nội dung giống hệt</span>';
  else if (cl && cr) stats += `<span class="pill" title="Độ giống nội dung">giống ${Math.round(textSimilarity(cl.content, cr.content) * 100)}%</span>`;
  if (cl && cr && cl.enabled !== cr.enabled) stats += `<span class="pill pill-warn">bật/tắt khác: ${cl.enabled ? 'bật' : 'tắt'} → ${cr.enabled ? 'bật' : 'tắt'}</span>`;

  // ô ghép tay: chọn prompt bên kia tương ứng với prompt đang xem
  const [fromSide, other, current] = cl ? ['a', B, cr] : ['b', A, cl];
  const rows = getCompareRows(A, B);
  const partner = new Map();
  for (const r of rows) if (r.a && r.b) partner.set(fromSide === 'a' ? r.b.identifier : r.a.identifier, fromSide === 'a' ? r.a.name : r.b.name);
  const pairOpts = other.preset.ordered
    .filter((o) => !o.missing)
    .map((o) => {
      const busy = partner.get(o.identifier);
      const isCur = current && current.identifier === o.identifier;
      const note = isCur ? '' : busy ? ` (đang ghép với "${busy.length > 24 ? `${busy.slice(0, 24)}…` : busy}")` : '';
      return `<option value="${escapeHtml(o.identifier)}" ${isCur ? 'selected' : ''}>${o.index + 1}. ${o.enabled ? '●' : '○'} ${escapeHtml(o.name)}${escapeHtml(note)}</option>`;
    })
    .join('');
  const matchTxt = cl && cr ? { manual: 'ghép tay', id: 'cùng identifier', name: 'tên giống nhau', content: 'nội dung gần giống', fuzzy: 'tên gần giống — nội dung khác nhiều, nên xem lại' }[row.match] || '' : '';
  const sub = `<div class="pv-detail-sub toolbar-group">
      <span class="hint-text">Ghép với prompt bên ${fromSide === 'a' ? 'phải' : 'trái'}:</span>
      <select class="qa-search pv-pair" data-act-pair="1"><option value="" ${current ? '' : 'selected'}>— không ghép —</option>${pairOpts}</select>
      ${matchTxt ? `<span class="hint-text">(${matchTxt})</span>` : ''}
      ${stats}
      ${cl && cr && mode !== 'full' ? `<label class="check-inline" style="margin-left:auto"><input type="checkbox" data-act="collapse" ${presetUi.collapse ? 'checked' : ''}/> Thu gọn đoạn giống nhau</label>` : ''}
    </div>`;
  const title = cl && cr && normalizePromptName(cl.name) !== normalizePromptName(cr.name) ? `${escapeHtml(cl.name)} ↔ ${escapeHtml(cr.name)}` : escapeHtml((cl || cr).name);
  const ids = [cl, cr].filter(Boolean).map((c) => c.identifier);
  return `<div class="pv-detail-head">
      <div class="pv-title">${navButtons()}<div class="pv-title-text"><strong title="${title}">${title}</strong><div class="hint-text"><code>${escapeHtml([...new Set(ids)].join(' ↔ '))}</code></div></div></div>
      <div class="toolbar-group">${modeBtn('split', '▥ Diff 2 cột', 'Trái / phải nằm hai nửa, dòng thẳng hàng')}${modeBtn('unified', '≡ Diff gộp', 'Một cột, dòng xóa/thêm xen kẽ')}${modeBtn('full', '▦ Toàn văn', 'Nội dung đầy đủ hai bên')}</div>
    </div>
    ${sub}
    <div class="pv-detail-body" data-scroll-key="${escapeHtml(bodyKey)}">${body}</div>`;
}

/* ---------- Thông số ---------- */

function renderPresetSettingsView() {
  const list = comparedPresets();
  if (!list.length) return `<div class="empty-state">Tick "So sánh" ở ít nhất một preset.</div>`;
  const presets = list.map((x) => x.preset);
  const head = list.map((x, i) => `<th title="${escapeHtml(x.name)}">${i === 0 && list.length > 1 ? '⭐ ' : ''}${escapeHtml(x.name)}</th>`).join('');
  const fmt = (v) => (v === undefined ? '<span class="hint-text">—</span>' : escapeHtml(typeof v === 'object' ? JSON.stringify(v) : String(v)));
  const overview = [
    ['Prompt bật / trong thứ tự', (p) => `${p.totals.enabled}/${p.totals.inOrder}`],
    ['Tokens prompt bật', (p) => `≈${formatNumber(p.totals.enabledTokens)}`],
    ['Prompt chèn theo depth', (p) => p.totals.depthInjected],
    ['Regex bật / tổng', (p) => `${p.totals.regexOn}/${p.regex.length}`],
    ['Script Tavern Helper bật / tổng', (p) => `${p.totals.scriptsOn}/${p.scripts.length}`],
    ['Extensions', (p) => p.extensionKeys.join(', ') || '—'],
  ]
    .map(([label, fn]) => {
      const vals = presets.map(fn);
      return `<tr class="${new Set(vals.map(String)).size > 1 ? 'row-diff' : ''}"><td>${label}</td>${vals.map((v) => `<td>${escapeHtml(String(v))}</td>`).join('')}</tr>`;
    })
    .join('');
  const settings = compareSettings(presets)
    .map((r) => `<tr class="${r.differs ? 'row-diff' : ''}"><td>${escapeHtml(r.label)} <code class="hint-text">${r.key}</code></td>${r.values.map((v) => `<td>${fmt(v)}</td>`).join('')}</tr>`)
    .join('');
  const texts = compareTexts(presets)
    .map((r) => `<tr class="${r.differs ? 'row-diff' : ''}"><td>${escapeHtml(r.label)}</td>${r.values.map((v) => `<td><div class="preset-cell-text" title="${escapeHtml(v || '')}">${v ? escapeHtml(v.length > 240 ? `${v.slice(0, 240)}…` : v) : '<span class="hint-text">—</span>'}</div></td>`).join('')}</tr>`)
    .join('');
  return `<p class="hint-text" style="margin:12px 0">Dòng tô màu = các preset có giá trị khác nhau.</p>
    <div class="preset-table-wrap"><table class="preset-table cmp"><thead><tr><th>Tổng quan</th>${head}</tr></thead><tbody>${overview}</tbody></table></div>
    <div class="preset-table-wrap" style="margin-top:14px"><table class="preset-table cmp"><thead><tr><th>Thông số API</th>${head}</tr></thead><tbody>${settings}</tbody></table></div>
    ${texts ? `<div class="preset-table-wrap" style="margin-top:14px"><table class="preset-table cmp"><thead><tr><th>Prompt phụ / định dạng</th>${head}</tr></thead><tbody>${texts}</tbody></table></div>` : ''}`;
}

/* ---------- Regex ---------- */

function renderPresetRegexView() {
  const list = comparedPresets();
  if (!list.length) return `<div class="empty-state">Tick "So sánh" ở ít nhất một preset.</div>`;
  const rows = compareRegex(list.map((x) => x.preset));
  if (!rows.length) return `<div class="empty-state">Các preset này không có regex nào.</div>`;
  if (!rows.some((r) => r.name === presetUi.selectedRegex)) presetUi.selectedRegex = rows[0].name;
  const head = list.map((x, i) => `<th class="pc" title="${escapeHtml(x.name)}">${i === 0 && list.length > 1 ? '⭐ ' : ''}${escapeHtml(x.name)}</th>`).join('');
  const body = rows
    .map((r) => {
      const cells = r.cells
        .map((c, i) => {
          if (!c) return '<td class="pc pc-absent">—</td>';
          const changed = i > 0 && r.cells[0] && c.sig !== r.cells[0].sig;
          return `<td class="pc ${c.enabled ? 'pc-on' : 'pc-off'} ${changed ? 'pc-changed' : ''}">${c.enabled ? '●' : '○'}${changed ? ' <b>≠</b>' : ''}</td>`;
        })
        .join('');
      return `<tr class="${r.name === presetUi.selectedRegex ? 'row-sel' : ''} ${r.differs ? 'row-diff' : ''}" data-act="select-regex" data-name="${escapeHtml(r.name)}"><td class="pc-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</td>${cells}</tr>`;
    })
    .join('');
  const sel = rows.find((r) => r.name === presetUi.selectedRegex);
  const detail = `<div class="pv-detail-head"><div class="pv-title">${navButtons()}<div class="pv-title-text"><strong title="${escapeHtml(sel.name)}">${escapeHtml(sel.name)}</strong></div></div></div>
    <div class="pv-detail-body" data-scroll-key="rx|${escapeHtml(sel.name)}"><div class="pv-full" style="grid-template-columns:repeat(${sel.cells.length}, minmax(300px, 1fr))">${sel.cells
      .map((c, i) => `<div class="pv-col"><div class="pv-col-head" title="${escapeHtml(list[i].name)}">${i === 0 && list.length > 1 ? '⭐ ' : ''}${escapeHtml(list[i].name)}${c ? ` <span class="hint-text">· ${c.enabled ? 'bật' : 'tắt'}</span>` : ''}</div>${c ? `<div class="pv-col-lbl">Find</div><pre class="preset-pre flat">${escapeHtml(c.findRegex || '')}</pre><div class="pv-col-lbl">Replace (${formatNumber(c.replaceString.length)} ký tự)</div><pre class="preset-pre flat">${escapeHtml(c.replaceString)}</pre>` : '<pre class="preset-pre flat"><span class="hint-text">— không có —</span></pre>'}</div>`)
      .join('')}</div></div>`;
  const tools = '<div class="pv-legend hint-text">Ghép theo tên regex · ● bật ○ tắt — không có · <b>≠</b> khác gốc (find, replace, placement hoặc cờ) · ↑/↓ chuyển regex</div>';
  return presetSplit(`rx-list|${list.map((x) => escapeHtml(x.name)).join('|')}`, `<table class="preset-table cmp"><thead><tr><th>Regex (${rows.length})</th>${head}</tr></thead><tbody>${body}</tbody></table>`, detail, { tools, defaultWidth: Math.min(640, 230 + 70 * list.length) });
}

/* ---------- Sự kiện ---------- */

function wirePresetTab() {
  const tab = $('#tab-preset');
  $('#preset-file').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    handlePresetFiles(files);
  });
  $('#preset-clear').addEventListener('click', async () => {
    if (!presetUi.items.length || !confirm('Bỏ tất cả preset đã nạp (xóa khỏi bộ nhớ trình duyệt)?')) return;
    presetUi.items = [];
    presetUi.baseName = null;
    presetUi.activeName = null;
    await clearPresetFiles().catch(() => {});
    renderPresetTab();
  });
  const resetPair = () => {
    presetUi.cmpCache = null;
  };
  tab.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !tab.contains(el)) return;
    const act = el.dataset.act;
    const name = el.dataset.name;
    if (act === 'remove') {
      e.stopPropagation();
      removePreset(name);
    } else if (act === 'set-base') {
      e.stopPropagation();
      presetUi.baseName = name;
      presetUi.cmpA = name;
      if (presetUi.cmpB === name) presetUi.cmpB = null;
      resetPair();
      renderPresetTab();
    } else if (act === 'toggle-compare') {
      e.stopPropagation();
      const it = presetItem(name);
      if (it) it.inCompare = el.checked;
      resetPair();
      renderPresetTab();
    } else if (act === 'activate') {
      if (e.target.closest('input, button, label')) return;
      presetUi.activeName = name;
      presetUi.selectedPrompt = null;
      if (presetUi.view !== 'check') presetUi.view = 'check';
      renderPresetTab();
    } else if (act === 'view') {
      if (presetUi.view === el.dataset.view) return;
      presetUi.view = el.dataset.view;
      renderPresetTab();
      // đưa khung so sánh lên sát mép trên để có nhiều chỗ nhất
      if (presetUi.view === 'compare' || presetUi.view === 'regex') $('#preset-view-anchor')?.scrollIntoView({ block: 'start' });
    } else if (act === 'sev') {
      presetUi.sev = el.dataset.sev;
      renderPresetTab();
    } else if (act === 'pfilter') {
      presetUi.promptFilter = el.dataset.v;
      renderPresetTab();
      revealSelectedRow();
    } else if (act === 'show-prompt') {
      presetUi.selectedPrompt = el.dataset.id;
      const it = presetItem(presetUi.activeName);
      const o = it?.preset.ordered.find((x) => x.identifier === el.dataset.id);
      if (o && !o.enabled) presetUi.promptFilter = 'all';
      renderPresetTab();
      if (el.dataset.jump) {
        $('#preset-prompt-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        revealSelectedRow();
      }
    } else if (act === 'copy-prompt') {
      const it = presetItem(presetUi.activeName);
      const p = it?.preset.prompts.get(presetUi.selectedPrompt);
      navigator.clipboard.writeText(p?.content || '').then(() => toast('Đã copy nội dung prompt.', 'ok'));
    } else if (act === 'copy-report') {
      const it = presetItem(presetUi.activeName);
      if (it) navigator.clipboard.writeText(formatPresetReport(it)).then(() => toast('Đã copy báo cáo kiểm tra preset.', 'ok'));
    } else if (act === 'select-row') {
      if (el.dataset.key === presetUi.selectedRow) return;
      presetUi.selectedRow = el.dataset.key;
      renderPresetTab();
    } else if (act === 'detail-mode') {
      presetUi.detailMode = el.dataset.mode;
      renderPresetTab();
    } else if (act === 'swap') {
      const [A, B] = cmpPair();
      if (!A || !B) return;
      const row = getCompareRows(A, B).find((r) => r.key === presetUi.selectedRow);
      presetUi.cmpA = B.name;
      presetUi.cmpB = A.name;
      // giữ prompt đang xem: khóa dòng đổi theo bên
      if (row) presetUi.selectedRow = row.b ? `a:${row.b.identifier}` : `b:${row.a.identifier}`;
      renderPresetTab();
    } else if (act === 'reset-pairs') {
      const [A, B] = cmpPair();
      if (!A || !B) return;
      setManual(A.name, B.name, { links: [], noneA: [], noneB: [] });
      renderPresetTab();
      toast('Đã bỏ ghép tay — prompt được ghép tự động lại.', 'ok');
    } else if (act === 'expand') {
      presetUi.collapse = false;
      renderPresetTab();
    } else if (act === 'nav') {
      navPresetList(Number(el.dataset.dir));
    } else if (act === 'select-regex') {
      if (el.dataset.name === presetUi.selectedRegex) return;
      presetUi.selectedRegex = el.dataset.name;
      renderPresetTab();
    }
  });
  tab.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.act === 'only-diff') {
      presetUi.onlyDiff = t.checked;
      renderPresetTab();
      revealSelectedRow();
    } else if (t.dataset.act === 'collapse') {
      presetUi.collapse = t.checked;
      renderPresetTab();
    } else if (t.dataset.cmpSide) {
      if (t.dataset.cmpSide === 'a') presetUi.cmpA = t.value;
      else presetUi.cmpB = t.value;
      presetUi.selectedRow = null;
      renderPresetTab();
    } else if (t.dataset.actPair) {
      const [A, B] = cmpPair();
      if (!A || !B) return;
      const row = getCompareRows(A, B).find((r) => r.key === presetUi.selectedRow);
      const key = applyManualPair(row, t.value);
      if (key) presetUi.selectedRow = key;
      renderPresetTab();
      revealSelectedRow();
    }
  });
  let searchTimer = null;
  tab.addEventListener('input', (e) => {
    const id = e.target.id;
    if (id !== 'preset-search' && id !== 'preset-cmp-search') return;
    if (id === 'preset-search') presetUi.search = e.target.value;
    else presetUi.cmpSearch = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      renderPresetTab();
      const box = $(`#${id}`);
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      revealSelectedRow();
    }, 200);
  });
  // Kéo thanh giữa để đổi độ rộng cột danh sách
  tab.addEventListener('pointerdown', (e) => {
    const rz = e.target.closest('.pv-resizer');
    if (!rz) return;
    e.preventDefault();
    const split = rz.closest('.pv-split');
    const startX = e.clientX;
    const startW = split.querySelector('.pv-list-pane').getBoundingClientRect().width;
    const maxW = split.getBoundingClientRect().width - 320;
    rz.setPointerCapture(e.pointerId);
    rz.classList.add('dragging');
    const move = (ev) => {
      presetUi.listWidth = Math.round(Math.min(maxW, Math.max(220, startW + ev.clientX - startX)));
      split.style.setProperty('--pv-list-w', `${presetUi.listWidth}px`);
    };
    const up = () => {
      rz.classList.remove('dragging');
      rz.removeEventListener('pointermove', move);
      rz.removeEventListener('pointerup', up);
      try {
        localStorage.setItem('preset-list-width', String(presetUi.listWidth));
      } catch {
        /* không lưu được cũng không sao */
      }
    };
    rz.addEventListener('pointermove', move);
    rz.addEventListener('pointerup', up);
  });
  window.addEventListener('resize', fitPresetSplit);
  // ↑/↓ (hoặc j/k) chuyển prompt mà không cần bấm chuột
  document.addEventListener('keydown', (e) => {
    if (!tab.classList.contains('active') || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (!['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key)) return;
    if (!tab.querySelector('.pv-list tbody tr[data-act]')) return;
    e.preventDefault();
    navPresetList(e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1);
  });
}

/* ===========================
   FILE IMPORT & EVENT WIRING
   =========================== */

async function handleFileUpload(file) {
  if (!file) return;
  const lower = file.name.toLowerCase();
  try {
    if (lower.endsWith('.json')) {
      const text = await file.text();
      const json = JSON.parse(text);
      if (isChatCompletionPreset(json)) {
        await ensurePresetsLoaded();
        addPresetText(file.name.replace(/\.json$/i, ''), text);
        presetUi.view = 'check';
        switchTab('preset');
        toast(`Đây là preset — đã mở "${file.name}" ở tab Preset.`, 'ok');
        return;
      }
      loadCard(json, { filename: file.name });
      toast(`Đã nạp "${file.name}" thành công!`, 'ok');
    } else if (lower.endsWith('.png')) {
      const buf = await file.arrayBuffer();
      const { json, chunkUsed } = parsePngCardBuffer(buf);
      const avatarUrl = URL.createObjectURL(file);
      loadCard(json, { filename: file.name, avatarUrl });
      toast(`Đã đọc ảnh PNG "${file.name}" (chunk: ${chunkUsed})!`, 'ok');
    } else if (lower.endsWith('.charx')) {
      const buf = await file.arrayBuffer();
      const { json, avatarUrl } = await parseCharxBuffer(buf);
      loadCard(json, { filename: file.name, avatarUrl });
      toast(`Đã giải nén gói .charx "${file.name}"!`, 'ok');
    } else {
      toast('Định dạng chưa hỗ trợ. Vui lòng chọn .json, .png hoặc .charx.', 'err');
    }
  } catch (err) {
    toast(`Lỗi đọc file: ${err.message}`, 'err');
  }
}

function wireEvents() {
  $$('.nav-tab').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $$('.subtab').forEach((btn) => btn.addEventListener('click', () => activateMetaSubtab(btn.dataset.subtab)));

  $$('#live-vars-mode .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#live-vars-mode .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.liveVarsViewMode = btn.dataset.mode;
      renderLiveVarsBox();
    });
  });

  // 4-way reconciliation filters
  $('#recon-search').addEventListener('input', (e) => {
    state.reconSearch = e.target.value;
    renderVariableLab();
  });
  $$('#recon-filter .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#recon-filter .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.reconFilter = btn.dataset.rf;
      renderVariableLab();
    });
  });

  $('#file-input').addEventListener('change', (e) => {
    handleFileUpload(e.target.files?.[0]);
    e.target.value = '';
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    $('#drop-overlay').classList.add('visible');
  });
  $('#drop-overlay').addEventListener('dragleave', (e) => {
    if (e.target === $('#drop-overlay')) $('#drop-overlay').classList.remove('visible');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    $('#drop-overlay').classList.remove('visible');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length > 1 || (files.length && $('#tab-preset').classList.contains('active'))) {
      ensurePresetsLoaded().then(() => handlePresetFiles(files.filter((f) => /\.json$/i.test(f.name))));
      switchTab('preset');
      return;
    }
    if (files[0]) handleFileUpload(files[0]);
  });

  $('#btn-quick-test-vars').addEventListener('click', async () => {
    switchTab('variables');
    const res = await runBatchEjsTest();
    toast(`Test Biến hoàn tất: ${res.passed} PASS · ${res.failed} FAIL`, res.failed ? 'err' : 'ok');
  });

  $('#btn-theme-toggle').addEventListener('click', () => {
    const html = document.documentElement;
    html.dataset.theme = html.dataset.theme === 'dark' ? 'light' : 'dark';
  });

  const dd = $('.dropdown');
  $('#btn-export-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    dd.classList.toggle('open');
  });
  window.addEventListener('click', () => dd.classList.remove('open'));

  $('#btn-export-card').addEventListener('click', () => {
    const slug = (state.card.data.name || 'card').replace(/[^\p{L}\p{N}_-]+/gu, '_');
    downloadTextFile(`${slug}_ccv3.json`, exportCardV3Json(state.card));
    toast('Đã xuất Character Card CCv3 (.json)!', 'ok');
  });
  $('#btn-export-wb').addEventListener('click', () => {
    const slug = (state.card.data.character_book?.name || 'worldbook').replace(/[^\p{L}\p{N}_-]+/gu, '_');
    downloadTextFile(`${slug}_worldbook.json`, exportStandaloneWorldbookJson(state.card));
    toast('Đã xuất Standalone Worldbook (.json)!', 'ok');
  });
  $('#btn-load-demo').addEventListener('click', () => {
    loadCard(createDemoCard());
    toast('Đã nạp lại Card Demo mẫu.', 'ok');
  });

  $('#preview-source-select').addEventListener('change', (e) => {
    state.selectedPreviewSource = e.target.value;
    renderPreview();
  });
  $('#chk-dompurify').addEventListener('change', renderPreview);
  $('#chk-th-preview').addEventListener('change', renderPreview);
  $('#btn-rerender-preview').addEventListener('click', renderPreview);
  $('#btn-edit-preview-source').addEventListener('click', () => {
    $('#preview-raw-drawer').hidden = !$('#preview-raw-drawer').hidden;
  });
  $('#btn-apply-preview-raw').addEventListener('click', () => {
    setPreviewSourceText($('#preview-raw-textarea').value);
    renderPreview();
    updateHeaderBadges();
    toast('Đã cập nhật nội dung và render lại!', 'ok');
  });
  $('#btn-insert-sample-msg').addEventListener('click', () => {
    state.selectedPreviewSource = 'custom';
    $('#preview-source-select').value = 'custom';
    $('#preview-raw-textarea').value = state.customPreviewMessage;
    renderPreview();
  });
  $$('#viewport-switcher .seg-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      $$('#viewport-switcher .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('#preview-stage').dataset.vp = btn.dataset.vp;
    })
  );
  $('#btn-reset-live-vars').addEventListener('click', () => {
    const initRes = initializeVariablesFromCard(state.card);
    state.liveStatData = deepClone(initRes.statData);
    renderLiveVarsBox();
    renderPreview();
    toast('Đã reset biến về [initvar].', 'ok');
  });
  $('#btn-clear-bridge-log').addEventListener('click', () => {
    state.bridgeLogs = [];
    renderBridgeLog();
  });

  $('#wb-search').addEventListener('input', (e) => {
    state.wbSearch = e.target.value;
    renderWorldbook();
  });
  $$('#wb-filters .filter-chip').forEach((chip) =>
    chip.addEventListener('click', () => {
      $$('#wb-filters .filter-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.wbFilter = chip.dataset.filter;
      renderWorldbook();
    })
  );
  $('#btn-new-entry').addEventListener('click', () => {
    const entries = state.card.data.character_book.entries;
    const maxId = entries.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
    const created = {
      id: maxId + 1,
      comment: `Entry mới #${maxId + 1}`,
      keys: [],
      secondary_keys: [],
      content: '',
      constant: false,
      selective: true,
      insertion_order: 100,
      enabled: true,
      position: 'before_char',
      extensions: {
        position: 0,
        depth: 4,
        role: 0,
        selectiveLogic: 0,
        prevent_recursion: true,
        exclude_recursion: true,
        ignore_budget: false,
      },
    };
    entries.push(created);
    state.selectedEntryId = created.id;
    state.entryViewMode = 'edit';
    updateHeaderBadges();
    renderWorldbook();
    toast('Đã tạo entry mới.', 'ok');
  });

  $('#btn-reparse-initvar').addEventListener('click', () => {
    const initRes = initializeVariablesFromCard(state.card);
    state.liveStatData = deepClone(initRes.statData);
    renderVariableLab();
    renderLiveVarsBox();
    toast('Đã parse lại [initvar] từ Worldbook!', 'ok');
  });
  $('#btn-apply-manual-vars').addEventListener('click', () => {
    try {
      state.liveStatData = JSON.parse($('#varlab-json-editor').value);
      renderVariableLab();
      renderLiveVarsBox();
      toast('Đã cập nhật bộ biến sống!', 'ok');
    } catch (e) {
      toast(`JSON biến không hợp lệ: ${e.message}`, 'err');
    }
  });
  $('#btn-fill-sample-patch').addEventListener('click', () => {
    $('#patch-input').value = `<UpdateVariable>
<JSONPatch>
[
  {"op": "delta", "path": "/Nhân_vật/HP", "value": -15},
  {"op": "replace", "path": "/Thế_giới/Năm_AN", "value": 990},
  {"op": "replace", "path": "/Nhân_vật/Giai_đoạn_sự_kiện", "value": 2},
  {"op": "insert", "path": "/Nhân_vật/Túi_đồ/-", "value": "Chìa khóa đồng"}
]
</JSONPatch>
</UpdateVariable>`;
  });
  $('#btn-run-patch').addEventListener('click', () => {
    const res = applyUpdateVariableBlock($('#patch-input').value, state.liveStatData, { schemaTree: currentSchemaTree() });
    const outEl = $('#patch-result');
    const parts = [];
    if (res.ok) {
      state.liveStatData = res.nextData;
      renderVariableLab();
      renderLiveVarsBox();
      parts.push(`<div class="alert alert-ok">✅ Đã áp dụng ${res.appliedOps.length} phép JSON Patch thành công!</div>`);
    }
    res.errors.forEach((e) => parts.push(`<div class="alert alert-err">❌ ${escapeHtml(e)}</div>`));
    res.warnings.forEach((w) => parts.push(`<div class="alert alert-warn">⚠️ ${escapeHtml(w)}</div>`));
    if (res.diff.length) {
      parts.push(
        res.diff
          .map((d) => {
            if (d.type === 'added') return `<div class="diff-row diff-added">+ ${escapeHtml(d.path)} = ${escapeHtml(JSON.stringify(d.after))}</div>`;
            if (d.type === 'removed') return `<div class="diff-row diff-removed">- ${escapeHtml(d.path)} (cũ: ${escapeHtml(JSON.stringify(d.before))})</div>`;
            return `<div class="diff-row diff-changed">~ ${escapeHtml(d.path)}: ${escapeHtml(JSON.stringify(d.before))} → ${escapeHtml(JSON.stringify(d.after))}</div>`;
          })
          .join('')
      );
    }
    outEl.innerHTML = parts.join('');
  });
  $('#btn-run-all-ejs').addEventListener('click', runBatchEjsTest);
  $('#btn-run-full-var-test').addEventListener('click', async () => {
    renderVariableLab();
    const ejsRes = await runBatchEjsTest();
    runKeywordSim();
    toast(`Full Test Biến: ${ejsRes.passed} EJS PASS · ${ejsRes.failed} FAIL`, ejsRes.failed ? 'err' : 'ok');
  });
  $('#btn-run-kw-sim').addEventListener('click', runKeywordSim);
  $('#btn-rerun-qa').addEventListener('click', () => {
    clearTimeout(qaTimer);
    renderQaDashboard(true);
    toast('Đã quét lại toàn bộ QA 0–7!', 'ok');
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      switchTab('worldbook');
      $('#wb-search').focus();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      const slug = (state.card.data.name || 'card').replace(/[^\p{L}\p{N}_-]+/gu, '_');
      downloadTextFile(`${slug}_ccv3.json`, exportCardV3Json(state.card));
      toast('Đã xuất nhanh Card CCv3 (.json)!', 'ok');
    }
  });
}

// Bootstrap
wireEvents();
wireImportTab();
wirePngExport();
wirePresetTab();
loadCard(createDemoCard());
// thư viện TH (lodash, jQuery, zod, YAML) cho iframe preview — nạp xong thì vẽ lại preview
loadThLibs()
  .then((t) => {
    setThLibsInline(t);
    renderPreview();
  })
  .catch(() => {});
