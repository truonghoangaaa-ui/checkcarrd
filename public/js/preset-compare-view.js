/**
 * Màn "So sánh prompt": nửa trái là preset A, nửa phải là preset B.
 *
 * Hai chế độ dùng chung một khung:
 *  - danh sách: prompt có ở cả hai preset nằm cùng một hàng; prompt chỉ có một bên xếp gọn trong cột của bên đó;
 *  - đọc: nội dung prompt bên trái nằm ở nửa trái, bên phải nằm ở nửa phải, các dòng thẳng hàng.
 *
 * File này chỉ gom nhóm và dựng HTML từ dữ liệu truyền vào; trạng thái và sự kiện nằm ở app.js.
 */

import { escapeHtml, formatNumber } from './utils.js';
import { diffLines, diffWords, textSimilarity } from './preset-engine.js';

export const COMPARE_FILTERS = [
  ['all', 'Tất cả'],
  ['diff', 'Khác nhau'],
  ['only', 'Chỉ có một bên'],
  ['same', 'Giống hệt'],
];

const READ_MODES = [
  ['split', 'Tô chỗ khác', 'Hai nửa thẳng hàng, tô màu chỗ khác nhau'],
  ['unified', 'Gộp một cột', 'Một cột, dòng của hai bên xen kẽ'],
  ['full', 'Nguyên văn', 'Nội dung đầy đủ, không tô màu'],
];

const MATCH_REASON = {
  manual: 'bạn đã ghép tay',
  id: 'cùng mã prompt',
  name: 'tên giống nhau',
  content: 'nội dung gần giống',
  fuzzy: 'tên gần giống, nên xem lại',
};

/** Độ giống nội dung 0..1 của một cặp, tính một lần rồi nhớ trong hàng. */
export function rowSimilarity(row) {
  if (!row.a || !row.b) return 0;
  if (row.sim === undefined) row.sim = row.a.content === row.b.content ? 1 : textSimilarity(row.a.content, row.b.content);
  return row.sim;
}

/** Phần trăm để hiện: nội dung còn khác thì không bao giờ ghi 100%. */
const similarityPercent = (row) => (row.a.content === row.b.content ? 100 : Math.min(99, Math.round(rowSimilarity(row) * 100)));

/**
 * Chia các hàng đã ghép (pairPrompts) thành 4 nhóm sau khi lọc.
 * @param {{ search?: string, hideOff?: boolean }} opts hideOff: bỏ prompt không bật ở bên nào
 */
export function groupCompareRows(rows, { search = '', hideOff = false } = {}) {
  const q = search.trim().toLowerCase();
  const groups = { diff: [], onlyA: [], onlyB: [], same: [] };
  for (const r of rows) {
    if (hideOff && !r.a?.enabled && !r.b?.enabled) continue;
    if (q && !`${r.a?.name || ''} ${r.b?.name || ''} ${r.a?.identifier || ''} ${r.b?.identifier || ''}`.toLowerCase().includes(q)) continue;
    groups[!r.b ? 'onlyA' : !r.a ? 'onlyB' : r.differs ? 'diff' : 'same'].push(r);
  }
  groups.onlyB.sort((x, y) => (x.b.index ?? 0) - (y.b.index ?? 0));
  return groups;
}

export function compareCounts(g) {
  const only = g.onlyA.length + g.onlyB.length;
  return { all: g.diff.length + only + g.same.length, diff: g.diff.length, only, same: g.same.length };
}

/** Các hàng đang hiện, theo đúng thứ tự trên màn hình (để chuyển trước / sau). */
export function visibleCompareRows(g, filter = 'all') {
  const only = [...g.onlyA, ...g.onlyB];
  return { all: [...g.diff, ...only, ...g.same], diff: g.diff, only, same: g.same }[filter] || [];
}

/* ---------- Khung chung: đầu hai nửa ---------- */

const SIDES = { a: 'Preset trái', b: 'Preset phải' };

