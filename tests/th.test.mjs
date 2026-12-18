/**
 * Kiểm thử phần Tavern Helper: duyệt cây script (thư mục), phân tích tĩnh, chuẩn bị code chạy thử,
 * Zod → cây schema, shim TH (chạy trong node với window giả) và QA dùng kết quả chạy thử.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as z from 'zod';

import {
  thScriptEntries,
  thScriptList,
  thFolders,
  thScriptsSignature,
  thRunnableCode,
  isMvuFrameworkLoader,
  thImports,
  analyzeThScripts,
  escapeInlineScript,
  prepareThCode,
  zodToSchemaJson,
  reviveSchemaNode,
  thShimMain,
} from '../public/js/th-scripts.js';
import { TH_API } from '../public/js/th-api.js';
import { runtimeSchemaResult } from '../public/js/th-runner.js';
import { parseSchemaFromScripts, setRuntimeSchema } from '../public/js/schema-parser.js';
import { parseInitvarYaml } from '../public/js/yaml-parser.js';
import { runFullQaAudit } from '../public/js/qa-engine.js';
import { normalizeCardData } from '../public/js/card-parser.js';

const sc = (name, content, extra = {}) => ({ type: 'script', enabled: true, name, id: `id-${name}`, content, info: '', button: { enabled: true, buttons: [] }, data: {}, ...extra });

const tree = () => [
  sc('A', 'console.log(1)'),
  { type: 'folder', name: 'Shop', id: 'f1', enabled: false, scripts: [sc('B', 'x()'), sc('C', 'y()', { enabled: false })] },
  { type: 'folder', name: 'On', id: 'f2', enabled: true, scripts: [sc('D', 'z()')] },
  sc('E', 'w()', { enabled: false }),
];

/* ------------------------------------------------------------------ */
/* Cây script / thư mục                                                */
/* ------------------------------------------------------------------ */

