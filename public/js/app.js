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
  runRegexPipeline,
  extractRenderBlocks,
  renderSafeProseHtml,
  buildInteractiveIframeSrcdoc,
  setThLibsInline,
} from './preview-engine.js';
import { applyIssueFixes, formatQaMarkdownReport } from './qa-engine.js';
import { createQaClient } from './qa-client.js';
import { createQaView } from './qa-view.js';
import { icon, toast, revealInTextarea, flash } from './ui.js';
import { parseSchemaFromScripts, setRuntimeSchema } from './schema-parser.js';
import { thScriptList, thScriptEntries, thFolders, thScriptsSignature } from './th-scripts.js';
import { runThRuntime, runtimeSchemaResult, loadThLibs } from './th-runner.js';
import { buildStChatSrcdoc, stBootUrl } from './st-chat-preview.js';
import { buildScreens, enterBattle, regexesForScreen, SCREEN_GROUPS } from './preview-screens.js';
import { TH_API } from './th-api.js';
import { Translator } from './translator.js';
import { planCardTranslation, applyCardTranslation } from './card-translate.js';
import { splitChapters, buildStoryEntries } from './story-import.js';
import { listDictionaries, saveDictionary, deleteDictionary, listSavedPresets, savePresetFile, deletePresetFile, clearPresetFiles, saveSession, sessionInfo, loadSession, clearSession } from './dict-store.js';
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
  screens: null, // danh sách màn hình của card (buildScreens), null = cần dựng lại
  screenVariant: {},
  screenEdits: {},
  screenResults: {},
  screenCommon: [],
  screenTest: null,
  battleBackup: null,
  appliedUpdate: null,
  fakeReply: 'auto',
  lastFakeReply: '',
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
  qaRunning: false,
  tab: 'start',
  edited: false, // có chỗ sửa chưa xuất
  isDemo: false,
  avatarBlob: null,
  savedAt: null,
  wbShowEntry: false, // điện thoại: đang xem mục hay đang xem danh sách
  openRegex: new Set(),
  openScripts: new Set(),
};

let qaTimer = null;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

/* ===========================
   ĐIỀU HƯỚNG & TRẠNG THÁI CARD
   =========================== */

function renderTab(name = state.tab) {
  switch (name) {
    case 'start':
      return renderStart();
    case 'overview':
      return qaView.renderOverview($('#overview-body'));
    case 'qa':
      return qaView.renderQa($('#qa-body'));
    case 'preview':
      return renderPreview();
    case 'worldbook':
      return renderWorldbook();
    case 'variables':
      return renderVariableLab();
    case 'meta':
      return renderMetaWorkspace();
    case 'import':
      return renderImportTab();
    case 'preset':
      return ensurePresetsLoaded().then(renderPresetTab);
    default:
  }
}

function switchTab(tabName) {
  const name = state.card || tabName === 'preset' ? tabName : 'start';
  state.tab = name;
  let inMore = false;
  $$('.nav-tab[data-tab]').forEach((btn) => {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('active', on);
    if (on) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
    if (on && !btn.classList.contains('nav-main')) inMore = true;
  });
  $('#nav-more').classList.toggle('active', inMore);
  toggleMoreNav(false);
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  renderTab(name);
}

function toggleMoreNav(open) {
  $('#side-nav').classList.toggle('more-open', open);
  $('#nav-more').setAttribute('aria-expanded', String(open));
}

function loadCard(rawJson, sourceMeta = {}) {
  adoptCard(normalizeCardData(rawJson, sourceMeta), sourceMeta);
}

/** Đưa một card đã chuẩn hóa vào app và mở trang Tổng quan. */
function adoptCard(card, { filename = '', avatarBlob = null, demo = false, edited = false } = {}) {
  card.fileName = filename;
  state.card = card;
  state.avatarBlob = avatarBlob;
  state.isDemo = demo;
  state.edited = edited;
  state.lastQa = null;
  const initRes = initializeVariablesFromCard(card);
  state.liveStatData = deepClone(initRes.statData);
  Object.assign(state, { screens: null, screenVariant: {}, screenEdits: {}, screenResults: {}, screenCommon: [], battleBackup: null, appliedUpdate: null, fakeReply: 'auto' });
  if (state.screenTest) state.screenTest.stop = true;
  state.selectedPreviewSource = 'first_mes';
  const entries = card.data.character_book?.entries || [];
  state.selectedEntryId = entries.length ? entries[0].id : null;
  state.bridgeLogs = [];
  state.wbSearch = '';
  state.wbFilter = 'all';
  state.wbShowEntry = false;
  state.openRegex.clear();
  state.openScripts.clear();
  importState.plan = null;
  importState.undo = null;
  $('#btn-translate-undo').disabled = true;
  $('#wb-search').value = '';
  $$('#wb-filters .filter-chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
  document.body.classList.remove('no-card');
  $$('[data-need-card]').forEach((b) => (b.disabled = false));
  qaView.reset();

  updateHeaderBadges();
  updateSaveState();
  refreshQa();
  switchTab('overview');
  startThRuntime();
  if (!demo) scheduleSave(800);
}

function updateHeaderBadges() {
  const d = state.card.data;
  const entries = d.character_book?.entries || [];
  const badge = $('#card-badge');
  badge.hidden = false;
  badge.textContent = d.name || 'Chưa đặt tên';
  document.title = `${d.name || 'Card'} — Card Studio`;
  $('#count-entries').hidden = !entries.length;
  $('#count-entries').textContent = entries.length;
  $('#count-regex').textContent = (d.extensions?.regex_scripts || []).length;
  $('#count-scripts').textContent = thScriptList(d.extensions?.tavern_helper?.scripts || []).length;
}

/** Gọi sau mọi thay đổi vào card: cập nhật số đếm, lưu tạm, kiểm tra lại (gom các lần gõ phím liên tiếp). */
function cardChanged({ now = false } = {}) {
  state.edited = true;
  state.screens = null;
  updateHeaderBadges();
  updateSaveState();
  scheduleSave();
  clearTimeout(qaTimer);
  qaTimer = setTimeout(refreshQa, now ? 0 : 500);
}

function refreshQa() {
  if (!state.card) return;
  clearTimeout(qaTimer);
  state.qaRunning = true;
  updateQaBadge();
  if (state.tab === 'qa') renderTab();
  qaClient.request(state.card);
}

const qaClient = createQaClient({
  onResult(card, qa, { stale }) {
    if (card !== state.card) return;
    state.lastQa = qa;
    state.qaRunning = stale;
    onQaChanged();
  },
  onError(err) {
    state.qaRunning = false;
    updateQaBadge();
    toast(`Không kiểm tra được card: ${err.message.split('\n')[0]}`, 'err');
    console.error(err);
  },
});

function onQaChanged() {
  updateQaBadge();
  if (state.tab === 'overview' || state.tab === 'qa') renderTab();
  if (state.tab === 'worldbook') {
    renderWorldbookListOnly();
    renderEntryIssues();
  }
}

function updateQaBadge() {
  const el = $('#count-qa');
  const s = qaView.summary();
  el.hidden = false;
  if (!s) {
    el.textContent = '…';
    el.className = 'nav-count';
    return;
  }
  const bad = s.counts.BLOCKER + s.counts.MAJOR;
  el.innerHTML = bad ? String(bad) : icon('check');
  el.className = `nav-count ${s.counts.BLOCKER ? 'is-bad' : s.counts.MAJOR ? 'is-warn' : 'is-ok'}`;
  el.title = bad ? `${bad} lỗi cần sửa` : 'Không có lỗi cần sửa';
}

/* ---------- Lưu tạm trong trình duyệt ---------- */

let saveTimer = null;
let saveBroken = false;

function scheduleSave(delay = 2000) {
  if (state.isDemo) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, delay);
}

async function saveNow() {
  saveTimer = null;
  const card = state.card;
  if (!card) return;
  const { avatarUrl, thRuntime, ...rest } = card;
  try {
    await saveSession({ cardName: card.data.name, fileName: card.fileName, edited: state.edited, card: rest, avatar: state.avatarBlob });
    state.savedAt = Date.now();
  } catch (err) {
    if (!saveBroken) toast('Trình duyệt không lưu tạm được card này. Nhớ xuất card khi sửa xong.', 'err');
    saveBroken = true;
    console.warn('Không lưu tạm được:', err);
  }
  updateSaveState();
}

