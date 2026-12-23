/**
 * Trang "Dịch, nhập truyện", phần truyện: lấy chương từ link, nội dung dán hoặc file .txt → danh sách chương → đọc.
 * Không cần mở card; chỉ nút "Thêm vào Worldbook" mới cần.
 */
import { escapeHtml, formatNumber, estimateTokens, downloadTextFile } from './utils.js';
import { icon, toast } from './ui.js';
import { splitChapters } from './story-import.js';
import { decodePage, readPage } from './page-text.js';
import { countCjk } from './translator.js';
import { saveStory, loadStory } from './dict-store.js';

const MAX_LINKS = 30; // số chương lấy trong một lần bấm
const MAX_PARTS = 10; // một chương bị chia thành nhiều trang
const PAUSE_MS = 700; // nghỉ giữa hai lần tải để không dồn dập vào trang truyện

const LINK_ERRORS = {
  BAD_URL: 'Link không đúng hoặc không phải trang web công khai.',
  BLOCKED: 'Trang này chặn tải tự động hoặc cần đăng nhập.',
  NOT_FOUND: 'Trang này không tồn tại (404).',
  NOT_TEXT: 'Link này không phải trang chữ (ảnh, file nén…).',
  TOO_BIG: 'Trang này quá lớn (trên 3 MB).',
  TIMEOUT: 'Trang này phản hồi quá lâu.',
  UNREACHABLE: 'Không kết nối được tới trang này.',
  UPSTREAM: 'Trang này đang báo lỗi.',
  RATE_LIMIT: 'Bạn lấy hơi nhanh, đợi khoảng một phút rồi thử lại.',
  EMPTY: 'Không thấy nội dung truyện trong trang này (có thể trang chỉ hiện chữ sau khi chạy script).',
  NO_API: 'Bản app này chưa có phần lấy truyện từ link.',
};
/** Những lỗi mà mở trang rồi chép tay sẽ giải quyết được. */
const COPY_HELPS = new Set(['BLOCKED', 'EMPTY', 'TIMEOUT', 'UNREACHABLE', 'UPSTREAM', 'TOO_BIG']);
const linkError = (code) => Object.assign(new Error(LINK_ERRORS[code] || LINK_ERRORS.UPSTREAM), { code });

/** Nội dung ô nhập chỉ gồm link → danh sách link; còn lại trả về null (là nội dung truyện). */
export function parseLinks(text) {
  const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
  const isLink = (p) => /^https?:\/\/\S+$/i.test(p) || /^[\w-]+(\.[\w-]+)+\/\S*$/.test(p);
  if (!parts.length || !parts.every(isLink)) return null;
  return [...new Set(parts.map((p) => (/^https?:/i.test(p) ? p : `https://${p}`)))];
}

async function downloadPage(url) {
  const res = await fetch(`/api/fetch-page?url=${encodeURIComponent(url)}`, { headers: { 'x-card-studio': '1' } }).catch(() => {
    throw linkError('UNREACHABLE');
  });
  if (!res.ok) throw linkError((await res.json().catch(() => ({}))).code || (res.status === 404 ? 'NO_API' : 'UPSTREAM'));
  const pageUrl = res.headers.get('x-page-url');
  if (!pageUrl) throw linkError('NO_API');
  const type = res.headers.get('x-page-type') || '';
  return { url: pageUrl, type, text: decodePage(new Uint8Array(await res.arrayBuffer()), type) };
}

/** Tải một link: trả về trang mục lục, hoặc các chương (thường là một) đã ghép đủ phần. */
export async function loadLink(url, { pause = PAUSE_MS } = {}) {
  const page = await downloadPage(url);
  if (/^\s*text\/plain/i.test(page.type)) return { kind: 'text', text: page.text };
  const parse = (p, first) => readPage(new DOMParser().parseFromString(p.text, 'text/html'), p.url, first);
  const info = parse(page);
  if (info.kind === 'toc') return { ...info, url: page.url };
  if (info.kind === 'empty') throw linkError('EMPTY');
  const seen = new Set([page.url]);
  let { body, nextUrl, morePart } = info;
  while (morePart && !seen.has(morePart) && seen.size < MAX_PARTS) {
    seen.add(morePart);
    await new Promise((r) => setTimeout(r, pause));
    const part = await downloadPage(morePart);
    const more = parse(part, page.url);
    body += `\n${more.body}`;
    ({ nextUrl, morePart } = more);
  }
  return { kind: 'chapter', title: info.title, story: info.story, body, url: page.url, nextUrl };
}

