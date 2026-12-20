/**
 * Kiểm thử engine preset — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePreset, checkPreset, comparePresets, pairPrompts, normalizePromptName, textSimilarity, diffLines, countUnclosedMacros, isChatCompletionPreset, describeJsonKind } from '../public/js/preset-engine.js';

function makePreset(overrides = {}) {
  const prompts = [
    { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Bạn là người kể chuyện cho {{char}}.' },
    { identifier: 'worldInfoBefore', name: 'World Info (before)', marker: true },
    { identifier: 'charDescription', name: 'Char Description', marker: true },
    { identifier: 'charPersonality', name: 'Char Personality', marker: true },
    { identifier: 'scenario', name: 'Scenario', marker: true },
    { identifier: 'personaDescription', name: 'Persona Description', marker: true },
    { identifier: 'dialogueExamples', name: 'Chat Examples', marker: true },
    { identifier: 'worldInfoAfter', name: 'World Info (after)', marker: true },
    { identifier: 'chatHistory', name: 'Chat History', marker: true },
    { identifier: 'cot', name: 'CoT', role: 'system', content: 'Suy nghĩ từng bước.\nBước 1\nBước 2' },
  ];
  const order = prompts.map((p) => ({ identifier: p.identifier, enabled: true }));
  return {
    temperature: 1,
    top_p: 0.95,
    openai_max_context: 100000,
    openai_max_tokens: 4000,
    prompts,
    prompt_order: [{ character_id: 100001, order }],
    extensions: { regex_scripts: [{ scriptName: 'Ẩn thinking', findRegex: '/<thinking>[\\s\\S]*?<\\/thinking>/g', replaceString: '', placement: [2], markdownOnly: true }] },
    ...overrides,
  };
}

test('recognises presets vs other ST JSON', () => {
  assert.ok(isChatCompletionPreset(makePreset()));
  assert.equal(describeJsonKind({ spec: 'chara_card_v3', data: { name: 'x' } }), 'character card');
  assert.equal(describeJsonKind({ findRegex: '/a/', scriptName: 'r' }), 'regex');
  assert.throws(() => parsePreset({ spec: 'chara_card_v3', data: { name: 'x' } }), /character card/);
});

test('a clean preset passes with prompts after chat history reported as INFO', () => {
  const p = parsePreset(makePreset(), 'clean');
  assert.equal(p.totals.enabled, 10);
  const r = checkPreset(p);
  assert.equal(r.passed, true, JSON.stringify(r.issues));
  assert.ok(r.issues.some((i) => i.code === 'AFTER_HISTORY' && i.severity === 'INFO'));
});

test('flags disabled chat history, missing order entries, bad params, broken regex', () => {
  const json = makePreset({ temperature: 3, openai_max_tokens: 200000 });
  json.prompt_order[0].order.find((o) => o.identifier === 'chatHistory').enabled = false;
  json.prompt_order[0].order.push({ identifier: 'ghost', enabled: true });
  json.extensions.regex_scripts.push({ scriptName: 'Hỏng', findRegex: '/([a-z/g', replaceString: '' });
  const codes = checkPreset(parsePreset(json)).issues.map((i) => i.code);
  for (const c of ['CHAT_HISTORY_OFF', 'ORDER_MISSING', 'TEMP_RANGE', 'TOKENS_GT_CONTEXT', 'REGEX_INVALID']) assert.ok(codes.includes(c), c);
});

test('macro balance handles nesting and multi-line comment macros', () => {
  assert.equal(countUnclosedMacros('{{setvar::a::{{getvar::b}}}}'), 0);
  assert.equal(countUnclosedMacros('{{// ghi chú\n\nnhiều đoạn }} xong'), 0);
  assert.equal(countUnclosedMacros('Xin chào {{user'), 1);
  assert.equal(countUnclosedMacros('<% if (a) { %>{{char}}<% } %>'), 0);
});

test('comparison aligns prompts by identifier and reports content / toggle differences', () => {
  const a = parsePreset(makePreset(), 'A');
  const bJson = makePreset({ temperature: 0.7 });
  bJson.prompts.find((p) => p.identifier === 'cot').content = 'Suy nghĩ từng bước.\nBước 1\nBước 2 (sửa)\nBước 3';
  bJson.prompt_order[0].order.find((o) => o.identifier === 'main').enabled = false;
  bJson.prompts.push({ identifier: 'new_rule', name: 'Luật mới', role: 'system', content: 'Không nịnh user.' });
  bJson.prompt_order[0].order.splice(1, 0, { identifier: 'new_rule', enabled: true });
  const b = parsePreset(bJson, 'B');
  const cmp = comparePresets([a, b]);
  const row = (id) => cmp.prompts.find((r) => r.identifier === id);
  assert.equal(row('cot').differs, true);
  assert.equal(row('cot').cells[1].same, false);
  assert.equal(row('main').differs, true);
  assert.equal(row('main').cells[1].enabled, false);
  assert.equal(row('chatHistory').differs, false);
  assert.equal(row('new_rule').cells[0], null);
  // the new prompt is placed right after the prompt it follows in B
  assert.equal(cmp.prompts[cmp.prompts.findIndex((r) => r.identifier === 'main') + 1].identifier, 'new_rule');
  assert.ok(cmp.settings.find((s) => s.key === 'temperature').differs);
  assert.ok(!cmp.settings.find((s) => s.key === 'top_p').differs);
});

test('diffLines produces a minimal line diff', () => {
  const d = diffLines('a\nb\nc\nd', 'a\nB\nc\nd\ne');
  assert.deepEqual(
    d.map((x) => `${x.type[0]}${x.text}`),
    ['sa', 'db', 'aB', 'sc', 'sd', 'ae']
  );
});

/* ---------- Ghép prompt trái ↔ phải ---------- */

