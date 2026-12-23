/**
 * Danh sách màn hình trong Xem thử: tìm màn, sinh mẫu, bật biến chiến đấu, chat giả (gửi tin, MVU, lệnh /).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScreens, enterBattle, findBattleVars, indexBlocks, regexesForScreen, STATUS_PLACEHOLDER } from '../public/js/preview-screens.js';
import { sampleForRegex } from '../public/js/regex-sample.js';
import { replaceLikeST, extractRenderBlocks, runRegexPipeline } from '../public/js/preview-engine.js';
import { parseSchemaFromScripts } from '../public/js/schema-parser.js';
import { thShimMain, thCardData } from '../public/js/th-scripts.js';
import { TH_API } from '../public/js/th-api.js';

const rx = (scriptName, findRegex, replaceString, extra = {}) => ({ id: scriptName, scriptName, findRegex, replaceString, trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, minDepth: null, maxDepth: null, ...extra });
const script = (name, content, buttons = []) => ({ type: 'script', enabled: true, name, id: `id-${name}`, content, info: '', button: { enabled: true, buttons }, data: {} });
const SCHEMA = `const Schema = z.object({
  'Chiến đấu': z.object({
    'Đang giao chiến': z.boolean().prefault(false),
    'Địa điểm': z.string().prefault(''),
    'Phe ta': z.array(z.string()).prefault([]),
    'Đối thủ': z.record(z.string(), z.object({ 'Khí huyết': z.coerce.number().prefault(0) })).prefault({}),
  }).prefault({}),
});
registerMvuSchema(Schema);`;

const makeCard = () => ({
  data: {
    name: 'Kiếm Khách',
    first_mes: '<Mở_màn/>',
    alternate_greetings: ['Trời mưa. Quán trọ vắng khách.'],
    character_book: {
      entries: [
        { id: 0, comment: 'Luật giao đấu', enabled: true, content: 'Khi đánh nhau, xuất khối sau.\nVí dụ:\n【Trận đấu】\nHiệp: 1\nBên thắng: Kiếm khách\n【/Trận đấu】' },
        { id: 1, comment: 'Luật nhiệm vụ', enabled: true, content: 'Ví dụ:\n<nhiem_vu>\nTìm thanh kiếm cổ trong hang\n</nhiem_vu>' },
      ],
    },
    extensions: {
      regex_scripts: [
        rx('Mở màn', '/<Mở_màn\\/>/g', '```html\n<body><div>Bắt đầu</div></body>\n```'),
        rx('Giao diện trận đấu', '/【Trận đấu】([\\s\\S]*?)【\\/Trận đấu】/g', '```html\n<body><div class="combat">$1</div></body>\n```'),
        rx('Nhiệm vụ', '/<nhiem_vu>([\\s\\S]*?)<\\/nhiem_vu>/g', '<div class="quest">$1</div>'),
        rx('Thanh trạng thái', '<StatusPlaceHolderImpl/>', '```html\n<body><div>Máu</div></body>\n```'),
        rx('Bản cũ', '/<cu>([\\s\\S]*?)<\\/cu>/g', '<div>$1</div>', { disabled: true }),
        rx('Ẩn với AI', '/<nhiem_vu>[\\s\\S]*?<\\/nhiem_vu>/g', '', { markdownOnly: false, promptOnly: true }),
      ],
      tavern_helper: { scripts: [script('ZOD', SCHEMA), script('Sổ tay', "eventOn(getButtonEvent('Sổ tay'), () => {});", [{ name: 'Sổ tay', visible: true }, { name: 'Ẩn', visible: false }])] },
    },
  },
});
const schemaRoot = parseSchemaFromScripts([{ name: 'ZOD', content: SCHEMA }]).root;
const byName = (screens, re) => screens.find((s) => re.test(s.name));

test('buildScreens: mỗi giao diện của card là một màn, xếp đúng nhóm', () => {
  const { screens, hasMvu } = buildScreens(makeCard(), { statData: { 'Chiến đấu': { 'Đang giao chiến': false } }, schemaRoot });
  assert.equal(hasMvu, true);
  assert.equal(screens.filter((s) => s.group === 'greeting').length, 2);
  const fight = byName(screens, /trận đấu/i);
  assert.equal(fight.group, 'battle');
  assert.match(fight.variants[0].text, /Bên thắng: Kiếm khách/);
  assert.match(fight.variants[0].origin, /Luật giao đấu/);
  assert.match(byName(screens, /^Nhiệm vụ$/).variants[0].text, /Tìm thanh kiếm cổ/);
  assert.equal(byName(screens, /Thanh trạng thái/).group, 'status');
  assert.equal(byName(screens, /Bản cũ/).group, 'off');
  assert.equal(screens.find((s) => s.id === 'battle_vars').group, 'battle');
  assert.deepEqual(screens.filter((s) => s.kind === 'button').map((s) => s.button), ['Sổ tay']);
  assert.equal(new Set(screens.map((s) => s.id)).size, screens.length);
  assert.equal(byName(screens, /Ẩn với AI/), undefined, 'regex chỉ sửa prompt không phải màn hình');
});

test('buildScreens: mẫu của từng màn khớp đúng regex của màn đó', () => {
  const card = makeCard();
  const { screens } = buildScreens(card, { statData: {}, schemaRoot });
  const regexes = card.data.extensions.regex_scripts;
  for (const s of screens.filter((x) => x.kind === 'message' && x.regex !== undefined && x.variants.length)) {
    const text = s.variants[0].text;
    const res = runRegexPipeline(text, regexesForScreen(regexes, s, text), { plane: 'display', placement: 2, depth: 0 });
    assert.ok(res.trace.find((t) => t.name === regexes[s.regex].scriptName)?.changed, s.name);
  }
  assert.equal(regexes[4].disabled, true, 'bật tạm không được đổi card');
});

test('indexBlocks: bỏ qua thẻ chỉ được nhắc tới, lấy cặp thẻ chặt nhất, nhiều khối cùng tên', () => {
  const card = { data: { first_mes: '', character_book: { entries: [{ id: 0, comment: 'x', content: 'Dùng thẻ <tin> khi có tin.\n<tin>\nTin thứ nhất\n</tin>\n<tin>\nTin thứ hai\n</tin>\n<mồ_côi> không đóng' }] } } };
  const index = indexBlocks(card);
  assert.deepEqual(index.get('tin').map((b) => b.text.replace(/\s+/g, ' ')).sort(), ['<tin> Tin thứ hai </tin>', '<tin> Tin thứ nhất </tin>']);
  assert.equal(index.has('mồ_côi'), false);
});

test('sampleForRegex: chuỗi sinh ra khớp chính regex đó', () => {
  for (const find of ['/<card_(\\d+)>([\\s\\S]*?)<\\/card_\\1>/g', '/\\[(?:Rút|Bốc) thẻ\\]/', '/<npc(?=[^>]*\\bname="([^"]*)")[^>]*>([\\s\\S]*?)<\\/npc>/gi', '<vat_pham>(.*?)</vat_pham>', '/^Lượt [1-9]\\d*:.+$/m']) {
    const text = sampleForRegex(find);
    assert.ok(text, find);
    const m = /^\/([\s\S]*)\/([a-z]*)$/.exec(find);
    assert.match(text, m ? new RegExp(m[1], m[2].replace('g', '')) : new RegExp(find), find);
  }
  assert.equal(sampleForRegex('/(chưa đóng/'), null);
});

test('enterBattle: bật cờ, điền đối thủ theo schema, không đụng bản gốc', () => {
  const stat = { 'Chiến đấu': { 'Đang giao chiến': false, 'Địa điểm': 'Cầu treo', 'Phe ta': [], 'Đối thủ': {} } };
  assert.equal(findBattleVars(stat, schemaRoot).length, 1);
  const { stat: next, changed } = enterBattle(stat, schemaRoot);
  const fight = next['Chiến đấu'];
  assert.equal(fight['Đang giao chiến'], true);
  assert.equal(fight['Địa điểm'], 'Cầu treo', 'giá trị đang có thì giữ');
  assert.equal(Object.keys(fight['Đối thủ']).length, 2);
  assert.equal(typeof Object.values(fight['Đối thủ'])[0]['Khí huyết'], 'number');
  assert.equal(fight['Phe ta'].length, 1);
  assert.ok(changed.includes('Chiến đấu.Đang giao chiến'));
  assert.equal(stat['Chiến đấu']['Đang giao chiến'], false);
  assert.deepEqual(enterBattle({ HP: 1 }, null).changed, []);
});

test('replaceLikeST: chỉ {{match}}, $n, $<tên> có nghĩa; $ trong code giao diện giữ nguyên', () => {
  const run = (text, re, replaceString, trimStrings = []) => replaceLikeST(text, re, { replaceString, trimStrings });
  assert.equal(run('<a>x</a>', /<a>(.*?)<\/a>/g, "[$1|$$|$&|$'|$`|{{match}}]"), "[x|$$|$&|$'|$`|<a>x</a>]");
  assert.equal(run('ab', /(?<c>a)(z)?/g, '$<c>-$2-$0'), 'a--ab');
  assert.equal(run('**đậm**', /\*\*.*?\*\*/g, '{{match}}', ['*']), 'đậm');
});

