/**
 * Kiểm thử engine preset — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePreset, checkPreset, comparePresets, diffLines, countUnclosedMacros, isChatCompletionPreset, describeJsonKind } from '../public/js/preset-engine.js';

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
