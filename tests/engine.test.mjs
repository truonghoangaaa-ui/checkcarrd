/**
 * Kiểm thử engine QA/EJS/Schema — chạy: npm test  (node --test)
 * Chỉ dùng dữ liệu tự tạo trong file này, không cần card bên ngoài.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lintEjsEntry, compileEjs, extractWorldInfoRefs } from '../public/js/ejs-lint.js';
import { parseSchemaFromScripts, resolveSchemaPath } from '../public/js/schema-parser.js';
import { scanCode, fuzzyKey, checkJsSyntax } from '../public/js/js-scan.js';
import { applyUpdateVariableBlock, initializeVariablesFromCard, evaluateEjsTemplate } from '../public/js/variable-engine.js';
import { runFullQaAudit, extractEnumComparisons, addAlwaysEnabled, applySafeFixes, formatQaMarkdownReport } from '../public/js/qa-engine.js';
import { normalizeCardData } from '../public/js/card-parser.js';
import { createDemoCard } from '../public/js/demo-card.js';

const rules = (content) => lintEjsEntry(content).issues.map((i) => i.rule);

/* ------------------------------------------------------------------ */
/* EJS lint                                                            */
/* ------------------------------------------------------------------ */

test('special decorator without @@always_enabled is CRITICAL and fixable', () => {
  const res = lintEjsEntry("@@generate_before\n<% const x = await getwi('A'); %>");
  const dec = res.issues.find((i) => i.rule === 'DEC_ALWAYS');
  assert.ok(dec);
  assert.equal(dec.severity, 'CRITICAL');
  assert.equal(dec.fixable, 'always_enabled');
  const fixed = addAlwaysEnabled("@@generate_before\n<% const x = await getwi('A'); %>");
  assert.match(fixed, /@@always_enabled/);
  assert.deepEqual(rules(fixed), []);
});

test('getwi without await is flagged (5d), with await is clean', () => {
  assert.ok(rules("<% const x = getwi('A'); %>").includes('5d'));
  assert.deepEqual(rules("<% const x = await getwi('A'); %>"), []);
});

test('unbalanced template block is a syntax error', () => {
  assert.ok(rules('<% if (a) { %>x').includes('5x'));
});

test('read before let declaration (TDZ) is flagged, separate blocks are not', () => {
  assert.ok(rules('<% print(y); let y = 1; %>').includes('5c'));
  assert.deepEqual(rules('<% if (a) { let y = 1; print(y); } else { let y = 2; print(y); } %>'), []);
});

test('while((m = re.exec(s)) !== null) is not a static condition', () => {
  assert.ok(!rules("<% let m; const re = /a/g; while ((m = re.exec('aa')) !== null) { print(m[0]); } %>").includes('5b'));
});

test('compileEjs handles <%% literal, comments and trimming flags', () => {
  const { code, errors } = compileEjs('a <%% b <%# note %> <%- 1 -%>\nc <%_ if (true) { _%> d <% } %>');
  assert.equal(errors.length, 0);
  assert.match(code, /__out/);
});

test('extractWorldInfoRefs recognises title, book+title, uid and regex lookups', () => {
  const refs = extractWorldInfoRefs("<% await getwi('T1'); await getwi('Book', 'T2'); await getwi(42); await getwi(/re/); %>");
  const kinds = refs.map((r) => r.kind);
  assert.ok(kinds.includes('title'));
  assert.ok(kinds.includes('uid'));
  assert.ok(kinds.includes('regex'));
  assert.ok(refs.some((r) => r.book === 'Book' && r.title === 'T2'));
});

/* ------------------------------------------------------------------ */
/* JS scanner                                                           */
/* ------------------------------------------------------------------ */

test('string regexes do not backtrack catastrophically on long unterminated strings', () => {
  const evil = `const s = '${'\\a'.repeat(5000)}`;
  const t0 = Date.now();
  scanCode(evil, () => {});
  assert.ok(Date.now() - t0 < 1000);
});

test('fuzzyKey ignores diacritics, case, spaces and underscores', () => {
  assert.equal(fuzzyKey('Địa_điểm'), fuzzyKey('dia diem'));
  assert.notEqual(fuzzyKey('HP'), fuzzyKey('MP'));
});

test('checkJsSyntax never executes code', () => {
  globalThis.__ran = false;
  assert.equal(checkJsSyntax('globalThis.__ran = true;'), null);
  assert.equal(globalThis.__ran, false);
  assert.match(checkJsSyntax('function ('), /SyntaxError/);
});

/* ------------------------------------------------------------------ */
/* Schema parser                                                        */
/* ------------------------------------------------------------------ */

