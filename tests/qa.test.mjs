/**
 * Kiểm thử engine QA theo chuẩn hạng mục 0–7: mỗi loại lỗi có ca "phải bắt" và ca "không được báo nhầm".
 * Card dùng ở đây đều tự tạo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runFullQaAudit, applyIssueFixes, formatQaMarkdownReport, requiredCjk, QA_CATEGORIES } from '../public/js/qa-engine.js';
import { normalizeCardData } from '../public/js/card-parser.js';

const SCHEMA = `import { registerMvuSchema } from 'https://x/mvu_zod.js';
const Schema = z.object({
  'Nhân vật': z.object({
    'Tên': z.string().prefault(''),
    'Thể lực': z.coerce.number().prefault(100),
    'Trạng thái': z.enum(['Khỏe mạnh', 'Bị thương nhẹ', 'Bị thương nặng']).prefault('Khỏe mạnh'),
  }).prefault({}),
  'Túi đồ': z.record(z.string(), z.object({ 'Số lượng': z.coerce.number().prefault(1) })).prefault({}),
});
$(() => registerMvuSchema(Schema));`;
const INITVAR = 'Nhân vật:\n  Tên: "Lan"\n  Thể lực: 100\n  Trạng thái: "Khỏe mạnh"\nTúi đồ: {}';

let uid = 100;
const entry = (comment, content, o = {}) => ({ id: o.id ?? uid++, comment, content, enabled: true, constant: true, keys: [], ...o });
const script = (name, content, o = {}) => ({ type: 'script', enabled: true, id: `id-${name}`, name, content, info: '', button: { enabled: true, buttons: [] }, data: {}, ...o });
const regex = (scriptName, findRegex, replaceString = '', o = {}) => ({ scriptName, findRegex, replaceString, placement: [2], disabled: false, markdownOnly: true, promptOnly: false, ...o });

function card({ entries = [], scripts = [], regexes = [], first_mes = 'Xin chào, buổi sáng ở thị trấn nhỏ rất yên tĩnh.', schema = true, initvar = INITVAR, extra = {} } = {}) {
  return normalizeCardData({
    spec: 'chara_card_v3',
    data: {
      name: 'Thử',
      description: 'Một cô gái bán hoa sống ở thị trấn nhỏ ven sông.',
      first_mes,
      alternate_greetings: [],
      extensions: { world: 'Sách', regex_scripts: regexes, tavern_helper: { scripts: [...(schema ? [script('Schema', SCHEMA)] : []), ...scripts] } },
      character_book: { name: 'Sách', entries: [...(initvar ? [entry('[initvar] Khởi tạo', initvar, { id: 1, enabled: false })] : []), ...entries] },
      ...extra,
    },
  });
}
const audit = (o) => runFullQaAudit(card(o));
const codes = (qa) => qa.issues.map((i) => i.code);
const find = (qa, code) => qa.issues.find((i) => i.code === code);
const errors = (qa) => qa.issues.filter((i) => i.severity !== 'INFO').map((i) => `${i.code}: ${i.title}`);

test('card đúng chuẩn: không báo gì, mỗi hạng mục đúng một dòng', () => {
  const c = card({
    entries: [
      entry('Điều phối', "<%_ const hp = getvar('stat_data.Nhân vật.Thể lực', { defaults: 100 }); _%>\n<%_ if (hp < 50) { _%>\n<%- await getwi('Kiệt sức') %>\n<%_ } _%>"),
      entry('Kiệt sức', 'Bước chân chậm lại.', { enabled: false }),
      entry('=== Nhân vật ===', '', { enabled: false }),
    ],
  });
  const qa = runFullQaAudit(c);
  assert.deepEqual(errors(qa), []);
  assert.equal(qa.passed, true);
  const md = formatQaMarkdownReport(c, qa);
  for (const { id } of QA_CATEGORIES.filter((x) => typeof x.id === 'number')) assert.ok(md.includes(`[Hạng mục ${id}] Không phát hiện lỗi.`), `hạng mục ${id}`);
});

/* ---------------------------- hạng mục 0 ---------------------------- */

