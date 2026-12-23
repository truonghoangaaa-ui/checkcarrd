/**
 * Lấy chữ của chương truyện, mục lục và link chương sau từ một trang web đã tải.
 * Chỉ dùng phần DOM tối thiểu (childNodes, nodeType, nodeName, getAttribute, nodeValue) nên thử được bằng Node.
 */
import { isChapterHeading } from './story-import.js';

/* ---------- Bảng mã ---------- */

const decodeAs = (bytes, charset) => {
  try {
    return new TextDecoder(/^(gb2312|gbk|x-gbk|gb_2312.*)$/i.test(charset) ? 'gb18030' : charset).decode(bytes);
  } catch {
    return null;
  }
};
const brokenChars = (s) => (s === null ? Infinity : (s.match(/\ufffd/g) || []).length);

/** Giải mã trang theo header, thẻ meta, rồi thử GB18030 nếu ra nhiều ký tự hỏng (hay gặp ở trang Trung Quốc). */
export function decodePage(bytes, contentType = '') {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeAs(bytes, 'utf-16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeAs(bytes, 'utf-16be');
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const declared = /charset=["']?\s*([\w-]+)/i.exec(contentType)?.[1] || /<meta[^>]+charset=["']?\s*([\w-]+)/i.exec(head)?.[1] || 'utf-8';
  const text = decodeAs(bytes, declared) ?? decodeAs(bytes, 'utf-8');
  if (brokenChars(text) < 5) return text;
  const others = ['utf-8', 'gb18030', 'big5'].map((c) => decodeAs(bytes, c));
  return others.reduce((best, t) => (brokenChars(t) < brokenChars(best) ? t : best), text);
}

/* ---------- Duyệt cây ---------- */

const words = (s) => new Set(s.toUpperCase().split(' '));
const SKIP = words('head script style noscript iframe object svg canvas template button select textarea input nav footer aside ins video audio');
const BLOCK = words('address article blockquote center dd div dl dt fieldset figure form h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table tbody td tr ul');
const JUNK_NAME = /(^|\s)(comments?|sidebar|footer|breadcrumbs?|related|recommend\w*|share|social|adv?|ads|advert\w*|banner|popup|modal|menu|navbar|pagination|rating|copyright)(\s|$)/i;
const CONTENT_NAME = /(^|\s)(content|chapter content|chaptercontent|chapter c|chapter body|read content|readcontent|htmlcontent|booktxt|txtnav|nr1|entry content|post content|article content|article body|noi dung|noidung)(\s|$)/i;

const name = (n) => n.nodeName.toUpperCase();
const attr = (n, a) => (n.getAttribute ? n.getAttribute(a) : null) || '';
const labels = (n) => `${attr(n, 'id')} ${attr(n, 'class')}`.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
const isHidden = (n) => attr(n, 'aria-hidden') === 'true' || (n.getAttribute && n.getAttribute('hidden') !== null) || /display:\s*none|visibility:\s*hidden|font-size:\s*0(?![.\d])/i.test(attr(n, 'style'));

function* walk(node) {
  for (const c of node.childNodes) {
    if (c.nodeType !== 1) continue;
    yield c;
    yield* walk(c);
  }
}

const squeeze = (s) => s.replace(/[\s\u00a0\u3000\u200b-\u200d\ufeff]+/g, ' ').trim();
function textOf(n) {
  if (n.nodeType === 3) return n.nodeValue;
  if (n.nodeType !== 1 || SKIP.has(name(n))) return '';
  return [...n.childNodes].map(textOf).join('');
}

/* ---------- Tìm khối nội dung ---------- */

/** Đo từng khối: `flow` là lượng chữ nằm trực tiếp trong khối đó (không tính chữ của link). */
function measure(node, strict, found) {
  const own = { total: 0, link: 0, flow: 0, leaf: true };
  for (const c of node.childNodes) {
    if (c.nodeType === 3) {
      const n = squeeze(c.nodeValue).length;
      own.total += n;
      own.flow += n;
      continue;
    }
    if (c.nodeType !== 1 || SKIP.has(name(c)) || isHidden(c) || (strict && JUNK_NAME.test(labels(c)))) continue;
    const m = measure(c, strict, found);
    const link = name(c) === 'A' ? m.total : m.link;
    own.total += m.total;
    own.link += link;
    const block = BLOCK.has(name(c));
    if (block) own.leaf = false;
    // đoạn văn (<p>, <div> không chứa khối nào khác) và chữ in đậm, nghiêng… đều thuộc về khối cha
    if (!block || m.leaf) own.flow += Math.max(0, m.total - link);
  }
  if (BLOCK.has(name(node)) || name(node) === 'BODY') found.push({ node, ...own, score: own.flow * (CONTENT_NAME.test(labels(node)) ? 1.6 : 1) });
  return own;
}

function findContent(root, strict) {
  const found = [];
  measure(root, strict, found);
  let best = found.reduce((a, b) => (b.score > (a?.score ?? 0) ? b : a), null);
  // chương bị chia thành nhiều khối anh em: lấy khối cha chứa hết
  while (best?.node.parentNode) {
    const up = found.find((f) => f.node === best.node.parentNode);
    if (!up || up.link > 0.15 * up.total || up.total - best.total < 0.3 * best.total) break;
    best = up;
  }
  return best;
}

/** Dòng điều hướng, mời tải app… lẫn trong nội dung. Chỉ xét dòng ngắn đứng riêng. */
const JUNK_LINE = new RegExp(
  [
    String.raw`^[\s«»<>‹›|←→-]*(chương|chap|trang)\s+(trước|sau|tiếp|tiếp theo|kế tiếp)[\s«»<>‹›|←→-]*$`,
    String.raw`^(mục lục|danh sách chương|báo lỗi( chương)?|đánh dấu|quảng cáo|bình luận(\s*\(\d+\))?)$`,
    String.raw`^(previous|next)( chapter| page)?$|^table of contents$`,
    '^(上一[章页頁节]|下一[章页頁节]|返回(目录|书页)|(章节)?目[录錄]|加入书[签架]|投推荐票|章节(错误|报错).*)$',
    '^[（(]?本章(未完|完).*$|请收藏|最快更新|手机用户请|点击下一页继续',
  ].join('|'),
  'i',
);

function linesOf(node, strict, out = ['']) {
  for (const c of node.childNodes) {
    if (c.nodeType === 3) out[out.length - 1] += c.nodeValue.replace(/\s+/g, ' ');
    if (c.nodeType !== 1 || SKIP.has(name(c)) || isHidden(c) || (strict && JUNK_NAME.test(labels(c)))) continue;
    if (name(c) === 'BR') out.push('');
    else if (BLOCK.has(name(c))) {
      out.push('');
      linesOf(c, strict, out);
      out.push('');
    } else linesOf(c, strict, out);
  }
  return out;
}

const cleanLines = (lines) => lines.map(squeeze).filter((l) => l && !(l.length <= 60 && JUNK_LINE.test(l)));

/* ---------- Tiêu đề, link ---------- */

const NEXT_CHAPTER = /^[\s«»<>‹›|←→-]*(chương|chap|chapter)\s*(sau|tiếp|tiếp theo|kế|kế tiếp)|^next chapter|^下一[章节]|^后一章/i;
const NEXT_PAGE = /^(trang (sau|tiếp|kế)|tiếp|tiếp theo|sau|next( page)?|下一[页頁]|[›»>]+)[\s›»>→]*$/i;

function headingOf(root, docTitle) {
  const heads = [];
  for (const n of walk(root)) {
    const isHead = /^H[1-4]$/.test(name(n)) || (/(^|\s)(chapter )?title(\s|$)/i.test(labels(n)) && [...n.childNodes].every((c) => !BLOCK.has(name(c))));
    const t = isHead ? squeeze(textOf(n)) : '';
    if (t && t.length <= 120) heads.push({ t, top: name(n) === 'H1' });
  }
  const parts = String(docTitle || '').split(/\s*[|–—_»]\s*|\s+-\s+/).map(squeeze).filter(Boolean);
  const inside = (t) => /(?:^|[\s:,(\[])((?:chương|hồi|chapter)\s*\d+\b.*|第[\d零〇一二三四五六七八九十百千万两]+[章节節回].*)$/i.exec(t)?.[1];
  const chapter = heads.find((h) => isChapterHeading(h.t))?.t || parts.find(isChapterHeading) || heads.map((h) => inside(h.t)).find(Boolean) || '';
  const h1 = heads.find((h) => h.top && h.t !== chapter)?.t || '';
  return { chapter, story: h1, fallback: h1 || heads[0]?.t || parts[0] || '' };
}

const PART_LINK = /^(trang (sau|tiếp|kế)( theo)?|next page|下一[页頁])[\s›»>→]*$/i;
/** `next` là phần sau của chương `first`: /12.html → /12_2.html, /12/2, /12.html?page=2 (khác với /13.html là chương mới). */
function isPartOf(first, next) {
  const [a, b] = [new URL(first), new URL(next)];
  const cut = (p) => p.replace(/\/$/, '').replace(/\.\w+$/, '');
  if (cut(a.pathname) === cut(b.pathname)) return /[?&]p(age)?=\d+/i.test(b.search);
  return cut(b.pathname).startsWith(cut(a.pathname)) && /^[_/-]\d{1,2}$/.test(cut(b.pathname).slice(cut(a.pathname).length));
}

const chapterNo = (t) => Number(/\d+/.exec(t)?.[0] ?? NaN);

/**
 * @param {Document|object} doc cây DOM của trang (gốc có <body>)
 * @param {string} pageUrl địa chỉ cuối cùng của trang
 * @param {string} firstUrl trang đầu của chương, khi đang đọc tiếp phần sau của một chương bị chia trang
 * @returns {{ kind: 'chapter'|'toc'|'empty', title: string, story: string, body: string, chapters: {title:string,url:string}[], nextUrl: string|null, morePart: string|null }}
 *   nextUrl: chương sau (hoặc trang mục lục sau); morePart: phần còn lại của chính chương này
 */
export function readPage(doc, pageUrl, firstUrl = pageUrl) {
  const here = new URL(pageUrl);
  let body = null;
  let docTitle = '';
  let bookName = '';
  for (const n of walk(doc)) {
    if (name(n) === 'BODY') body ||= n;
    else if (name(n) === 'TITLE') docTitle ||= textOf(n) || [...n.childNodes].map((c) => c.nodeValue).join('');
    else if (name(n) === 'META' && /^og:novel:book_name$/i.test(attr(n, 'property'))) bookName = attr(n, 'content');
  }
  const root = body || doc;

  const links = [];
  for (const n of walk(root)) {
    if (name(n) !== 'A') continue;
    const href = attr(n, 'href');
    if (!href || /^(#|javascript:|mailto:)/i.test(href)) continue;
    let url;
    try {
      url = new URL(href, here);
    } catch {
      continue;
    }
    url.hash = '';
    if (!/^https?:$/.test(url.protocol) || url.hostname !== here.hostname || url.href === here.href) continue;
    links.push({ url: url.href, text: squeeze(textOf(n)), title: squeeze(attr(n, 'title')), rel: attr(n, 'rel'), labels: labels(n) });
  }

  // mục lục: khối "chương mới nhất" hay nằm trên đầu nên link trùng thì giữ lần xuất hiện sau
  const toc = new Map();
  for (const l of links) {
    const title = isChapterHeading(l.text) ? l.text : isChapterHeading(l.title) ? l.title : '';
    if (!title || NEXT_CHAPTER.test(l.text)) continue;
    toc.delete(l.url);
    toc.set(l.url, title);
  }
  let chapters = [...toc].map(([url, title]) => ({ title, url }));
  if (chapters.length > 1 && chapterNo(chapters[0].title) > chapterNo(chapters.at(-1).title)) chapters = chapters.reverse();

  const nextChapter = links.find((l) => NEXT_CHAPTER.test(l.text) || NEXT_CHAPTER.test(l.title)) || links.find((l) => /(^|\s)next (chap\w*|url)(\s|$)/i.test(l.labels));
  const nextPage = links.find((l) => NEXT_PAGE.test(l.text)) || links.find((l) => /(^|\s)next(\s|$)/i.test(l.rel));
  const morePart = links.find((l) => PART_LINK.test(l.text) && isPartOf(firstUrl, l.url))?.url || null;

  const head = headingOf(root, docTitle);
  let strict = true;
  let best = findContent(root, true);
  if (!best || best.flow < 200) {
    const loose = findContent(root, false);
    if ((loose?.flow ?? 0) > 2 * (best?.flow ?? 0)) [best, strict] = [loose, false];
  }
  const lines = best ? cleanLines(linesOf(best.node, strict)) : [];
  const title = head.chapter || head.fallback;
  while (lines.length && (lines[0] === title || lines[0] === head.story)) lines.shift();
  const text = lines.join('\n');
  const story = squeeze(bookName) || (head.chapter ? head.story : '');

  if (chapters.length >= 5 && !head.chapter && text.length < 4000) {
    return { kind: 'toc', title: squeeze(bookName) || head.fallback, story: squeeze(bookName) || head.fallback, body: '', chapters, nextUrl: nextPage?.url || null, morePart: null };
  }
  const kind = text.length >= 80 ? 'chapter' : 'empty';
  return { kind, title, story, body: text, chapters, nextUrl: nextChapter?.url || (morePart ? null : nextPage?.url) || null, morePart };
}