const SCHEMA_SCRIPT = `
import { registerMvuSchema } from 'https://example.invalid/mvu_zod.js';
const Obj = (shape) => z.object(shape).prefault({});
const Hero = z.object({ Wrong: z.string() });
function buildSchema(z) {
  const Hero = Obj({ 'Họ tên': z.string(), Cấp: z.coerce.number() });
  const Root = z.object({
    'Nhân vật chính': Hero,
    Thế_giới: Obj({ Mùa: z.enum(['Xuân', 'Hạ']), Nhật_ký: z.record(z.string(), z.string()) }),
    Túi: z.array(z.object({ Tên: z.string() })),
  });
  return z.preprocess((v) => v, Root);
}
const Schema = buildSchema(z);
$(() => registerMvuSchema(Schema));
`;

test('schema parser resolves helpers and function-local consts (local shadows global)', () => {
  const res = parseSchemaFromScripts([{ id: 's1', content: SCHEMA_SCRIPT }]);
  assert.equal(res.hasSchema, true);
  assert.equal(res.confident, true);
  const hero = res.root.children.get('Nhân vật chính');
  assert.equal(hero.kind, 'object');
  assert.deepEqual([...hero.children.keys()].sort(), ['Cấp', 'Họ tên']);
});

test('resolveSchemaPath: ok / enum / record / array / case mismatch / missing', () => {
  const { root } = parseSchemaFromScripts([{ id: 's2', content: SCHEMA_SCRIPT }]);
  assert.equal(resolveSchemaPath(root, ['Thế_giới', 'Mùa']).status, 'ok');
  assert.deepEqual(resolveSchemaPath(root, ['Thế_giới', 'Mùa']).node.values, ['Xuân', 'Hạ']);
  assert.ok(['ok', 'dynamic'].includes(resolveSchemaPath(root, ['Thế_giới', 'Nhật_ký', 'bất kỳ']).status));
  assert.ok(['ok', 'dynamic'].includes(resolveSchemaPath(root, ['Túi', '0', 'Tên']).status));
  assert.equal(resolveSchemaPath(root, ['Túi', '0', 'Sai']).status, 'missing');
  const mm = resolveSchemaPath(root, ['thế_giới', 'Mùa']);
  assert.equal(mm.status, 'mismatch');
  assert.equal(mm.suggestion, 'Thế_giới');
  assert.equal(resolveSchemaPath(root, ['Thế_giới', 'Không_có']).status, 'missing');
});

/* ------------------------------------------------------------------ */
/* MVU patch & initvar                                                 */
/* ------------------------------------------------------------------ */

test('applyUpdateVariableBlock supports replace/delta/insert/remove/move and rejects uppercase ops', () => {
  const data = { A: { n: 1, list: ['x'] }, B: 'b' };
  const ok = applyUpdateVariableBlock(
    `<UpdateVariable><JSONPatch>[
      {"op":"delta","path":"/A/n","value":4},
      {"op":"insert","path":"/A/list/-","value":"y"},
      {"op":"move","from":"/B","to":"/C"},
      {"op":"replace","path":"/A/new","value":true}
    ]</JSONPatch></UpdateVariable>`,
    data
  );
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.equal(ok.nextData.A.n, 5);
  assert.deepEqual(ok.nextData.A.list, ['x', 'y']);
  assert.equal(ok.nextData.C, 'b');
  assert.equal('B' in ok.nextData, false);
  assert.deepEqual(data.A.list, ['x'], 'input must not be mutated');

  const bad = applyUpdateVariableBlock('<JSONPatch>[{"op":"Replace","path":"/B","value":1}]</JSONPatch>', data);
  assert.ok(bad.errors.length > 0);
});

test('initvar: merges every [initvar] entry and warns when one is enabled', () => {
  const card = normalizeCardData({
    spec: 'chara_card_v3',
    data: {
      name: 'T',
      character_book: {
        name: 'B',
        entries: [
          { id: 1, comment: '[initvar] A', content: 'A:\n  x: 1', enabled: false, keys: [] },
          { id: 2, comment: 'Phần 2 [InitVar]', content: '<initvar>\nB: "y: z"\n</initvar>', enabled: true, keys: [] },
        ],
      },
    },
  });
  const res = initializeVariablesFromCard(card);
  assert.deepEqual(res.statData, { A: { x: 1 }, B: 'y: z' });
  assert.ok(res.warnings.some((w) => w.type === 'INITVAR_ENABLED' && String(w.entryId) === '2'));
});

test('evaluateEjsTemplate renders getvar + awaited getwi', async () => {
  const entries = [{ id: 1, comment: 'Địa danh', content: 'Cảng', enabled: false, keys: [] }];
  const res = await evaluateEjsTemplate("<%= getvar('stat_data.n') %>-<%- await getwi('Địa danh') %>", { entries, charLoreBook: 'B', variables: { stat_data: { n: 3 } }, definedGlobals: {} });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.output, '3-Cảng');
});

/* ------------------------------------------------------------------ */
/* QA audit                                                             */
/* ------------------------------------------------------------------ */