test('0 · cắt cụt, mã hóa hỏng, YAML vỡ', () => {
  const qa = audit({
    entries: [entry('Cụt', "<%_ if (true) { _%>\nabc\n<%_ const x = getvar('stat_data.Nh"), entry('Hỏng chữ', 'Cô ấy m\ufffd\ufffdm cười.')],
    initvar: 'Nhân vật:\n  Tên: Lan: con gái út\n',
    scripts: [script('Cụt', 'function a() { if (x) {')],
  });
  for (const c of ['TRUNC_EJS', 'ENCODING', 'TRUNC_SCRIPT', 'YAML_COLON_TRAP']) assert.ok(codes(qa).includes(c), `${c} trong ${codes(qa)}`);
  assert.equal(find(qa, 'TRUNC_SCRIPT').severity, 'BLOCKER');
  assert.equal(qa.passed, false);
});

test('0 · thẻ đóng viết nhầm thành thẻ mở: báo và tự sửa', () => {
  const c = card({ entries: [entry('Luật', '<Luật chơi>\nMỗi lượt một câu.\n<Luật chơi>')] });
  const qa = runFullQaAudit(c);
  const issue = find(qa, 'TAG_TYPO');
  assert.ok(issue?.safeFix);
  const res = applyIssueFixes(c, [issue]);
  assert.deepEqual([res.applied, res.skipped], [1, 0]);
  assert.equal(c.data.character_book.entries[1].content, '<Luật chơi>\nMỗi lượt một câu.\n</Luật chơi>');
  assert.ok(!codes(runFullQaAudit(c)).includes('TAG_TYPO'));
  res.undo();
  assert.equal(c.data.character_book.entries[1].content, '<Luật chơi>\nMỗi lượt một câu.\n<Luật chơi>', 'hoàn tác trả lại nguyên văn');
});

/* ---------------------------- hạng mục 1 ---------------------------- */

test('1 · lỗi cú pháp: đúng dòng, script tắt thì hạ mức', () => {
  const on = find(audit({ scripts: [script('Hỏng', 'const a = 1;\nconst Đơn vị = 2;\n')] }), 'SCRIPT_SYNTAX');
  assert.equal(on.severity, 'BLOCKER');
  assert.equal(on.target.line, 2);
  const off = find(audit({ scripts: [script('Hỏng', 'const a = 1;\nconst Đơn vị = 2;\n', { enabled: false })] }), 'SCRIPT_SYNTAX');
  assert.equal(off.severity, 'MINOR');
});

test('1 · code lồng trong chuỗi và <script> trong regex cũng được kiểm', () => {
  const qa = audit({
    scripts: [script('Lồng', 'const code = `function run() { const a = 1; const a = 2; return a; }`;\nconst el = document.createElement("script"); el.textContent = code; document.body.append(el);')],
    regexes: [regex('Bảng', '/<bảng>/g', '```html\n<html><body><script>let x = ;</script></body></html>\n```')],
  });
  const all = qa.issues.filter((i) => i.code === 'SCRIPT_SYNTAX').map((i) => i.location);
  assert.ok(all.some((l) => l.startsWith('REGEX[0]')), all.join());
});

test('1 · toán tử bị dịch gộp vào tên khóa: báo và tự sửa', () => {
  const c = card({ scripts: [script('Lặp', "const done = {};\nfor (const act of [{ id: 1 }]) {\n  if (act['id in done']) continue;\n  done[act.id] = 1;\n}")] });
  const issue = find(runFullQaAudit(c), 'BROKEN_OPERATOR');
  assert.ok(issue?.safeFix);
  assert.equal(applyIssueFixes(c, [issue]).applied, 1);
  assert.match(c.data.extensions.tavern_helper.scripts[1].content, /if \(\(act\.id in done\)\) continue/);
});

/* ---------------------------- hạng mục 2 ---------------------------- */