function presetHead(side, item, other, items, baseName) {
  const t = item.preset.totals;
  const opts = items
    .map((x) => `<option value="${escapeHtml(x.name)}" ${x.name === item.name ? 'selected' : ''} ${x.name === other.name ? 'disabled' : ''}>${x.name === baseName ? 'Gốc: ' : ''}${escapeHtml(x.name)}</option>`)
    .join('');
  return `<div class="duo-head duo-${side}">
      <span class="duo-stats"><b>${SIDES[side]}</b> · ${formatNumber(t.enabled)}/${formatNumber(t.inOrder)} prompt bật<span class="duo-tok"> · ≈${formatNumber(t.enabledTokens)} tokens</span></span>
      <span class="duo-file"><select class="duo-select" data-cmp-side="${side}" title="${escapeHtml(item.name)}" aria-label="${SIDES[side]}">${opts}</select>${item.edited ? `<button class="btn btn-xs btn-accent" data-act="download-preset" data-name="${escapeHtml(item.name)}" title="Tải preset đã sửa về máy để nhập vào SillyTavern">Tải bản đã sửa</button>` : ''}</span>
    </div>`;
}

const presetHeads = ({ A, B, items, baseName }) => `<div class="duo-heads">${presetHead('a', A, B, items, baseName)}${presetHead('b', B, A, items, baseName)}
    <button class="duo-swap" data-act="swap" title="Đổi hai bên cho nhau" aria-label="Đổi hai bên cho nhau">⇄</button></div>`;

const frame = (mode, side, bar, scrollKey, top, body, foot = '') => `<div class="duo" data-mode="${mode}" data-side="${side}">
    <div class="duo-bar">${bar}</div>
    <div class="duo-scroll" data-scroll-key="${escapeHtml(scrollKey)}"><div class="duo-top">${top}</div>${body}</div>${foot}
  </div>`;

/* ---------- Danh sách ---------- */

const stateTag = (c) => `<span class="duo-state ${c.enabled ? 'is-on' : ''}">${c.enabled ? 'Bật' : 'Tắt'}</span>`;
const sizeText = (c) => (c.marker ? 'ST tự điền' : `${formatNumber(c.tokens)} tokens`);

/** Thẻ prompt. `row.differs`: bên kia chưa có hoặc đang khác, nên kéo sang được. */
function promptCard(c, side, row, picked) {
  const can = row.differs;
  const isPicked = can && picked?.side === side && picked.ids.has(c.identifier);
  const label = `Chép sang ${side === 'a' ? 'phải' : 'trái'}`;
  const send = can ? `<button type="button" class="duo-send" data-act="send-prompt" data-side="${side}" data-id="${escapeHtml(c.identifier)}" title="${label}" aria-label="${label}: ${escapeHtml(c.name)}">${side === 'a' ? '→' : '←'}</button>` : '';
  return `<span class="duo-card duo-${side} ${c.enabled ? '' : 'is-off'} ${can ? 'can-send' : ''} ${isPicked ? 'is-picked' : ''}" data-side="${side}" data-id="${escapeHtml(c.identifier)}" ${can ? 'draggable="true"' : ''}>
    <span class="duo-num">${c.index === null ? '' : c.index + 1}</span>
    <span class="duo-name">${escapeHtml(c.name)}</span>
    <span class="duo-size">${sizeText(c)}</span>${stateTag(c)}${send}</span>`;
}

const undoButton = (undo) => (undo ? `<button class="btn btn-xs btn-secondary" data-act="undo-copy" title="Hoàn tác: ${escapeHtml(undo)} (Ctrl+Z)">Hoàn tác</button>` : '');

function pairBadge(r) {
  if (!r.differs) return '<span class="duo-badge is-same">Giống hệt</span>';
  if (r.a.content === r.b.content) return '<span class="duo-badge">Khác bật/tắt</span>';
  const review = r.match === 'fuzzy';
  const note = review ? '<small>nên xem lại</small>' : r.match === 'manual' ? '<small>ghép tay</small>' : '';
  return `<span class="duo-badge ${review ? 'is-review' : ''}" title="Ghép với nhau vì ${MATCH_REASON[r.match] || 'giống nhau'}">Giống ${similarityPercent(r)}%${note}</span>`;
}

