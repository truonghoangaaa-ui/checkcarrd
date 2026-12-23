/**
 * Nhập nội dung truyện (dán từ clipboard sau khi dùng script lấy text chương, hoặc mở file .txt)
 * → tách chương → tạo entry Worldbook.
 */
import { normalizeEntry } from './card-parser.js';
import { estimateTokens } from './utils.js';

const CN_NUM = '0-9０-９零〇一二三四五六七八九十百千万两';
/** Dòng tiêu đề chương: 第12章 …, Chương 12: …, Chapter 12 …, Hồi 3 …, 卷一 … */
export const CHAPTER_HEADING_RE = new RegExp(
  String.raw`^[ \t　]*(?:第[${CN_NUM}]+[章节節回卷集部篇]|(?:Chương|Chuong|Hồi|Quyển|Chapter|Ch\.)[ \t]*[0-9IVXLC]+\b|卷[${CN_NUM}]+)[^\n]{0,80}$`,
  'gimu'
);

/** Cả chuỗi là một tiêu đề chương (dùng cho tiêu đề và link lấy từ trang web). */
export const isChapterHeading = (s) => String(s || '').trim().replace(CHAPTER_HEADING_RE, '') === '' && Boolean(String(s || '').trim());

/** Dọn rác thường gặp khi copy từ trang đọc truyện. */
export function cleanStoryText(text) {
  return String(text || '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[​-‍⁠]/g, '')
    .replace(/[ \t　]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Tách chương. Không có tiêu đề nào → chia theo độ dài (maxChars) tại ranh giới đoạn văn.
 * @returns {{ index: number, title: string, body: string, chars: number, tokens: number }[]}
 */
export function splitChapters(text, { maxChars = 6000, fallbackTitle = 'Phần' } = {}) {
  const src = cleanStoryText(text);
  if (!src) return [];
  const heads = [...src.matchAll(CHAPTER_HEADING_RE)];
  const chapters = [];
  if (heads.length) {
    const pre = src.slice(0, heads[0].index).trim();
    if (pre) chapters.push({ title: 'Mở đầu', body: pre });
    heads.forEach((m, i) => {
      const start = m.index + m[0].length;
      const end = i + 1 < heads.length ? heads[i + 1].index : src.length;
      chapters.push({ title: m[0].trim(), body: src.slice(start, end).trim() });
    });
  } else {
    const paras = src.split(/\n\s*\n|\n/);
    let buf = '';
    const flush = () => {
      if (buf.trim()) chapters.push({ title: `${fallbackTitle} ${chapters.length + 1}`, body: buf.trim() });
      buf = '';
    };
    for (const p of paras) {
      if (buf && buf.length + p.length > maxChars) flush();
      buf += (buf ? '\n' : '') + p;
    }
    flush();
  }
  return chapters
    .filter((c) => c.body || c.title)
    .map((c, index) => ({ index, ...c, chars: c.body.length, tokens: estimateTokens(c.body) }));
}

/**
 * Tạo entry từ các chương đã chọn.
 * mode: 'per_chapter' (mỗi chương 1 entry) | 'single' (gộp 1 entry)
 * Entry mặc định TẮT (enabled: false) để làm tư liệu cho getwi()/bật tay — tránh bơm cả truyện vào prompt.
 */
export function buildStoryEntries(chapters, existingEntries = [], {
  mode = 'per_chapter',
  prefix = '[Nguyên tác]',
  storyTitle = '',
  enabled = false,
  constant = false,
  transform = (s) => s,
  keysFromTitle = true,
  order = 100,
} = {}) {
  const ids = existingEntries.map((e) => Number(e.id)).filter(Number.isFinite);
  let nextId = (ids.length ? Math.max(...ids) : -1) + 1;
  const takenComments = new Set(existingEntries.map((e) => e.comment));
  const uniqueComment = (c) => {
    let out = c;
    let n = 2;
    while (takenComments.has(out)) out = `${c} (${n++})`;
    takenComments.add(out);
    return out;
  };
  const head = [prefix, storyTitle].filter(Boolean).join(' ');
  const make = (comment, content, keys) =>
    normalizeEntry({ id: nextId++, comment: uniqueComment(comment), content, keys, enabled, constant, insertion_order: order, selective: true }, 0);

  if (mode === 'single') {
    const content = chapters.map((c) => `## ${transform(c.title)}\n${transform(c.body)}`).join('\n\n');
    return [make(`${head} Toàn văn (${chapters.length} chương)`.trim(), content, storyTitle ? [storyTitle] : [])];
  }
  return chapters.map((c) => {
    const title = transform(c.title);
    const keys = keysFromTitle ? [title.replace(/^[\s:：·.-]+|[\s:：·.-]+$/g, '')].filter(Boolean) : [];
    return make(`${head} ${title}`.trim(), transform(c.body), keys);
  });
}