test('extractEnumComparisons: direct, reversed, alias, includes, switch; skips typeof', () => {
  const cmps = extractEnumComparisons(
    `if (getvar('stat_data.a') === 'X') {} if ('Y' == getvar("stat_data.c")) {}
     const k = getvar('stat_data.k'); if (typeof k === 'undefined') {} if (['P','Q'].includes(k)) {} switch (k) { case 'R': break; }`
  );
  const vals = cmps.map((c) => `${c.path}=${c.value}`).sort();
  assert.deepEqual(vals, ['stat_data.a=X', 'stat_data.c=Y', 'stat_data.k=P', 'stat_data.k=Q', 'stat_data.k=R']);
});

test('demo card passes QA with zero CRITICAL/MAJOR', () => {
  const qa = runFullQaAudit(normalizeCardData(createDemoCard()));
  assert.equal(qa.counts.CRITICAL, 0, JSON.stringify(qa.issues.filter((i) => i.severity === 'CRITICAL')));
  assert.equal(qa.counts.MAJOR, 0, JSON.stringify(qa.issues.filter((i) => i.severity === 'MAJOR')));
});

function brokenCard() {
  return normalizeCardData({
    spec: 'chara_card_v3',
    data: {
      name: 'Broken',
      first_mes: 'Xin chào 你好',
      extensions: {
        world: 'Khác',
        tavern_helper: { scripts: [{ id: 'sc', name: 'Schema', content: "registerMvuSchema(z.object({ Mùa: z.enum(['Xuân','Hạ']) }));" }] },
      },
      character_book: {
        name: 'Sách',
        entries: [
          { id: 1, comment: '[initvar]', content: 'Mùa: "Thu"\nmùa_phụ: 1', enabled: true, keys: [] },
          { id: 2, comment: 'Router', content: "@@generate_before\n<% if (getvar('stat_data.Mùa') === 'Đông') { %><%- await getwi('router target') %><% } %>", enabled: true, keys: [] },
          { id: 3, comment: 'Router Target', content: 'x', enabled: false, keys: [] },
          { id: 4, comment: 'Bị cắt', content: '```yaml\na: 1\n', enabled: true, keys: [] },
        ],
      },
    },
  });
}

test('broken card: each QA.md category catches its planted error', () => {
  const qa = runFullQaAudit(brokenCard());
  const codes = new Set(qa.issues.map((i) => `${i.category}:${i.code}`));
  const has = (cat) => qa.issues.some((i) => i.category === cat);
  assert.ok(has(0), 'QA0 truncation (odd ``` fence)');
  assert.ok(has(1), 'QA1 CJK in first_mes');
  assert.ok(has(2), 'QA2 initvar key not in schema');
  assert.ok(has(3), 'QA3 enum value outside enum');
  assert.ok(has(4), 'QA4 getwi case-mismatch title');
  assert.ok(has(5), 'QA5 missing @@always_enabled');
  assert.ok(has(6), 'QA6 [initvar] entry enabled');
  assert.ok(codes.has('X:WORLD_LINK'));
  assert.equal(qa.passed, false);
  const md = formatQaMarkdownReport(brokenCard(), qa);
  assert.match(md, /## Hạng mục 0 — TRUNCATION/);
  assert.match(md, /\[Hạng mục 7\] Không phát hiện lỗi\./);
});

test('issues are de-duplicated', () => {
  const qa = runFullQaAudit(brokenCard());
  const keys = qa.issues.map((i) => `${i.category}|${i.code}|${i.title}|${i.detail}|${i.location}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('applySafeFixes repairs always_enabled, world link and enabled [initvar]', () => {
  const card = brokenCard();
  const changes = applySafeFixes(card);
  assert.deepEqual(changes.map((c) => c.kind).sort(), ['always_enabled', 'initvar_disable', 'world_link']);
  const qa = runFullQaAudit(card);
  assert.ok(!qa.issues.some((i) => i.fix), 'no fixable issue left');
});

test('prose mentions of <UpdateVariable> are not truncation', () => {
  const card = normalizeCardData({
    spec: 'chara_card_v3',
    data: {
      name: 'P',
      character_book: {
        name: 'B',
        entries: [
          { id: 1, comment: 'Quy tắc', content: 'Cuối lượt, cập nhật biến trong <UpdateVariable>:\n- dùng `<JSONPatch>` hợp lệ.\nVí dụ JSON lồng: {"a":{"b":1}}', enabled: true, keys: ['x'] },
        ],
      },
    },
  });
  const qa = runFullQaAudit(card);
  assert.ok(!qa.issues.some((i) => i.category === 0), JSON.stringify(qa.issues.filter((i) => i.category === 0)));
  assert.ok(!qa.issues.some((i) => i.code === 'MACRO_BALANCE'));
});
