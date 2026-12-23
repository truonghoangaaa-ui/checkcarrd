/**
 * Hiển thị kết quả kiểm định: trang Tổng quan và tab Kiểm tra lỗi.
 * Không tự sửa card: mọi thao tác đi qua `actions` của app.
 */
import { QA_CATEGORIES, SEVERITIES, SEVERITY_INFO } from './qa-engine.js';
import { escapeHtml as h, formatNumber, estimateTokens } from './utils.js';
import { icon } from './ui.js';

const SEV_CLASS = { BLOCKER: 'sev-blocker', MAJOR: 'sev-major', MINOR: 'sev-minor', INFO: 'sev-info' };
const SEV_NAME = { BLOCKER: 'BLOCKER', MAJOR: 'MAJOR', MINOR: 'MINOR', INFO: 'Gợi ý' };
const FIX_LABEL = { always_enabled: 'Thêm @@always_enabled', world_link: 'Gắn đúng Worldbook', initvar_disable: 'Tắt mục [initvar]' };
const OCC_PREVIEW = 4;

const sevPill = (s) => `<span class="sev ${SEV_CLASS[s]}" title="${h(SEVERITY_INFO[s].hint)}">${SEV_NAME[s]}</span>`;
const plain = (loc) => String(loc || '').replace(/ · dòng \d+$/, '');
/** Vị trí viết cho người đọc; báo cáo tải về vẫn dùng ký hiệu gốc (WB id=…, TH_SCRIPT[…]). */
const where = (loc) =>
  String(loc || '')
    .replace(/WB id=(\S+) ("(?:[^"]|"(?! · |$|\)))*")/g, 'Mục $2 (id $1)')
    .replace(/TH_SCRIPT\[(\d+)\] /g, 'Script ')
    .replace(/REGEX\[(\d+)\] /g, 'Regex ');

const fixLabel = (issue, fix, n) => {
  if (FIX_LABEL[fix.kind]) return FIX_LABEL[fix.kind];
  if (!issue.safeFix && fix.text && fix.text.length <= 40 && issue.occurrences.every((o) => !o.fix || o.fix.text === fix.text)) return `Đổi thành "${fix.text}"${n > 1 ? ` ở ${n} chỗ` : ''}`;
  return issue.safeFix ? `Sửa giúp tôi${n > 1 ? ` cả ${n} chỗ` : ''}` : 'Áp dụng cách sửa này';
};