test('2 · chuỗi mở đầu: khớp thì yên, lệch / tắt / không ai xử lý thì báo BLOCKER', () => {
  const ui = '```html\n<html><body>UI</body></html>\n```';
  const run = (first_mes, r) => audit({ first_mes, regexes: r });
  assert.deepEqual(errors(run('【Khởi đầu】', [regex('Mở', '【Khởi đầu】', ui)])), []);
  const cases = [
    ['GREETING_TOKEN_MISMATCH', run('【Khởi Đầu】', [regex('Mở', '【Khởi đầu】', ui)])],
    ['GREETING_REGEX_OFF', run('【Khởi đầu】', [regex('Mở', '【Khởi đầu】', ui, { disabled: true })])],
    ['GREETING_REGEX_SCOPE', run('【Khởi đầu】', [regex('Mở', '【Khởi đầu】', ui, { markdownOnly: false, promptOnly: true })])],
    ['GREETING_NO_HANDLER', run('【Khởi đầu】', [])],
  ];
  for (const [code, qa] of cases) assert.equal(find(qa, code)?.severity, 'BLOCKER', `${code}: ${codes(qa)}`);
  const handled = audit({ first_mes: '【Khởi đầu】', scripts: [script('Mở màn', "if (msg.includes('\\u3010Khởi đầu\\u3011')) show();")] });
  assert.deepEqual(errors(handled), [], 'script xử lý chuỗi mở đầu, kể cả viết bằng \\uXXXX');
});

test('2 · nút và khóa data phải khớp chuỗi trong code; script loader được bỏ qua', () => {
  const bad = audit({
    scripts: [script('Sổ', "eventOn(getButtonEvent('Mở sổ'), run);\nconst cfg = getVariables({ type: 'script' });\nif (cfg['Tự động']) run();", { button: { enabled: true, buttons: [{ name: '打开', visible: true }] }, data: { 自动: true } })],
  });
  assert.equal(find(bad, 'TH_BUTTON_UNBOUND')?.severity, 'MAJOR');
  assert.match(find(bad, 'TH_DATA_KEYS')?.detail || '', /自动.*Tự động/s);
  const good = audit({
    scripts: [
      script('Sổ', "eventOn(getButtonEvent('Mở sổ'), run);\nconst cfg = getVariables({ type: 'script' });\nif (cfg['Tự động']) run();", { button: { enabled: true, buttons: [{ name: 'Mở sổ', visible: true }] }, data: { 'Tự động': true } }),
      script('MVU', "import 'https://x/MagVarUpdate@1.0.0/bundle.js'", { button: { enabled: true, buttons: [{ name: 'Xử lý lại biến', visible: true }] }, data: { a: 1 } }),
    ],
  });
  assert.deepEqual(errors(good), []);
});

test('2 · regex đóng cứng theo tiếng gốc', () => {
  const qa = audit({
    regexes: [
      regex('Tên', '/\\[([^\\s:：\\]]{1,6})：/g', '<b>$1</b>'),
      regex('Chờ chữ Hán', '/<状态栏>([\\s\\S]*?)<\\/状态栏>/g', '<div>$1</div>'),
      regex('Thoát unicode', '/<\\u72b6\\u6001>/g', '<div></div>'),
      regex('Chữ Hán', '/「([\\u4e00-\\u9fff]+)」/g', '<b>$1</b>'),
      regex('Cả hai', '/<(?:状态|Trạng thái)>/g', '<b></b>'),
      regex('Suy nghĩ', '/<thinking>[\\s\\S]*?<\\/thinking>/g', ''),
    ],
  });
  const at = (code) => qa.issues.filter((i) => i.code === code).map((i) => i.location.match(/REGEX\[(\d)\]/)[1]);
  assert.deepEqual(at('REGEX_NAME_LIMIT'), ['0']);
  assert.deepEqual(at('REGEX_SOURCE_LANG'), ['1', '2']);
  assert.deepEqual(at('REGEX_CJK_CLASS'), ['3']);
});

test('requiredCjk: chỉ lấy chữ bắt buộc phải khớp', () => {
  assert.equal(requiredCjk('/<状态>/'), '状态');
  assert.equal(requiredCjk('/<(?:状态|status)>/'), null);
  assert.equal(requiredCjk('/(?:状态)?x/'), null);
  assert.equal(requiredCjk('/[状态]x/'), null);
  assert.equal(requiredCjk('/a|状态/'), null);
});

/* ---------------------------- hạng mục 3 ---------------------------- */