function updateSaveState() {
  const el = $('#save-state');
  el.hidden = !state.edited;
  const time = state.savedAt && !saveTimer ? new Date(state.savedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : null;
  el.textContent = saveBroken || state.isDemo ? 'Đã sửa, chưa xuất' : time ? `Đã sửa, lưu tạm lúc ${time}` : 'Đã sửa, đang lưu tạm…';
  el.title = 'Bản lưu tạm nằm trong trình duyệt này. Bấm Xuất để lấy file card.';
}

async function renderStart() {
  const box = $('#start-resume');
  const info = await sessionInfo();
  if (!info || state.card) {
    box.innerHTML = '';
    return;
  }
  const when = new Date(info.savedAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  box.innerHTML = `<div class="start-resume">
    <div><strong>${escapeHtml(info.cardName || 'Card')}</strong><span>${info.edited ? 'Có chỗ sửa chưa xuất, lưu tạm' : 'Mở gần nhất'} lúc ${when}</span></div>
    <button class="btn btn-primary" id="btn-resume">Mở lại</button>
    <button class="btn btn-ghost" id="btn-forget">Xóa bản lưu</button>
  </div>`;
  $('#btn-resume').addEventListener('click', async () => {
    $('#btn-resume').disabled = true;
    try {
      const s = await loadSession();
      if (!s?.card) throw new Error('Bản lưu trống');
      if (s.avatar) s.card.avatarUrl = URL.createObjectURL(s.avatar);
      adoptCard(s.card, { filename: s.card.fileName, avatarBlob: s.avatar, edited: info.edited });
    } catch (err) {
      toast(`Không mở lại được bản lưu: ${err.message}`, 'err');
      $('#btn-resume').disabled = false;
    }
  });
  $('#btn-forget').addEventListener('click', async () => {
    await clearSession().catch(() => {});
    renderStart();
  });
}

/** Card đang mở có chỗ sửa chưa xuất → hỏi trước khi thay bằng card khác. */
const okToReplace = () => !state.edited || state.isDemo || window.confirm(`"${state.card?.data?.name || 'Card'}" có chỗ sửa chưa xuất. Mở card khác và bỏ các chỗ sửa đó?`);

/* ==========================================
   HUMAN-READABLE STRUCTURED VARIABLE CARDS
   ========================================== */

function formatReadableValue(val) {
  if (val === null || val === undefined) return '<span class="hint-text">—</span>';
  if (typeof val === 'boolean') return val ? 'Có' : 'Không';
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

/** Danh sách màn hình của card; dựng lại khi card đổi (cardChanged xóa state.screens). */
function getScreens() {
  if (!state.screens) {
    state.screens = buildScreens(state.card, { statData: state.liveStatData, schemaRoot: currentSchemaTree() });
    if (!state.screens.screens.some((s) => s.id === state.selectedPreviewSource)) state.selectedPreviewSource = 'first_mes';
  }
  return state.screens.screens;
}

const currentScreen = () => getScreens().find((s) => s.id === state.selectedPreviewSource) || getScreens()[0];
const variantIndex = (s) => Math.min(state.screenVariant[s.id] || 0, Math.max(0, (s.variants?.length || 1) - 1));
const editKey = (s) => `${s.id}#${variantIndex(s)}`;

const SCREEN_STATUS = {
  ok: { label: 'Ổn', cls: 'pill-ok' },
  warn: { label: 'Có lỗi script', cls: 'pill-warn' },
  net: { label: 'Cần mạng', cls: 'pill-warn' },
  empty: { label: 'Trống', cls: 'pill-err' },
  err: { label: 'Lỗi', cls: 'pill-err' },
  run: { label: 'Đang thử', cls: 'pill-accent' },
};

function screenText(s) {
  const d = state.card.data;
  if (s.kind === 'greeting') return s.swipe ? (d.alternate_greetings || [])[s.swipe - 1] || '' : d.first_mes || '';
  if (s.kind === 'custom') return state.customPreviewMessage || '';
  const edited = state.screenEdits[editKey(s)];
  if (edited !== undefined) return edited;
  if (s.direct) return d.extensions?.regex_scripts?.[s.regex]?.replaceString || '';
  return s.variants?.[variantIndex(s)]?.text || '';
}

function setPreviewSourceText(val) {
  const d = state.card.data;
  const s = currentScreen();
  if (s.kind === 'greeting') {
    if (s.swipe) d.alternate_greetings[s.swipe - 1] = val;
    else d.first_mes = val;
    return true;
  }
  if (s.kind === 'custom') state.customPreviewMessage = val;
  else state.screenEdits[editKey(s)] = val;
  return false;
}

/** Mở một màn. Màn chiến đấu đặt biến tạm; sang màn khác thì biến trở về như cũ. */
function selectScreen(id, variant) {
  const prev = currentScreen();
  const next = getScreens().find((s) => s.id === id) || currentScreen();
  if (state.battleBackup && (next.id !== prev.id || !next.battle)) {
    state.liveStatData = state.battleBackup.stat;
    state.battleBackup = null;
  }
  state.selectedPreviewSource = next.id;
  if (variant !== undefined) state.screenVariant[next.id] = variant;
  if (next.battle && !state.battleBackup) {
    const { stat, changed } = enterBattle(state.liveStatData, currentSchemaTree());
    state.battleBackup = { stat: state.liveStatData, changed };
    state.liveStatData = stat;
  }
  state.appliedUpdate = null;
  renderPreview();
}

function stepScreen(delta) {
  const list = getScreens();
  const i = list.findIndex((s) => s.id === currentScreen().id);
  selectScreen(list[(i + delta + list.length) % list.length].id);
}

function renderScreenPicker() {
  const list = getScreens();
  const cur = currentScreen();
  const groups = SCREEN_GROUPS.map((g) => ({ ...g, items: list.filter((s) => s.group === g.id) })).filter((g) => g.items.length);
  const sel = $('#preview-source-select');
  sel.innerHTML = groups.map((g) => `<optgroup label="${escapeHtml(g.label)}">${g.items.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('')}</optgroup>`).join('');
  sel.value = cur.id;

  const listEl = $('#screen-list');
  const top = listEl.scrollTop;
  listEl.innerHTML = groups
    .map(
      (g) => `<div class="screen-group">${escapeHtml(g.label)} <span class="muted">${g.items.length}</span></div>${g.items
        .map((s) => {
          const r = state.screenResults[s.id];
          const st = r && SCREEN_STATUS[r.status];
          return `<button class="screen-item ${s.id === cur.id ? 'active' : ''}" data-screen="${escapeHtml(s.id)}"${s.id === cur.id ? ' aria-current="true"' : ''}>
            <span class="screen-name">${escapeHtml(s.name)}</span>
            ${st ? `<span class="pill ${st.cls}">${st.label}</span>` : s.remote?.length ? '<span class="pill" title="Giao diện này tải từ mạng">Tải từ mạng</span>' : ''}
            ${r?.note ? `<span class="screen-hint">${escapeHtml(r.note)}</span>` : s.hint && s.hint !== s.name ? `<span class="screen-hint">${escapeHtml(s.hint)}</span>` : ''}
          </button>`;
        })
        .join('')}`
    )
    .join('');
  listEl.scrollTop = top;

  const results = Object.values(state.screenResults).filter((r) => r.status !== 'run');
  const count = (k) => results.filter((r) => r.status === k).length;
  const bad = count('err') + count('empty');
  $('#screen-summary').textContent = state.screenTest
    ? `Đang thử ${state.screenTest.done + 1}/${state.screenTest.total}`
    : results.length
      ? [`${count('ok')} ổn`, count('warn') && `${count('warn')} có lỗi script`, count('net') && `${count('net')} cần mạng`, bad && `${bad} trống hoặc lỗi`].filter(Boolean).join(' · ')
      : `${list.length} màn`;
  $('#btn-test-screens').textContent = state.screenTest ? 'Dừng' : 'Thử hết màn hình';
  $('#screen-common').innerHTML = (state.screenCommon || []).map((t) => `<div class="alert alert-warn">${escapeHtml(t)}</div>`).join('');

  const reply = $('#fake-reply-select');
  const msgs = list.filter((s) => s.kind === 'message' && !s.user && !s.battle && s.variants?.length);
  reply.innerHTML = [`<option value="auto">Chính văn mẫu</option>`, `<option value="ask">Hỏi tôi mỗi lần</option>`, ...msgs.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`)].join('');
  reply.value = [...reply.options].some((o) => o.value === state.fakeReply) ? state.fakeReply : 'auto';
}

/** Dòng ghi chú trên khung xem: mẫu thứ mấy, lấy từ đâu, biến nào đang đặt thử. */
function renderScreenNote(s) {
  const el = $('#screen-note');
  const v = s.variants?.[variantIndex(s)];
  const parts = [];
  if ((s.variants?.length || 0) > 1) {
    parts.push(`<div class="toolbar-group"><button class="btn btn-xs btn-secondary" data-variant="-1" aria-label="Mẫu trước"><svg class="icon" aria-hidden="true"><use href="#i-prev"/></svg></button>
      <span>Mẫu ${variantIndex(s) + 1}/${s.variants.length}: ${escapeHtml(v.label)}</span>
      <button class="btn btn-xs btn-secondary" data-variant="1" aria-label="Mẫu sau"><svg class="icon" aria-hidden="true"><use href="#i-chevron"/></svg></button></div>`);
  }
  if (v?.origin && s.kind === 'message' && !s.battle) parts.push(`<span class="muted">${escapeHtml(v.origin)}</span>`);
  if (s.direct) parts.push('<span class="muted">Không tìm được mẫu khớp regex, đang vẽ thẳng phần thay thế. Bấm "Sửa nội dung" để dán câu trả lời thật.</span>');
  if (s.disabled) parts.push('<span>Regex này đang tắt trong card, chỉ bật tạm để xem.</span>');
  if (s.kind === 'button') parts.push(`<span>Đã bấm nút "${escapeHtml(s.button)}" sau khi script chạy xong.</span>`);
  if (state.battleBackup) parts.push(`<span>Đang đặt thử: ${escapeHtml(state.battleBackup.changed.slice(0, 4).join(', '))}${state.battleBackup.changed.length > 4 ? ` và ${state.battleBackup.changed.length - 4} biến khác` : ''}. Sang màn khác, biến trở về như cũ.</span>`);
  el.hidden = !parts.length;
  el.innerHTML = parts.join('');
}

function renderPreview() {
  if (!state.card) return;
  renderScreenPicker();
  hideAiAsk(null);

  const screen = currentScreen();
  const d = state.card.data;
  $('#preview-char-name').textContent = d.nickname || d.name || 'Character';
  $('#preview-char-meta').textContent = d.extensions?.world ? `Worldbook: ${d.extensions.world}` : 'Chưa gắn Worldbook';

  const avatarEl = $('#preview-avatar');
  if (state.card.avatarUrl) {
    avatarEl.innerHTML = `<img src="${state.card.avatarUrl}" alt="Avatar" />`;
  } else {
    avatarEl.textContent = (d.name || 'ST').slice(0, 2).toUpperCase();
  }

  const rawText = screenText(screen);
  $('#preview-raw-textarea').value = rawText;
  applyMessageUpdate(rawText);
  renderScreenNote(screen);

  const regexScripts = regexesForScreen(d.extensions?.regex_scripts || [], screen, rawText);
  const rxRes = runRegexPipeline(rawText, regexScripts, { plane: 'display', placement: screen.user ? 1 : 2, depth: 0 });
  const { blocks, rawScriptWarnings } = extractRenderBlocks(rxRes.text);

  const useSt = $('#chk-th-preview').checked;
  $('#dompurify-chip').hidden = useSt;
  $('.preview-stage').classList.toggle('is-st', useSt);
  const missed = screen.regex !== undefined && !screen.direct && !rxRes.trace.some((t) => t.changed) ? ['Nội dung này không khớp regex của màn đang xem, nên giao diện không hiện.'] : [];
  $('#preview-warnings').innerHTML = [...missed, ...(screen.direct ? [] : rawScriptWarnings)].map((w) => `<div class="alert alert-warn">${escapeHtml(w)}</div>`).join('');

  const outEl = $('#preview-render-output');
  outEl.innerHTML = '';
  state.activeBridgeIds.clear();
  state.thPreview = null;

  if (useSt) {
    renderThPreview(outEl, screen, rawText, regexScripts);
  } else if (blocks.length === 0) {
    outEl.innerHTML = '<div class="empty-muted">Chỗ này trống. Bấm "Sửa nội dung" để viết, hoặc chọn màn khác.</div>';
  } else {
    const simDomPurify = $('#chk-dompurify').checked;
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
  const rxWarnings = rxRes.warnings.map((w) => `<div class="alert alert-warn">${escapeHtml(w)}</div>`).join('');
  if (rxRes.trace.length === 0) {
    traceEl.innerHTML = '<div class="empty-muted">Không có regex hiển thị nào đang bật.</div>';
  } else {
    traceEl.innerHTML = rxWarnings + rxRes.trace
      .map(
        (t) => `<div class="trace-row">
          <span class="${t.changed ? '' : 'muted'}">${escapeHtml(t.name)}${t.changed ? '' : ' (không khớp)'}</span>
          <span class="pill ${t.elapsedMs > 50 ? 'pill-err' : ''}">${t.elapsedMs}ms</span>
        </div>`
      )
      .join('');
  }

  renderLiveVarsBox();
  renderBridgeLog();
}

const UPDATE_BLOCK_RE = /<(?:UpdateVariable|json_?patch)>/i;

/** Tin đang xem có khối cập nhật biến → áp dụng một lần khi mở màn (vẽ lại không cộng dồn). */
function applyMessageUpdate(text) {
  if (state.appliedUpdate === text) return;
  state.appliedUpdate = text;
  if (!UPDATE_BLOCK_RE.test(text)) return;
  const res = applyUpdateVariableBlock(text, state.liveStatData, { schemaTree: currentSchemaTree() });
  if (res.appliedOps.length) state.liveStatData = res.nextData;
  for (const e of res.errors) addBridgeLog('err', `Cập nhật biến: ${e}`);
  if (res.appliedOps.length) addBridgeLog('ok', `Đã áp dụng ${res.appliedOps.length} cập nhật biến có trong tin này`);
}

/* ---------- Trang SillyTavern giả + Tavern Helper ---------- */

/** Biến của từng lời mở đầu: <initvar> thay hẳn biến khởi tạo, rồi tới <UpdateVariable> trong lời đó. */
function greetingStat(text) {
  let stat = state.liveStatData;
  if (/<initvar>[\s\S]*?<\/initvar>/i.test(text)) {
    const parsed = parseInitvarYaml(text);
    if (parsed.data && !parsed.errors.length) stat = parsed.data;
  }
  if (UPDATE_BLOCK_RE.test(text)) stat = applyUpdateVariableBlock(text, stat).nextData;
  return stat;
}

/** Cuộc chat giả cho màn đang xem. Màn nào cũng là tin cuối, để đúng độ sâu regex và class last_mes. */
function screenMessages(screen, text) {
  const d = state.card.data;
  const name = d.name || 'Char';
  if (screen.kind === 'greeting') {
    const swipes = [d.first_mes || '', ...(d.alternate_greetings || [])];
    return [{ name, is_user: false, swipes, swipe_id: screen.swipe, stats: swipes.map((t, i) => (i === screen.swipe ? state.liveStatData : greetingStat(t))) }];
  }
  const before = (screen.variants?.[variantIndex(screen)]?.before || []).map((t) => ({ name, is_user: false, swipes: [t], swipe_id: 0 }));
  const msgs = [{ name, is_user: false, swipes: ['Lời mở đầu được thu gọn để tập trung vào màn đang thử.'], swipe_id: 0 }, ...before];
  if (screen.user) return [...msgs, { name: 'User', is_user: true, swipes: [text], swipe_id: 0 }];
  return [...msgs, { name: 'User', is_user: true, swipes: ['Tiếp tục.'], swipe_id: 0 }, { name, is_user: false, swipes: [text], swipe_id: 0 }];
}

function thPreviewRegex(text, isUser, depth) {
  const list = state.thPreview?.regexes || state.card.data.extensions?.regex_scripts || [];
  return runRegexPipeline(String(text ?? ''), list, { plane: 'display', placement: isUser ? 1 : 2, depth }).text;
}

async function renderThPreview(outEl, screen, text, regexes) {
  const token = (state.thPreviewToken = (state.thPreviewToken || 0) + 1);
  const wrap = document.createElement('div');
  wrap.className = 'st-iframe-wrap th-st-wrap';
  wrap.innerHTML = '<div class="empty-muted">Đang dựng khung chat như SillyTavern và nạp script…</div>';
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
  const messages = screenMessages(screen, text);
  const channel = `thp-${Math.random().toString(36).slice(2)}`;
  const tp = (state.thPreview = { channel, iframe: null, regexes, screen, errors: [], netfails: [], logs: 0, varsChanged: 0, ready: false, waiters: [], probes: new Map() });
  const display = messages.map((m, i) => thPreviewRegex(m.swipes[m.swipe_id], m.is_user, messages.length - 1 - i));
  const built = buildStChatSrcdoc({ channel, messages, display, scripts: d.extensions?.tavern_helper?.scripts || [], statData: state.liveStatData, characterVars: d.extensions?.tavern_helper?.variables || {}, charName: d.name || 'Char', userName: 'User', libsText, cardData: d, mvu: state.screens?.hasMvu });
  const iframe = document.createElement('iframe');
  iframe.title = `Xem thử: ${screen.name}`;
  // allow-same-origin + URL data: → origin riêng (không phải của app), iframe script con cùng origin với nó
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups');
  wrap.innerHTML = '';
  wrap.appendChild(iframe);
  Object.assign(tp, { iframe, html: built.html, scripts: built.scripts, buttons: built.buttons });
  iframe.src = stBootUrl(channel);
}

const postToPreview = (tp, data) => tp?.iframe?.contentWindow?.postMessage({ __thHost: tp.channel, ...data }, '*');

/** Chẩn đoán từ console: await window.__thInspect('.mes_text') */
window.__thInspect = (selector, max) =>
  new Promise((resolve) => {
    const tp = state.thPreview;
    if (!tp) return resolve(null);
    state.thPreviewInspect = null;
    postToPreview(tp, { type: 'inspect', selector, max });
    setTimeout(() => resolve(state.thPreviewInspect), 400);
  });

function onThPreviewMessage(event) {
  const tp = state.thPreview;
  const msg = event.data;
  if (!tp?.iframe || !msg || event.source !== tp.iframe.contentWindow) return false;
  if (msg.__stBootReady === tp.channel) {
    tp.iframe.contentWindow.postMessage({ __stBoot: tp.channel, html: tp.html }, '*');
    return true;
  }
  if (msg.__stStudioBridge && msg.type === 'log' && msg.payload?.level === 'error') tp.errors.push({ message: String(msg.payload.msg || ''), script: 'khối html' });
  if (msg.__thRun !== tp.channel) return false;
  const p = msg.payload || {};
  const reply = (data) => postToPreview(tp, data);
  if (msg.type === 'scripts') {
    reply({ type: 'scripts', scripts: tp.scripts });
    if (tp.scripts.length) addBridgeLog('info', `Trang ST giả: chạy ${tp.scripts.length} script Tavern Helper${tp.buttons.length ? ` · nút: ${tp.buttons.join(', ')}` : ''}`);
  } else if (msg.type === 'digest') {
    // trang ST giả không có crypto.subtle (không phải secure context) → app tính hộ
    Promise.resolve()
      .then(() => crypto.subtle.digest(p.alg || 'SHA-256', p.data))
      .then((data) => reply({ type: 'digested', req: p.req, data }))
      .catch((err) => reply({ type: 'digested', req: p.req, error: String(err?.message || err) }));
  } else if (msg.type === 'ask') {
    answerPreviewAsk(p)
      .then((data) => reply({ type: 'answer', req: p.req, data }))
      .catch((err) => reply({ type: 'answer', req: p.req, error: String(err?.message || err) }));
  } else if (msg.type === 'regex') {
    reply({ type: 'regexed', req: p.req, text: thPreviewRegex(p.text, p.is_user, p.depth || 0) });
  } else if (msg.type === 'fence') {
    const bridgeId = `bridge_th_${Date.now()}_${p.key}`;
    const meta = JSON.stringify({ id: `fence-${p.key}`, name: `Khối html · tin #${p.mesid ?? '?'}`, fence: true, messageId: p.mesid ?? 0 }).replace(/</g, '\\u003c');
    const bind = `<script>try{parent.__thCore&&parent.__thCore.bindScript(window,${meta})}catch(e){}</script>`;
    reply({ type: 'fenceDoc', key: p.key, srcdoc: buildInteractiveIframeSrcdoc(p.html, state.liveStatData, bridgeId, bind) });
  } else if (msg.type === 'vars') {
    state.liveStatData = deepClone(p.stat_data || {});
    tp.varsChanged++;
    renderLiveVarsBox();
    if (tp.ready) addBridgeLog('ok', 'Biến vừa thay đổi');
  } else if (msg.type === 'netfail') {
    let host = p.url;
    try {
      host = new URL(p.url).host;
    } catch {
      /* giữ nguyên */
    }
    const isAsset = /\.(?:png|jpe?g|gif|webp|svg|avif|mp3|ogg|wav|m4a|mp4|webm|woff2?|ttf|otf)(?:[?#]|$)/i.test(p.url) || /fonts\.(?:googleapis|gstatic)\.com/.test(host);
    if (!tp.netfails.some((x) => x.url === p.url)) {
      tp.netfails.push({ url: p.url, host, isAsset, status: p.status });
      if (tp.netfails.length <= 12) addBridgeLog(isAsset ? 'info' : 'err', `Không tải được ${p.url}${p.status ? ` (mã ${p.status})` : ''}`);
    }
  } else if (msg.type === 'error') {
    tp.errors.push(p);
    if (tp.errors.length > 40) return true;
    addBridgeLog('err', `${p.script ? `[${p.script}${p.line ? ` · dòng ${p.line}` : ''}] ` : ''}${p.name || 'Error'}: ${p.message}`);
  } else if (msg.type === 'log') {
    tp.logs++;
    if (p.level === 'slash') addBridgeLog('ok', `Lệnh: ${p.msg}`);
    else if (/error|warn|toast/.test(p.level || '')) addBridgeLog(/error/.test(p.level) ? 'err' : 'info', `${p.script ? `[${p.script}] ` : ''}${p.level}: ${p.msg}`);
  } else if (msg.type === 'lostcss') {
    const owners = tp.scripts.filter((s) => s.code.includes(p.mark)).map((s) => `"${s.name}"`);
    const message = `CSS "${p.mark}" (${Math.round(p.size / 1024)} KB) vừa gắn đã bị gỡ mất, giao diện dùng nó sẽ trơ khung${owners.length > 1 ? `. Các script cùng đụng tới CSS này: ${owners.join(', ')}` : ''}`;
    tp.errors.push({ message });
    addBridgeLog('err', message);
  } else if (msg.type === 'opened') {
    addBridgeLog('ok', `Đã bấm "${p.label}" để mở bảng chiến đấu`);
  } else if (msg.type === 'unbound') {
    tp.unbound = `Không có code nào nhận nút "${p.name}"${p.waiting?.length ? `. Code đang chờ nút tên ${p.waiting.map((n) => `"${n}"`).join(', ')}` : ''}`;
    addBridgeLog('err', tp.unbound);
  } else if (msg.type === 'inspect') {
    state.thPreviewInspect = p;
  } else if (msg.type === 'probe') {
    tp.probes.get(p.req)?.(p.data);
    tp.probes.delete(p.req);
  } else if (msg.type === 'ready') {
    tp.ready = true;
    if (tp.screen.kind === 'button' && !state.screenTest) setTimeout(() => postToPreview(tp, { type: 'press', name: tp.screen.button }), 150);
    if (tp.screen.battle) postToPreview(tp, { type: 'openBattle' });
    tp.waiters.splice(0).forEach((fn) => fn());
  }
  return true;
}

/** Trang ST giả hỏi app: chạy MVU trên một đoạn text, hoặc xin câu trả lời của AI giả. */
async function answerPreviewAsk(p) {
  if (p.kind === 'mvu') {
    const res = applyUpdateVariableBlock(p.text, p.stat, { schemaTree: currentSchemaTree() });
    return {
      stat: res.nextData,
      errors: res.errors,
      ops: res.appliedOps.map((o) => ({ type: o.op === 'remove' ? 'delete' : o.op === 'delta' ? 'add' : o.op === 'insert' ? 'insert' : 'set', path: String(o.path).replace(/^\//, '').split('/').map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~')).join('.'), before: o.oldVal, value: o.newVal })),
    };
  }
  if (p.kind === 'reply') {
    if (state.fakeReply === 'ask') return { text: await askForReply({ title: 'AI giả sắp trả lời. Dán câu trả lời muốn thử.', prompt: p.prompt }) };
    const s = getScreens().find((x) => x.id === state.fakeReply);
    return { text: s?.variants?.length ? s.variants[0].text : state.screens.baseText };
  }
  if (p.kind === 'generate') {
    if (state.screenTest) return { text: null };
    return { text: await askForReply({ title: `${p.script ? `Script "${p.script}"` : 'Giao diện'} vừa gọi AI (${p.fn}). Nhập câu trả lời giả để thử tiếp.`, prompt: p.prompt }) };
  }
  throw new Error(`Không hiểu yêu cầu ${p.kind}`);
}

let aiAskDone = null;
function askForReply({ title, prompt }) {
  hideAiAsk(null);
  $('#ai-ask-title').textContent = title;
  $('#ai-ask-prompt').textContent = prompt || '';
  $('#ai-ask-prompt-wrap').hidden = !prompt;
  $('#ai-ask').hidden = false;
  $('#ai-ask-text').value = state.lastFakeReply || '';
  $('#ai-ask-text').focus();
  return new Promise((resolve) => {
    aiAskDone = resolve;
  });
}
function hideAiAsk(answer) {
  $('#ai-ask').hidden = true;
  const done = aiAskDone;
  aiAskDone = null;
  done?.(answer);
}

/* ---------- Thử hết màn hình ---------- */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function probePreview(tp) {
  return new Promise((resolve) => {
    const req = Math.random().toString(36).slice(2);
    tp.probes.set(req, resolve);
    postToPreview(tp, { type: 'probe', req });
    setTimeout(() => resolve(null), 3000);
  });
}

/** Máy chủ của các thư viện mà giao diện này import tĩnh nhưng không tải được. */
async function unreachableImports(screen) {
  const code = String(state.card.data.extensions?.regex_scripts?.[screen.regex]?.replaceString || '');
  const urls = [...new Set([...code.matchAll(/\bimport\s*(?:[\w*{}\s,$]+?\s*from\s*)?["'](https?:\/\/[^"'\s]+)["']/g)].map((m) => m[1]))].slice(0, 8);
  const failed = await Promise.all(urls.map((u) => fetch(u, { mode: 'no-cors', signal: AbortSignal.timeout(5000) }).then(() => null, () => new URL(u).host)));
  return [...new Set(failed.filter(Boolean))];
}

/** Mở màn, chờ dựng xong, xem có vẽ ra gì không. */
async function checkScreen(screen) {
  selectScreen(screen.id, 0);
  for (let i = 0; i < 40 && !state.thPreview?.iframe; i++) await wait(50);
  const tp = state.thPreview;
  if (!tp?.iframe) return { status: 'err', note: 'Không dựng được khung xem', errors: [], net: [] };
  if (!tp.ready) await Promise.race([new Promise((r) => tp.waiters.push(r)), wait(20000)]);
  if (!tp.ready) return { status: 'err', note: 'Script chạy quá 20 giây chưa xong', errors: tp.errors, net: tp.netfails };
  await wait(900);
  let pressed = null;
  if (screen.kind === 'button') {
    const a = await probePreview(tp);
    const seenBefore = tp.logs + tp.varsChanged;
    postToPreview(tp, { type: 'press', name: screen.button });
    await wait(1100);
    const b = await probePreview(tp);
    pressed = a && b && (a.sig !== b.sig || tp.logs + tp.varsChanged !== seenBefore);
  }
  const m = await probePreview(tp);
  const errors = tp.errors;
  const net = tp.netfails.filter((x) => !x.isAsset);
  // script tải từ mạng bị hỏng thì nút của nó cũng không có code nhận
  if (tp.unbound && !net.length) return { status: 'err', note: tp.unbound, errors, net };
  const firstErr = errors[0] ? `${errors[0].script ? `${errors[0].script}: ` : ''}${errors[0].message}`.slice(0, 160) : '';
  const hosts = [...new Set(net.map((x) => x.host))].join(', ');
  if (!m || m.error) return { status: 'err', note: m?.error || 'Khung xem không phản hồi', errors, net };
  const blankFrame = m.frames.find((f) => !f.text && !f.media && !f.controls);
  const nothing = screen.kind === 'button' ? !pressed : m.frames.length ? !!blankFrame : !m.mes.text && !m.mes.media && !m.mes.controls && m.overlays < 3;
  if (nothing) {
    // trình duyệt không báo địa chỉ nào hỏng khi lệnh import đầu file không tải được → thử lại từng địa chỉ
    const missing = await unreachableImports(screen);
    if (missing.length) return { status: 'net', note: `Không tải được thư viện từ ${missing.join(', ')}`, errors, net };
    if (net.length) return { status: 'net', note: `Không tải được từ ${hosts}`, errors, net };
    if (firstErr) return { status: 'err', note: firstErr, errors, net };
    return { status: 'empty', note: screen.kind === 'button' ? 'Bấm nút không thấy gì thay đổi' : 'Không vẽ ra gì', errors, net };
  }
  // giao diện nằm hẳn trên mạng: tải hỏng thì khung chỉ còn dòng báo lỗi của chính nó
  const shown = [m.mes.text, ...m.frames.map((f) => f.text)].join(' ');
  if (screen.remote?.length && shown.length < 600 && (net.some((x) => screen.remote.includes(x.host)) || /thất bại|không tải được|failed|failure|失败/i.test(shown))) return { status: 'net', note: `Không tải được từ ${screen.remote.join(', ')}`, errors, net };
  if (net.length) return { status: 'net', note: `Một phần không tải được từ ${hosts}`, errors, net };
  if (firstErr) return { status: 'warn', note: firstErr, errors, net };
  return { status: 'ok', note: '', errors, net };
}

/** Lỗi lặp lại ở gần như mọi màn là lỗi chung của card, gom lại một chỗ thay vì gắn cho từng màn. */
function splitCommonProblems(results) {
  const ids = Object.keys(results);
  const common = [];
  if (ids.length < 3) return common;
  const seenIn = new Map();
  for (const id of ids) {
    const r = results[id];
    const keys = new Set([...r.errors.map((e) => `e|${e.script ? `${e.script}: ` : ''}${e.message}`), ...r.net.map((n) => `n|${n.host}`)]);
    for (const k of keys) seenIn.set(k, (seenIn.get(k) || 0) + 1);
  }
  const shared = new Set([...seenIn].filter(([, n]) => n >= Math.max(3, ids.length * 0.7)).map(([k]) => k));
  for (const k of shared) common.push(k.startsWith('n|') ? `Màn nào cũng có phần không tải được từ ${k.slice(2)}` : `Lỗi ở mọi màn: ${k.slice(2, 260)}`);
  for (const id of ids) {
    const r = results[id];
    if (r.status !== 'warn' && !(r.status === 'net' && r.note.startsWith('Một phần'))) continue;
    const e = r.errors.find((x) => !shared.has(`e|${x.script ? `${x.script}: ` : ''}${x.message}`));
    const n = r.net.filter((x) => !shared.has(`n|${x.host}`));
    if (n.length) continue;
    if (e) Object.assign(r, { status: 'warn', note: `${e.script ? `${e.script}: ` : ''}${e.message}`.slice(0, 160) });
    else Object.assign(r, { status: 'ok', note: '' });
  }
  return common;
}

async function testAllScreens() {
  if (state.screenTest) {
    state.screenTest.stop = true;
    return;
  }
  const card = state.card;
  $('#chk-th-preview').checked = true;
  const back = currentScreen().id;
  const list = getScreens().filter((s) => s.kind !== 'custom');
  const run = (state.screenTest = { done: 0, total: list.length, stop: false });
  state.screenResults = {};
  state.screenCommon = [];
  for (const s of list) {
    if (run.stop || state.card !== card || state.tab !== 'preview') break;
    state.screenResults[s.id] = { status: 'run' };
    const r = await checkScreen(s);
    if (state.card !== card) break;
    state.screenResults[s.id] = r;
    run.done++;
  }
  state.screenTest = null;
  if (state.card !== card) return;
  for (const [id, r] of Object.entries(state.screenResults)) if (r.status === 'run') delete state.screenResults[id];
  state.screenCommon = splitCommonProblems(state.screenResults);
  selectScreen(back);
  const bad = Object.values(state.screenResults).filter((r) => r.status === 'err' || r.status === 'empty').length;
  toast(run.stop ? 'Đã dừng thử màn hình.' : bad ? `Đã thử ${run.done} màn, ${bad} màn trống hoặc lỗi.` : `Đã thử ${run.done} màn, màn nào cũng vẽ được.`, bad ? 'warn' : 'ok');
}

function showInspectorPane(name) {
  $$('#inspector-tabs .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.pane === name);
    b.setAttribute('aria-selected', String(b.dataset.pane === name));
  });
  $$('.preview-inspector .inspector-section').forEach((el) => (el.hidden = el.dataset.pane !== name));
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
}

function addBridgeLog(level, message) {
  const time = new Date().toLocaleTimeString('vi-VN', { hour12: false });
  state.bridgeLogs.unshift({ time, level, message });
  if (state.bridgeLogs.length > 40) state.bridgeLogs.pop();
  renderBridgeLog();
}

function renderBridgeLog() {
  const el = $('#bridge-log');
  const errs = state.bridgeLogs.filter((x) => x.level === 'err').length;
  $('#log-err-count').hidden = !errs;
  $('#log-err-count').textContent = `${errs} lỗi`;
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
    addBridgeLog('ok', `Lệnh: ${msg.payload.cmd}`);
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
    return '<div class="empty-muted">Mục này chưa có nội dung. Bấm <strong>Sửa</strong> để viết.</div>';
  }

  const cLower = (entry.comment || '').toLowerCase();
  if (cLower.includes('[initvar]') || cLower === 'initvar' || /^\s*<initvar>/i.test(raw)) {
    const parsed = parseInitvarYaml(raw);
    if (parsed.errors.length === 0 && Object.keys(parsed.data || {}).length > 0) {
      return `
        <div class="hint-text" style="margin-bottom:12px">Biến khởi tạo, trình bày dạng bảng. Bấm <strong>Sửa</strong> để xem YAML gốc.</div>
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
    logicBlocks.push({ label: 'Code EJS', code: m.trim() });
    return `\n__READER_FOLD_${idx}__\n`;
  });

  text = text.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, (m) => {
    const idx = logicBlocks.length;
    logicBlocks.push({ label: 'Mẫu <UpdateVariable>', code: m.trim() });
    return `\n__READER_FOLD_${idx}__\n`;
  });

  text = text.replace(/```json\s*\n([\s\S]*?)```/gi, (_, inner) => {
    const idx = logicBlocks.length;
    logicBlocks.push({ label: 'Dữ liệu JSON', code: inner.trim() });
    return `\n__READER_FOLD_${idx}__\n`;
  });

  let html = escapeHtml(text.trim());
  html = html.replace(/^\[STAGE\s+(\d+)\][^\n]*/gim, (m) => `<div class="reader-stage-banner">${m}</div>`);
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
    const fold = `<details class="reader-logic-fold"><summary>${escapeHtml(blk.label)}</summary><pre>${escapeHtml(blk.code)}</pre></details>`;
    html = html.replace(`__READER_FOLD_${idx}__`, fold);
  });

  const decBar = decorators.length
    ? `<div style="margin-bottom:12px">${decorators
        .join('\n')
        .split('\n')
        .map((d) => `<span class="pill pill-accent" style="margin-right:6px">${escapeHtml(d)}</span>`)
        .join('')}</div>`
    : '';

  return decBar + (html || '<div class="empty-muted">Mục này chỉ có code EJS. Bấm <strong>Kết quả EJS</strong> để xem nội dung in ra.</div>');
}

const isEjsEntry = (e) => /<%|@@(?:preprocessing|generate_before|always_enabled)/i.test(e.content || '');
const isNearEnd = (e) => e.extensions?.position === 4 && (e.extensions?.depth === 0 || e.extensions?.depth === 1);
const entryName = (e) => e.comment || `Mục ${e.id}`;

const WB_FILTERS = {
  all: () => true,
  issues: (e, bad) => bad.has(String(e.id)),
  enabled: (e) => e.enabled,
  disabled: (e) => !e.enabled,
  constant: (e) => e.constant,
  ejs: isEjsEntry,
  depth01: isNearEnd,
  initvar: (e) => (e.comment || '').toLowerCase().includes('initvar'),
};

function getFilteredEntries() {
  const entries = state.card?.data?.character_book?.entries || [];
  const q = state.wbSearch.trim().toLowerCase();
  const pass = WB_FILTERS[state.wbFilter] || WB_FILTERS.all;
  const bad = state.wbFilter === 'issues' ? qaView.issuesByEntry() : null;
  const has = (t) => String(t || '').toLowerCase().includes(q);
  return entries
    .filter((e) => pass(e, bad) && (!q || String(e.id) === q || has(e.comment) || (e.keys || []).some(has) || has(e.content)))
    .sort((a, b) => (a.insertion_order ?? 100) - (b.insertion_order ?? 100));
}

function renderWorldbook() {
  if (!state.card) return;
  const layout = $('#wb-layout');
  layout.classList.toggle('sidebar-collapsed', state.wbSidebarCollapsed);
  layout.classList.toggle('show-entry', state.wbShowEntry);

  const filtered = getFilteredEntries();
  renderWbStats(filtered.length);
  const bad = qaView.issuesByEntry();
  const listEl = $('#wb-entry-list');
  const scroll = listEl.scrollTop;
  listEl.innerHTML = filtered.length
    ? filtered
        .map((e) => {
          const meta = [`id ${e.id}`, `thứ tự ${e.insertion_order ?? 100}`, `${formatNumber(estimateTokens(e.content))} token`].join(' · ');
          const tags = [e.constant && '<span class="mini-badge const">luôn gửi</span>', isEjsEntry(e) && '<span class="mini-badge ejs">EJS</span>', isNearEnd(e) && '<span class="mini-badge depth">sát tin cuối</span>'].filter(Boolean).join('');
          return `<button class="wb-item${e.id === state.selectedEntryId ? ' active' : ''}${e.enabled ? '' : ' is-off'}" data-id="${escapeHtml(String(e.id))}">
          <span class="wb-item-top"><span class="dot ${e.enabled ? 'dot-on' : 'dot-off'}" title="${e.enabled ? 'Đang bật' : 'Đang tắt'}"></span><span class="wb-item-title">${escapeHtml(entryName(e))}</span><span class="wb-item-issue">${wbIssueTag(bad, e)}</span></span>
          <span class="wb-item-meta">${escapeHtml(meta)}${tags}</span>
        </button>`;
        })
        .join('')
    : `<p class="empty">${state.wbFilter === 'issues' && !state.wbSearch ? 'Không mục nào có lỗi.' : 'Không có mục nào khớp.'}</p>`;
  listEl.scrollTop = scroll;

  renderWorldbookEditor();
}

const wbIssueTag = (bad, e) => {
  const rec = bad.get(String(e.id));
  return rec ? `<span class="sev sev-${rec.severity.toLowerCase()}" title="${rec.list.length} lỗi trong mục này">${rec.list.length}</span>` : '';
};

function renderWbStats(shown) {
  const book = state.card.data.character_book || {};
  const all = book.entries || [];
  const constTokens = all.filter((e) => e.enabled && e.constant).reduce((sum, e) => sum + estimateTokens(e.content), 0);
  $('#wb-stats-bar').innerHTML = `<span>${shown === all.length ? `${all.length} mục` : `${shown} / ${all.length} mục`}</span><span title="Tổng các mục đang bật và luôn gửi cho AI">Luôn gửi ≈ ${formatNumber(constTokens)} token</span>`;
}

/** Cập nhật danh sách tại chỗ, không dựng lại ô đang gõ. */
function renderWorldbookListOnly() {
  const byId = new Map((state.card.data.character_book?.entries || []).map((e) => [String(e.id), e]));
  const bad = qaView.issuesByEntry();
  $$('#wb-entry-list .wb-item').forEach((btn) => {
    const e = byId.get(btn.dataset.id);
    if (!e) return;
    btn.classList.toggle('is-off', !e.enabled);
    btn.querySelector('.wb-item-title').textContent = entryName(e);
    btn.querySelector('.dot').className = `dot ${e.enabled ? 'dot-on' : 'dot-off'}`;
    btn.querySelector('.wb-item-issue').innerHTML = wbIssueTag(bad, e);
  });
  renderWbStats(getFilteredEntries().length);
}

const selectedEntry = () => (state.card.data.character_book?.entries || []).find((e) => e.id === state.selectedEntryId);

/** Lỗi của mục đang mở, ngay trên ô sửa. */
function renderEntryIssues() {
  const el = $('#entry-issues');
  const entry = selectedEntry();
  if (!el || !entry) return;
  const rec = qaView.issuesByEntry().get(String(entry.id));
  el.hidden = !rec;
  el.innerHTML = rec
    ? rec.list
        .slice(0, 6)
        .map(({ issue, occ }, i) => `<div class="entry-issue">${qaView.sevPill(issue.severity)}<span><strong>${escapeHtml(issue.title)}</strong> ${escapeHtml(issue.suggestion || issue.detail)}</span>${occ.target?.line ? `<button class="btn btn-xs btn-secondary" data-i="${i}">Dòng ${occ.target.line}</button>` : ''}</div>`)
        .join('') + (rec.list.length > 6 ? `<p class="hint-text">Còn ${rec.list.length - 6} lỗi nữa, xem ở tab Kiểm tra lỗi.</p>` : '')
    : '';
  el.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => jumpTo(rec.list[Number(b.dataset.i)].occ)));
}

function renderWorldbookEditor() {
  const pane = $('#wb-editor-pane');
  const entries = state.card.data.character_book?.entries || [];
  const entry = selectedEntry();

  if (!entry) {
    pane.innerHTML = `<p class="empty">${entries.length ? 'Chọn một mục trong danh sách để xem và sửa.' : 'Worldbook chưa có mục nào. Bấm "Thêm" để tạo mục đầu tiên.'}</p>`;
    return;
  }

  const pos = entry.extensions?.position ?? 0;
  const depth = entry.extensions?.depth ?? 4;
  const role = entry.extensions?.role ?? 0;
  const selLogic = entry.extensions?.selectiveLogic ?? 0;
  const mode = state.entryViewMode;
  const isCodeEntry = /<%|@@|registerMvuSchema|<JSONPatch>/i.test(entry.content || '') || (entry.comment || '').toLowerCase().includes('initvar');
  const seg = (key, label) => `<button class="seg-btn ${mode === key ? 'active' : ''}" data-mode="${key}">${label}</button>`;
  const opt = (value, cur, label) => `<option value="${value}" ${cur ? 'selected' : ''}>${label}</option>`;
  const check = (id, on, label, title = '') => `<label class="check-inline" title="${title}"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} /> ${label}</label>`;
  const when = entry.constant ? 'Luôn gửi cho AI' : (entry.keys || []).length ? `Khi chat có: ${entry.keys.slice(0, 5).join(', ')}${entry.keys.length > 5 ? '…' : ''}` : 'Không tự kích hoạt';

  pane.innerHTML = `
    <div class="entry-topbar">
      <button class="btn btn-sm btn-ghost btn-icon" id="btn-toggle-wb-sidebar" title="Ẩn / hiện danh sách" aria-label="Ẩn hiện danh sách">${icon('list')}</button>
      <h2 class="entry-heading">${escapeHtml(entryName(entry))}</h2>
      <div class="toolbar-group">
        <div class="segmented" id="entry-mode-switcher">${seg('read', 'Đọc')}${seg('edit', 'Sửa')}${isEjsEntry(entry) || mode === 'ejs' ? seg('ejs', 'Kết quả EJS') : ''}</div>
        <button class="btn btn-sm ${state.entrySettingsOpen ? 'btn-primary' : 'btn-secondary'}" id="btn-toggle-entry-settings" aria-expanded="${state.entrySettingsOpen}">${icon('gear')}Thiết lập</button>
      </div>
    </div>

    <div class="entry-summary-pills">
      <label class="check-inline"><input type="checkbox" id="quick-enabled" ${entry.enabled ? 'checked' : ''} /> <strong>${entry.enabled ? 'Đang bật' : 'Đang tắt'}</strong></label>
      <span>${escapeHtml(entry.enabled ? when : 'Chỉ dùng khi EJS hoặc script gọi tới')}</span>
      <span>${escapeHtml(POSITION_LABELS[pos] || String(pos))}${pos === 4 ? `, độ sâu ${depth}` : ''}, thứ tự ${entry.insertion_order ?? 100}</span>
      <span>≈ ${formatNumber(estimateTokens(entry.content))} token</span>
    </div>

    <div class="entry-settings-drawer" id="entry-settings-drawer" ${state.entrySettingsOpen ? '' : 'hidden'}>
      <div class="field-group"><label for="ed-comment">Tên mục (getwi gọi theo tên này)</label><input type="text" id="ed-comment" value="${escapeHtml(entry.comment || '')}" /></div>
      <div class="entry-form-grid">
        <div class="field-group"><label for="ed-keys">Từ khóa, cách nhau bằng dấu phẩy</label><input type="text" id="ed-keys" value="${escapeHtml((entry.keys || []).join(', '))}" /></div>
        <div class="field-group"><label for="ed-sec-keys">Từ khóa phụ</label><input type="text" id="ed-sec-keys" value="${escapeHtml((entry.secondary_keys || []).join(', '))}" /></div>
      </div>
      <div class="entry-form-grid">
        <div class="field-group"><label for="ed-position">Vị trí chèn</label><select id="ed-position">${[0, 1, 2, 3, 4, 5, 6, 7].map((p) => opt(p, pos === p, POSITION_LABELS[p])).join('')}</select></div>
        <div class="field-group"><label for="ed-order">Thứ tự</label><input type="number" id="ed-order" value="${entry.insertion_order ?? 100}" /></div>
        <div class="field-group"><label for="ed-depth">Độ sâu</label><input type="number" id="ed-depth" value="${depth}" min="0" /></div>
        <div class="field-group"><label for="ed-role">Vai</label><select id="ed-role">${opt(0, role === 0 || role === 'system', 'Hệ thống')}${opt(1, role === 1 || role === 'user', 'Người chơi')}${opt(2, role === 2 || role === 'assistant', 'AI')}</select></div>
        <div class="field-group"><label for="ed-sel-logic">Cách dùng từ khóa phụ</label><select id="ed-sel-logic">${[0, 1, 2, 3].map((l) => opt(l, selLogic === l, SELECTIVE_LOGIC_LABELS[l])).join('')}</select></div>
      </div>
      <div class="checkbox-row">
        ${check('ed-constant', entry.constant, 'Luôn gửi', 'constant')}
        ${check('ed-selective', entry.selective, 'Dùng từ khóa phụ', 'selective')}
        ${check('ed-ignore-budget', entry.extensions?.ignore_budget, 'Bỏ qua hạn mức token', 'ignoreBudget')}
        ${check('ed-prev-rec', entry.extensions?.prevent_recursion, 'Không kích hoạt mục khác', 'prevent_recursion')}
        ${check('ed-excl-rec', entry.extensions?.exclude_recursion, 'Không bị mục khác kích hoạt', 'exclude_recursion')}
        <span class="toolbar-group" style="margin-left:auto"><button class="btn btn-xs btn-secondary" id="btn-dup-entry">${icon('copy')}Nhân bản</button><button class="btn btn-xs btn-ghost" id="btn-del-entry">${icon('trash')}Xóa mục</button></span>
      </div>
    </div>

    <div class="entry-issues" id="entry-issues" hidden></div>

    <div class="entry-body-scroll" id="entry-body-scroll">
      ${
        mode === 'edit'
          ? `<textarea id="ed-content" class="prose-textarea ${isCodeEntry ? 'is-code' : ''}" spellcheck="false" placeholder="Nội dung mục" aria-label="Nội dung mục">${escapeHtml(entry.content || '')}</textarea>`
          : mode === 'ejs'
            ? '<div id="entry-ejs-preview"><p class="empty">Đang chạy EJS với bộ biến hiện tại…</p></div>'
            : `<article class="entry-reader-card">${renderCleanEntryHtml(entry)}</article>`
      }
    </div>`;
  renderEntryIssues();

  $('#btn-toggle-wb-sidebar').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 800px)').matches) state.wbShowEntry = false;
    else state.wbSidebarCollapsed = !state.wbSidebarCollapsed;
    $('#wb-layout').classList.toggle('sidebar-collapsed', state.wbSidebarCollapsed);
    $('#wb-layout').classList.toggle('show-entry', state.wbShowEntry);
  });
  $$('#entry-mode-switcher .seg-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.entryViewMode = btn.dataset.mode;
      renderWorldbookEditor();
    })
  );
  $('#btn-toggle-entry-settings').addEventListener('click', () => {
    state.entrySettingsOpen = !state.entrySettingsOpen;
    renderWorldbookEditor();
  });
  $('#quick-enabled').addEventListener('change', (e) => {
    entry.enabled = e.target.checked;
    cardChanged();
    renderWorldbook();
  });

  const syncSettings = () => {
    const keys = (sel) => $(sel).value.split(',').map((s) => s.trim()).filter(Boolean);
    entry.comment = $('#ed-comment').value;
    const newPos = Number($('#ed-position').value);
    entry.extensions.position = newPos;
    entry.position = newPos === 1 ? 'after_char' : 'before_char';
    entry.insertion_order = Number($('#ed-order').value) || 0;
    entry.extensions.depth = Number($('#ed-depth').value) || 0;
    entry.extensions.role = Number($('#ed-role').value) || 0;
    entry.extensions.selectiveLogic = Number($('#ed-sel-logic').value) || 0;
    entry.keys = keys('#ed-keys');
    entry.secondary_keys = keys('#ed-sec-keys');
    entry.constant = $('#ed-constant').checked;
    entry.selective = $('#ed-selective').checked;
    entry.extensions.ignore_budget = $('#ed-ignore-budget').checked;
    entry.extensions.prevent_recursion = $('#ed-prev-rec').checked;
    entry.extensions.exclude_recursion = $('#ed-excl-rec').checked;
    $('.entry-heading').textContent = entryName(entry);
    cardChanged();
    renderWorldbookListOnly();
  };
  $('#entry-settings-drawer')
    .querySelectorAll('input, select')
    .forEach((el) => el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', syncSettings));

  const contentTa = $('#ed-content');
  contentTa?.addEventListener('input', () => {
    entry.content = contentTa.value;
    cardChanged();
    renderWorldbookListOnly();
  });

  if (mode === 'ejs') {
    const outBox = $('#entry-ejs-preview');
    evaluateEjsTemplate(entry.content, {
      entries,
      charLoreBook: state.card.data.character_book?.name || state.card.data.extensions?.world || '',
      variables: { stat_data: deepClone(state.liveStatData) },
    }).then((res) => {
      if (!outBox.isConnected) return;
      outBox.innerHTML = `<div class="entry-reader-card">
        <div class="section-head"><strong class="${res.ok ? '' : 'text-err'}">${res.ok ? 'AI sẽ đọc đoạn này' : 'EJS chạy bị lỗi'}</strong><span class="muted">≈ ${formatNumber(estimateTokens(res.output))} token</span></div>
        ${res.error ? `<div class="alert alert-err">${escapeHtml(res.error)}</div>` : ''}
        ${res.warnings.map((w) => `<div class="alert alert-warn">${escapeHtml(w)}</div>`).join('')}
        ${res.pulledEntries.length ? `<p class="hint-text">Lấy thêm từ: ${res.pulledEntries.map((p) => `<span class="pill">${escapeHtml(p.comment)}</span>`).join(' ')}</p>` : ''}
        <div class="ejs-output">${escapeHtml(res.output || '(Không in ra gì với bộ biến hiện tại. Thử đổi biến ở tab Biến.)')}</div>
      </div>`;
    });
  }

  $('#btn-dup-entry').addEventListener('click', () => {
    const copy = deepClone(entry);
    copy.id = entries.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
    copy.comment = `${copy.comment} (bản sao)`;
    entries.push(copy);
    state.selectedEntryId = copy.id;
    afterCardMutation('Đã nhân bản mục.');
  });
  $('#btn-del-entry').addEventListener('click', () => {
    const idx = entries.indexOf(entry);
    entries.splice(idx, 1);
    state.selectedEntryId = (entries[idx] || entries[idx - 1])?.id ?? null;
    afterCardMutation(`Đã xóa "${entryName(entry)}".`, {
      label: 'Hoàn tác',
      run: () => {
        entries.splice(idx, 0, entry);
        state.selectedEntryId = entry.id;
        afterCardMutation();
      },
    });
  });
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

const tick = (on) => (on ? `<span class="text-ok" title="Có">${icon('check')}</span>` : `<span class="text-err" title="Thiếu">${icon('x')}</span>`);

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
        ? `<div class="alert alert-ok">Đọc được biến khởi tạo từ ${sourceNames.join(', ')}. YAML đúng cú pháp.</div>`
        : `<div class="alert alert-ok">Card này không có mục [initvar].</div>`
    );
  } else if (sourceNames.length > 1) {
    msgs.push(`<div class="alert alert-ok">MVU gộp ${sourceNames.length} mục [initvar]: ${sourceNames.join(', ')}</div>`);
  }
  const where = (x) => (x.entryId !== undefined && x.entryId !== null ? ` <span class="hint-text">(mục ${escapeHtml(String(x.entryId))})</span>` : '');
  initRes.errors.forEach((e) => msgs.push(`<div class="alert alert-err">${escapeHtml(e.message)}${where(e)}</div>`));
  initRes.warnings.forEach((w) => msgs.push(`<div class="alert ${w.severity === 'BLOCKER' ? 'alert-err' : 'alert-warn'}">${escapeHtml(w.message)}${where(w)}</div>`));
  diagEl.innerHTML = msgs.join('');

  $('#varlab-json-editor').value = JSON.stringify(state.liveStatData, null, 2);

  const recon = buildFourWayReconciliation(state.card, state.liveStatData);
  $('#recon-summary').innerHTML = `
    <div class="kpi-card"><div class="kpi-val">${recon.summary.total}</div><div class="kpi-lbl">Biến</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:var(--ok)">${recon.summary.ok}</div><div class="kpi-lbl">Khớp</div></div>
    <div class="kpi-card"><div class="kpi-val" style="color:${recon.summary.warnings ? 'var(--warn)' : 'var(--ok)'}">${recon.summary.warnings}</div><div class="kpi-lbl">Có vấn đề</div></div>
    <div class="kpi-card"><div class="kpi-val">${recon.schemaInfo.hasSchema ? (recon.schemaInfo.hasRecordAnywhere ? 'Có, kèm record' : 'Có') : 'Không'}</div><div class="kpi-lbl">Schema</div></div>
  `;

  const q = state.reconSearch.trim().toLowerCase();
  let rows = recon.rows;
  if (state.reconFilter === 'issues') rows = rows.filter((r) => r.severity);
  else if (state.reconFilter === 'ejs') rows = rows.filter((r) => r.inEjs);
  if (q) rows = rows.filter((r) => r.path.toLowerCase().includes(q));

  const tbody = $('#recon-table tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-muted">${state.reconFilter === 'issues' ? 'Không có biến nào bị lệch hay thiếu.' : 'Không tìm thấy biến khớp bộ lọc.'}</td></tr>`;
  } else {
    tbody.innerHTML = rows
      .slice(0, 250)
      .map((r) => {
        const valPreview = r.isContainer
          ? '{...}'
          : r.value === undefined
            ? '—'
            : String(Array.isArray(r.value) ? `[${r.value.length}]` : r.value).slice(0, 24);
        const badgeCls = r.severity === 'BLOCKER' ? 'pill-err' : r.severity === 'MAJOR' ? 'pill-warn' : r.status === 'OK' ? 'pill-ok' : '';
        const label = r.status === 'OK' ? r.note : `${RECON_LABEL[r.status] || r.status}`;
        return `<tr>
          <td><code style="word-break:break-all">${escapeHtml(r.path)}</code></td>
          <td>${escapeHtml(valPreview)}</td>
          <td>${tick(r.inInitvar)}</td>
          <td>${r.inSchema === null ? '—' : tick(r.inSchema)}</td>
          <td>${r.inEjs ? `${r.ejsEntries.length} mục` : '—'}</td>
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
    outEl.innerHTML = '<div class="empty-muted">Card này không có mục EJS nào.</div>';
    return res;
  }

  outEl.innerHTML = res.results
    .map((r) => {
      const ok = r.ok && r.decoratorIssues.length === 0;
      return `<div class="result-item">
        <div class="result-item-head">
          <span>${tick(ok)} ${escapeHtml(r.comment)}</span>
          <div class="toolbar-group">
            ${r.phase && r.phase !== 'normal' ? `<span class="pill" title="Thứ tự chạy theo decorator">@@${escapeHtml(r.phase)}</span>` : ''}
            ${r.pulledEntries.length ? `<span class="pill pill-accent">lấy ${r.pulledEntries.length} mục</span>` : ''}
            <span class="muted">≈ ${formatNumber(r.tokens)} token</span>
          </div>
        </div>
        ${r.decoratorIssues.map((d) => `<div class="alert alert-err" style="margin-top:6px">${escapeHtml(d.message)}</div>`).join('')}
        ${r.error ? `<div class="alert alert-err" style="margin-top:6px">${escapeHtml(r.error)}</div>` : ''}
        ${r.warnings.map((w) => `<div class="alert alert-warn" style="margin-top:6px">${escapeHtml(w)}</div>`).join('')}
        ${r.pulledEntries.length ? `<div class="hint-text" style="margin-top:6px">Lấy thêm từ: ${r.pulledEntries.map((p) => `<code>${escapeHtml(p.comment)}</code> (${p.tokens} token)`).join(', ')}</div>` : ''}
        <div class="result-output">${escapeHtml(r.output || '(Không in ra gì với bộ biến hiện tại)')}</div>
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
    el.innerHTML = '<div class="empty-muted">Câu này không kích hoạt mục nào.</div>';
    return;
  }
  el.innerHTML = `
    <div class="alert ${res.overBudget ? 'alert-warn' : 'alert-ok'}">
      Kích hoạt <strong>${res.triggered.length}</strong> mục, khoảng <strong>${formatNumber(res.totalTokens)}</strong> / ${formatNumber(res.budget)} token${res.overBudget ? '. Vượt hạn mức, mục có thứ tự thấp sẽ bị bỏ' : ''}
    </div>
    ${res.triggered
      .map(
        (t) => `<div class="trace-row">
          <span><strong>${escapeHtml(t.entry.comment)}</strong> ${t.matchedKeys.length ? `<span class="hint-text">(${escapeHtml(t.matchedKeys.join(', '))})</span>` : ''}</span>
          <span class="pill ${t.reason === 'constant' ? 'pill-accent' : 'pill-ok'}">${t.reason === 'constant' ? 'luôn gửi' : 'khớp từ khóa'}, ${formatNumber(estimateTokens(t.entry.content))} token</span>
        </div>`
      )
      .join('')}
  `;
}

/* ===========================
   CARD, REGEX & SCRIPT
   =========================== */

const CARD_TEXTS = [
  ['description', 'Mô tả nhân vật', 'Phần chính AI đọc trong mọi lượt chat', 6],
  ['personality', 'Tóm tắt tính cách', '', 3],
  ['scenario', 'Bối cảnh', '', 3],
  ['first_mes', 'Lời mở đầu', 'Tin nhắn đầu tiên người chơi thấy', 6],
  ['mes_example', 'Hội thoại mẫu', '', 3],
  ['system_prompt', 'System prompt riêng', '', 3],
  ['post_history_instructions', 'Chỉ dẫn sau lịch sử chat', '', 3],
  ['creator_notes', 'Ghi chú của tác giả', 'AI không đọc phần này', 4],
];

const PLACEMENTS = [
  [2, 'Tin của AI'],
  [1, 'Tin của người chơi'],
  [5, 'Worldbook'],
  [6, 'Phần suy nghĩ'],
  [3, 'Lệnh slash'],
];

function renderMetaWorkspace() {
  if (!state.card) return;
  renderCardPanel();
  renderRegexPanel();
  renderThScriptsPanel();
}

function renderCardPanel() {
  const d = state.card.data;
  const bookName = d.character_book?.name || '';
  const mismatchWorld = bookName && (d.character_book?.entries || []).length && d.extensions?.world !== bookName;
  const input = (path, label, value, hint = '') => `<div class="field-group"><label>${label}</label><input type="text" data-set="${path}" data-field="data.${path}" value="${escapeHtml(value || '')}" />${hint ? `<span class="hint-text">${hint}</span>` : ''}</div>`;
  const area = (path, label, value, hint, rows, extra = '') => `<div class="field-group"><div class="field-head"><label>${label}</label>${extra}</div><textarea class="code-textarea" rows="${rows}" data-set="${path}" data-field="data.${path}" spellcheck="false">${escapeHtml(value || '')}</textarea>${hint ? `<span class="hint-text">${hint}</span>` : ''}</div>`;
  const greetings = d.alternate_greetings || [];

  const root = $('#sub-meta-card');
  root.innerHTML = `<div class="page page-narrow">
    ${mismatchWorld ? `<div class="alert alert-warn alert-row"><span>Card đang trỏ tới Worldbook "${escapeHtml(d.extensions?.world || '(trống)')}" nhưng Worldbook kèm theo tên là "${escapeHtml(bookName)}".</span><button class="btn btn-sm btn-primary" id="btn-sync-world">Gắn đúng Worldbook</button></div>` : ''}
    <section class="panel">
      <h2>Thông tin chung</h2>
      <div class="entry-form-grid">
        ${input('name', 'Tên nhân vật', d.name)}
        ${input('nickname', 'Biệt danh', d.nickname, 'Thay cho {{char}} nếu có')}
        ${input('creator', 'Tác giả', d.creator)}
        ${input('character_version', 'Phiên bản', d.character_version)}
        ${input('character_book.name', 'Tên Worldbook kèm theo', bookName)}
        ${input('extensions.world', 'Worldbook card trỏ tới', d.extensions?.world, 'Nên giống tên Worldbook kèm theo')}
      </div>
    </section>
    <section class="panel stack">
      <h2>Nội dung</h2>
      ${CARD_TEXTS.map(([k, label, hint, rows]) => area(k, label, d[k], hint, rows)).join('')}
    </section>
    <section class="panel stack">
      <div class="section-head"><h2>Lời mở đầu khác (${greetings.length})</h2><button class="btn btn-sm btn-secondary" id="btn-add-greeting">${icon('plus')}Thêm</button></div>
      ${greetings.map((g, i) => area(`alternate_greetings[${i}]`, `Lời mở đầu ${i + 2}`, g, '', 5, `<button class="btn btn-xs btn-ghost" data-del-greeting="${i}">${icon('trash')}Xóa</button>`)).join('') || '<p class="muted">Người chơi vuốt sang để đổi lời mở đầu. Card này chưa có lời nào thêm.</p>'}
    </section>
  </div>`;

  $('#btn-sync-world')?.addEventListener('click', () => {
    const old = d.extensions.world;
    d.extensions.world = bookName;
    afterCardMutation('Đã gắn đúng Worldbook.', { label: 'Hoàn tác', run: () => { d.extensions.world = old; afterCardMutation(); } });
  });
  $('#btn-add-greeting').addEventListener('click', () => {
    d.alternate_greetings = [...greetings, ''];
    cardChanged();
    renderCardPanel();
    root.querySelector(`[data-set="alternate_greetings[${greetings.length}]"]`).focus();
  });
  root.querySelectorAll('[data-del-greeting]').forEach((b) =>
    b.addEventListener('click', () => {
      const i = Number(b.dataset.delGreeting);
      const removed = d.alternate_greetings.splice(i, 1);
      afterCardMutation('Đã xóa lời mở đầu.', { label: 'Hoàn tác', run: () => { d.alternate_greetings.splice(i, 0, ...removed); afterCardMutation(); } });
    })
  );
}

/** Ghi giá trị vào card theo đường dẫn khai báo ở data-set. */
function setCardField(path, value) {
  const d = state.card.data;
  const m = path.match(/^alternate_greetings\[(\d+)\]$/);
  if (m) d.alternate_greetings[Number(m[1])] = value;
  else if (path === 'extensions.world') d.extensions.world = value;
  else if (path === 'character_book.name') d.character_book.name = value;
  else d[path] = value;
  cardChanged();
}

const issueCount = (type, index) => {
  let n = 0;
  let sev = 'INFO';
  for (const i of qaView.summary()?.active || []) {
    if (i.severity === 'INFO' || !i.occurrences.some((o) => o.target?.type === type && o.target.index === index)) continue;
    n++;
    if (i.severity === 'BLOCKER' || (i.severity === 'MAJOR' && sev !== 'BLOCKER') || sev === 'INFO') sev = i.severity;
  }
  return n ? `<span class="sev sev-${sev.toLowerCase()}">${n} lỗi</span>` : '';
};

function renderRegexPanel() {
  const d = state.card.data;
  const list = d.extensions?.regex_scripts || [];
  const root = $('#sub-meta-regex');
  const where = (r) => {
    const scope = r.markdownOnly && r.promptOnly ? 'phần hiển thị và phần gửi AI' : r.markdownOnly ? 'chỉ phần hiển thị' : r.promptOnly ? 'chỉ phần gửi AI' : 'sửa thẳng vào nội dung chat';
    const at = PLACEMENTS.filter(([p]) => (r.placement || []).includes(p)).map(([, l]) => l[0].toLowerCase() + l.slice(1));
    return `${scope} · ${at.join(', ') || 'chưa chọn nơi áp dụng'}`;
  };
  root.innerHTML = `<div class="page">
    <div class="section-head"><h2>Regex kèm theo card (${list.length})</h2><button class="btn btn-sm btn-secondary" id="btn-add-regex">${icon('plus')}Thêm regex</button></div>
    <div class="stack-list">
      ${
        list
          .map(
            (r, idx) => `<details class="fold rx-item${r.disabled ? ' is-off' : ''}" data-idx="${idx}" ${state.openRegex.has(idx) ? 'open' : ''}>
        <summary>
          <input type="checkbox" data-rx="enabled" ${!r.disabled ? 'checked' : ''} title="Bật / tắt" aria-label="Bật regex" />
          <span class="fold-title">${escapeHtml(r.scriptName || `Regex ${idx + 1}`)}<small>${escapeHtml(where(r))}</small></span>
          ${issueCount('regex', idx)}${icon('chevron')}
        </summary>
        <div class="fold-body stack">
          <div class="field-group"><label>Tên</label><input type="text" data-rx="scriptName" value="${escapeHtml(r.scriptName || '')}" /></div>
          <div class="field-group"><label>Tìm (findRegex)</label><input type="text" class="mono" data-rx="findRegex" value="${escapeHtml(r.findRegex || '')}" spellcheck="false" /></div>
          <div class="field-group"><label>Thay bằng (replaceString)</label><textarea class="code-textarea rx-rep" data-rx="replaceString" rows="10" spellcheck="false">${escapeHtml(r.replaceString || '')}</textarea></div>
          <div class="check-grid">
            <fieldset><legend>Áp dụng cho</legend>${PLACEMENTS.map(([p, l]) => `<label class="check-inline"><input type="checkbox" data-rx="placement" value="${p}" ${(r.placement || []).includes(p) ? 'checked' : ''} /> ${l}</label>`).join('')}</fieldset>
            <fieldset><legend>Chỉ thay ở</legend>
              <label class="check-inline"><input type="checkbox" data-rx="markdownOnly" ${r.markdownOnly ? 'checked' : ''} /> Phần hiển thị (Alter Chat Display)</label>
              <label class="check-inline"><input type="checkbox" data-rx="promptOnly" ${r.promptOnly ? 'checked' : ''} /> Phần gửi AI (Alter Outgoing Prompt)</label>
            </fieldset>
          </div>
          <div><button class="btn btn-xs btn-ghost" data-rx="delete">${icon('trash')}Xóa regex này</button></div>
        </div>
      </details>`
          )
          .join('') || '<p class="empty">Card này chưa có regex nào.</p>'
      }
    </div>
    <section class="panel" style="margin-top:18px">
      <div class="section-head"><div><h2>Thử regex với một tin nhắn</h2><p class="hint-text">So sánh nội dung gửi cho AI với nội dung người chơi nhìn thấy.</p></div><button class="btn btn-sm btn-primary" id="btn-test-dual-regex">${icon('play')}Chạy thử</button></div>
      <textarea id="dual-regex-input" class="code-textarea" rows="6" spellcheck="false">${escapeHtml(state.customPreviewMessage)}</textarea>
      <div id="dual-regex-output" class="two-col"></div>
    </section>
  </div>`;

  $('#btn-add-regex').addEventListener('click', () => {
    list.push({ id: crypto.randomUUID?.() || `rx-${Date.now()}`, scriptName: 'Regex mới', findRegex: '', replaceString: '', trimStrings: [], placement: [2], disabled: true, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null });
    d.extensions.regex_scripts = list;
    state.openRegex.add(list.length - 1);
    cardChanged();
    renderRegexPanel();
    root.querySelector(`.rx-item[data-idx="${list.length - 1}"] [data-rx="findRegex"]`).focus();
  });
  root.querySelectorAll('.rx-item').forEach((box) => {
    const idx = Number(box.dataset.idx);
    const r = list[idx];
    box.addEventListener('toggle', () => (box.open ? state.openRegex.add(idx) : state.openRegex.delete(idx)));
    box.addEventListener('input', (e) => {
      const key = e.target.dataset.rx;
      if (!['scriptName', 'findRegex', 'replaceString'].includes(key)) return;
      r[key] = e.target.value;
      cardChanged();
    });
    box.addEventListener('change', (e) => {
      const key = e.target.dataset.rx;
      if (key === 'enabled') r.disabled = !e.target.checked;
      else if (key === 'placement') r.placement = [...box.querySelectorAll('[data-rx="placement"]:checked')].map((c) => Number(c.value)).sort((a, b) => a - b);
      else if (key === 'markdownOnly' || key === 'promptOnly') r[key] = e.target.checked;
      else return;
      box.classList.toggle('is-off', Boolean(r.disabled));
      box.querySelector('.fold-title small').textContent = where(r);
      cardChanged();
    });
    box.querySelector('[data-rx="delete"]').addEventListener('click', () => {
      list.splice(idx, 1);
      state.openRegex.clear();
      afterCardMutation(`Đã xóa regex "${r.scriptName || idx + 1}".`, { label: 'Hoàn tác', run: () => { list.splice(idx, 0, r); afterCardMutation(); } });
    });
  });

  $('#btn-test-dual-regex').addEventListener('click', () => {
    const sample = $('#dual-regex-input').value;
    const run = (plane) => runRegexPipeline(sample, list, { plane, placement: 2, depth: 0 });
    const box = (title, res) => `<div class="result-item"><div class="result-item-head"><strong>${title}</strong><span class="muted">≈ ${formatNumber(estimateTokens(res.text))} token</span></div><div class="result-output">${escapeHtml(res.text)}</div></div>`;
    $('#dual-regex-output').innerHTML = box('Gửi cho AI', run('prompt')) + box('Người chơi nhìn thấy', run('display'));
  });
}

/* ---------- Script Tavern Helper ---------- */

const fmtKB = (n) => (n >= 1024 ? `${formatNumber(Math.round(n / 1024))} KB` : `${n} B`);

function thStatusHtml() {
  const card = state.card;
  if (!card) return '';
  const tree = card.data.extensions?.tavern_helper?.scripts || [];
  if (!thScriptList(tree).length) return '';
  const run = state.thRun;
  if (run?.running) return `<span class="pill pill-accent">${icon('refresh', 'spin')} Đang chạy thử ${run.done}/${run.total} script</span>`;
  const rt = card.thRuntime;
  if (!rt) return '<span class="hint-text">Chưa chạy thử.</span>';
  if (rt.error) return `<span class="pill pill-err">Không chạy thử được: ${escapeHtml(rt.error)}</span>`;
  if (rt.signature !== thScriptsSignature(tree)) return '<span class="pill pill-warn">Script đã sửa. Bấm "Chạy thử lại" để cập nhật.</span>';
  const ran = rt.scripts.filter((r) => r && !['off', 'empty', 'mvu-framework'].includes(r.status));
  const bad = ran.filter((r) => r.status === 'error').length;
  const stuck = ran.filter((r) => r.status === 'timeout').length;
  const parts = [`<span class="pill ${bad ? 'pill-err' : 'pill-ok'}">${bad ? `${bad}/${ran.length} script lỗi khi chạy` : `${ran.length - stuck} script chạy không lỗi`}</span>`];
  if (stuck) parts.push(`<span class="pill pill-warn">${stuck} script không phản hồi. Tải lại trang rồi chạy thử lại.</span>`);
  if (rt.schema) {
    const keys = rt.schema.tree?.children?.length ?? 0;
    parts.push(`<span class="pill ${rt.schema.ok === false ? 'pill-err' : 'pill-ok'}">Schema "${escapeHtml(rt.schema.scriptName)}": ${keys} nhóm biến, [initvar] ${rt.schema.ok === false ? `có ${rt.schema.issues.length} lỗi` : 'hợp lệ'}</span>`);
  } else if (thScriptList(tree).some((s) => /registerMvuSchema/.test(s.content || ''))) {
    parts.push('<span class="pill pill-warn">Không lấy được Schema khi chạy thử, dùng kết quả đọc code</span>');
  }
  return parts.join(' ');
}

function renderThRunStatus() {
  const el = $('#th-run-status');
  if (el) el.innerHTML = thStatusHtml();
}

const TH_STATUS_LABEL = {
  ok: ['pill-ok', 'chạy tốt'],
  warn: ['pill-warn', 'có cảnh báo'],
  error: ['pill-err', 'lỗi khi chạy'],
  off: ['', 'đang tắt'],
  empty: ['', 'rỗng'],
  'mvu-framework': ['pill-accent', 'nạp MVU'],
  timeout: ['pill-warn', 'không phản hồi'],
};

function thResultHtml(r) {
  if (!r || ['off', 'empty', 'mvu-framework'].includes(r.status)) return '';
  if (r.status === 'timeout') return '<div class="th-err th-err-network">Khung chạy thử không phản hồi (trình duyệt bận hoặc script lặp vô hạn). Tải lại trang rồi chạy thử lại.</div>';
  const errs = r.errors
    .map((e) => `<div class="th-err th-err-${e.kind}"><strong>${escapeHtml(e.kind === 'undefined' ? `Thiếu "${e.ref}"` : e.kind === 'network' ? 'Không tải được' : e.kind === 'syntax' ? 'Lỗi cú pháp' : e.name || 'Lỗi')}</strong>${e.line ? ` · dòng ${e.line}` : ''}: ${escapeHtml(e.message)}</div>`)
    .join('');
  const list = (label, arr) => (arr.length ? `<div class="th-meta"><span class="qa-meta-lbl">${label}</span><span>${arr.map((x) => `<code>${escapeHtml(x)}</code>`).join(' ')}</span></div>` : '');
  const sch = r.schemas.map((s) => `<div class="th-meta"><span class="qa-meta-lbl">${escapeHtml(s.via)}</span><span>${s.tree?.kind === 'object' ? `${s.tree.children.length} nhóm biến` : 'schema'} · [initvar] ${s.ok === false ? `<strong class="text-err">${s.issues.length} lỗi</strong>: ${escapeHtml(s.issues.slice(0, 3).map((i) => `${i.path || '(gốc)'}: ${i.message}`).join(' · '))}` : 'hợp lệ'}</span></div>`).join('');
  const calls = Object.entries(r.calls || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([k, n]) => `${k}${n > 1 ? `×${n}` : ''}`);
  const logs = r.logs.filter((l) => /error|warn/.test(l.level)).slice(0, 8);
  return `<details class="th-run-details"${r.status === 'error' ? ' open' : ''}><summary>Kết quả chạy thử: ${r.errors.length} lỗi, ${r.events.length} sự kiện</summary>
    ${errs}${sch}${list('Sự kiện', [...new Set(r.events)].slice(0, 24))}${list('Biến toàn cục', r.globals)}${list('Chờ', r.waits)}${list('Hàm đã gọi', calls)}${list('Import', r.imports)}
    ${logs.length ? `<div class="th-meta"><span class="qa-meta-lbl">Console</span><span>${logs.map((l) => `<div class="th-log th-log-${escapeHtml(l.level)}">${escapeHtml(l.msg)}</div>`).join('')}</span></div>` : ''}
  </details>`;
}

function renderThScriptsPanel() {
  if (!state.card) return;
  const d = state.card.data;
  const tree = d.extensions?.tavern_helper?.scripts || [];
  const entries = thScriptEntries(tree);
  const folders = thFolders(tree);
  const rt = state.card.thRuntime;
  const fresh = rt && rt.signature === thScriptsSignature(tree);
  const resultOf = (s) => (fresh ? rt.scripts.find((r) => r && (r.id ?? null) === (s.id ?? null) && r.name === (s.name || '(không tên)')) : null);
  const root = $('#sub-meta-scripts');
  let lastFolder;
  const rows = entries
    .map((e, idx) => {
      const s = e.script;
      let head = '';
      if (e.folder && e.folder !== lastFolder) {
        const f = folders.find((x) => x.name === e.folder);
        head = `<div class="th-folder"><label class="check-inline"><input type="checkbox" class="th-folder-toggle" data-folder="${escapeHtml(e.folder)}" ${f?.enabled !== false ? 'checked' : ''}/> Thư mục <strong>${escapeHtml(e.folder)}</strong></label>${f?.enabled === false ? ' <span class="muted">đang tắt, script bên trong không chạy</span>' : ''}</div>`;
      }
      lastFolder = e.folder;
      const r = resultOf(s);
      const [cls, label] = r ? TH_STATUS_LABEL[r.status] || ['', r.status] : e.active ? ['', ''] : TH_STATUS_LABEL.off;
      const btns = (s.button?.buttons || []).filter((b) => b?.name);
      const dataKeys = Object.keys(s.data || {});
      const size = String(s.content || '').length;
      return `${head}<div class="result-item th-script ${e.folder ? 'in-folder' : ''} ${e.active ? '' : 'is-off'}" data-idx="${idx}">
        <div class="result-item-head">
          <label class="check-inline"><input type="checkbox" class="th-toggle" ${s.enabled !== false ? 'checked' : ''} /> <strong class="th-name">${escapeHtml(s.name || `Script ${idx + 1}`)}</strong></label>
          <span class="toolbar-group">${issueCount('scripts', idx)}${label ? `<span class="pill ${cls}">${label}</span>` : ''}<span class="muted">${fmtKB(size)}</span></span>
        </div>
        ${s.info ? `<div class="hint-text th-info">${escapeHtml(String(s.info).slice(0, 300))}</div>` : ''}
        ${r ? thResultHtml(r) : ''}
        <details class="th-details" data-kind="config" ${state.openScripts.has(`config:${idx}`) ? 'open' : ''}><summary>Nút bấm, cấu hình, giới thiệu${btns.length || dataKeys.length ? ` <span class="muted">(${[btns.length && `${btns.length} nút`, dataKeys.length && `${dataKeys.length} khóa cấu hình`].filter(Boolean).join(', ')})</span>` : ''}</summary></details>
        <details class="th-details" data-kind="code" ${state.openScripts.has(`code:${idx}`) ? 'open' : ''}><summary>Xem và sửa code</summary></details>
      </div>`;
    })
    .join('');

  root.innerHTML = `<div class="page">
    <div class="section-head">
      <div><h2>Script Tavern Helper (${entries.length})</h2>
        <p class="hint-text">App chạy thử từng script đang bật trong khung cách ly để bắt lỗi và lấy Schema thật. Danh mục hàm theo Tavern Helper ${escapeHtml(TH_API.version)}.</p></div>
      <button class="btn btn-sm btn-secondary" id="th-rerun" ${entries.length ? '' : 'disabled'}>${icon('play')}Chạy thử lại</button>
    </div>
    <div id="th-run-status" class="toolbar-group" style="margin-bottom:10px">${thStatusHtml()}</div>
    <div class="stack-list">${rows || '<p class="empty">Card này không có script nào.</p>'}</div>
  </div>`;

  $('#th-rerun').addEventListener('click', () => startThRuntime({ force: true }));
  root.querySelectorAll('.th-folder-toggle').forEach((el) =>
    el.addEventListener('change', () => {
      const f = folders.find((x) => x.name === el.dataset.folder);
      if (f) f.enabled = el.checked;
      cardChanged();
      renderThScriptsPanel();
    })
  );
  root.querySelectorAll('.th-script').forEach((box) => {
    const idx = Number(box.dataset.idx);
    const s = entries[idx].script;
    box.querySelector('.th-toggle').addEventListener('change', (e) => {
      s.enabled = e.target.checked;
      cardChanged();
      renderThRunStatus();
    });
    box.querySelectorAll('.th-details').forEach((el) => {
      const kind = el.dataset.kind;
      const fill = () => {
        if (el.open && el.children.length === 1) el.appendChild(kind === 'code' ? codeEditor(s) : configEditor(s));
      };
      fill(); // code có thể lớn cả MB nên chỉ dựng khi mở
      el.addEventListener('toggle', () => {
        if (el.open) state.openScripts.add(`${kind}:${idx}`);
        else state.openScripts.delete(`${kind}:${idx}`);
        fill();
      });
    });
  });
}

function codeEditor(s) {
  const ta = document.createElement('textarea');
  ta.className = 'code-textarea th-code';
  ta.rows = 22;
  ta.spellcheck = false;
  ta.value = s.content || '';
  ta.addEventListener('input', () => {
    s.content = ta.value;
    cardChanged();
    renderThRunStatus();
  });
  return ta;
}

function configEditor(s) {
  const box = document.createElement('div');
  box.className = 'stack fold-body';
  const draw = () => {
    const buttons = s.button?.buttons || [];
    box.innerHTML = `
      <div class="field-group"><label>Giới thiệu</label><textarea class="code-textarea" rows="3" data-th="info">${escapeHtml(s.info || '')}</textarea></div>
      <div class="field-group"><label>Nút trên thanh công cụ</label>
        ${buttons.map((b, i) => `<div class="row-edit"><input type="text" data-th="btn-name" data-i="${i}" value="${escapeHtml(b?.name || '')}" aria-label="Tên nút" /><label class="check-inline"><input type="checkbox" data-th="btn-visible" data-i="${i}" ${b?.visible !== false ? 'checked' : ''} /> Hiện</label><button class="btn btn-xs btn-ghost" data-th="btn-del" data-i="${i}" aria-label="Xóa nút">${icon('trash')}</button></div>`).join('')}
        <div><button class="btn btn-xs btn-secondary" data-th="btn-add">${icon('plus')}Thêm nút</button></div>
        <span class="hint-text">Tên nút phải giống hệt tên trong <code>getButtonEvent('…')</code>.</span></div>
      <div class="field-group"><label>Cấu hình đã lưu (data)</label><textarea class="code-textarea" rows="6" data-th="data" spellcheck="false">${escapeHtml(JSON.stringify(s.data || {}, null, 2))}</textarea>
        <span class="hint-text" data-th="data-hint">Dạng JSON. Tên khóa phải giống hệt tên code đọc.</span></div>`;
  };
  draw();
  const buttons = () => {
    s.button = s.button || { enabled: true, buttons: [] };
    s.button.buttons = s.button.buttons || [];
    return s.button.buttons;
  };
  box.addEventListener('input', (e) => {
    const { th, i } = e.target.dataset;
    if (th === 'info') s.info = e.target.value;
    else if (th === 'btn-name') buttons()[i].name = e.target.value;
    else if (th === 'btn-visible') buttons()[i].visible = e.target.checked;
    else if (th === 'data') {
      const hint = box.querySelector('[data-th="data-hint"]');
      try {
        const v = JSON.parse(e.target.value);
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('phải là một object {…}');
        s.data = v;
        hint.textContent = 'Đã nhận.';
        hint.className = 'hint-text';
      } catch (err) {
        hint.textContent = `Chưa lưu: JSON chưa đúng (${err.message}).`;
        hint.className = 'hint-text text-err';
        return;
      }
    } else return;
    cardChanged();
  });
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-th]');
    if (!b) return;
    if (b.dataset.th === 'btn-add') buttons().push({ name: 'Nút mới', visible: true });
    else if (b.dataset.th === 'btn-del') buttons().splice(Number(b.dataset.i), 1);
    else return;
    cardChanged();
    draw();
  });
  return box;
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
    state.thRun = null;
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
  if (state.tab === 'variables' || state.tab === 'overview') renderTab();
  if (state.tab === 'meta') renderThScriptsPanel();
}

/* ===========================
   KIỂM TRA LỖI: NHẢY TỚI, SỬA, BÁO CÁO
   =========================== */

/** Mở đúng nơi có lỗi và bôi chọn đoạn sai. */
function jumpTo(occurrence) {
  const { target, excerpt } = occurrence || {};
  if (!target) return;
  const len = excerpt?.hit?.length || 0;
  const { type, index, line } = target;
  const posIn = (text) => target.offset ?? (line ? lineStart(text, line) : null);
  const reveal = (ta) => {
    if (!ta) return;
    const pos = posIn(ta.value);
    if (pos === null) {
      ta.scrollIntoView({ block: 'center' });
      flash(ta);
    } else revealInTextarea(ta, pos, len || lineLength(ta.value, pos));
  };

  if (type === 'entry') {
    openEntry(target.id, { edit: line !== null });
    if (line !== null) requestAnimationFrame(() => reveal($('#ed-content')));
  } else if (type === 'regex') {
    if (index !== null) state.openRegex.add(index);
    switchTab('meta');
    activateMetaSubtab('meta-regex');
    requestAnimationFrame(() => {
      const box = $(`.rx-item[data-idx="${index}"]`);
      if (!box) return;
      if (line !== null) reveal(box.querySelector('.rx-rep'));
      else {
        box.scrollIntoView({ block: 'center' });
        flash(box);
      }
    });
  } else if (type === 'scripts') {
    if (index !== null) state.openScripts.add(`${line !== null ? 'code' : 'config'}:${index}`);
    switchTab('meta');
    activateMetaSubtab('meta-scripts');
    requestAnimationFrame(() => {
      const box = $(`.th-script[data-idx="${index}"]`);
      if (!box) return;
      if (line !== null) reveal(box.querySelector('.th-code'));
      else {
        box.scrollIntoView({ block: 'start' });
        flash(box);
      }
    });
  } else if (type === 'variables') {
    switchTab('variables');
  } else {
    switchTab('meta');
    activateMetaSubtab('meta-card');
    requestAnimationFrame(() => reveal($(`#sub-meta-card [data-field="${CSS.escape(target.field || '')}"]`)));
  }
}

function lineStart(text, line) {
  let pos = 0;
  for (let i = 1; i < line; i++) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) break;
    pos = nl + 1;
  }
  return pos;
}

function lineLength(text, pos) {
  const nl = text.indexOf('\n', pos);
  return (nl < 0 ? text.length : nl) - pos;
}

function openEntry(id, { edit = false } = {}) {
  state.selectedEntryId = (state.card.data.character_book?.entries || []).find((e) => String(e.id) === String(id))?.id ?? id;
  if (edit) state.entryViewMode = 'edit';
  if (!getFilteredEntries().some((e) => e.id === state.selectedEntryId)) {
    state.wbSearch = '';
    state.wbFilter = 'all';
    $('#wb-search').value = '';
    $$('#wb-filters .filter-chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
  }
  state.wbShowEntry = true;
  switchTab('worldbook');
  $('.wb-item.active')?.scrollIntoView({ block: 'center' });
}

function afterCardMutation(msg, action = null) {
  cardChanged({ now: true });
  renderTab();
  if (msg) toast(msg, 'ok', action);
}

function fixIssues(issues) {
  const res = applyIssueFixes(state.card, issues);
  if (!res.applied) {
    toast('Nội dung đã đổi so với lần kiểm tra trước nên chưa sửa gì. Đang kiểm tra lại.', 'err');
    refreshQa();
    return;
  }
  afterCardMutation(`Đã sửa ${res.applied} chỗ${res.skipped ? `, bỏ qua ${res.skipped} chỗ đã đổi nội dung` : ''}.`, {
    label: 'Hoàn tác',
    run: () => {
      res.undo();
      afterCardMutation('Đã hoàn tác.');
    },
  });
}

const fileSlug = (name, fallback = 'card') => (name || fallback).replace(/[^\p{L}\p{N}_-]+/gu, '_');

const qaView = createQaView({
  state,
  actions: {
    toast,
    goto: switchTab,
    jump: jumpTo,
    fix: fixIssues,
    refresh: () => {
      updateQaBadge();
      if (state.tab === 'overview' || state.tab === 'qa') renderTab();
    },
    rerun: refreshQa,
    async copyReport() {
      try {
        await navigator.clipboard.writeText(formatQaMarkdownReport(state.card, state.lastQa));
        toast('Đã chép báo cáo.', 'ok');
      } catch {
        toast('Trình duyệt chặn chép. Hãy dùng nút "Tải .md".', 'err');
      }
    },
    downloadReport() {
      downloadTextFile(`${fileSlug(state.card.data.name)}_QA.md`, formatQaMarkdownReport(state.card, state.lastQa), 'text/markdown;charset=utf-8');
    },
    scriptStatus() {
      const tree = state.card.data.extensions?.tavern_helper?.scripts || [];
      const n = thScriptList(tree).length;
      if (!n) return '';
      if (state.thRun?.running) return `${n} script, đang chạy thử ${state.thRun.done}/${state.thRun.total}`;
      const rt = state.card.thRuntime;
      if (!rt || rt.error || rt.signature !== thScriptsSignature(tree)) return `${n} script`;
      const bad = rt.scripts.filter((r) => r?.status === 'error').length;
      return `${n} script, ${bad ? `<strong class="text-err">${bad} lỗi khi chạy thử</strong>` : 'chạy thử không lỗi'}`;
    },
  },
});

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
        ${d.builtin ? '' : `<button class="btn-link dict-del" data-name="${escapeHtml(d.name)}" title="Xóa từ điển này" aria-label="Xóa từ điển này">${icon('x')}</button>`}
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
    sumEl.innerHTML = '<div class="alert alert-ok">Không còn chữ Hán hoặc Kana nào cần dịch.</div>';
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
      <button class="btn btn-xs btn-accent" id="tr-apply">Áp dụng ${sel.size} mục đã chọn</button>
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
        ${it.note ? `<div class="hint-text" style="margin-top:4px">Lưu ý: ${escapeHtml(it.note)}</div>` : ''}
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
      $('#tr-apply').textContent = `Áp dụng ${sel.size} mục đã chọn`;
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
  afterCardMutation(`Đã dịch ${n} mục.`, { label: 'Hoàn tác', run: undoTranslation });
}

function undoTranslation() {
  if (!importState.undo) return;
  state.card.data = importState.undo;
  importState.undo = null;
  $('#btn-translate-undo').disabled = true;
  afterCardMutation('Đã hoàn tác lần dịch gần nhất.');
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
  afterCardMutation(`Đã thêm ${created.length} mục vào Worldbook${opts.enabled ? '' : ', đang ở trạng thái tắt'}.`, {
    label: 'Hoàn tác',
    run: () => {
      const added = new Set(created);
      book.entries = book.entries.filter((e) => !added.has(e));
      afterCardMutation('Đã bỏ các mục vừa thêm.');
    },
  });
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
  $('#btn-translate-undo').addEventListener('click', undoTranslation);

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
      okName && okEntries ? 'Đã đọc lại thử, dữ liệu card nguyên vẹn' : 'Đọc lại thử không khớp với card đang mở'
    }`;
    $('#png-download').disabled = false;
  } catch (err) {
    if (seq !== pngExport.seq) return;
    info.textContent = `Không tạo được ảnh: ${err.message}`;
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
      state.avatarBlob = file;
      renderTab();
      scheduleSave();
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
    downloadTextFile(`${fileSlug(state.card.data.name)}.png`, pngExport.result.bytes, 'image/png');
    markExported();
    toast('Đã xuất card dạng ảnh .png.', 'ok');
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

const SEV_PILL = { BLOCKER: 'pill-err', MAJOR: 'pill-warn', MINOR: '', INFO: 'pill-accent' };
const SEV_RANK = { BLOCKER: 0, MAJOR: 1, MINOR: 2, INFO: 3 };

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
    root.innerHTML = `<div class="empty-state">Chưa có preset nào. Bấm <strong>Mở preset</strong> (chọn được nhiều file một lúc) hoặc kéo thả file preset <code>.json</code> vào đây.<br>Preset được lưu trong trình duyệt, lần sau mở app vẫn còn.</div>`;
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
          <strong title="${escapeHtml(it.name)}">${escapeHtml(it.name)}${isBase ? ' <span class="pill pill-accent">gốc</span>' : ''}</strong>
          <button class="btn btn-icon btn-xs" data-act="remove" data-name="${escapeHtml(it.name)}" title="Bỏ preset này" aria-label="Bỏ preset này">${icon('x')}</button>
        </div>
        <div class="preset-card-stats">${t.enabled}/${t.inOrder} prompt bật · ≈${formatNumber(t.enabledTokens)} tokens<br>regex ${t.regexOn}/${it.preset.regex.length} · script ${t.scriptsOn}/${it.preset.scripts.length} · ${formatNumber(Math.round(it.size / 1024))} KB</div>
        <div class="preset-card-foot">
          <span class="pill ${c.BLOCKER ? 'pill-err' : c.MAJOR ? 'pill-warn' : 'pill-ok'}">${c.BLOCKER || c.MAJOR ? `${c.BLOCKER + c.MAJOR} lỗi` : 'Đạt'}</span>
          <span class="pill">${c.MINOR} MINOR</span>
          <label class="check-inline" title="Đưa vào bảng so sánh"><input type="checkbox" data-act="toggle-compare" data-name="${escapeHtml(it.name)}" ${it.inCompare ? 'checked' : ''}/> So sánh</label>
          ${isBase ? '' : `<button class="btn btn-xs btn-secondary" data-act="set-base" data-name="${escapeHtml(it.name)}" title="Dùng làm mốc so sánh">Làm gốc</button>`}
        </div>
      </div>`;
    })
    .join('');
  const viewBtn = (v, label) => `<button class="btn btn-sm ${presetUi.view === v ? 'btn-accent' : 'btn-secondary'}" data-act="view" data-view="${v}">${label}</button>`;
  root.innerHTML = `<div class="preset-cards">${cards}</div>
    <div id="preset-view-anchor"></div>
    <div class="toolbar-group preset-views">
      ${viewBtn('check', 'Kiểm tra')}${viewBtn('compare', 'So sánh prompt')}${viewBtn('settings', 'Thông số')}${viewBtn('regex', 'Regex')}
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
        <div class="toolbar-group">${navButtons()}<button class="btn btn-xs btn-secondary" data-act="copy-prompt">${icon('copy')}Chép</button></div>
      </div>
      <div class="pv-detail-body" data-scroll-key="chk|${escapeHtml(presetUi.activeName)}|${escapeHtml(presetUi.selectedPrompt)}"><pre class="preset-pre flat">${escapeHtml(selPrompt.content || (sel?.marker ? '(marker — ST tự điền nội dung)' : '(rỗng)'))}</pre></div>`
    : `<div class="pv-empty">Bấm một prompt bên trái để xem nội dung. Dùng phím ↑ / ↓ để chuyển nhanh giữa các prompt.</div>`;

  return `<div class="kpi-row">
      ${kpi(check.passed ? 'PASS' : 'CẦN SỬA', 'Trạng thái', check.passed ? 'var(--ok)' : 'var(--err)')}
      ${kpi(check.counts.BLOCKER, 'BLOCKER', 'var(--err)')}${kpi(check.counts.MAJOR, 'MAJOR', 'var(--warn)')}${kpi(check.counts.MINOR, 'MINOR', 'var(--text-muted)')}
      ${kpi(`${preset.totals.enabled}/${preset.totals.inOrder}`, 'Prompt bật / trong thứ tự')}
      ${kpi(`≈${formatNumber(preset.totals.enabledTokens)}`, `Tokens prompt bật${s.openai_max_context ? ` / ${formatNumber(s.openai_max_context)}` : ''}`)}
    </div>
    <div class="qa-toolbar toolbar-group" style="justify-content:space-between;flex-wrap:wrap;margin:12px 0">
      <div class="toolbar-group">${sevBtn('all', 'Tất cả')}${sevBtn('BLOCKER', 'BLOCKER')}${sevBtn('MAJOR', 'MAJOR')}${sevBtn('MINOR', 'MINOR')}${sevBtn('INFO', 'INFO')}
        <input type="search" class="qa-search" id="preset-search" placeholder="Lọc lỗi…" value="${escapeHtml(presetUi.search)}" /></div>
      <button class="btn btn-xs btn-secondary" data-act="copy-report">${icon('copy')}Chép báo cáo</button>
    </div>
    ${groups}
    <div class="card-box" style="margin-top:18px" id="preset-prompt-section">
      <div class="section-head"><div><h3>Prompt theo thứ tự gửi</h3><p class="hint-text">Thứ tự lấy từ <code>prompt_order</code> (character_id ${escapeHtml(String(preset.orderCharacterId ?? '—'))}). Bấm một dòng để xem nội dung bên phải · ↑/↓ để chuyển prompt.</p></div>
        <div class="toolbar-group">
          <button class="btn btn-xs ${presetUi.promptFilter === 'enabled' ? 'btn-accent' : 'btn-secondary'}" data-act="pfilter" data-v="enabled">Chỉ prompt bật</button>
          <button class="btn btn-xs ${presetUi.promptFilter === 'all' ? 'btn-accent' : 'btn-secondary'}" data-act="pfilter" data-v="all">Tất cả</button>
        </div></div>
      ${presetSplit(`chk-list|${escapeHtml(presetUi.activeName)}|${presetUi.promptFilter}`, `<table class="preset-table"><thead><tr><th>#</th><th></th><th>Tên prompt</th><th>Role</th><th>Vị trí</th><th class="num">Tokens</th></tr></thead><tbody>${rows}</tbody></table>`, detail, { defaultWidth: 520 })}
    </div>`;
}

function formatPresetReport(it) {
  const { check, preset } = it;
  const lines = [`# Báo cáo kiểm tra preset: ${it.name}`, '', `- Trạng thái: **${check.passed ? 'ĐẠT' : 'CẦN SỬA'}** — ${check.counts.BLOCKER} BLOCKER · ${check.counts.MAJOR} MAJOR · ${check.counts.MINOR} MINOR`, `- Prompt bật: ${preset.totals.enabled}/${preset.totals.inOrder} · ≈${preset.totals.enabledTokens} tokens · regex bật ${preset.totals.regexOn} · script bật ${preset.totals.scriptsOn}`, ''];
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
  const opts = (sel, other) => presetUi.items.map((x) => `<option value="${escapeHtml(x.name)}" ${x.name === sel ? 'selected' : ''} ${x.name === other ? 'disabled' : ''}>${x.name === presetUi.baseName ? 'Gốc: ' : ''}${escapeHtml(x.name)}</option>`).join('');
  const hasManual = Boolean(presetUi.manualPairs[manualKey(A.name, B.name)[0]]);
  const tools = `<div class="cmp-sides toolbar-group">
        <span class="hint-text">Trái</span><select class="qa-search cmp-side" data-cmp-side="a">${opts(A.name, B.name)}</select>
        <button class="btn btn-xs btn-secondary" data-act="swap" title="Đổi bên">⇄</button>
        <span class="hint-text">Phải</span><select class="qa-search cmp-side" data-cmp-side="b">${opts(B.name, A.name)}</select>
        ${hasManual ? '<button class="btn btn-xs btn-secondary" data-act="reset-pairs" title="Bỏ mọi ghép tay của cặp preset này">Ghép tự động lại</button>' : ''}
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
  const head = list.map((x, i) => `<th title="${escapeHtml(x.name)}">${i === 0 && list.length > 1 ? 'Gốc: ' : ''}${escapeHtml(x.name)}</th>`).join('');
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
  const head = list.map((x, i) => `<th class="pc" title="${escapeHtml(x.name)}">${i === 0 && list.length > 1 ? 'Gốc: ' : ''}${escapeHtml(x.name)}</th>`).join('');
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
      .map((c, i) => `<div class="pv-col"><div class="pv-col-head" title="${escapeHtml(list[i].name)}">${i === 0 && list.length > 1 ? 'Gốc: ' : ''}${escapeHtml(list[i].name)}${c ? ` <span class="hint-text">· ${c.enabled ? 'bật' : 'tắt'}</span>` : ''}</div>${c ? `<div class="pv-col-lbl">Find</div><pre class="preset-pre flat">${escapeHtml(c.findRegex || '')}</pre><div class="pv-col-lbl">Replace (${formatNumber(c.replaceString.length)} ký tự)</div><pre class="preset-pre flat">${escapeHtml(c.replaceString)}</pre>` : '<pre class="preset-pre flat"><span class="hint-text">— không có —</span></pre>'}</div>`)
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
  if (!/\.(json|png|charx)$/.test(lower)) {
    toast('Chưa hỗ trợ loại file này. Hãy chọn .json, .png hoặc .charx.', 'err');
    return;
  }
  try {
    if (lower.endsWith('.json')) {
      const text = await file.text();
      const json = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (isChatCompletionPreset(json)) {
        await ensurePresetsLoaded();
        addPresetText(file.name.replace(/\.json$/i, ''), text);
        presetUi.view = 'check';
        switchTab('preset');
        toast('Đây là preset nên đã mở ở trang Preset.', 'ok');
        return;
      }
      if (!json || typeof json !== 'object' || !(json.data || json.entries || json.first_mes !== undefined || json.name)) throw new Error('file .json này không phải card, Worldbook hay preset');
      if (okToReplace()) loadCard(json, { filename: file.name });
    } else if (lower.endsWith('.png')) {
      const { json } = parsePngCardBuffer(await file.arrayBuffer());
      if (okToReplace()) loadCard(json, { filename: file.name, avatarUrl: URL.createObjectURL(file), avatarBlob: file });
    } else {
      const { json, avatarUrl } = await parseCharxBuffer(await file.arrayBuffer());
      const avatarBlob = avatarUrl ? await (await fetch(avatarUrl)).blob().catch(() => null) : null;
      if (okToReplace()) loadCard(json, { filename: file.name, avatarUrl, avatarBlob });
    }
  } catch (err) {
    toast(`Không mở được "${file.name}": ${err instanceof SyntaxError ? `JSON hỏng (${err.message})` : err.message}`, 'err');
  }
}

function wireEvents() {
  $$('.nav-tab[data-tab]').forEach((btn) => btn.addEventListener('click', () => {
    state.wbShowEntry = false; // điện thoại: bấm lại Worldbook là về danh sách
    switchTab(btn.dataset.tab);
  }));
  $('#nav-more').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMoreNav(!$('#side-nav').classList.contains('more-open'));
  });
  $('#card-badge').addEventListener('click', () => switchTab('overview'));
  qaView.mount($('#overview-body'), $('#qa-body'));
  $('#sub-meta-card').addEventListener('input', (e) => {
    if (e.target.dataset.set) setCardField(e.target.dataset.set, e.target.value);
  });
  $('#wb-entry-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.wb-item');
    const found = btn && (state.card.data.character_book?.entries || []).find((x) => String(x.id) === btn.dataset.id);
    if (!found) return;
    state.selectedEntryId = found.id;
    state.wbShowEntry = true;
    $$('.wb-item').forEach((b) => b.classList.toggle('active', b === btn));
    $('#wb-layout').classList.add('show-entry');
    renderWorldbookEditor();
  });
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

  for (const sel of ['#file-input', '#start-file']) {
    $(sel).addEventListener('change', (e) => {
      handleFileUpload(e.target.files?.[0]);
      e.target.value = '';
    });
  }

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

  $('#btn-theme-toggle').addEventListener('click', () => {
    const html = document.documentElement;
    html.dataset.theme = html.dataset.theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem('theme', html.dataset.theme);
    } catch {
      /* không lưu được thì lần sau dùng mặc định */
    }
  });

  const dd = $('.dropdown');
  $('#btn-export-menu').addEventListener('click', (e) => {
    e.stopPropagation();
    dd.classList.toggle('open');
  });
  window.addEventListener('click', () => {
    dd.classList.remove('open');
    toggleMoreNav(false);
  });

  $('#btn-export-card').addEventListener('click', exportCardJson);
  $('#btn-export-wb').addEventListener('click', () => {
    downloadTextFile(`${fileSlug(state.card.data.character_book?.name, 'worldbook')}_worldbook.json`, exportStandaloneWorldbookJson(state.card));
    toast('Đã xuất Worldbook .json.', 'ok');
  });
  $('#btn-load-demo').addEventListener('click', () => adoptCard(normalizeCardData(createDemoCard()), { filename: '', demo: true }));

  $('#preview-source-select').addEventListener('change', (e) => selectScreen(e.target.value));
  $('#btn-screen-prev').addEventListener('click', () => stepScreen(-1));
  $('#btn-screen-next').addEventListener('click', () => stepScreen(1));
  $('#screen-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-screen]');
    if (b) selectScreen(b.dataset.screen);
  });
  $('#screen-note').addEventListener('click', (e) => {
    const b = e.target.closest('[data-variant]');
    if (!b) return;
    const s = currentScreen();
    selectScreen(s.id, (variantIndex(s) + Number(b.dataset.variant) + s.variants.length) % s.variants.length);
  });
  $('#btn-test-screens').addEventListener('click', testAllScreens);
  $('#fake-reply-select').addEventListener('change', (e) => (state.fakeReply = e.target.value));
  $('#inspector-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pane]');
    if (b) showInspectorPane(b.dataset.pane);
  });
  $('#ai-ask').addEventListener('submit', (e) => {
    e.preventDefault();
    state.lastFakeReply = $('#ai-ask-text').value;
    hideAiAsk(state.lastFakeReply);
  });
  $('#btn-ai-ask-skip').addEventListener('click', () => hideAiAsk(null));
  $('#chk-dompurify').addEventListener('change', renderPreview);
  $('#chk-th-preview').addEventListener('change', renderPreview);
  $('#btn-rerender-preview').addEventListener('click', renderPreview);
  $('#btn-edit-preview-source').addEventListener('click', () => {
    $('#preview-raw-drawer').hidden = !$('#preview-raw-drawer').hidden;
  });
  $('#btn-apply-preview-raw').addEventListener('click', () => {
    const inCard = setPreviewSourceText($('#preview-raw-textarea').value);
    if (inCard) cardChanged();
    renderPreview();
    toast(inCard ? 'Đã sửa trong card.' : 'Đã áp dụng cho bản xem thử, card không đổi.', 'ok');
  });
  $('#btn-insert-sample-msg').addEventListener('click', () => {
    selectScreen('custom');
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
    state.battleBackup = null;
    selectScreen(currentScreen().id);
    toast('Đã đặt lại biến theo [initvar].', 'ok');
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
    const book = (state.card.data.character_book ||= { name: state.card.data.name || 'Worldbook', entries: [] });
    const entries = (book.entries ||= []);
    const maxId = entries.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
    const created = {
      id: maxId + 1,
      comment: `Mục mới ${maxId + 1}`,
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
    state.entrySettingsOpen = true;
    state.wbShowEntry = true;
    cardChanged();
    renderWorldbook();
    $('.wb-item.active')?.scrollIntoView({ block: 'center' });
    $('#ed-comment').select();
  });

  $('#btn-reparse-initvar').addEventListener('click', () => {
    const initRes = initializeVariablesFromCard(state.card);
    state.liveStatData = deepClone(initRes.statData);
    renderVariableLab();
    renderLiveVarsBox();
    toast('Đã đặt lại biến theo [initvar].', 'ok');
  });
  $('#btn-apply-manual-vars').addEventListener('click', () => {
    try {
      state.liveStatData = JSON.parse($('#varlab-json-editor').value);
      renderVariableLab();
      renderLiveVarsBox();
      toast('Đang dùng bộ biến này để xem thử và chạy EJS.', 'ok');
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
      parts.push(`<div class="alert alert-ok">Đã áp dụng ${res.appliedOps.length} lệnh. Biến thay đổi như sau:</div>`);
    }
    res.errors.forEach((e) => parts.push(`<div class="alert alert-err">${escapeHtml(e)}</div>`));
    res.warnings.forEach((w) => parts.push(`<div class="alert alert-warn">${escapeHtml(w)}</div>`));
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
    toast(ejsRes.failed ? `${ejsRes.failed} mục EJS chạy lỗi, ${ejsRes.passed} mục chạy tốt.` : `Cả ${ejsRes.passed} mục EJS chạy tốt.`, ejsRes.failed ? 'err' : 'ok');
  });
  $('#btn-run-kw-sim').addEventListener('click', runKeywordSim);
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if (!state.card) return;
      e.preventDefault();
      state.wbShowEntry = false;
      switchTab('worldbook');
      $('#wb-search').focus();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (state.card) exportCardJson();
    }
  });
}

function exportCardJson() {
  downloadTextFile(`${fileSlug(state.card.data.name)}_ccv3.json`, exportCardV3Json(state.card));
  markExported();
  toast('Đã xuất card .json.', 'ok');
}

function markExported() {
  state.edited = false;
  updateSaveState();
  scheduleSave(200);
}

// Khởi động
try {
  const theme = localStorage.getItem('theme');
  if (theme) document.documentElement.dataset.theme = theme;
} catch {
  /* trình duyệt chặn localStorage */
}
document.body.classList.add('no-card');
$$('[data-need-card]').forEach((b) => (b.disabled = true));
wireEvents();
wireImportTab();
wirePngExport();
wirePresetTab();
switchTab('start');
// thư viện TH (lodash, jQuery, zod, YAML) cho iframe preview — nạp xong thì vẽ lại preview
loadThLibs()
  .then((t) => {
    setThLibsInline(t);
    if (state.tab === 'preview') renderPreview();
  })
  .catch(() => {});