export function createQaView({ state, actions }) {
  const v = { sev: 'all', group: 'severity', search: '', open: new Map(), more: new Set(), showIgnored: false };

  /* ---------- lỗi đã bỏ qua (nhớ theo tên card) ---------- */

  const ignoreKey = () => `qa-ignore:${state.card?.data?.name || ''}`;
  let ignored = { key: null, set: new Set() };
  const ignoredSet = () => {
    const key = ignoreKey();
    if (ignored.key !== key) {
      let list = [];
      try {
        list = JSON.parse(localStorage.getItem(key) || '[]');
      } catch {
        /* dữ liệu cũ hỏng → coi như chưa bỏ qua gì */
      }
      ignored = { key, set: new Set(Array.isArray(list) ? list : []) };
    }
    return ignored.set;
  };
  const setIgnored = (id, on) => {
    const set = ignoredSet();
    if (on) set.add(id);
    else set.delete(id);
    try {
      localStorage.setItem(ignoreKey(), JSON.stringify([...set]));
    } catch {
      /* hết chỗ lưu → vẫn có tác dụng trong phiên này */
    }
  };

  /** Lỗi đang tính (đã trừ phần bỏ qua). */
  function summary() {
    const qa = state.lastQa;
    if (!qa) return null;
    const set = ignoredSet();
    const active = qa.issues.filter((i) => !set.has(i.id));
    const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
    for (const i of active) counts[i.severity]++;
    return { qa, active, hidden: qa.issues.filter((i) => set.has(i.id)), counts, safe: active.filter((i) => i.safeFix) };
  }

  /** Mục Worldbook nào có lỗi: id → { severity, issues } */
  function issuesByEntry() {
    const map = new Map();
    for (const i of summary()?.active || []) {
      if (i.severity === 'INFO') continue;
      for (const o of i.occurrences) {
        if (o.target?.type !== 'entry') continue;
        const key = String(o.target.id);
        if (!map.has(key)) map.set(key, { severity: i.severity, list: [] });
        const rec = map.get(key);
        if (SEVERITIES.indexOf(i.severity) < SEVERITIES.indexOf(rec.severity)) rec.severity = i.severity;
        rec.list.push({ issue: i, occ: o });
      }
    }
    return map;
  }

  function verdict(s) {
    if (!s) return { cls: 'run', icon: 'refresh', title: 'Đang kiểm tra…', text: 'Card lớn có thể mất vài giây.' };
    const { counts: c } = s;
    if (c.BLOCKER) return { cls: 'bad', icon: 'alert', title: `${c.BLOCKER} lỗi làm hỏng card`, text: `Có phần của card không chạy được. Sửa các lỗi này trước${c.MAJOR ? `, sau đó tới ${c.MAJOR} lỗi còn lại` : ''}.` };
    if (c.MAJOR) return { cls: 'warn', icon: 'alert', title: `Cần sửa ${c.MAJOR} lỗi`, text: 'Card vẫn chạy, nhưng những chỗ này cho kết quả sai.' };
    const rest = [c.MINOR && `${c.MINOR} điểm nhỏ`, c.INFO && `${c.INFO} gợi ý`].filter(Boolean).join(' và ');
    return { cls: 'ok', icon: 'check-shield', title: 'Card đạt', text: `Không có lỗi cần sửa.${rest ? ` Còn ${rest} để tham khảo.` : ''}` };
  }

  /* ---------- Tổng quan ---------- */

  function renderOverview(el) {
    const { card } = state;
    if (!card) return;
    const d = card.data;
    const s = summary();
    const vd = verdict(s);
    const entries = d.character_book?.entries || [];
    const on = entries.filter((e) => e.enabled);
    const constTokens = on.filter((e) => e.constant).reduce((n, e) => n + estimateTokens(e.content), 0);
    const budget = d.character_book?.token_budget || 0;
    const greetings = [d.first_mes, ...(d.alternate_greetings || [])].filter((g) => String(g || '').trim()).length;
    const top = (s?.active || []).filter((i) => i.severity === 'BLOCKER' || i.severity === 'MAJOR').sort(bySeverity);
    const next = top.length ? top : (s?.active || []).filter((i) => i.severity === 'MINOR');
    const facts = [
      ...(s?.qa.archText || []).map((a) => [a.label, h(a.value)]),
      ['Worldbook', entries.length ? `${entries.length} mục, ${on.length} đang bật` : 'Không có'],
      ['Luôn gửi cho AI', `≈ ${formatNumber(constTokens)} token${budget ? ` <span class="muted">(hạn mức ${formatNumber(budget)})</span>` : ''}`],
      ['Lời mở đầu', greetings ? `${greetings} lời` : 'Chưa có'],
      ['Regex', String((d.extensions?.regex_scripts || []).length)],
      ['Script', actions.scriptStatus() || 'Không có'],
    ];

    el.innerHTML = `
      <header class="ov-head">
        <div class="ov-avatar">${card.avatarUrl ? `<img src="${h(card.avatarUrl)}" alt="" />` : h((d.name || 'ST').slice(0, 2).toUpperCase())}</div>
        <div class="ov-title">
          <h1>${h(d.name || 'Chưa đặt tên')}</h1>
          <p>${[d.creator && `Tác giả ${h(d.creator)}`, d.character_version && `phiên bản ${h(d.character_version)}`, card.fileName && h(card.fileName)].filter(Boolean).join(' · ') || 'Card SillyTavern'}</p>
        </div>
        <button class="btn btn-secondary" data-act="goto" data-tab="preview">${icon('eye')}Xem thử</button>
      </header>

      <section class="verdict verdict-${vd.cls}" aria-live="polite">
        ${icon(vd.icon, `icon-lg${s ? '' : ' spin'}`)}
        <div class="verdict-text"><h2>${vd.title}</h2><p>${vd.text}</p></div>
        <div class="verdict-actions">
          ${s?.safe.length ? `<button class="btn btn-primary" data-act="fix-safe">${icon('wrench')}Sửa nhanh ${s.safe.length} lỗi</button>` : ''}
          ${s?.active.length ? `<button class="btn btn-secondary" data-act="goto" data-tab="qa">Xem tất cả ${icon('arrow')}</button>` : ''}
        </div>
      </section>

      <div class="ov-grid">
        <section class="panel">
          <h2>${top.length ? 'Nên sửa trước' : next.length ? 'Điểm nhỏ còn lại' : 'Việc cần làm'}</h2>
          ${
            next.length
              ? `<ol class="todo">${next
                  .slice(0, 6)
                  .map((i) => `<li><button data-act="open-issue" data-id="${i.id}">${sevPill(i.severity)}<span><strong>${h(i.title)}</strong><small>${h(where(i.location) || i.categoryLabel)}${i.occurrences.length > 1 ? ` và ${i.occurrences.length - 1} chỗ khác` : ''}</small></span>${icon('chevron')}</button></li>`)
                  .join('')}</ol>${next.length > 6 ? `<button class="btn btn-sm btn-ghost" data-act="goto" data-tab="qa">Còn ${next.length - 6} lỗi nữa</button>` : ''}`
              : `<p class="muted">${s ? 'Không còn gì phải sửa. Bạn có thể xem thử rồi xuất card.' : 'Kết quả sẽ hiện ở đây.'}</p>`
          }
        </section>
        <section class="panel">
          <h2>Card này gồm</h2>
          <dl class="facts">${facts.map(([k, val]) => `<div><dt>${k}</dt><dd>${val}</dd></div>`).join('')}</dl>
        </section>
      </div>
      <p class="page-note">App soát file card và chạy thử script trong khung cách ly. Trước khi chia sẻ, vẫn nên mở card trong SillyTavern một lần.</p>`;
  }

  /* ---------- Tab Kiểm tra lỗi ---------- */

  const bySeverity = (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);

  function renderQa(el) {
    if (!state.card) return;
    const s = summary();
    const focus = document.activeElement?.id === 'qa-search' ? document.activeElement.selectionStart : null;
    if (!s) {
      el.innerHTML = `<header class="page-head"><h1>Kiểm tra lỗi</h1></header><p class="muted loading">${icon('refresh', 'spin')} Đang kiểm tra…</p>`;
      return;
    }
    const { counts } = s;
    const vd = verdict(s);
    const chip = (key, label, n, title = '') => `<button class="chip${v.sev === key ? ' active' : ''}" data-act="sev" data-sev="${key}" title="${h(title)}" aria-pressed="${v.sev === key}">${label} <b>${n}</b></button>`;
    const seg = (key, label) => `<button class="seg-btn${v.group === key ? ' active' : ''}" data-act="group" data-group="${key}">${label}</button>`;
    const q = v.search.trim().toLowerCase();
    const shown = s.active.filter((i) => (v.sev === 'all' || i.severity === v.sev) && matches(i, q));

    el.innerHTML = `
      <header class="page-head">
        <div>
          <h1>Kiểm tra lỗi</h1>
          <p class="verdict-line verdict-${vd.cls}">${icon(vd.icon)}<strong>${vd.title}.</strong> <span>${vd.text}</span>${state.qaRunning ? `<span class="muted"> ${icon('refresh', 'spin')} đang kiểm tra lại</span>` : ''}</p>
        </div>
        <div class="page-actions">
          ${s.safe.length ? `<button class="btn btn-primary" data-act="fix-safe" title="Chỉ gồm lỗi có đúng một cách sửa. Có thể hoàn tác.">${icon('wrench')}Sửa nhanh ${s.safe.length} lỗi</button>` : ''}
          <button class="btn btn-secondary" data-act="copy-report" title="Báo cáo theo mẫu Mức độ, Hạng mục, Vị trí, Mô tả, Đề xuất">${icon('copy')}Chép báo cáo</button>
          <button class="btn btn-secondary" data-act="download-report">${icon('download')}Tải .md</button>
          <button class="btn btn-icon btn-secondary" data-act="rerun" title="Kiểm tra lại" aria-label="Kiểm tra lại">${icon('refresh')}</button>
        </div>
      </header>
      <div class="qa-filters">
        <div class="chips">
          ${chip('all', 'Tất cả', s.active.length)}
          ${SEVERITIES.map((k) => chip(k, SEV_NAME[k], counts[k], SEVERITY_INFO[k].hint)).join('')}
        </div>
        <input type="search" id="qa-search" placeholder="Tìm theo tên mục, biến, mô tả" value="${h(v.search)}" aria-label="Tìm trong danh sách lỗi" />
        <div class="segmented" role="group" aria-label="Cách xếp nhóm">${seg('severity', 'Mức độ')}${seg('category', 'Hạng mục')}${seg('place', 'Vị trí')}</div>
      </div>
      <div class="qa-list">${renderGroups(shown, s, q)}</div>
      ${s.hidden.length ? `<section class="qa-ignored"><button class="btn btn-sm btn-ghost" data-act="toggle-ignored">${icon('hide')}${s.hidden.length} lỗi đã bỏ qua ${v.showIgnored ? '— ẩn đi' : '— xem lại'}</button>${v.showIgnored ? s.hidden.map((i) => renderIssue(i, true)).join('') : ''}</section>` : ''}`;

    if (focus !== null) {
      const box = el.querySelector('#qa-search');
      box.focus();
      box.setSelectionRange(focus, focus);
    }
  }

  const matches = (i, q) => !q || [i.title, i.detail, i.suggestion, i.code, ...i.occurrences.map((o) => o.location)].some((t) => String(t || '').toLowerCase().includes(q));

  function renderGroups(shown, s, q) {
    const filtered = v.sev !== 'all' || q;
    if (!shown.length) return `<p class="empty">${filtered ? 'Không có lỗi nào khớp bộ lọc.' : 'Không phát hiện lỗi nào.'}</p>`;
    const section = (title, hint, items) => `<section class="qa-section"><h2>${title}${hint ? ` <span>${h(hint)}</span>` : ''}</h2>${items.map((i) => renderIssue(i)).join('')}</section>`;

    if (v.group === 'category') {
      const clean = [];
      const parts = [];
      for (const c of QA_CATEGORIES) {
        const items = shown.filter((i) => i.category === c.id).sort(bySeverity);
        const label = typeof c.id === 'number' ? `Hạng mục ${c.id}` : c.short;
        if (items.length) parts.push(section(`${label}${typeof c.id === 'number' ? ` · ${c.short}` : ''}`, c.hint, items));
        else if (!filtered && typeof c.id === 'number' && !s.active.some((i) => i.category === c.id)) clean.push(`<li>${icon('check')}<strong>[Hạng mục ${c.id}]</strong> ${h(c.short)}: không phát hiện lỗi.</li>`);
      }
      return parts.join('') + (clean.length ? `<section class="qa-section"><h2>Đã đạt</h2><ul class="qa-clean">${clean.join('')}</ul></section>` : '');
    }

    if (v.group === 'place') {
      const places = new Map();
      for (const i of shown) {
        for (const o of i.occurrences) {
          const key = plain(o.location) || 'Toàn card';
          if (!places.has(key)) places.set(key, new Map());
          const m = places.get(key);
          if (!m.has(i.id)) m.set(i.id, { ...i, occurrences: [] });
          m.get(i.id).occurrences.push(o);
        }
      }
      const rank = (m) => Math.min(...[...m.values()].map((i) => SEVERITIES.indexOf(i.severity)));
      const sorted = [...places].sort((a, b) => rank(a[1]) - rank(b[1]));
      return sorted.slice(0, 80).map(([key, m]) => section(h(where(key)), '', [...m.values()].sort(bySeverity))).join('') + (sorted.length > 80 ? `<p class="muted">Còn ${sorted.length - 80} vị trí nữa. Dùng ô tìm kiếm để lọc.</p>` : '');
    }

    return SEVERITIES.map((sev) => {
      const items = shown.filter((i) => i.severity === sev && i.category !== 'W');
      const style = sev === 'INFO' ? shown.filter((i) => i.category === 'W') : [];
      const out = items.length ? section(SEV_NAME[sev], SEVERITY_INFO[sev].hint, items) : '';
      return out + (style.length ? section('Góp ý văn phong', 'Cách viết giúp nhân vật tự nhiên hơn, không tính là lỗi', style) : '');
    }).join('');
  }

  const isOpen = (i) => v.open.get(i.id) ?? (i.severity === 'BLOCKER' || i.severity === 'MAJOR');

  function renderIssue(i, isIgnored = false) {
    const open = isOpen(i);
    const all = v.more.has(i.id);
    const occ = all ? i.occurrences.slice(0, 200) : i.occurrences.slice(0, OCC_PREVIEW);
    const rest = i.occurrences.length - occ.length;
    const n = i.occurrences.length;
    const fix = i.occurrences.find((o) => o.fix)?.fix;
    return `<article class="issue ${SEV_CLASS[i.severity]}${open ? ' open' : ''}" data-id="${i.id}">
      <button class="issue-head" data-act="toggle" aria-expanded="${open}">
        ${sevPill(i.severity)}
        <span class="issue-title">${h(i.title)}<small>${h(where(i.location))}${n > 1 ? ` và ${n - 1} chỗ khác` : ''}</small></span>
        ${icon('chevron')}
      </button>
      ${
        open
          ? `<div class="issue-body">
        <p>${h(i.detail)}</p>
        ${occ.map((o) => renderOccurrence(i, o)).join('')}
        ${rest > 0 ? `<button class="btn btn-xs btn-ghost" data-act="more">Xem thêm ${rest} chỗ</button>` : ''}
        ${i.suggestion ? `<p class="issue-fix"><strong>Cách sửa</strong>${h(i.suggestion)}</p>` : ''}
        <div class="issue-actions">
          ${fix && !isIgnored ? `<button class="btn btn-sm btn-primary" data-act="fix">${icon('wrench')}${h(fixLabel(i, fix, i.occurrences.filter((o) => o.fix).length))}</button>` : ''}
          ${i.code === 'CJK_CONTENT' || i.code === 'CJK_MINOR' ? `<button class="btn btn-sm btn-secondary" data-act="goto" data-tab="import">${icon('translate')}Dịch bằng từ điển</button>` : ''}
          <button class="btn btn-sm btn-ghost" data-act="${isIgnored ? 'restore' : 'ignore'}">${isIgnored ? 'Tính lại lỗi này' : 'Bỏ qua'}</button>
        </div>
      </div>`
          : ''
      }
    </article>`;
  }

  function renderOccurrence(i, o) {
    const x = o.excerpt;
    const code = x && (x.hit || x.pre) ? `<code class="excerpt"><i>${x.line ?? ''}</i><span>${h(x.pre)}<mark>${h(x.hit)}</mark>${h(x.post)}</span></code>` : '';
    if (!o.target && !code) return '';
    const idx = i.occurrences.indexOf(o);
    return `<button class="occ" data-act="jump" data-occ="${idx}" data-loc="${h(o.location || '')}" ${o.target ? '' : 'disabled'}>
      <span class="occ-loc">${h(where(o.location) || 'Xem')}${o.target ? icon('arrow') : ''}</span>${code}
    </button>`;
  }

  /* ---------- thao tác ---------- */

  function rerender() {
    actions.refresh();
  }

  function onClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id || btn.closest('[data-id]')?.dataset.id;
    const issue = id ? state.lastQa?.issues.find((i) => i.id === id) : null;
    switch (act) {
      case 'goto':
        return actions.goto(btn.dataset.tab);
      case 'open-issue':
        v.sev = 'all';
        v.search = '';
        v.open.set(id, true);
        actions.goto('qa');
        return focusIssue(id);
      case 'fix-safe':
        return actions.fix(summary().safe);
      case 'fix':
        return actions.fix([issue]);
      case 'jump': {
        // ở chế độ xếp theo vị trí, chỉ số được tính lại nên tra theo cả vị trí
        const list = issue.occurrences.filter((o) => (o.location || '') === btn.dataset.loc);
        return actions.jump(list[0] || issue.occurrences[Number(btn.dataset.occ)]);
      }
      case 'ignore':
        setIgnored(id, true);
        actions.toast('Đã bỏ qua lỗi này.', 'info', {
          label: 'Hoàn tác',
          run: () => {
            setIgnored(id, false);
            rerender();
          },
        });
        return rerender();
      case 'restore':
        setIgnored(id, false);
        return rerender();
      case 'toggle':
        v.open.set(id, !isOpen(issue));
        return rerender();
      case 'more':
        v.more.add(id);
        return rerender();
      case 'toggle-ignored':
        v.showIgnored = !v.showIgnored;
        return rerender();
      case 'sev':
        v.sev = v.sev === btn.dataset.sev ? 'all' : btn.dataset.sev;
        return rerender();
      case 'group':
        v.group = btn.dataset.group;
        return rerender();
      case 'rerun':
        return actions.rerun();
      case 'copy-report':
        return actions.copyReport();
      case 'download-report':
        return actions.downloadReport();
      default:
    }
  }

  function focusIssue(id) {
    const el = document.querySelector(`#qa-body [data-id="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.querySelector('.issue-head')?.focus({ preventScroll: true });
  }

  function mount(...els) {
    for (const el of els) {
      el.addEventListener('click', onClick);
      let timer;
      el.addEventListener('input', (e) => {
        if (e.target.id !== 'qa-search') return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          v.search = e.target.value;
          rerender();
        }, 180);
      });
    }
  }

  const reset = () => {
    v.sev = 'all';
    v.search = '';
    v.open.clear();
    v.more.clear();
    v.showIgnored = false;
  };

  return { mount, reset, renderOverview, renderQa, summary, issuesByEntry, sevPill };
}