test('3 · khóa lệch ở INITVAR / RULES / EJS / script, gộp theo khóa', () => {
  const qa = audit({
    initvar: 'Nhân vật:\n  Tên: "Lan"\n  thể lực: 100\n',
    entries: [
      entry('[mvu_update] Quy tắc', '<JSONPatch>\n[{"op":"replace","path":"/Nhân vật/Mana","value":5},{"op":"replace","path":"/stat_data/Nhân vật/Thể lực","value":5}]\n</JSONPatch>'),
      entry('Hiện', "<%- getvar('stat_data.Nhân vật.Thể Lực') %>\n<%- getvar('Nhân vật.Tên') %>"),
      entry('Hiện 2', "<%- getvar('stat_data.Nhân vật.Thể Lực') %>"),
    ],
  });
  const c = codes(qa);
  for (const k of ['CASE_MISMATCH', 'NOT_IN_SCHEMA', 'PATCH_PREFIX', 'GETVAR_PREFIX']) assert.ok(c.includes(k), `${k} trong ${c}`);
  const twice = qa.issues.find((i) => i.code === 'CASE_MISMATCH' && i.occurrences.length === 2);
  assert.ok(twice, 'hai mục cùng sai một khóa phải gộp thành một lỗi hai vị trí');
  assert.match(find(qa, 'NOT_IN_SCHEMA').detail, /Mana/);
});

test('3 · không báo nhầm: đọc có dự phòng, khóa cũ có điều kiện, khóa động, thiếu trong INITVAR', () => {
  const qa = audit({
    initvar: 'Nhân vật:\n  Tên: "Lan"\n',
    entries: [
      entry('An toàn', "<%_ const v = getvar('stat_data') || {}; const nv = v['Nhân vật'] ?? v['角色'] ?? {}; _%>\n<%_ if (v['Khóa cũ']) { _%>x<%_ } _%>\n<%_ for (const [ten, mon] of Object.entries(v['Túi đồ'] || {})) { _%>\n- <%- ten %> ×<%- mon['Số lượng'] %>\n<%_ } _%>\n<%- nv['Thể lực'] ?? 0 %>"),
    ],
  });
  assert.deepEqual(errors(qa), []);
});

test('3/6 · card không có Schema: lấy [initvar] làm chuẩn', () => {
  const qa = audit({
    schema: false,
    entries: [entry('Đọc', "<%- getvar('stat_data.Nhân vật.thể lực') %>\n<%- getvar('stat_data.Nhân vật.Nội lực') %>\n<%- getvar('stat_data.Nhân vật.Khí', { defaults: 0 }) %>")],
  });
  assert.ok(codes(qa).includes('CASE_MISMATCH'));
  assert.match(find(qa, 'RUNTIME_UNDEFINED')?.title || '', /Nội lực/);
  assert.ok(!qa.issues.some((i) => /Khí/.test(i.title)));
});

/* ---------------------------- hạng mục 4 ---------------------------- */

test('4 · enum: INITVAR, RULES, so sánh, gán; gợi ý đúng giá trị', () => {
  const qa = audit({
    initvar: INITVAR.replace('"Khỏe mạnh"', '"Bình thường"'),
    entries: [
      entry('[mvu_update] Quy tắc', '[{"op":"replace","path":"/Nhân vật/Trạng thái","value":"Bị thương nặng nề"}]'),
      entry('So sánh', "<%_ const t = getvar('stat_data.Nhân vật.Trạng thái', { defaults: 'Khỏe mạnh' }); _%>\n<%_ if (t === 'bị thương nhẹ') { _%>a<%_ } else if (t !== 'Khỏe mạnh') { _%>b<%_ } _%>"),
    ],
  });
  const c = codes(qa);
  for (const k of ['ENUM_INITVAR', 'ENUM_RULES', 'ENUM_COMPARE']) assert.ok(c.includes(k), `${k} trong ${c}`);
  assert.match(find(qa, 'ENUM_RULES').suggestion, /"Bị thương nặng"/);
  assert.match(find(qa, 'ENUM_COMPARE').suggestion, /"Bị thương nhẹ"/);

  // chỉ đúng giá trị sai (không phải tên khóa) và sửa được ngay, nhưng không nằm trong "sửa nhanh"
  assert.equal(find(qa, 'ENUM_INITVAR').excerpt.hit, 'Bình thường');
  const rule = find(qa, 'ENUM_RULES');
  assert.equal(rule.excerpt.hit, 'Bị thương nặng nề');
  assert.equal(rule.fix.text, 'Bị thương nặng');
  assert.equal(rule.safeFix, false);
});