test('thScriptEntries: đi vào thư mục, script trong thư mục tắt thì không chạy', () => {
  const e = thScriptEntries(tree());
  assert.deepEqual(e.map((x) => x.script.name), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(e.map((x) => x.active), [true, false, false, true, false]);
  assert.deepEqual(e.map((x) => x.folder), [null, 'Shop', 'Shop', 'On', null]);
  assert.equal(thScriptList(tree()).length, 5);
  assert.deepEqual(thFolders(tree()).map((f) => f.name), ['Shop', 'On']);
});

test('thScriptsSignature: đổi nội dung hoặc bật/tắt đều đổi chữ ký', () => {
  const t = tree();
  const s0 = thScriptsSignature(t);
  assert.equal(thScriptsSignature(tree()), s0);
  t[1].enabled = true;
  assert.notEqual(thScriptsSignature(t), s0);
  const t2 = tree();
  t2[0].content += ' ';
  assert.notEqual(thScriptsSignature(t2), s0);
});

test('thRunnableCode bỏ fence, thImports / isMvuFrameworkLoader nhận đúng', () => {
  assert.equal(thRunnableCode('```js\nfoo()\n```'), 'foo()');
  assert.equal(thRunnableCode('foo()'), 'foo()');
  assert.deepEqual(thImports("import 'https://a.b/x.js';\nimport { q } from \"https://c.d/y.js\";"), ['https://a.b/x.js', 'https://c.d/y.js']);
  assert.equal(isMvuFrameworkLoader("import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'"), true);
  assert.equal(isMvuFrameworkLoader('console.log(1)'), false);
});

/* ------------------------------------------------------------------ */
/* Phân tích tĩnh                                                      */
/* ------------------------------------------------------------------ */

test('analyzeThScripts: thư mục tắt, API cũ, nút không xử lý, import http / không ghim', () => {
  const dep = Object.keys(TH_API.deprecated)[0];
  const scripts = [
    ...tree(),
    sc('Dep', `${dep}();\n// ${dep}() trong comment không tính`),
    sc('Btn', "eventOn(getButtonEvent('Mở'), () => {});", { button: { enabled: true, buttons: [{ name: 'Mở', visible: true }, { name: 'Đóng', visible: true }, { name: 'Ẩn', visible: false }] } }),
    sc('Remote', "import 'https://x.y/lib.js';", { button: { enabled: true, buttons: [{ name: 'Nút ngoài', visible: true }] } }),
    sc('Http', "import 'http://x.y/lib.js';"),
    sc('Unpinned', "import 'https://cdn.jsdelivr.net/gh/a/b/dist/x.js';"),
    sc('Pinned', "import 'https://cdn.jsdelivr.net/gh/a/b@1.2.3/dist/x.js';"),
  ];
  const f = analyzeThScripts(scripts);
  const codes = (name) => f.filter((x) => x.script?.name === name).map((x) => x.code);
  assert.ok(f.some((x) => x.code === 'TH_FOLDER_OFF' && /Shop/.test(x.title)));
  assert.ok(!f.some((x) => x.code === 'TH_FOLDER_OFF' && /"On"/.test(x.title)));
  assert.deepEqual(codes('Dep'), ['TH_DEPRECATED_API']);
  assert.equal(f.find((x) => x.code === 'TH_DEPRECATED_API').line, 1);
  // chỉ "Đóng" bị báo: "Mở" có xử lý, "Ẩn" đang ẩn
  assert.deepEqual(f.filter((x) => x.code === 'TH_BUTTON_UNBOUND').map((x) => x.title.match(/Nút "([^"]+)"/)[1]), ['Đóng']);
  assert.deepEqual(codes('Remote'), [], 'script nạp code ngoài: không kết luận nút');
  assert.deepEqual(codes('Http'), ['TH_IMPORT_HTTP']);
  assert.deepEqual(codes('Unpinned'), ['TH_IMPORT_UNPINNED']);
  assert.deepEqual(codes('Pinned'), []);
});

/* ------------------------------------------------------------------ */
/* Chuẩn bị code chạy thử                                              */
/* ------------------------------------------------------------------ */

test('escapeInlineScript chặn </script và <!-- nhưng giữ nguyên phép so sánh', () => {
  const out = escapeInlineScript("const a = '</script><!-- x'; for (let i = 0; i<scripts.length; i++) {}");
  assert.ok(!/<\/script/i.test(out) && !out.includes('<!--'));
  assert.ok(out.includes('i<scripts.length'));
  // vẫn là JS hợp lệ và chuỗi giữ nguyên giá trị
  assert.equal(new Function(`${out.replace('for (let i = 0; i<scripts.length; i++) {}', '')}; return a;`)(), '</script><!-- x');
});

test('prepareThCode: import mvu_zod → shim nội bộ, import khác giữ nguyên', () => {
  const code = prepareThCode("```\nimport { registerMvuSchema } from 'https://x/dist/util/mvu_zod.js';\nimport 'https://other/lib.js';\nregisterMvuSchema(z.object({}));\n```");
  assert.match(code, /const \{\s*registerMvuSchema\s*\} = globalThis\.__thShim\.mvuZod;/);
  assert.ok(code.includes("import 'https://other/lib.js';"));
  assert.ok(!code.includes('```'));
  const star = prepareThCode("import * as M from 'https://x/mvu_zod.js';");
  assert.match(star, /const M = globalThis\.__thShim\.mvuZod;/);
});

/* ------------------------------------------------------------------ */
/* Zod → cây schema                                                    */
/* ------------------------------------------------------------------ */

test('zodToSchemaJson + reviveSchemaNode: object, record, enum, array, union, transform', () => {
  const schema = z.object({
    HP: z.coerce.number().min(0).prefault(100),
    Tên: z.string(),
    Giới: z.enum(['Nam', 'Nữ']),
    Túi: z.record(z.string(), z.object({ SL: z.number() })),
    Kỹ: z.array(z.string()).default([]),
    Mức: z.union([z.literal('A'), z.literal('B')]),
    Dạng: z.union([z.object({ a: z.number() }), z.object({ b: z.string() })]),
    Biến: z.string().transform((s) => s.trim()),
    Tùy: z.object({ x: z.number() }).optional(),
  });
  const root = reviveSchemaNode(zodToSchemaJson(schema));
  assert.equal(root.kind, 'object');
  const c = root.children;
  assert.deepEqual(c.get('HP'), { kind: 'leaf', type: 'number' });
  assert.deepEqual(c.get('Giới'), { kind: 'enum', values: ['Nam', 'Nữ'] });
  assert.equal(c.get('Túi').kind, 'record');
  assert.equal(c.get('Túi').value.children.get('SL').type, 'number');
  assert.equal(c.get('Kỹ').kind, 'array');
  assert.deepEqual(c.get('Mức').values, ['A', 'B']);
  assert.equal(c.get('Dạng').kind, 'object');
  assert.deepEqual([...c.get('Dạng').children.keys()], ['a', 'b']);
  assert.equal(c.get('Biến').kind, 'leaf');
  assert.equal(c.get('Tùy').children.get('x').type, 'number');
});

test('zodToSchemaJson chịu được schema đệ quy (lazy) mà không treo', () => {
  const Node = z.lazy(() => z.object({ name: z.string(), kids: z.array(Node) }));
  const t = zodToSchemaJson(z.object({ root: Node }));
  assert.equal(t.kind, 'object');
});

test('runtime schema ghi đè phân tích tĩnh cho đúng bộ script', () => {
  const scripts = [sc('S', 'const helper = (x) => z.object(x); registerMvuSchema(helper({ a: z.number() }));')];
  const report = { schema: { tree: zodToSchemaJson(z.object({ Thật: z.object({ Sâu: z.number() }) })), scriptId: 'id-S', scriptName: 'S' } };
  setRuntimeSchema(scripts, runtimeSchemaResult(report));
  const r = parseSchemaFromScripts(scripts);
  assert.equal(r.runtime, true);
  assert.ok(r.root.children.get('Thật').children.has('Sâu'));
  // script đổi → hết hiệu lực
  const changed = [{ ...scripts[0], content: `${scripts[0].content} ` }];
  assert.notEqual(parseSchemaFromScripts(changed).runtime, true);
  setRuntimeSchema(scripts, null);
});

/* ------------------------------------------------------------------ */
/* Shim Tavern Helper (window giả trong node)                         */
/* ------------------------------------------------------------------ */

function runShim(statData, characterVars = {}) {
  const sent = [];
  const win = { parent: { postMessage: (m) => sent.push(m) }, addEventListener() {}, console, setTimeout, clearTimeout, Promise };
  win.window = win;
  // shim đọc `window` cả lúc gọi hàm (như trong iframe) → giữ window giả cho tới lần chạy sau
  globalThis.window = win;
  const cfg = { channel: 'c', api: { version: TH_API.version, globals: TH_API.globals, tavern_events: TH_API.tavern_events, iframe_events: TH_API.iframe_events }, script: { id: 's1', name: 'S', info: '', buttons: [{ name: 'Mở', visible: true }] }, statData, characterVars, charName: 'Char', userName: 'User', firstMes: 'Xin chào' };
  thShimMain(cfg, zodToSchemaJson);
  return { win, sent, of: (type) => sent.filter((m) => m.type === type).map((m) => m.payload) };
}

test('shim: biến theo scope, sự kiện, nút, đủ mọi hàm TH', async () => {
  const { win, of } = runShim({ HP: 5 }, { cv: 1 });
  assert.equal(of('boot').length, 1);
  assert.deepEqual(win.getVariables({ type: 'message' }).stat_data, { HP: 5 });
  assert.deepEqual(win.getVariables({ type: 'character' }), { cv: 1 });
  win.insertOrAssignVariables({ a: { b: 1 } }, { type: 'chat' });
  assert.deepEqual(win.getVariables({ type: 'chat' }), { a: { b: 1 } });
  win.eventOn('message_received', () => {});
  win.eventOn(win.getButtonEvent('Mở'), () => {});
  assert.ok(of('event').includes('message_received'));
  for (const name of TH_API.globals) assert.ok(name in win, `thiếu ${name}`);
  assert.equal(win.TavernHelper.getVariables, win.getVariables);
  // Mvu không được là thenable (await waitGlobalInitialized('Mvu') sẽ treo)
  assert.equal(win.Mvu.then, undefined);
  assert.equal(await Promise.race([win.waitGlobalInitialized('Mvu').then(() => 'ok'), new Promise((r) => setTimeout(() => r('treo'), 200))]), 'ok');
});

test('shim: registerMvuSchema / registerVariableSchema bắt schema và kiểm [initvar]', () => {
  const { win, of } = runShim({ HP: 'x', Thêm: 1 });
  win.__thShim.mvuZod.registerMvuSchema(z.object({ HP: z.number() }));
  win.registerVariableSchema(z.object({ stat_data: z.object({ HP: z.string() }) }), { type: 'message' });
  win.registerVariableSchema(z.object({ khác: z.number() }), { type: 'global' });
  const [mvu, msg, glob] = of('schema');
  assert.equal(mvu.ok, false);
  assert.deepEqual(mvu.issues.map((i) => i.path), ['HP']);
  // schema của cả scope message → lấy nhánh stat_data, đường dẫn bỏ tiền tố
  assert.equal(msg.stat, true);
  assert.equal(msg.ok, true);
  assert.deepEqual(msg.tree.children.map(([k]) => k), ['HP']);
  assert.deepEqual(msg.stripped, ['Thêm'], 'khóa bị schema lược bỏ');
  // schema của scope khác không phải schema stat_data
  assert.equal(glob.stat, false);
});

/* ------------------------------------------------------------------ */
/* YAML [initvar] bằng thư viện yaml thật                              */
/* ------------------------------------------------------------------ */

test('parseInitvarYaml: flow mapping, colon trap, tab, trùng khóa', () => {
  const ok = parseInitvarYaml('Thế_giới:\n  Ngày: { Năm: 500, Tháng: 3 }\n  Nơi: ""\nTúi: {}\nDS: [a, b]\n');
  assert.deepEqual(ok.data, { Thế_giới: { Ngày: { Năm: 500, Tháng: 3 }, Nơi: '' }, Túi: {}, DS: ['a', 'b'] });
  assert.equal(ok.errors.length + ok.warnings.length, 0);
  const trap = parseInitvarYaml('Ghi_chú: Lưu ý: cẩn thận\n');
  assert.equal(trap.warnings[0]?.type, 'YAML_COLON_TRAP');
  const tab = parseInitvarYaml('A:\n\tB: 1\n');
  assert.equal(tab.warnings[0]?.type, 'YAML_TAB_INDENT');
  assert.deepEqual(tab.data, { A: { B: 1 } });
  const dup = parseInitvarYaml('A: 1\nA: 2\n');
  assert.ok(dup.errors.some((e) => /Trùng khóa/.test(e.message)));
});

/* ------------------------------------------------------------------ */
/* QA dùng kết quả chạy thử                                            */
/* ------------------------------------------------------------------ */

test('QA: lỗi khi chạy thử + [initvar] sai schema thật được báo; kết quả cũ bị bỏ qua', () => {
  const scripts = [sc('Schema', "registerMvuSchema(z.object({ HP: z.number() }));"), sc('UI', 'eventOn(\'x\', () => {});'), { type: 'folder', name: 'Tắt', enabled: false, scripts: [sc('Bên trong', 'a()')] }];
  const card = normalizeCardData({ spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'T', first_mes: 'hi', extensions: { tavern_helper: { scripts, variables: {} } }, character_book: { entries: [] } } });
  const signature = thScriptsSignature(card.data.extensions.tavern_helper.scripts);
  card.thRuntime = {
    version: TH_API.version,
    signature,
    scripts: [
      { id: 'id-Schema', name: 'Schema', status: 'ok', errors: [] },
      { id: 'id-UI', name: 'UI', status: 'error', errors: [{ name: 'ReferenceError', message: 'fooBar is not defined', kind: 'undefined', ref: 'fooBar', line: 3 }, { name: 'TypeError', message: 'Failed to fetch', kind: 'network' }, { name: 'SecurityError', message: 'sandboxed', kind: 'sandbox' }] },
    ],
    schema: { ok: false, issues: [{ path: 'HP', message: 'expected number', code: 'invalid_type' }], scriptName: 'Schema' },
  };
  const codes = runFullQaAudit(card).issues.map((i) => i.code);
  assert.ok(codes.includes('TH_UNDEFINED_GLOBAL'));
  assert.ok(codes.includes('TH_RUN_NETWORK'));
  assert.ok(codes.includes('ZOD_INITVAR_INVALID'));
  assert.ok(codes.includes('TH_FOLDER_OFF'));
  assert.ok(!codes.includes('TH_RUN_ERROR'), 'lỗi sandbox không báo');
  card.thRuntime.signature = 'cũ';
  const stale = runFullQaAudit(card).issues.map((i) => i.code);
  assert.ok(!stale.includes('TH_UNDEFINED_GLOBAL') && !stale.includes('ZOD_INITVAR_INVALID'));
});