test('extractRenderBlocks: khối ``` không ghi html vẫn dựng nếu là trang HTML, khối code thường thì không', () => {
  const kinds = (t) => extractRenderBlocks(t).blocks.map((b) => b.type);
  assert.deepEqual(kinds('```\n<body><p>a</p></body>\n```'), ['html_iframe']);
  assert.deepEqual(kinds('```html\n<div>a</div>\n```'), ['html_iframe']);
  assert.ok(!kinds('```js\nconst a = 1;\n```').includes('html_iframe'));
});

/* ---------- chat giả ---------- */

function liveShim(cfg = {}) {
  const out = [];
  const listeners = [];
  const win = { parent: { postMessage: (m) => out.push(m) }, addEventListener: (t, fn) => t === 'message' && listeners.push(fn), console, setTimeout, clearTimeout, Promise };
  win.window = win;
  globalThis.window = win;
  thShimMain(
    {
      channel: 'c',
      shared: true,
      live: true,
      mvu: true,
      api: { version: TH_API.version, globals: TH_API.globals, tavern_events: TH_API.tavern_events, iframe_events: TH_API.iframe_events },
      script: { id: 'page', name: 'Trang', info: '', buttons: [] },
      statData: { HP: 10, Tên: '{{user}}' },
      characterVars: {},
      card: thCardData({ name: 'Kiếm Khách' }),
      charName: 'Kiếm Khách',
      userName: 'Lữ Khách',
      messages: [{ name: 'Kiếm Khách', is_user: false, mes: 'Chào', swipes: ['Chào', 'Chào 2'], swipe_id: 0, stats: [{ HP: 10, Tên: '{{user}}' }, { HP: 99 }] }],
      ...cfg,
    },
    () => null
  );
  const asked = (kind) => out.filter((m) => m.type === 'ask' && m.payload.kind === kind).map((m) => m.payload);
  const answer = (req, data) => listeners.forEach((fn) => fn({ data: { __thHost: 'c', type: 'answer', req, data } }));
  /** Đợi câu hỏi thứ n của loại này rồi trả lời. */
  const answerNext = async (kind, n, data) => {
    for (let i = 0; i < 100 && asked(kind).length < n; i++) await new Promise((r) => setTimeout(r, 5));
    const q = asked(kind)[n - 1];
    assert.ok(q, `app không nhận được câu hỏi "${kind}"`);
    answer(q.req, data);
    return q;
  };
  return { win, out, answerNext, asked };
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('chat giả: gửi tin → AI giả trả lời → MVU cập nhật biến của đúng tin đó, chèn chỗ thanh trạng thái', async () => {
  const { win, answerNext } = liveShim();
  assert.equal(win.getVariables({ type: 'message', message_id: 0 }).stat_data.Tên, 'Lữ Khách', '{{user}} trong biến được thay');
  const events = [];
  for (const name of ['VARIABLE_UPDATE_STARTED', 'COMMAND_PARSED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED', 'BEFORE_MESSAGE_UPDATE']) win.eventOn(win.Mvu.events[name], () => events.push(name));
  const done = win.triggerSlash('/send Rút kiếm | /trigger await=true');
  await answerNext('reply', 1, { text: 'Trúng đòn.\n<UpdateVariable>\n_.set("HP", 10, 4);\n</UpdateVariable>' });
  await answerNext('mvu', 1, { stat: { HP: 4, Tên: 'Lữ Khách' }, ops: [{ type: 'set', path: 'HP', before: 10, value: 4 }], errors: [] });
  await done;
  await tick();
  assert.deepEqual(win.getChatMessages('0-2').map((m) => m.role), ['assistant', 'user', 'assistant']);
  assert.equal(win.getChatMessages(1)[0].message, 'Rút kiếm');
  assert.ok(win.getChatMessages(2)[0].message.endsWith(STATUS_PLACEHOLDER));
  assert.equal(win.getVariables({ type: 'message', message_id: 2 }).stat_data.HP, 4);
  assert.equal(win.getVariables({ type: 'message', message_id: 0 }).stat_data.HP, 10);
  assert.deepEqual(events, ['VARIABLE_UPDATE_STARTED', 'COMMAND_PARSED', 'SINGLE_VARIABLE_UPDATED', 'VARIABLE_UPDATE_ENDED', 'BEFORE_MESSAGE_UPDATE']);
});

test('chat giả: mỗi lời mở đầu giữ biến riêng, đổi swipe thì đọc biến của lời đó', async () => {
  const { win } = liveShim();
  assert.equal(win.getVariables({ type: 'message' }).stat_data.HP, 10);
  await win.setChatMessages([{ message_id: 0, swipe_id: 1 }], { refresh: 'none' });
  assert.equal(win.getVariables({ type: 'message' }).stat_data.HP, 99);
});

test('chat giả: generate() lấy câu trả lời từ app, bỏ qua thì báo lỗi; lệnh setvar/getvar', async () => {
  const { win, answerNext } = liveShim();
  const ok = win.generate({ user_input: 'Tả cảnh' });
  const q = await answerNext('generate', 1, { text: 'Trời mưa' });
  assert.match(q.prompt, /Tả cảnh/);
  assert.equal(await ok, 'Trời mưa');
  const stopped = win.generateRaw({ user_input: 'x' });
  await answerNext('generate', 2, { text: null });
  await assert.rejects(stopped, /không có câu trả lời giả/);
  assert.equal(await win.triggerSlash('/setvar key=vàng 5 | /getvar vàng'), '5');
});

test('chat giả: nhận ra nút không có code nào chờ', () => {
  const { win } = liveShim();
  win.eventOn(win.getButtonEvent('Mở sổ'), () => {});
  assert.deepEqual(win.__thCore.boundButtons(), ['Mở sổ']);
});
