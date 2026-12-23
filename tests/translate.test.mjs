/**
 * Kiểm thử bộ dịch từ điển, dịch card và nhập truyện — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { Translator, parseDictionary, countCjk } from '../public/js/translator.js';
import { planCardTranslation, applyCardTranslation, translateProse, collectProtectedTerms } from '../public/js/card-translate.js';
import { splitChapters, buildStoryEntries } from '../public/js/story-import.js';
import { normalizeCardData } from '../public/js/card-parser.js';
import { runFullQaAudit } from '../public/js/qa-engine.js';

function makeTranslator() {
  const t = new Translator();
  t.addDictionary('pa', readFileSync(new URL('../public/dict/phienam.txt', import.meta.url), 'utf8'), 'phienam');
  t.addDictionary('vp', '你好=xin chào\n世界=thế giới\n我们=chúng ta', 'vietphrase');
  t.addDictionary('names', '李素=Lý Tố', 'names');
  return t;
}

test('parseDictionary: BOM, spaces around "=", alternatives, comments', () => {
  const d = parseDictionary('﻿# ghi chú\n你 = nhĩ/ngươi\n好=hảo|tốt\nabc=bỏ qua\n\n');
  assert.equal(d.size, 2);
  assert.equal(d.map.get('你'), 'nhĩ');
  assert.equal(d.map.get('好'), 'hảo');
});

test('priority Names > VietPhrase > Phiên âm, longest match, punctuation and capitalisation', () => {
  const t = makeTranslator();
  assert.equal(t.convert('你好，世界！').text, 'Xin chào, thế giới!');
  assert.equal(t.convert('李素说：「我们走吧。」').text, 'Lý Tố thuyết: "Chúng ta tẩu ba."');
  assert.equal(t.convert('Cấp độ：５级').text, 'Cấp độ: 5 cấp');
  assert.equal(t.convert('“你好！”李素说：“世界。”').text, '“Xin chào!” Lý Tố thuyết: “Thế giới.”');
  assert.equal(t.convert('李素“世界”我们').text, 'Lý Tố “thế giới” chúng ta');
});

test('only CJK runs change; Latin/Vietnamese text and macros keep their spacing', () => {
  const t = makeTranslator();
  assert.equal(t.convert('Nhân vật 李素 đến').text, 'Nhân vật Lý Tố đến');
  assert.equal(t.convert('{{user}}你好').text, '{{user}} xin chào');
  assert.equal(t.convert('không có chữ Hán').text, 'không có chữ Hán');
});

test('protected terms stay verbatim', () => {
  const t = makeTranslator();
  assert.equal(t.convert('李素与王五', { protectedTerms: new Set(['王五']) }).text, 'Lý Tố dữ 王五');
});

test('translateProse leaves EJS, macros, HTML tags/attributes and code fences untouched', () => {
  const t = makeTranslator();
  const src = '<% if (getvar("stat_data.状态") === "战斗") { %>你好<% } %> <div title="世界">世界</div> {{getvar::世界}}\n```json\n{"世界": 1}\n```';
  const out = translateProse(src, t, new Set());
  assert.match(out, /<% if \(getvar\("stat_data\.状态"\) === "战斗"\) \{ %>/);
  assert.match(out, /<div title="世界">/);
  assert.match(out, /\{\{getvar::世界\}\}/);
  assert.match(out, /\{"世界": 1\}/);
  assert.match(out, /%>xin chào<%/i);
  assert.match(out, />thế giới</i);
});

function cjkCard() {
  return normalizeCardData({
    spec: 'chara_card_v3',
    data: {
      name: '天元',
      first_mes: '你好，世界。',
      alternate_greetings: ['我们走吧'],
      extensions: { world: 'B', tavern_helper: { scripts: [{ id: 's', name: 'Schema', content: "registerMvuSchema(z.object({ 状态: z.enum(['战斗','休息']) }));" }] } },
      character_book: {
        name: 'B',
        entries: [
          { id: 1, comment: '[initvar]', content: '状态: 休息', enabled: false, keys: [] },
          { id: 2, comment: '地点', content: '天元城很大。当前状态：<%= getvar("stat_data.状态") %>，处于休息。', enabled: true, keys: ['天元城'] },
          { id: 3, comment: 'Router', content: "@@generate_before\n@@always_enabled\n<%- await getwi('地点') %>", enabled: true, keys: [] },
        ],
      },
    },
  });
}

test('collectProtectedTerms: schema keys, enum values, initvar keys, entry comments', () => {
  const terms = collectProtectedTerms(cjkCard());
  for (const t of ['状态', '战斗', '休息', '地点']) assert.ok(terms.has(t), t);
});

test('planCardTranslation + apply: translates prose, keeps code/vars/comments, adds keys, QA stays clean', () => {
  const card = cjkCard();
  const qaBefore = runFullQaAudit(card);
  const plan = planCardTranslation(card, makeTranslator());
  const ids = plan.items.map((i) => i.id);
  assert.ok(ids.includes('meta:first_mes'));
  assert.ok(!ids.includes('meta:name'.replace('name', 'x')));
  assert.ok(!ids.some((id) => id.startsWith('entry:1:')), '[initvar] must be skipped');
  assert.ok(!ids.some((id) => id.endsWith(':comment')), 'comments off by default');
  assert.equal(plan.items.find((i) => i.id === 'meta:name').defaultOn, false);

  const n = applyCardTranslation(card, plan.items);
  assert.ok(n >= 3);
  const d = card.data;
  assert.equal(d.name, '天元', 'name not changed by default');
  assert.equal(d.first_mes, 'Xin chào, thế giới.');
  const e2 = d.character_book.entries.find((e) => e.id === 2);
  assert.match(e2.content, /getvar\("stat_data\.状态"\)/);
  assert.match(e2.content, /休息/, 'enum value kept');
  assert.equal(countCjk(e2.content.replace(/<%[\s\S]*?%>/g, '').replace(/休息|状态/g, '')), 0, e2.content);
  assert.match(e2.content, /, xử vu 休息\./, 'no capital after comma next to EJS');
  assert.deepEqual(e2.keys.slice(0, 1), ['天元城']);
  assert.ok(e2.keys.length === 2);
  assert.equal(e2.comment, '地点');
  assert.equal(d.character_book.entries.find((e) => e.id === 1).content, '状态: 休息');

  const qaAfter = runFullQaAudit(card);
  for (const cat of [2, 3, 4, 5, 6]) {
    assert.equal(qaAfter.issues.filter((i) => i.category === cat).length, qaBefore.issues.filter((i) => i.category === cat).length, `QA ${cat} unchanged`);
  }
});

test('splitChapters: Chinese/Vietnamese/English headings, preface, size fallback', () => {
  const ch = splitChapters('Lời tựa\n\n第一章 风起\nA\n\n\n\n第二章　云涌\nB\nChương 3: Gió\nC\nChapter 4\nD');
  assert.deepEqual(ch.map((c) => c.title), ['Mở đầu', '第一章 风起', '第二章　云涌', 'Chương 3: Gió', 'Chapter 4']);
  assert.deepEqual(ch.map((c) => c.body), ['Lời tựa', 'A', 'B', 'C', 'D']);
  const parts = splitChapters('x'.repeat(400) + '\n' + 'y'.repeat(400) + '\n' + 'z'.repeat(400), { maxChars: 500 });
  assert.equal(parts.length, 3);
});

test('buildStoryEntries: new unique ids/comments, disabled by default, single mode, transform', () => {
  const ch = splitChapters('第一章 风起\n他走了。\n第二章 云涌\n她来了。');
  const existing = [{ id: 7, comment: '[Nguyên tác] 第一章 风起' }];
  const t = makeTranslator();
  const es = buildStoryEntries(ch, existing, { transform: (s) => t.convert(s).text });
  assert.deepEqual(es.map((e) => e.id), [8, 9]);
  assert.ok(es.every((e) => e.enabled === false));
  assert.equal(countCjk(es.map((e) => e.content + e.comment).join('')), 0);
  const raw = buildStoryEntries(ch, existing);
  assert.equal(raw[0].comment, '[Nguyên tác] 第一章 风起 (2)');
  const single = buildStoryEntries(ch, [], { mode: 'single', storyTitle: 'Truyện' });
  assert.equal(single.length, 1);
  assert.match(single[0].content, /## 第二章 云涌\n她来了。/);
});
