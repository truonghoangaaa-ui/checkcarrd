/**
 * Kiểm thử màn so sánh prompt (nửa trái = preset A, nửa phải = preset B) — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePreset, pairPrompts } from '../public/js/preset-engine.js';
import { groupCompareRows, compareCounts, visibleCompareRows, diffHunks, renderDiffBody, renderCompareList, renderCompareReader } from '../public/js/preset-compare-view.js';

const preset = (name, prompts) =>
  parsePreset(
    {
      prompts: prompts.map(([identifier, title, content]) => ({ identifier, name: title, role: 'system', content })),
      prompt_order: [{ character_id: 100001, order: prompts.map(([identifier, , , off]) => ({ identifier, enabled: !off })) }],
    },
    name,
  );
const item = (p) => ({ name: p.name, preset: p });

const A = item(
  preset('Trái', [
    ['main', 'Main', 'Dòng một\nDòng hai\nDòng ba'],
    ['same', 'Giống nhau', 'Nội dung y hệt'],
    ['toggle', 'Công tắc', 'Cùng nội dung'],
    ['onlyA', '<b>Riêng trái</b>', 'alpha beta gamma', true],
  ]),
);
const B = item(
  preset('Phải', [
    ['main', 'Main', 'Dòng một\nDòng hai đã sửa\nDòng ba'],
    ['zeta', 'Riêng phải 1', 'delta epsilon zeta'],
    ['same', 'Giống nhau', 'Nội dung y hệt'],
    ['toggle', 'Công tắc', 'Cùng nội dung', true],
    ['eta', 'Riêng phải 2', 'eta theta iota'],
  ]),
);
const rows = pairPrompts(A.preset, B.preset);
const keys = (list) => list.map((r) => (r.a || r.b).identifier);

test('rows are split into different / only one side / identical', () => {
  const g = groupCompareRows(rows);
  assert.deepEqual(keys(g.diff), ['main', 'toggle']);
  assert.deepEqual(keys(g.onlyA), ['onlyA']);
  assert.deepEqual(keys(g.onlyB), ['zeta', 'eta']);
  assert.deepEqual(keys(g.same), ['same']);
  assert.deepEqual(compareCounts(g), { all: 6, diff: 2, only: 3, same: 1 });
  assert.deepEqual(keys(visibleCompareRows(g, 'all')), ['main', 'toggle', 'onlyA', 'zeta', 'eta', 'same']);
  assert.deepEqual(keys(visibleCompareRows(g, 'only')), ['onlyA', 'zeta', 'eta']);
});

test('search and "hide disabled" narrow every group; a prompt enabled on one side stays', () => {
  assert.deepEqual(keys(visibleCompareRows(groupCompareRows(rows, { search: ' RIÊNG phải ' }))), ['zeta', 'eta']);
  const on = keys(visibleCompareRows(groupCompareRows(rows, { hideOff: true })));
  assert.ok(!on.includes('onlyA'));
  assert.ok(on.includes('toggle'));
});

test('the list gives each preset its own half and escapes prompt names', () => {
  const html = renderCompareList({ A, B, items: [A, B], baseName: 'Trái', groups: groupCompareRows(rows), filter: 'all', search: '', hideOff: false, selected: null, hasManual: false });
  assert.match(html, /data-cmp-side="a"[\s\S]*data-cmp-side="b"/);
  assert.ok(html.includes('&lt;b&gt;Riêng trái&lt;/b&gt;') && !html.includes('<b>Riêng trái'));
  assert.equal(html.match(/data-act="open-row"/g).length, rows.length);
  assert.ok(html.includes('Khác bật/tắt') && html.includes('Giống hệt'));
});

test('split diff keeps both halves on the same line and marks only changed words', () => {
  const d = renderDiffBody('một\nhai ba bốn năm\nsáu', 'một\nhai ba BỐN MỚI năm\nthêm\nsáu');
  const cells = [...d.html.matchAll(/<div class="tx duo-([ab]) ([^"]*)">(.*?)<\/div>/g)].map((m) => [m[1], m[2], m[3]]);
  assert.equal(cells.length % 2, 0);
  cells.forEach((c, i) => assert.equal(c[0], i % 2 ? 'b' : 'a'));
  assert.deepEqual(cells[2], ['a', 'is-diff', 'hai ba <mark>bốn</mark> năm']);
  assert.deepEqual(cells[3], ['b', 'is-diff', 'hai ba <mark>BỐN MỚI</mark> năm']);
  assert.equal(cells[4][1], 'is-gap');
  assert.deepEqual([d.onlyA, d.onlyB], [1, 2]);
});

test('unrelated lines are not peppered with word marks, and HTML in prompts is escaped', () => {
  const d = renderDiffBody('mèo con ngủ trên mái nhà', 'xe <script>chạy</script> qua nhà máy cũ');
  assert.ok(!d.html.includes('<mark>'));
  assert.ok(!d.html.includes('<script>'));
});

test('long identical runs collapse and open one at a time', () => {
  const mid = Array.from({ length: 12 }, (_, i) => `giữ ${i}`);
  const a = ['x1', ...mid, 'y1', ...mid, 'z'].join('\n');
  const b = ['x2', ...mid, 'y2', ...mid, 'z'].join('\n');
  const skips = (o) => [...renderDiffBody(a, b, o).html.matchAll(/data-hunk="(\d+)"/g)].map((m) => Number(m[1]));
  const all = skips({});
  assert.equal(all.length, 2);
  assert.deepEqual(skips({ expanded: new Set([all[0]]) }), [all[1]]);
  assert.deepEqual(skips({ collapse: false }), []);
  const text = diffHunks(a, b).flatMap((h) => h.same || h.del).join('\n');
  assert.equal(text, a);
});

test('reading a one-sided prompt offers pairing on the empty half', () => {
  const read = (row) => renderCompareReader({ A, B, items: [A, B], baseName: 'Trái', rows, row, position: 0, total: 1, mode: 'split', collapse: true, expanded: new Set(), side: 'a' });
  const left = read(rows.find((r) => r.a?.identifier === 'onlyA'));
  assert.match(left, /tx-full duo-a[\s\S]*duo-none duo-b/);
  assert.match(left, /<option value="zeta">/);
  const right = read(rows.find((r) => r.b?.identifier === 'zeta'));
  assert.match(right, /duo-none duo-a[\s\S]*tx-full duo-b/);
  assert.match(right, /<option value="onlyA">/);
  const same = read(rows.find((r) => r.a?.identifier === 'same'));
  assert.ok(same.includes('Nội dung giống hệt') && !same.includes('data-act="detail-mode"'));
});