function listRow(r, selected, picked) {
  const inner = r.a && r.b ? `${promptCard(r.a, 'a', r, picked)}${pairBadge(r)}${promptCard(r.b, 'b', r, picked)}` : promptCard(r.a || r.b, r.a ? 'a' : 'b', r, picked);
  // không dùng <button>: Firefox không cho kéo thứ nằm trong nút
  return `<div role="button" tabindex="0" class="duo-row ${r.a && r.b ? 'is-pair' : ''} ${r.key === selected ? 'row-sel' : ''}" data-act="open-row" data-key="${escapeHtml(r.key)}">${inner}</div>`;
}

export function renderCompareList(ctx) {
  const { A, B, groups, filter, search, hideOff, selected, hasManual, picked, undo } = ctx;
  const counts = compareCounts(groups);
  const show = (f) => filter === 'all' || filter === f;
  const rowsHtml = (rows) => rows.map((r) => listRow(r, selected, picked)).join('');
  const parts = [];
  if (show('diff') && groups.diff.length) parts.push(`<h4 class="duo-sec">Có ở cả hai, nhưng khác nhau <span>${groups.diff.length}</span></h4>${rowsHtml(groups.diff)}`);
  if (show('only') && counts.only) {
    const col = (side, rows) => `<div class="duo-col">${rows.length ? rowsHtml(rows) : '<p class="duo-nothing">Không có prompt riêng nào.</p>'}</div>`;
    parts.push(`<div class="duo-sec duo-sec-two"><h4>Chỉ bên trái có <span>${groups.onlyA.length}</span></h4><h4>Chỉ bên phải có <span>${groups.onlyB.length}</span></h4></div>
      <div class="duo-cols">${col('a', groups.onlyA)}${col('b', groups.onlyB)}</div>`);
  }
  if (show('same') && groups.same.length) parts.push(`<h4 class="duo-sec">Giống hệt nhau <span>${groups.same.length}</span></h4>${rowsHtml(groups.same)}`);
  const empty = `<div class="empty">Không có prompt nào khớp.${search || hideOff ? ' Thử xóa ô tìm hoặc bỏ "Ẩn prompt đang tắt".' : ''}</div>`;
  const bar = `<div class="segmented duo-filters" role="group" aria-label="Lọc prompt">${COMPARE_FILTERS.map(([f, label]) => `<button type="button" class="seg-btn ${filter === f ? 'active' : ''}" data-act="cmp-filter" data-v="${f}" aria-pressed="${filter === f}">${label} <b>${counts[f]}</b></button>`).join('')}</div>
      <input type="search" class="qa-search" id="preset-cmp-search" placeholder="Tìm theo tên prompt…" value="${escapeHtml(search)}" />
      <label class="check-inline"><input type="checkbox" data-act="hide-off" ${hideOff ? 'checked' : ''}/> Ẩn prompt đang tắt</label>
      ${hasManual ? '<button class="btn btn-xs btn-secondary" data-act="reset-pairs" title="Bỏ mọi cặp bạn đã ghép tay giữa hai preset này">Bỏ ghép tay</button>' : ''}
      ${undoButton(undo)}`;
  const foot = picked?.ids.size ? `<div class="duo-picked" role="status">Đã chọn ${picked.ids.size} prompt <button class="btn btn-xs btn-accent" data-act="send-picked">${picked.side === 'a' ? 'Chép sang phải →' : '← Chép sang trái'}</button><button class="btn btn-xs btn-secondary" data-act="unpick">Bỏ chọn</button></div>` : '';
  return frame('list', 'a', bar, `cmp-list|${A.name}|${B.name}|${filter}`, presetHeads(ctx), `<div class="duo-list">${parts.join('') || empty}</div>`, foot);
}

