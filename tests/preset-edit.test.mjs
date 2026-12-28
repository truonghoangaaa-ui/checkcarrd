/**
 * Kiểm thử chép prompt giữa hai preset — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePreset, pairPrompts } from '../public/js/preset-engine.js';
import { copyPrompts, planPromptCopy } from '../public/js/preset-edit.js';

const make = (prompts, extra = {}) =>
  parsePreset({
    temperature: 1,
    prompts: prompts.map(([identifier, name, content, , more]) => ({ identifier, name, role: 'system', content, ...more })),
    prompt_order: [
      { character_id: 100000, order: [{ identifier: 'main', enabled: true }] },
      { character_id: 100001, order: prompts.map(([identifier, , , off]) => ({ identifier, enabled: !off })) },
    ],
    ...extra,
  });
const orderIds = (json) => json.prompt_order[1].order.map((o) => o.identifier);
const find = (json, id) => json.prompts.find((p) => p.identifier === id);

const A = make([
  ['main', 'Main', 'câu mở đầu bên trái'],
  ['modA1', 'Mod mở đầu', 'alpha beta gamma', false, { injection_position: 1, injection_depth: 2, la: { x: 1 } }],
  ['modA2', 'Mod kết thúc', 'delta epsilon zeta', true],
  ['chatHistory', 'Chat History', '', false, { marker: true, system_prompt: true }],
  ['modA3', 'Sau lịch sử', 'eta theta iota'],
]);
const B = make([
  ['main', 'Main', 'câu mở đầu bên phải', true, { system_prompt: true }],
  ['b1', 'Riêng phải', 'kappa lambda mu'],
  ['chatHistory', 'Chat History', '', false, { marker: true, system_prompt: true }],
  ['b2', 'Cuối', 'nu xi omicron'],
]);
const run = (ids, opts = {}, [a, b] = [A, B]) => copyPrompts({ rows: pairPrompts(a, b, opts.manual), from: 'a', source: a, target: b, ids, newId: () => 'new-id', ...opts });

test('a new prompt is inserted where it was dropped, with all fields and its on/off state', () => {
  const before = JSON.stringify(B.raw);
  const { json, done } = run(['modA1'], { anchor: { id: 'b2', after: false } });
  assert.deepEqual(orderIds(json), ['main', 'b1', 'chatHistory', 'modA1', 'b2']);
  assert.deepEqual(find(json, 'modA1'), A.prompts.get('modA1'));
  assert.deepEqual(done, [{ id: 'modA1', name: 'Mod mở đầu', to: 'modA1', replaced: false }]);
  assert.deepEqual(json.prompt_order[0], B.raw.prompt_order[0]);
  assert.equal(JSON.stringify(B.raw), before, 'preset đích gốc không bị sửa');
  assert.notEqual(find(json, 'modA1').la, A.prompts.get('modA1').la, 'không dùng chung đối tượng với preset nguồn');
});

test('without a drop position prompts keep their neighbours; several keep their order', () => {
  const { json } = run(['modA3', 'modA2', 'modA1']);
  assert.deepEqual(orderIds(json), ['main', 'modA1', 'modA2', 'b1', 'chatHistory', 'modA3', 'b2']);
  assert.equal(json.prompt_order[1].order.find((o) => o.identifier === 'modA2').enabled, false);
  assert.deepEqual(orderIds(run(['modA2', 'modA1'], { anchor: { id: 'b1', after: true } }).json), ['main', 'b1', 'modA1', 'modA2', 'chatHistory', 'b2']);
});

test('a prompt that already has a counterpart overwrites it in place', () => {
  const { json, done } = run(['main'], { anchor: { id: 'b2', after: true } });
  assert.deepEqual(orderIds(json), orderIds(B.raw));
  assert.equal(find(json, 'main').content, 'câu mở đầu bên trái');
  assert.equal(find(json, 'main').system_prompt, true);
  assert.equal(json.prompt_order[1].order[0].enabled, true);
  assert.equal(done[0].replaced, true);
});

test('overwriting under another id keeps the target id and renames it in display groups', () => {
  const a = make([['x', 'Mod v2', 'một hai ba bốn năm sáu bảy']]);
  const b = make([['y', 'Mod cũ', 'một hai ba bốn năm sáu tám']], { extensions: { sk_groups: [{ nm: 'g', m: ['Mod cũ', 'khác'] }] } });
  const { json } = run(['x'], { manual: { links: [['x', 'y']] } }, [a, b]);
  assert.equal(json.prompts.length, 1);
  assert.deepEqual([json.prompts[0].identifier, json.prompts[0].name], ['y', 'Mod v2']);
  assert.deepEqual(json.extensions.sk_groups[0].m, ['Mod v2', 'khác']);
});

test('unsure pairs are only overwritten when asked explicitly', () => {
  const cell = (identifier) => ({ identifier, name: identifier, index: 0, marker: false });
  const rows = [{ a: cell('x'), b: cell('y'), match: 'fuzzy', differs: true }];
  assert.equal(planPromptCopy(rows, 'a', ['x'])[0].action, 'insert');
  assert.equal(planPromptCopy(rows, 'a', ['x'], { overwriteUnsure: true })[0].action, 'replace');
  const byContent = (score) => planPromptCopy([{ ...rows[0], match: 'content', score }], 'a', ['x'])[0].action;
  assert.deepEqual([byContent(0.3), byContent(0.8)], ['insert', 'replace']);
});

test('a taken identifier gets a new one; identical prompts and markers are not duplicated', () => {
  const split = { noneA: ['main', 'chatHistory'], noneB: ['main', 'chatHistory'] };
  const { json, done, skipped } = run(['main', 'chatHistory'], { manual: split });
  assert.equal(done[0].to, 'new-id');
  assert.equal(find(json, 'main').content, 'câu mở đầu bên phải');
  assert.equal(find(json, 'new-id').content, 'câu mở đầu bên trái');
  assert.deepEqual(skipped, [{ name: 'Chat History', reason: 'marker' }]);
  assert.deepEqual(run(['chatHistory']).skipped, [{ name: 'Chat History', reason: 'same' }]);
});

test('the result is a valid preset that pairs up with the source again', () => {
  const next = parsePreset(run(['main', 'modA1', 'modA2', 'modA3']).json);
  assert.equal(next.orphans.length, 0);
  assert.equal(next.orderDuplicates.length, 0);
  const rows = pairPrompts(A, next).filter((r) => r.a);
  assert.ok(rows.every((r) => r.b && !r.differs));
});