/**
 * @param {{ root: HTMLElement, translator: object, ensureDictionaries: () => Promise, hasCard: () => boolean,
 *           addToWorldbook: (chapters: object[], opts: object) => void, showDictionaries: () => void }} deps
 */
export function createStoryView({ root, translator, ensureDictionaries, hasCard, addToWorldbook, showDictionaries }) {
  const $ = (sel) => root.querySelector(sel);
  const st = { chapters: [], toc: null, reading: null, last: null, useVi: true, mode: 'vi', size: 17 };
  let nextId = 1;
  let job = null; // { done, total, stop }
  let loaded = null;
  let ready = false; // đã nạp danh sách lưu lần trước — chưa nạp xong thì không ghi đè
  let tocSearch = '';
  let autoName = '';

  /* ---------- Dữ liệu ---------- */

  const byId = (id) => st.chapters.find((c) => c.id === Number(id));
  const picked = () => st.chapters.filter((c) => !c.off);
  const isForeign = (c) => (c.cjk ??= countCjk(c.title + c.body)) > 0;

  /** Dịch từng dòng để bản gốc và bản dịch luôn khớp đoạn; nhớ lại cho tới khi đổi từ điển. */
  function viOf(c) {
    if (!isForeign(c) || !translator.ready) return { title: c.title, lines: c.body.split('\n') };
    const sig = translator.layers.map((l) => `${l.name}:${l.map.size}`).join('|');
    if (c.vi?.sig !== sig) Object.defineProperty(c, 'vi', { value: { sig, title: translator.convert(c.title).text, lines: c.body.split('\n').map((l) => translator.convert(l).text) }, configurable: true });
    return c.vi;
  }
  const titleOf = (c) => (st.useVi ? viOf(c).title : c.title);
  const textOf = (c) => (st.useVi ? { title: viOf(c).title, body: viOf(c).lines.join('\n') } : { title: c.title, body: c.body });

  function persist() {
    if (!ready) return;
    const chapters = st.chapters.map(({ id, title, body, url, nextUrl, off }) => ({ id, title, body, url, nextUrl, off }));
    saveStory({ chapters, toc: st.toc, last: st.last, useVi: st.useVi, mode: st.mode, size: st.size }).catch(() => {});
  }

  /** Chỗ chèn một chương: đúng thứ tự trong mục lục đang mở, không có trong mục lục thì cuối danh sách. */
  function placeInToc(url) {
    const order = new Map((st.toc?.chapters || []).map((c, i) => [c.url, i]));
    if (!order.has(url)) return st.chapters.length;
    const later = st.chapters.findIndex((c) => order.get(c.url) > order.get(url));
    return later < 0 ? st.chapters.length : later;
  }

  /** Thêm chương vào danh sách; chương lấy từ link đã có thì thay nội dung. */
  function addChapters(list, after = null) {
    const added = [];
    for (const c of list) {
      const old = c.url && st.chapters.find((x) => x.url === c.url);
      if (old) {
        Object.assign(old, { title: c.title, body: c.body, nextUrl: c.nextUrl, cjk: undefined });
        delete old.vi;
        added.push(old);
        continue;
      }
      const item = { id: nextId++, title: c.title, body: c.body, url: c.url || null, nextUrl: c.nextUrl || null, off: false };
      const at = after ? st.chapters.indexOf(after) + 1 : placeInToc(item.url);
      st.chapters.splice(at, 0, item);
      if (after) after = item;
      added.push(item);
    }
    persist();
    return added;
  }

  /* ---------- Lấy truyện ---------- */

  function setStatus(html, kind = '') {
    const el = $('#story-status');
    el.className = `story-status ${kind}`;
    el.innerHTML = html;
  }

  function reportLinkError(err, url) {
    const site = /^https?:/i.test(url) ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Mở trang</a>` : '';
    setStatus(`${escapeHtml(err.code ? err.message : `Lỗi khi đọc trang: ${err.message}`)}${COPY_HELPS.has(err.code) ? ` ${site}, chép nội dung rồi dán vào ô trên.` : ''}`, 'is-err');
  }

  /** Tải lần lượt các link. Dừng ở lỗi đầu tiên, giữ những chương đã lấy được. */
  async function loadLinks(urls, { open = false, after = null } = {}) {
    if (job) return [];
    const list = urls.slice(0, MAX_LINKS);
    job = { stop: false };
    const got = [];
    let failed = false;
    root.classList.add('is-loading');
    for (const [i, url] of list.entries()) {
      setStatus(`${icon('refresh', 'spin')} Đang lấy ${list.length > 1 ? `${i + 1}/${list.length}` : 'trang'}… ${list.length > 1 ? '<button class="btn btn-xs btn-secondary" data-story="stop">Dừng</button>' : ''}`);
      try {
        const page = await loadLink(url);
        if (page.kind === 'toc') {
          st.toc = { title: page.title, url: page.url, chapters: page.chapters, nextUrl: page.nextUrl };
          tocSearch = '';
          if (page.story) fillStoryName(page.story);
        } else {
          const items = page.kind === 'text' ? splitChapters(page.text, { maxChars: maxChars() }) : [page];
          if (page.story) fillStoryName(page.story);
          const added = addChapters(items, after);
          after = after && added.at(-1);
          got.push(...added);
        }
      } catch (err) {
        failed = true;
        reportLinkError(err, url);
        break;
      }
      if (job.stop) break;
      if (i + 1 < list.length) await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
    job = null;
    root.classList.remove('is-loading');
    persist();
    if (!failed) {
      const left = urls.length - list.length;
      setStatus(got.length ? `Đã lấy ${got.length} chương.${left > 0 ? ` Mỗi lần lấy tối đa ${MAX_LINKS} chương, còn ${left} link chưa lấy.` : ''}` : st.toc ? 'Đây là trang mục lục. Chọn chương để đọc ở dưới.' : '');
    }
    if (open && got.length) openChapter(got[0].id);
    else render();
    return got;
  }

  const maxChars = () => Math.max(500, Number($('#story-maxchars').value) || 6000);
  function fillStoryName(raw) {
    const box = $('#story-title');
    const name = st.useVi && translator.ready ? translator.convert(raw).text : raw;
    if (!box.value.trim() || box.value === autoName) box.value = autoName = name;
  }

  function addText(text) {
    const found = splitChapters(text, { maxChars: maxChars() });
    if (!found.length) {
      setStatus('Chưa có nội dung nào để lấy.', 'is-err');
      return;
    }
    addChapters(found);
    setStatus(`Đã thêm ${found.length} ${found.length > 1 ? 'chương hoặc phần' : 'phần'}.`);
    render();
  }

  async function takeInput() {
    const box = $('#story-input');
    const text = box.value;
    const links = parseLinks(text);
    if (!links) {
      addText(text);
      if (text.trim()) box.value = '';
      return;
    }
    if (job) return;
    await loadLinks(links, { open: links.length === 1 });
    if (!$('#story-status').classList.contains('is-err')) box.value = '';
  }

  async function addFiles(files) {
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }));
    const parts = [];
    for (const f of sorted) parts.push(decodePage(new Uint8Array(await f.arrayBuffer())));
    addText(parts.join('\n\n'));
  }

  /* ---------- Vẽ: mục lục, danh sách chương ---------- */

  function renderToc() {
    const el = $('#story-toc');
    const toc = st.toc;
    el.hidden = !toc;
    if (!toc) return;
    const have = new Set(st.chapters.map((c) => c.url));
    const q = tocSearch.trim().toLowerCase();
    const nameOf = (c) => (st.useVi && translator.ready ? translator.convert(c.title).text : c.title);
    const rows = toc.chapters
      .map((c, i) => ({ c, i, label: nameOf(c) }))
      .filter((r) => !q || r.label.toLowerCase().includes(q) || r.c.title.toLowerCase().includes(q))
      .map(({ c, i, label }) => `<button type="button" class="story-link ${have.has(c.url) ? 'is-have' : ''}" data-story="toc-open" data-i="${i}"><span>${i + 1}</span>${escapeHtml(label)}${have.has(c.url) ? '<small>đã lấy</small>' : ''}</button>`)
      .join('');
    const first = Math.max(0, toc.chapters.findIndex((c) => !have.has(c.url)));
    el.innerHTML = `<div class="section-head"><div><h3>Mục lục: ${escapeHtml(st.useVi && translator.ready ? translator.convert(toc.title).text : toc.title)}</h3><p class="hint-text">${formatNumber(toc.chapters.length)} chương trong trang này. Bấm một chương để đọc.</p></div>
        <button class="btn btn-sm btn-secondary" data-story="toc-close">Đóng mục lục</button></div>
      <div class="toolbar-group story-tools">
        <input type="search" class="qa-search" id="story-toc-search" placeholder="Tìm chương…" value="${escapeHtml(tocSearch)}" />
        <span class="story-range">Lấy từ chương thứ <input type="number" id="story-from" min="1" max="${toc.chapters.length}" value="${first + 1}" aria-label="Từ chương thứ" /> đến <input type="number" id="story-to" min="1" max="${toc.chapters.length}" value="${Math.min(toc.chapters.length, first + 10)}" aria-label="Đến chương thứ" />
        <button class="btn btn-sm btn-secondary" data-story="toc-range">Lấy</button></span>
        ${toc.nextUrl ? '<button class="btn btn-sm btn-secondary" data-story="toc-next">Trang mục lục sau</button>' : ''}
      </div>
      <div class="story-toc-list" data-keep>${rows || '<p class="hint-text">Không có chương nào khớp.</p>'}</div>`;
  }

  function renderShelf() {
    const el = $('#story-shelf');
    const list = st.chapters;
    el.hidden = !list.length;
    $('#btn-story-add').disabled = !hasCard() || !picked().length;
    $('#story-need-card').hidden = hasCard();
    if (!list.length) return;
    const n = picked().length;
    const last = byId(st.last);
    const tokens = picked().reduce((sum, c) => sum + estimateTokens(c.body), 0);
    el.innerHTML = `<div class="section-head"><div><h3>Các chương đã lấy (${formatNumber(list.length)})</h3><p class="hint-text">Bấm một chương để đọc. Danh sách được lưu trong trình duyệt này.</p></div>
        ${last ? `<button class="btn btn-sm btn-accent" data-story="open" data-id="${last.id}">Đọc tiếp: ${escapeHtml(titleOf(last).slice(0, 40))}</button>` : ''}</div>
      <div class="toolbar-group story-tools">
        <label class="check-inline"><input type="checkbox" data-story="pick-all" ${n === list.length ? 'checked' : ''}/> Chọn tất cả</label>
        <span class="hint-text">Đang chọn ${formatNumber(n)} chương, ≈${formatNumber(tokens)} tokens</span>
        <label class="check-inline" title="Tắt để chép, tải và thêm vào Worldbook bằng bản gốc"><input type="checkbox" data-story="use-vi" ${st.useVi ? 'checked' : ''}/> Dùng bản dịch</label>
        <button class="btn btn-sm btn-secondary" data-story="copy" ${n ? '' : 'disabled'}>${icon('copy')}Chép</button>
        <button class="btn btn-sm btn-secondary" data-story="save" ${n ? '' : 'disabled'}>${icon('download')}Tải .txt</button>
        <button class="btn btn-sm btn-ghost" data-story="clear">${icon('trash')}Xóa hết</button>
      </div>
      <div class="story-list" data-keep>${list
        .map(
          (c) => `<div class="story-item ${c.id === st.last ? 'is-last' : ''}"><input type="checkbox" data-story="pick" data-id="${c.id}" ${c.off ? '' : 'checked'} aria-label="Chọn chương này" />
            <button type="button" class="story-open" data-story="open" data-id="${c.id}"><strong>${escapeHtml(titleOf(c))}</strong><span>${formatNumber(c.body.length)} ký tự</span></button>
            <button class="btn btn-icon btn-xs btn-ghost" data-story="drop" data-id="${c.id}" title="Bỏ chương này" aria-label="Bỏ chương này">${icon('x')}</button></div>`,
        )
        .join('')}</div>`;
  }

  /* ---------- Vẽ: chỗ đọc ---------- */

  function renderReader() {
    const el = $('#story-reader');
    const c = byId(st.reading);
    root.classList.toggle('is-reading', Boolean(c));
    el.hidden = !c;
    if (!c) return;
    const at = st.chapters.indexOf(c);
    const foreign = isForeign(c);
    const mode = foreign ? st.mode : 'raw';
    const vi = viOf(c);
    const raw = c.body.split('\n');
    const p = (t) => (t.trim() ? `<p>${escapeHtml(t)}</p>` : '');
    const text =
      mode === 'both'
        ? `<div class="story-both">${raw.map((l, i) => (l.trim() ? `<p lang="zh">${escapeHtml(l)}</p><p>${escapeHtml(vi.lines[i])}</p>` : '')).join('')}</div>`
        : (mode === 'vi' ? vi.lines : raw).map(p).join('');
    const next = st.chapters[at + 1];
    const canNext = Boolean(next || c.nextUrl);
    const nextLabel = c.nextUrl && !st.chapters.some((x) => x.url === c.nextUrl) ? 'Lấy chương sau' : 'Chương sau';
    const onlySounds = foreign && mode !== 'raw' && !translator.layers.some((l) => l.kind === 'vietphrase');
    const modes = [['vi', 'Bản dịch'], ['raw', 'Bản gốc'], ['both', 'Song song']];
    el.innerHTML = `<div class="story-bar">
        <button class="btn btn-sm btn-secondary" data-story="back" title="Về danh sách (Esc)">← Danh sách</button>
        <button class="btn btn-sm btn-secondary" data-story="prev" title="Chương trước (←)" ${at > 0 ? '' : 'disabled'}>‹<span class="duo-word"> Trước</span></button>
        <span class="duo-pos">${at + 1} / ${st.chapters.length}</span>
        <button class="btn btn-sm btn-secondary" data-story="next" title="${nextLabel} (→)" ${canNext ? '' : 'disabled'}><span class="duo-word">Sau </span>›</button>
        <span class="story-bar-end">${foreign ? `<span class="segmented" role="group" aria-label="Cách đọc">${modes.map(([m, l]) => `<button type="button" class="seg-btn ${mode === m ? 'active' : ''}" data-story="mode" data-v="${m}" aria-pressed="${mode === m}">${l}</button>`).join('')}</span>` : ''}
          <button class="btn btn-sm btn-secondary" data-story="size" data-v="-1" title="Chữ nhỏ hơn" aria-label="Chữ nhỏ hơn">A−</button><button class="btn btn-sm btn-secondary" data-story="size" data-v="1" title="Chữ to hơn" aria-label="Chữ to hơn">A+</button>
          <button class="btn btn-sm btn-secondary" data-story="copy-one" title="Chép chương này" aria-label="Chép chương này">${icon('copy')}<span class="duo-word">Chép</span></button></span>
      </div>
      <article class="story-text ${mode === 'both' ? 'is-both' : ''}" style="font-size:${st.size}px">
        <h2>${escapeHtml(mode === 'raw' ? c.title : vi.title)}</h2>
        ${onlySounds ? '<p class="story-note">App mới chỉ có bảng phiên âm nên bản dịch là âm Hán-Việt. <button class="btn btn-xs btn-secondary" data-story="dict">Nạp VietPhrase</button> để câu văn dễ đọc hơn.</p>' : ''}
        ${text || '<p class="hint-text">Chương này không có nội dung.</p>'}
      </article>
      <div class="story-foot"><button class="btn btn-accent" data-story="next" ${canNext ? '' : 'disabled'}>${canNext ? `${nextLabel} ›` : 'Đã hết chương'}</button>
        ${c.url ? `<a class="hint-text" href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer">Nguồn: ${escapeHtml(new URL(c.url).hostname)}</a>` : ''}</div>`;
  }

  function render() {
    // giữ vị trí cuộn của danh sách khi vẽ lại
    const keep = [...root.querySelectorAll('[data-keep]')].map((e) => [e.className, e.scrollTop]);
    renderToc();
    renderShelf();
    renderReader();
    for (const [cls, top] of keep) {
      const e = root.querySelector(`[data-keep].${cls}`);
      if (e) e.scrollTop = top;
    }
  }

  const scrollTop = () => {
    root.closest('.qa-container').scrollTop = 0;
  };

  function openChapter(id) {
    if (!byId(id)) return;
    st.reading = st.last = Number(id);
    persist();
    render();
    scrollTop();
  }

  function closeReader() {
    st.reading = null;
    render();
    root.querySelector('.story-item.is-last')?.scrollIntoView({ block: 'center' });
  }

  async function step(dir) {
    const c = byId(st.reading);
    if (!c || job) return;
    const near = st.chapters[st.chapters.indexOf(c) + dir];
    if (dir < 0) return near && openChapter(near.id);
    // có link chương sau thì theo link, tránh nhảy sang chương không liền kề trong danh sách
    const known = c.nextUrl && st.chapters.find((x) => x.url === c.nextUrl);
    if (known || (!c.nextUrl && near)) return openChapter((known || near).id);
    if (!c.nextUrl) return;
    root.querySelectorAll('[data-story="next"]').forEach((b) => {
      b.disabled = true;
      if (b.classList.contains('btn-accent')) b.innerHTML = `${icon('refresh', 'spin')} Đang lấy chương sau…`;
    });
    const before = st.toc;
    const [got] = await loadLinks([c.nextUrl], { after: c });
    if (st.reading !== c.id) return;
    if (got) return openChapter(got.id);
    if (st.toc !== before) {
      // chương cuối: nhiều trang trỏ "chương sau" về mục lục
      st.toc = before;
      c.nextUrl = null;
      persist();
      render();
      toast('Đã tới chương mới nhất.');
    } else toast($('#story-status').textContent, 'err');
  }

  /* ---------- Xuất ---------- */

  const joinText = (list) => list.map(textOf).map((c) => `${c.title}\n\n${c.body}`).join('\n\n\n');
  const copy = (text, msg) => navigator.clipboard.writeText(text).then(() => toast(msg, 'ok'), () => toast('Trình duyệt không cho chép tự động.', 'err'));

  const actions = {
    stop: () => job && (job.stop = true),
    open: (el) => openChapter(el.dataset.id),
    drop: (el) => {
      st.chapters = st.chapters.filter((c) => c.id !== Number(el.dataset.id));
      persist();
      render();
    },
    clear: () => {
      if (job) return;
      const old = { chapters: st.chapters, toc: st.toc, last: st.last };
      Object.assign(st, { chapters: [], toc: null, last: null, reading: null });
      persist();
      setStatus('');
      if ($('#story-title').value === autoName) $('#story-title').value = '';
      render();
      toast('Đã xóa danh sách chương.', 'info', {
        label: 'Hoàn tác',
        run: () => {
          st.chapters = [...old.chapters, ...st.chapters];
          st.toc ||= old.toc;
          st.last ??= old.last;
          persist();
          render();
        },
      });
    },
    copy: () => copy(joinText(picked()), `Đã chép ${picked().length} chương.`),
    save: () => {
      const name = ($('#story-title').value.trim() || 'truyen').replace(/[\\/:*?"<>|]+/g, ' ').trim();
      downloadTextFile(`${name}.txt`, joinText(picked()), 'text/plain;charset=utf-8');
    },
    'copy-one': () => {
      const c = byId(st.reading);
      const vi = viOf(c);
      copy(st.mode === 'raw' || !isForeign(c) ? `${c.title}\n\n${c.body}` : `${vi.title}\n\n${vi.lines.join('\n')}`, 'Đã chép chương này.');
    },
    back: closeReader,
    prev: () => step(-1),
    next: () => step(1),
    mode: (el) => {
      st.mode = el.dataset.v;
      persist();
      render();
    },
    size: (el) => {
      st.size = Math.min(28, Math.max(13, st.size + Number(el.dataset.v)));
      persist();
      $('.story-text').style.fontSize = `${st.size}px`;
    },
    dict: () => {
      closeReader();
      showDictionaries();
    },
    'toc-open': (el) => {
      const { url } = st.toc.chapters[Number(el.dataset.i)];
      const have = st.chapters.find((c) => c.url === url);
      if (have) openChapter(have.id);
      else loadLinks([url], { open: true });
    },
    'toc-range': () => {
      const total = st.toc.chapters.length;
      const [a, b] = ['#story-from', '#story-to'].map((s) => Math.min(total, Math.max(1, Number($(s).value) || 1)));
      const have = new Set(st.chapters.map((c) => c.url));
      const urls = st.toc.chapters.slice(Math.min(a, b) - 1, Math.max(a, b)).map((c) => c.url).filter((u) => !have.has(u));
      if (urls.length) loadLinks(urls);
      else toast('Các chương này đã lấy rồi.');
    },
    'toc-next': () => loadLinks([st.toc.nextUrl]),
    'toc-close': () => {
      st.toc = null;
      persist();
      render();
    },
  };

  /* ---------- Sự kiện ---------- */

  root.addEventListener('click', (e) => {
    const el = e.target.closest('button[data-story]');
    if (el && root.contains(el)) actions[el.dataset.story]?.(el);
  });
  root.addEventListener('change', (e) => {
    const { story, id } = e.target.dataset;
    if (story === 'pick') byId(id).off = !e.target.checked;
    else if (story === 'pick-all') st.chapters.forEach((c) => (c.off = !e.target.checked));
    else if (story === 'use-vi') st.useVi = e.target.checked;
    else return;
    persist();
    render();
  });
  root.addEventListener('input', (e) => {
    if (e.target.id !== 'story-toc-search') return;
    tocSearch = e.target.value;
    renderToc();
    const box = $('#story-toc-search');
    box.focus();
    box.setSelectionRange(tocSearch.length, tocSearch.length);
  });
  $('#btn-story-take').addEventListener('click', takeInput);
  $('#story-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && parseLinks(e.target.value)) {
      e.preventDefault();
      takeInput();
    }
  });
  $('#btn-story-paste').addEventListener('click', async () => {
    const text = await navigator.clipboard.readText().catch(() => null);
    if (text === null) {
      toast('Trình duyệt chặn đọc bộ nhớ tạm. Hãy bấm vào ô rồi nhấn Ctrl+V.', 'err');
      $('#story-input').focus();
    } else if (!text.trim()) toast('Bộ nhớ tạm đang trống.', 'err');
    else {
      $('#story-input').value = text;
      takeInput();
    }
  });
  $('#story-file').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) await addFiles(files);
  });
  $('#btn-story-add').addEventListener('click', () => {
    if (!hasCard() || !picked().length) return;
    addToWorldbook(picked().map(textOf), {
      storyTitle: $('#story-title').value.trim(),
      prefix: $('#story-prefix').value.trim(),
      mode: $('#story-mode').value,
      enabled: $('#story-enabled').checked,
    });
  });
  // ←/→ đổi chương, Esc về danh sách
  document.addEventListener('keydown', (e) => {
    if (!st.reading || !root.offsetParent || e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.('input, textarea, select')) return;
    if (e.key === 'Escape') closeReader();
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') step(e.key === 'ArrowRight' ? 1 : -1);
    else return;
    e.preventDefault();
  });

  /** Mở trang: nạp danh sách đã lưu (một lần) và từ điển, rồi vẽ. */
  function show() {
    loaded ||= loadStory().then((saved) => {
      if (saved) {
        const early = st.chapters; // chương vừa thêm trong lúc chờ nạp
        nextId = Math.max(nextId, ...saved.chapters.map((c) => c.id + 1));
        early.forEach((c) => (c.id = nextId++));
        Object.assign(st, { useVi: saved.useVi, mode: saved.mode, size: saved.size, toc: st.toc || saved.toc, last: saved.last, chapters: [...saved.chapters, ...early] });
      }
      ready = true;
      if (st.chapters.length) persist();
      render();
    });
    ensureDictionaries().then(render);
    render();
  }

  return { show, render, addFiles };
}