/* ---------- Đọc nội dung ---------- */

/** Gom các cụm thay đổi (dòng chỉ bên trái / chỉ bên phải xen kẽ) giữa hai đoạn giống nhau. */
export function diffHunks(a, b) {
  const hunks = [];
  for (const op of diffLines(a, b)) {
    const last = hunks[hunks.length - 1];
    if (op.type === 'same') {
      if (last?.same) last.same.push(op.text);
      else hunks.push({ same: [op.text] });
      continue;
    }
    const h = last && !last.same ? last : { del: [], add: [] };
    if (h !== last) hunks.push(h);
    h[op.type].push(op.text);
  }
  return hunks;
}

/** Tô các từ khác nhau; khoảng trắng nằm giữa hai từ khác nhau tô liền luôn cho dễ đọc. */
const wordsHtml = (parts) =>
  parts
    .map((p, i) => ({ text: p.text, hit: p.changed || (!p.text.trim() && parts[i - 1]?.changed && parts[i + 1]?.changed) }))
    .reduce((out, p) => {
      const last = out[out.length - 1];
      if (last && Boolean(last.hit) === Boolean(p.hit)) last.text += p.text;
      else out.push(p);
      return out;
    }, [])
    .map((p) => (p.hit ? `<mark>${escapeHtml(p.text)}</mark>` : escapeHtml(p.text)))
    .join('');

/** Tô từ khác nhau giữa hai dòng; hai dòng gần như không liên quan thì để nguyên, tránh tô lốm đốm. */
function changedLine(l, r) {
  const plain = [escapeHtml(l ?? ''), escapeHtml(r ?? '')];
  if (l === undefined || r === undefined || !l.trim() || !r.trim()) return plain;
  const w = diffWords(l, r);
  if (!w) return plain;
  const letters = (s) => s.replace(/\s+/g, '').length;
  const kept = w.a.reduce((n, p) => n + (p.changed ? 0 : letters(p.text)), 0);
  if (kept < 0.35 * Math.max(letters(l), letters(r))) return plain;
  return [wordsHtml(w.a), wordsHtml(w.b)];
}

/**
 * HTML phần thân khi đọc một cặp prompt.
 * @param {{ mode: 'split'|'unified', collapse: boolean, expanded?: Set<number> }} opts expanded: các đoạn giống nhau đã bấm mở
 * @returns {{ html: string, onlyA: number, onlyB: number }} kèm số dòng chỉ có ở mỗi bên
 */
export function renderDiffBody(a, b, { mode = 'split', collapse = true, expanded = new Set() } = {}) {
  const hunks = diffHunks(a, b);
  const split = mode === 'split';
  const out = [];
  let onlyA = 0;
  let onlyB = 0;
  const cell = (side, cls, html) => `<div class="tx duo-${side} ${cls}">${html || '&nbsp;'}</div>`;
  const same = (t) => (split ? out.push(cell('a', '', escapeHtml(t)), cell('b', '', escapeHtml(t))) : out.push(`<div class="tx">${escapeHtml(t) || '&nbsp;'}</div>`));
  hunks.forEach((h, i) => {
    if (h.same) {
      const head = i === 0 ? 0 : 2;
      const tail = i === hunks.length - 1 ? 0 : 2;
      const hidden = h.same.length - head - tail;
      if (!collapse || hunks.length === 1 || expanded.has(i) || hidden <= 2) return h.same.forEach(same);
      h.same.slice(0, head).forEach(same);
      out.push(`<button type="button" class="tx-skip" data-act="expand" data-hunk="${i}">Hiện ${hidden} dòng giống nhau</button>`);
      return h.same.slice(h.same.length - tail).forEach(same);
    }
    onlyA += h.del.length;
    onlyB += h.add.length;
    const n = Math.max(h.del.length, h.add.length);
    const lines = Array.from({ length: n }, (_, k) => changedLine(h.del[k], h.add[k]));
    const left = lines.slice(0, h.del.length).map((l) => cell('a', 'is-diff', l[0]));
    const right = lines.slice(0, h.add.length).map((l) => cell('b', 'is-diff', l[1]));
    if (!split) out.push(...left, ...right);
    else for (let k = 0; k < n; k++) out.push(left[k] ?? cell('a', 'is-gap', ''), right[k] ?? cell('b', 'is-gap', ''));
  });
  return { html: out.join(''), onlyA, onlyB };
}