test('4 · so sánh kèm tên cũ bên cạnh giá trị đúng là chủ đích', () => {
  const qa = audit({ entries: [entry('Tương thích', "<%_ const t = getvar('stat_data.Nhân vật.Trạng thái', { defaults: '' }); if (t === 'healthy' || t === 'Khỏe mạnh') { _%>x<%_ } _%>")] });
  assert.deepEqual(errors(qa), []);
});

test('4 · regex tách chuỗi không đọc được dữ liệu của card', () => {
  const schema = SCHEMA.replace("'Tên': z.string().prefault(''),", "'Tên': z.string().prefault(''),\n    'Giờ': z.string().prefault(''),");
  const run = (re) =>
    runFullQaAudit(card({ schema: false, initvar: `${INITVAR.replace('Túi đồ', '  Giờ: "8 giờ 30 phút"\nTúi đồ')}`, scripts: [script('Schema', schema), script('Giờ', `const v = getVariables({ type: 'message' }).stat_data;\nconst m = String(v['Nhân vật']['Giờ']).match(${re});\nif (m) show(m[1]);`)] }));
  assert.ok(codes(run('/(\\d+)时(\\d+)分/')).includes('PARSER_MISS'));
  assert.ok(!codes(run('/(\\d+) giờ (\\d+) phút/')).includes('PARSER_MISS'));
});

/* ---------------------------- hạng mục 5 ---------------------------- */

test('5 · gọi tên mục: lệch chữ hoa, không có, trùng tên; mục trùng tên không ai gọi thì bỏ qua', () => {
  const qa = audit({
    entries: [
      entry('Gọi', "<%- await getwi('thị trấn') %>\n<%- await getwi('Không hề có') %>\n<%- await getwi('Đôi') %>"),
      entry('Thị trấn', 'a', { enabled: false }),
      entry('Đôi', 'a', { enabled: false }),
      entry('Đôi', 'b', { enabled: false }),
      entry('---', '', { enabled: false }),
      entry('---', '', { enabled: false }),
    ],
  });
  const miss = qa.issues.filter((i) => i.code === 'GETWI_MISS');
  assert.equal(miss.length, 2);
  assert.match(miss.find((i) => i.fixable).suggestion, /"Thị trấn"/);
  assert.equal(qa.issues.filter((i) => i.code === 'DUP_COMMENT').length, 1);
  assert.ok(!qa.issues.some((i) => /từ khóa.*thêm/i.test(i.suggestion || '') && i.category === 5));
});

test('5 · sửa một chạm đổi đúng tên mục trong getwi', () => {
  const c = card({ entries: [entry('Gọi', "<%- await getwi('thị trấn') %>"), entry('Thị trấn', 'a', { enabled: false })] });
  const issue = find(runFullQaAudit(c), 'GETWI_MISS');
  assert.equal(issue.safeFix, false, 'đổi tên là suy đoán nên không nằm trong nhóm sửa an toàn');
  applyIssueFixes(c, [issue]);
  assert.equal(c.data.character_book.entries[1].content, "<%- await getwi('Thị trấn') %>");
});

/* ---------------------------- hạng mục 6 ---------------------------- */

test('6 · mốc giai đoạn hở / chồng, thiếu await, TDZ', () => {
  const qa = audit({
    entries: [
      entry('Giai đoạn', "<%_ const h = getvar('stat_data.Nhân vật.Thể lực', { defaults: 0 }); _%>\n<%_ if (h < 30) { _%>a<%_ } else if (h > 30 && h < 60) { _%>b<%_ } else if (h >= 60) { _%>c<%_ } _%>"),
      entry('Quên await', "<%- getwi('Đích') %>"),
      entry('Đích', 'x', { enabled: false }),
    ],
    scripts: [script('TDZ', 'console.log(a);\nconst a = 1;')],
  });
  const c = codes(qa);
  for (const k of ['EJS_7c', 'EJS_5d', 'JS_TDZ']) assert.ok(c.includes(k), `${k} trong ${c}`);
});

/* ---------------------------- hạng mục 7 ---------------------------- */