const COT_A = `Trước khi viết, hãy suy nghĩ trong thẻ <thinking>:
1. Tóm tắt diễn biến gần nhất và vị trí của {{char}}.
2. Liệt kê mục tiêu, cảm xúc và bí mật của từng nhân vật đang có mặt.
3. Chọn ba hướng phát triển khả dĩ, loại hướng sáo rỗng.
4. Kiểm tra ngôi kể, thì, giọng văn theo yêu cầu của người dùng.
5. Lên dàn ý đoạn tiếp theo rồi mới viết chính văn.`;
const COT_B = `Trước khi viết, hãy suy nghĩ trong thẻ <think>:
1. Tóm tắt diễn biến gần nhất và vị trí của {{char}}.
2. Liệt kê mục tiêu, cảm xúc và bí mật của từng nhân vật đang có mặt.
3. Chọn hai hướng phát triển khả dĩ, loại hướng sáo rỗng.
4. Kiểm tra ngôi kể, thì, giọng văn theo yêu cầu của người dùng.
5. Lên dàn ý đoạn tiếp theo rồi mới viết chính văn.`;

function presetOf(prompts) {
  return parsePreset({ prompts, prompt_order: [{ character_id: 100001, order: prompts.map((p) => ({ identifier: p.identifier, enabled: p.enabled !== false })) }] }, 'x');
}

test('normalizePromptName bỏ emoji, dấu câu, khoảng trắng', () => {
  assert.equal(normalizePromptName('🧠 CoT — Suy nghĩ!'), normalizePromptName('cot suy nghĩ'));
  assert.notEqual(normalizePromptName('Ngôi thứ nhất'), normalizePromptName('Ngôi thứ hai'));
});

test('pairPrompts: ghép theo identifier, tên giống, nội dung giống dù tên và id khác', () => {
  const A = presetOf([
    { identifier: 'main', name: 'Main', content: 'Bạn là người kể chuyện.' },
    { identifier: 'u-1', name: '🧠 CoT', content: 'Suy nghĩ từng bước.' },
    { identifier: 'u-2', name: 'Chuỗi tư duy chính', content: COT_A },
    { identifier: 'u-3', name: 'Văn phong cổ đại', content: 'Dùng giọng văn cổ phong, câu ngắn, nhiều điển cố.' },
    { identifier: 'chatHistory', name: 'Chat History', marker: true },
  ]);
  const B = presetOf([
    { identifier: 'main', name: 'Main Prompt', content: 'Bạn là người kể chuyện.' },
    { identifier: 'x-9', name: 'CoT', content: 'Suy nghĩ thật kỹ.', enabled: false },
    { identifier: 'x-7', name: '💭 Think mode', content: COT_B },
    { identifier: 'x-8', name: 'Luật NSFW', content: 'Miêu tả trực tiếp, không né tránh, giữ nhịp chậm của cảnh.' },
    { identifier: 'chatHistory', name: 'Chat History', marker: true },
  ]);
  const rows = pairPrompts(A, B);
  const byA = (id) => rows.find((r) => r.a?.identifier === id);
  assert.equal(byA('main').match, 'id');
  assert.equal(byA('main').differs, false);
  assert.equal(byA('u-1').match, 'name');
  assert.equal(byA('u-1').b.identifier, 'x-9');
  assert.equal(byA('u-1').differs, true);
  assert.equal(byA('u-2').match, 'content');
  assert.equal(byA('u-2').b.identifier, 'x-7');
  assert.ok(byA('u-2').score > 0.5);
  // hai prompt khác chủ đề không bị ghép chỉ vì dùng chung chữ tiếng Việt thông dụng
  assert.equal(byA('u-3').b, null);
  const onlyB = rows.find((r) => r.b?.identifier === 'x-8');
  assert.equal(onlyB.a, null);
  // prompt chỉ có bên phải đứng sau prompt đứng trước nó bên phải
  assert.equal(rows[rows.indexOf(onlyB) - 1].b?.identifier, 'x-7');
  assert.equal(byA('chatHistory').match, 'id');
});

test('pairPrompts: ghép tay ưu tiên, ép không ghép thì không tự ghép lại', () => {
  const A = presetOf([
    { identifier: 'a1', name: 'CoT', content: COT_A },
    { identifier: 'a2', name: 'Khác', content: 'Một prompt khác hẳn về nội dung.' },
  ]);
  const B = presetOf([
    { identifier: 'b1', name: 'Think', content: COT_B },
    { identifier: 'b2', name: 'Phụ', content: 'Nội dung phụ.' },
  ]);
  assert.equal(pairPrompts(A, B).find((r) => r.a?.identifier === 'a1').b.identifier, 'b1');
  const manual = pairPrompts(A, B, { links: [['a1', 'b2']] });
  const r1 = manual.find((r) => r.a?.identifier === 'a1');
  assert.equal(r1.b.identifier, 'b2');
  assert.equal(r1.match, 'manual');
  assert.ok(manual.some((r) => r.b?.identifier === 'b1' && !r.a));
  const none = pairPrompts(A, B, { noneA: ['a1'], noneB: ['b1'] });
  assert.equal(none.find((r) => r.a?.identifier === 'a1').b, null);
  // id không còn tồn tại thì bỏ qua
  assert.doesNotThrow(() => pairPrompts(A, B, { links: [['zzz', 'b1']] }));
});

test('textSimilarity', () => {
  assert.equal(textSimilarity('a b c', 'a b c'), 1);
  assert.ok(textSimilarity(COT_A, COT_B) > 0.7);
  assert.ok(textSimilarity(COT_A, 'Miêu tả trực tiếp, không né tránh.') < 0.1);
});
