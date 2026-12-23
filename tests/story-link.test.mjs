/**
 * Kiểm thử lấy truyện từ link: máy chủ tải hộ (src/fetch-page.js) và lọc chữ (public/js/page-text.js) — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkTarget, handleFetchPage, MAX_BYTES } from '../src/fetch-page.js';
import { decodePage, readPage } from '../public/js/page-text.js';
import { isChapterHeading } from '../public/js/story-import.js';
import { parseHtml } from './helpers/mini-dom.mjs';

const ask = (url, init = {}) => new Request(`https://app.example.com/api/fetch-page?url=${encodeURIComponent(url)}`, { headers: { 'x-card-studio': '1', 'user-agent': 'UA', cookie: 'secret=1' }, ...init });
const html = (body, headers = {}) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
const codeOf = async (res) => (await res.json()).code;

test('only public http(s) pages on normal hosts are accepted', () => {
  assert.equal(checkTarget('https://truyen.example.com/a/chuong-1#x').href, 'https://truyen.example.com/a/chuong-1');
  const bad = ['', 'abc', 'ftp://a.com/', 'file:///etc/passwd', 'http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://169.254.169.254/latest', 'http://router.local/', 'http://db.internal/', 'https://u:p@a.com/', 'https://a.com:8080/', 'http://intranet/', 'https://app.example.com/x'];
  for (const u of bad) assert.throws(() => checkTarget(u, 'app.example.com'), { code: 'BAD_URL' }, u);
});

test('fetch endpoint: returns raw bytes, never as a page of the app, and sends no cookies', async () => {
  let seen;
  const res = await handleFetchPage(ask('https://a.com/1'), {}, async (url, init) => {
    seen = { url, headers: init.headers };
    return html('<p>xin chào</p>');
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.match(res.headers.get('content-security-policy'), /sandbox/);
  assert.equal(res.headers.get('x-page-url'), 'https://a.com/1');
  assert.equal(await res.text(), '<p>xin chào</p>');
  assert.deepEqual(Object.keys(seen.headers).sort(), ['accept', 'accept-language', 'user-agent']);
});

test('fetch endpoint: refuses other sites, other methods and too many calls', async () => {
  const never = async () => assert.fail('không được tải');
  assert.equal(await codeOf(await handleFetchPage(new Request('https://app.example.com/api/fetch-page?url=https://a.com/'), {}, never)), 'NOT_ALLOWED');
  assert.equal(await codeOf(await handleFetchPage(ask('https://a.com/', { method: 'POST', headers: { 'x-card-studio': '1' } }), {}, never)), 'BAD_METHOD');
  assert.equal(await codeOf(await handleFetchPage(ask('https://a.com/'), { FETCH_LIMIT: { limit: async () => ({ success: false }) } }, never)), 'RATE_LIMIT');
});

test('fetch endpoint: every redirect hop is checked again', async () => {
  const hop = (to) => async (url) => (url === 'https://a.com/1' ? new Response(null, { status: 302, headers: { location: to } }) : html('ok'));
  assert.equal((await handleFetchPage(ask('https://a.com/1'), {}, hop('/2'))).headers.get('x-page-url'), 'https://a.com/2');
  assert.equal(await codeOf(await handleFetchPage(ask('https://a.com/1'), {}, hop('http://127.0.0.1/admin'))), 'BAD_URL');
  assert.equal(await codeOf(await handleFetchPage(ask('https://a.com/1'), {}, async () => new Response(null, { status: 302, headers: { location: 'https://a.com/1' } }))), 'UPSTREAM');
});

test('fetch endpoint: explains blocked, missing, binary, oversized and dead pages', async () => {
  const run = async (fetcher) => codeOf(await handleFetchPage(ask('https://a.com/1'), {}, fetcher));
  assert.equal(await run(async () => new Response('x', { status: 403 })), 'BLOCKED');
  assert.equal(await run(async () => new Response('x', { status: 404 })), 'NOT_FOUND');
  assert.equal(await run(async () => new Response('x', { headers: { 'content-type': 'image/png' } })), 'NOT_TEXT');
  assert.equal(await run(async () => html(new Uint8Array(MAX_BYTES + 1))), 'TOO_BIG');
  assert.equal(await run(async () => { throw new TypeError('dns'); }), 'UNREACHABLE');
  assert.equal(await run(async () => { throw new DOMException('t', 'TimeoutError'); }), 'TIMEOUT');
});

test('decodePage: header, meta tag, and pages that lie about their charset', () => {
  const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
  const ascii = (s) => new TextEncoder().encode(s);
  const join = (...a) => new Uint8Array(a.flatMap((x) => [...x]));
  assert.equal(decodePage(gbk, 'text/html; charset=gbk'), '中文');
  assert.ok(decodePage(join(ascii('<meta charset="gb2312">'), gbk)).endsWith('中文'));
  assert.ok(decodePage(join(ascii('<meta charset=utf-8>'), ...Array(5).fill(gbk))).includes('中文中文'));
  assert.equal(decodePage(ascii('tiếng Việt')), 'tiếng Việt');
  assert.equal(decodePage(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65])).replace('\ufeff', ''), '中文');
});

const page = (body, title = '') => parseHtml(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`);
const para = (i) => `Đoạn văn số ${i} kể tiếp chuyện của nhân vật chính, dài vừa đủ để giống một đoạn trong chương truyện thật.`;

test('readPage: Vietnamese chapter keeps paragraphs, drops navigation, comments and hidden text', () => {
  const r = readPage(
    page(
      `<nav><a href="/">Trang chủ</a></nav><h1><a href="/truyen-a">Truyện A</a></h1><h2>Chương 12: Gió nổi</h2>
       <div><a href="/truyen-a/chuong-11">Chương trước</a> <a href="/truyen-a/chuong-13">Chương tiếp</a></div>
       <div id="chapter-c"><p>Chương 12: Gió nổi</p>${[1, 2, 3, 4].map((i) => `<p>${para(i)}</p>`).join('')}<p style="display:none">chữ ẩn</p><p style="font-size:0">chữ ẩn</p><p style="font-size:0.9em">Hắn nói: &quot;Đi&nbsp;thôi&quot;.</p><p>Chương sau »</p></div>
       <div class="comments"><p>${'bình luận rất dài '.repeat(60)}</p></div>`,
      'Truyện A - Chương 12: Gió nổi',
    ),
    'https://a.com/truyen-a/chuong-12',
  );
  assert.equal(r.kind, 'chapter');
  assert.equal(r.title, 'Chương 12: Gió nổi');
  assert.equal(r.story, 'Truyện A');
  assert.deepEqual(r.body.split('\n'), [para(1), para(2), para(3), para(4), 'Hắn nói: "Đi thôi".']);
  assert.equal(r.nextUrl, 'https://a.com/truyen-a/chuong-13');
});

test('readPage: Chinese chapter with <br> lines, split over several pages', () => {
  const line = '他抬头看了一眼远处的山，心里想着昨天晚上发生的那件事情，久久没有说话。';
  const first = readPage(page(`<h1>第十二章 风起</h1><div id="content">${`　　${line}<br><br>`.repeat(6)}（本章未完，请翻页）</div><a href="/book/11.html">上一章</a><a href="/book/">目录</a><a href="/book/12_2.html">下一页</a>`, '第十二章 风起_某书'), 'https://b.com/book/12.html');
  assert.equal(first.title, '第十二章 风起');
  assert.deepEqual(first.body.split('\n'), Array(6).fill(line));
  assert.equal(first.morePart, 'https://b.com/book/12_2.html');
  assert.equal(first.nextUrl, null);
  const second = readPage(page(`<h1>第十二章 风起</h1><div id="content">${`${line}<br>`.repeat(4)}</div><a href="/book/13.html">下一章</a>`), 'https://b.com/book/12_2.html', 'https://b.com/book/12.html');
  assert.equal(second.morePart, null);
  assert.equal(second.nextUrl, 'https://b.com/book/13.html');
});

test('readPage: "trang sau" that points to a new chapter is not merged into this one', () => {
  const r = readPage(page(`<h1>Chương 1</h1><div>${`<p>${para(1)}</p>`.repeat(4)}</div><a href="/t/chuong-2">Trang sau</a>`), 'https://a.com/t/chuong-1');
  assert.equal(r.morePart, null);
  assert.equal(r.nextUrl, 'https://a.com/t/chuong-2');
});

test('readPage: table of contents, newest-first blocks and foreign links are sorted out', () => {
  const li = (i) => `<li><a href="/t/chuong-${i}">Chương ${i}: Tên ${i}</a></li>`;
  const all = Array.from({ length: 12 }, (_, i) => i + 1);
  const r = readPage(page(`<h1>Truyện A</h1><p>${para(1)}</p><ul>${[12, 11].map(li).join('')}</ul><ul>${all.map(li).join('')}<li><a href="https://ads.com/chuong-1">Chương 1</a></li></ul><a href="/t?trang=2">Trang tiếp</a>`), 'https://a.com/t');
  assert.equal(r.kind, 'toc');
  assert.equal(r.title, 'Truyện A');
  assert.deepEqual(r.chapters.map((c) => c.url), all.map((i) => `https://a.com/t/chuong-${i}`));
  assert.equal(r.nextUrl, 'https://a.com/t?trang=2');
  const newestFirst = readPage(page(`<h1>B</h1>${[...all].reverse().map(li).join('')}`), 'https://a.com/t');
  assert.equal(newestFirst.chapters[0].title, 'Chương 1: Tên 1');
});

test('readPage: a page without story text is reported as empty', () => {
  assert.equal(readPage(page('<div id="app"></div><script>var x = "rất nhiều chữ ".repeat(99)</script>'), 'https://a.com/x').kind, 'empty');
  assert.ok(isChapterHeading('Chương 5: Đi') && isChapterHeading('第五章') && !isChapterHeading('Đọc từ đầu') && !isChapterHeading(''));
});