test('7 · chỉ xét card dịch; bỏ qua keys, chú thích tên gốc, code comment, khóa đồng bộ', () => {
  const clean = audit({
    entries: [entry('Lý Tố', 'Lý Tố (李溯) là kiếm khách áo trắng sống trên núi cao.', { keys: ['李溯', 'Lý Tố'], constant: false })],
    scripts: [script('Phụ', '// 注释 chỉ là chú thích\nconst a = 1;')],
  });
  assert.deepEqual(clean.byCategory[7], []);
  const left = audit({
    entries: [entry('Sót', 'Cô ấy bước vào. 她慢慢地走进了房间，看着窗外的雨，没有说话。 Trời mưa.')],
    regexes: [regex('Bảng', '/<bảng>/g', '```html\n<html><body><h1>状态栏目</h1></body></html>\n```')],
  });
  assert.ok(codes(left).includes('CJK_CONTENT'));
  assert.ok(codes(left).includes('CJK_UI'));
  const zh = runFullQaAudit(normalizeCardData({ spec: 'chara_card_v3', data: { name: '李溯', description: '他是一位剑客，住在高山之上，喜欢安静。', first_mes: '你好，欢迎来到这里。' } }));
  assert.deepEqual(zh.byCategory[7], [], 'card gốc tiếng Trung không phải card dịch');
});

/* ---------------------------- văn phong ---------------------------- */

test('góp ý văn phong là INFO, không ảnh hưởng kết luận, bỏ qua lời thoại mẫu', () => {
  const qa = audit({
    entries: [
      entry('Bảng màu - Lan', '<Lan_Bảng màu>\nMàu chủ đạo: tự ti.\n- Khi được khen, cô ấy cực kỳ bối rối và cúi đầu nhìn xuống mũi giày.\n- Câu cửa miệng: "Tớ vô cùng xin lỗi".\n</Lan_Bảng màu>'),
      entry('Thông tin cơ bản - Lan', '<Lan_Thông tin cơ bản>\nTuổi: 17\nNgoại hình: tóc đen dài ngang vai, mắt giống như hồ nước mùa thu.\nTình trạng: hiện đang nằm viện.\n</Lan_Thông tin cơ bản>'),
    ],
  });
  const w = qa.byCategory.W;
  assert.deepEqual([...new Set(w.map((i) => i.code))].sort(), ['W_INTENSIFIER', 'W_SIMILE', 'W_TEMPORARY']);
  assert.equal(w.find((i) => i.code === 'W_INTENSIFIER').occurrences.length, 1, 'lời thoại trong ngoặc kép được bỏ qua');
  assert.equal(qa.passed, true);
});

test('sửa tự động bỏ qua đoạn đã bị đổi từ sau lần kiểm', () => {
  const c = card({ entries: [entry('Luật', '<Luật chơi>\nMỗi lượt một câu.\n<Luật chơi>')] });
  const issue = find(runFullQaAudit(c), 'TAG_TYPO');
  c.data.character_book.entries[1].content = 'Viết lại hoàn toàn';
  const res = applyIssueFixes(c, [issue]);
  assert.deepEqual([res.applied, res.skipped], [0, 1]);
  assert.equal(c.data.character_book.entries[1].content, 'Viết lại hoàn toàn');
});

test('sửa an toàn theo loại cũng hoàn tác được', () => {
  const c = card({ entries: [entry('Bộ điều phối', "@@generate_before\n<%- await getwi('Đích') %>"), entry('Đích', 'x', { enabled: false })] });
  c.data.extensions.world = 'Khác';
  c.data.character_book.entries[0].enabled = true;
  const before = JSON.stringify(c.data);
  const qa = runFullQaAudit(c);
  const res = applyIssueFixes(c, qa.issues.filter((i) => i.safeFix));
  assert.equal(res.applied, 3);
  assert.equal(runFullQaAudit(c).stats.safeFixable, 0);
  res.undo();
  assert.equal(JSON.stringify(c.data), before);
});

test('mã lỗi ổn định khi thêm dòng phía trên (để nhớ lỗi đã bỏ qua)', () => {
  const c = card({ entries: [entry('Hỏng', "<%- getwi('Đích') %>"), entry('Đích', 'x', { enabled: false })] });
  const id = find(runFullQaAudit(c), 'EJS_5d').id;
  c.data.character_book.entries[1].content = `Một dòng mới\n\n${c.data.character_book.entries[1].content}`;
  assert.equal(find(runFullQaAudit(c), 'EJS_5d').id, id);
});