/** Ô chọn prompt ở bên còn lại để ghép với prompt đang đọc. */
function pairPicker(rows, anchorSide, current, other, label) {
  const [mine, theirs] = anchorSide === 'a' ? ['a', 'b'] : ['b', 'a'];
  const partner = new Map(rows.filter((r) => r.a && r.b).map((r) => [r[theirs].identifier, r[mine].name]));
  const opts = other.preset.ordered
    .filter((o) => !o.missing && o.identifier !== current?.identifier)
    .map((o) => {
      const busy = partner.get(o.identifier);
      const note = busy ? ` (đang ghép với "${busy.length > 24 ? `${busy.slice(0, 24)}…` : busy}")` : '';
      return `<option value="${escapeHtml(o.identifier)}">${o.index + 1}. ${escapeHtml(o.name)}${o.enabled ? '' : ' · tắt'}${escapeHtml(note)}</option>`;
    })
    .join('');
  return `<select class="duo-pair" data-act-pair="1" aria-label="${label}"><option value="__keep" selected disabled hidden>${label}</option>${current ? '<option value="">Không ghép với prompt nào</option>' : ''}${opts}</select>`;
}

const promptTitle = (side, c, extra = '') => `<div class="duo-title duo-${side}">
    <div class="duo-title-text"><strong title="${escapeHtml(c.name)} · ${escapeHtml(c.identifier)}">${escapeHtml(c.name)}</strong><span class="duo-meta">${stateTag(c)} ${sizeText(c)}${c.index === null ? '' : ` · vị trí ${c.index + 1}`}</span></div>${extra}</div>`;

/** Nút chép prompt đang đọc sang bên kia. */
function sendButton(side, row) {
  const c = row[side];
  if (!c || !row.differs || (row.a && row.b && row.a.marker !== row.b.marker)) return '';
  const verb = row.a && row.b ? 'Ghi đè' : 'Chép sang';
  const label = `${verb} ${row.a && row.b ? 'bên ' : ''}${side === 'a' ? 'phải' : 'trái'}`;
  return `<button class="btn btn-xs btn-secondary" data-act="send-reading" data-side="${side}" data-id="${escapeHtml(c.identifier)}">${side === 'a' ? `${label} →` : `← ${label}`}</button>`;
}

const fullText = (c) => (c.content ? escapeHtml(c.content) : `<span class="hint-text">${c.marker ? 'SillyTavern tự điền nội dung vào chỗ này khi chat.' : 'Prompt này để trống.'}</span>`);

export function renderCompareReader(ctx) {
  const { A, B, rows, row, position, total, mode, collapse, expanded, side, undo } = ctx;
  const { a, b } = row;
  const paired = Boolean(a && b);
  const anchorSide = a ? 'a' : 'b';
  const other = a ? B : A;
  const identical = paired && a.content === b.content;

  let body;
  let status;
  if (!paired) {
    const text = `<div class="tx-full duo-${anchorSide}">${fullText(a || b)}</div>`;
    const otherSide = a ? 'b' : 'a';
    const none = `<div class="duo-none duo-${otherSide}"><div class="duo-none-in"><strong>Preset này không có prompt tương ứng</strong><span>Nếu nó nằm dưới tên khác, chọn ở đây để so sánh hai bên.</span>${pairPicker(rows, anchorSide, null, other, 'Chọn prompt để ghép…')}</div></div>`;
    body = `<div class="duo-text is-whole">${a ? text + none : none + text}</div>`;
    status = `<span class="pill">Chỉ có bên ${a ? 'trái' : 'phải'}</span>`;
  } else {
    const d = mode === 'full' || identical ? null : renderDiffBody(a.content, b.content, { mode, collapse, expanded });
    body = d ? `<div class="duo-text ${mode === 'unified' ? 'is-unified' : ''}">${d.html}</div>` : `<div class="duo-text is-whole"><div class="tx-full duo-a">${fullText(a)}</div><div class="tx-full duo-b">${fullText(b)}</div></div>`;
    status = identical ? '<span class="pill pill-ok">Nội dung giống hệt</span>' : `<span class="pill">Giống ${similarityPercent(row)}%</span>`;
    if (d) status += `<span class="duo-key"><i class="duo-a"></i>${d.onlyA} dòng khác bên trái</span><span class="duo-key"><i class="duo-b"></i>${d.onlyB} dòng khác bên phải</span>`;
    if (a.enabled !== b.enabled) status += `<span class="pill pill-warn">Trái ${a.enabled ? 'bật' : 'tắt'}, phải ${b.enabled ? 'bật' : 'tắt'}</span>`;
  }

  const canDiff = paired && !identical;
  const bar = `<button class="btn btn-sm btn-secondary" data-act="cmp-back" title="Về danh sách (Esc)" aria-label="Về danh sách">←<span class="duo-word"> Danh sách</span></button>
      <span class="duo-nav"><button class="btn btn-sm btn-secondary" data-act="cmp-step" data-dir="-1" title="Prompt trước (←)" aria-label="Prompt trước" ${position === 0 ? 'disabled' : ''}>‹<span class="duo-word"> Trước</span></button><span class="duo-pos">${position >= 0 ? `${position + 1} / ${total}` : `${total} prompt`}</span><button class="btn btn-sm btn-secondary" data-act="cmp-step" data-dir="1" title="Prompt sau (→)" aria-label="Prompt sau" ${position === total - 1 && position >= 0 ? 'disabled' : ''}><span class="duo-word">Sau </span>›</button></span>
      <span class="segmented duo-side-switch" role="group" aria-label="Bên đang xem">${['a', 'b'].map((s) => `<button type="button" class="seg-btn ${side === s ? 'active' : ''}" data-act="read-side" data-v="${s}" aria-pressed="${side === s}">${s === 'a' ? 'Trái' : 'Phải'}</button>`).join('')}</span>
      <span class="duo-status">${status}${undoButton(undo)}</span>
      ${canDiff ? `<span class="duo-modes">${mode === 'full' ? '' : `<label class="check-inline"><input type="checkbox" data-act="collapse" ${collapse ? 'checked' : ''}/> Ẩn đoạn giống nhau</label>`}<span class="segmented" role="group" aria-label="Cách xem">${READ_MODES.map(([m, label, tip]) => `<button type="button" class="seg-btn ${mode === m ? 'active' : ''}" data-act="detail-mode" data-mode="${m}" title="${tip}" aria-pressed="${mode === m}">${label}</button>`).join('')}</span></span>` : ''}`;
  const blank = (s) => `<div class="duo-title duo-${s}"><span class="duo-meta">Không có prompt tương ứng</span></div>`;
  const titles = `<div class="duo-titles">${a ? promptTitle('a', a, sendButton('a', row)) : blank('a')}${b ? promptTitle('b', b, sendButton('b', row) + (paired ? `<span class="duo-match"><span class="duo-meta">Ghép vì ${MATCH_REASON[row.match] || 'giống nhau'}</span>${pairPicker(rows, 'a', b, B, 'Ghép prompt khác…')}</span>` : '')) : blank('b')}</div>`;
  return frame(mode === 'unified' && canDiff ? 'read-one' : 'read', side, bar, `cmp-read|${row.key}|${mode}|${A.name}|${B.name}`, presetHeads(ctx) + titles, body);
}
