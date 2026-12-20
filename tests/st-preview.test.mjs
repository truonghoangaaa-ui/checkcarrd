/**
 * Preview "Chạy Tavern Helper": trang SillyTavern giả + dữ liệu card cho shim + mô hình chat.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thShimMain, zodToSchemaJson, thCardData } from '../public/js/th-scripts.js';
import { TH_API } from '../public/js/th-api.js';
import { buildStChatSrcdoc, stBootUrl } from '../public/js/st-chat-preview.js';

const sc = (name, content, extra = {}) => ({ type: 'script', enabled: true, name, id: `id-${name}`, content, info: '', button: { enabled: true, buttons: [] }, data: {}, ...extra });

const cardData = {
  name: 'Eldred',
  description: 'mô tả',
  first_mes: '<Mở_màn/>',
  alternate_greetings: ['chào 2'],
  extensions: {
    world: 'Sổ Eldred',
    regex_scripts: [
      { id: 'r1', scriptName: 'Mở màn', findRegex: '/<Mở_màn\\/>/g', replaceString: '<div class="ed-start"></div>', trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, minDepth: null, maxDepth: 2 },
      { id: 'r2', scriptName: 'Tắt', findRegex: '/x/', replaceString: '', placement: [1, 2], disabled: true, promptOnly: true },
    ],
  },
  character_book: {
    name: 'Sổ Eldred',
    entries: [
      { id: 3, comment: 'Luật', keys: ['a'], secondary_keys: [], content: 'nội dung', constant: true, enabled: true, insertion_order: 50, extensions: { position: 4, depth: 2, role: 0 } },
      { id: 4, comment: 'Phụ', keys: ['b'], content: 'x', enabled: false, extensions: { position: 1, selectiveLogic: 3 } },
    ],
  },
};

function runShim({ statData = {}, messages, card } = {}) {
  const sent = [];
  const win = { parent: { postMessage: (m) => sent.push(m) }, addEventListener() {}, console, setTimeout, clearTimeout, Promise };
  win.window = win;
  globalThis.window = win;
  const cfg = {
    channel: 'c',
    shared: true,
    api: { version: TH_API.version, globals: TH_API.globals, tavern_events: TH_API.tavern_events, iframe_events: TH_API.iframe_events },
    script: { id: 'st-preview', name: 'Preview', info: '', buttons: [] },
    statData,
    characterVars: {},
    card,
    charName: 'Eldred',
    userName: 'User',
    messages,
  };
  thShimMain(cfg, zodToSchemaJson);
  return { win, sent, of: (type) => sent.filter((m) => m.type === type).map((m) => m.payload) };
}

test('thCardData: lấy tên worldbook, regex, entry từ card', () => {
  const c = thCardData(cardData);
  assert.equal(c.worldName, 'Sổ Eldred');
  assert.equal(c.regexes.length, 2);
  assert.equal(c.entries.length, 2);
  assert.deepEqual(c.alternate_greetings, ['chào 2']);
  assert.equal(thCardData({}).worldName, null);
});

test('shim: getTavernRegexes / getWorldbook / getCharacter trả dữ liệu card theo kiểu TH', async () => {
  const { win } = runShim({ card: thCardData(cardData) });
  assert.equal(win.isCharacterTavernRegexesEnabled(), true);
  const rx = win.getTavernRegexes({ type: 'character' });
  assert.equal(rx.length, 2);
  assert.equal(rx[0].script_name, 'Mở màn');
  assert.equal(rx[0].enabled, true);
  assert.deepEqual(rx[0].source, { user_input: false, ai_output: true, slash_command: false, world_info: false, reasoning: false });
  assert.deepEqual(rx[0].destination, { display: true, prompt: false });
  assert.equal(rx[0].max_depth, 2);
  assert.equal(rx[1].enabled, false);
  assert.deepEqual(rx[1].destination, { display: false, prompt: true });
  assert.deepEqual(win.getTavernRegexes({ type: 'global' }), []);

  assert.deepEqual(win.getWorldbookNames(), ['Sổ Eldred']);
  assert.deepEqual(win.getCharWorldbookNames('current'), { primary: 'Sổ Eldred', additional: [] });
  const wb = await win.getWorldbook('Sổ Eldred');
  assert.equal(wb.length, 2);
  assert.equal(wb[0].uid, 3);
  assert.equal(wb[0].strategy.type, 'constant');
  assert.equal(wb[0].position.type, 'at_depth');
  assert.equal(wb[0].position.depth, 2);
  assert.equal(wb[0].position.order, 50);
  assert.equal(wb[1].enabled, false);
  assert.equal(wb[1].strategy.keys_secondary.logic, 'and_all');
  assert.deepEqual(await win.getWorldbook('khác'), []);

  const ch = await win.getCharacter('current');
  assert.equal(ch.worldbook, 'Sổ Eldred');
  assert.deepEqual(ch.first_messages, ['<Mở_màn/>', 'chào 2']);
  assert.equal(ch.extensions.regex_scripts.length, 2);
});

test('shim: mô hình chat — getChatMessages, swipe, tạo/xoá tin nhắn', async () => {
  const { win } = runShim({ messages: [{ name: 'Eldred', is_user: false, mes: 'A', swipes: ['A', 'B'], swipe_id: 0 }] });
  assert.equal(win.getLastMessageId(), 0);
  const [m0] = win.getChatMessages(0, { include_swipes: true });
  assert.deepEqual(m0.swipes, ['A', 'B']);
  assert.equal(m0.role, 'assistant');
  await win.setChatMessages([{ message_id: 0, swipe_id: 1 }], { refresh: 'none' });
  assert.equal(win.getChatMessages(0)[0].message, 'B');
  await win.createChatMessages([{ role: 'user', message: 'xin chào' }], { refresh: 'none' });
  assert.equal(win.getLastMessageId(), 1);
  assert.equal(win.getChatMessages(-1)[0].message, 'xin chào');
  assert.equal(win.getChatMessages('0-1').length, 2);
  await win.deleteChatMessages([1], { refresh: 'none' });
  assert.equal(win.getLastMessageId(), 0);
});

test('shim: đổi biến báo về app (vars), nút dùng chung trong trang ST giả', async () => {
  const { win, of } = runShim({ statData: { HP: 1 } });
  win.insertOrAssignVariables({ stat_data: { HP: 7 } }, { type: 'message' });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(of('vars').at(-1).stat_data, { HP: 7 });
  assert.equal(win.getButtonEvent('Mở'), '__btn_Mở');
  // app đẩy biến ngược vào
  win.__thCore.setStat({ HP: 3 });
  assert.equal(win.getVariables({ type: 'message' }).stat_data.HP, 3);
  // localforage giả
  await win.localforage.setItem('k', { a: 1 });
  assert.deepEqual(await win.localforage.getItem('k'), { a: 1 });
  assert.deepEqual(await win.localforage.keys(), ['k']);
});

test('shim: bindScript gắn API + id/nút riêng vào window của iframe script', () => {
  const { win, of } = runShim({ statData: { HP: 2 } });
  const child = { console: { error() {}, warn() {}, info() {}, log() {} }, addEventListener() {} };
  win.__thCore.bindScript(child, { id: 'x1', name: 'Shop', buttons: [{ name: 'Mua', visible: true }], offset: 2 });
  assert.equal(child.getScriptId(), 'x1');
  assert.equal(child.getScriptName(), 'Shop');
  assert.deepEqual(child.getScriptButtons().map((b) => b.name), ['Mua']);
  assert.equal(child.getVariables({ type: 'message' }).stat_data.HP, 2);
  assert.equal(child.SillyTavern, win.SillyTavern);
  child.console.error('hỏng');
  assert.equal(of('log').at(-1).script, 'Shop');
  // khung khối html giữ jQuery riêng
  const fence = { console: {}, addEventListener() {}, $: 'của khung' };
  win.$ = 'của trang';
  win.__thCore.bindScript(fence, { id: 'f1', name: 'Khối html', fence: true, messageId: 0 });
  assert.equal(fence.$, 'của khung');
  assert.equal(fence.getCurrentMessageId(), 0);
});

test('buildStChatSrcdoc: trang ST giả, danh sách script chạy, nút hiện', () => {
  const scripts = [
    sc('Mở màn', "import { registerMvuSchema } from 'https://x/mvu_zod.js';\nregisterMvuSchema(z.object({}));", { button: { enabled: true, buttons: [{ name: 'Sổ tay', visible: true }, { name: 'Ẩn', visible: false }] } }),
    sc('Rỗng', '   '),
    sc('Tắt', 'x()', { enabled: false }),
    sc('Khung', "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'"),
  ];
  const out = buildStChatSrcdoc({ channel: 'ch1', messages: [{ name: 'Eldred', is_user: false, mes: 'A', swipes: ['A'], swipe_id: 0 }], display: ['A'], scripts, statData: {}, characterVars: {}, charName: 'Eldred', userName: 'User', libsText: '', cardData });
  assert.equal(out.scriptCount, 1);
  assert.deepEqual(out.buttons, ['Sổ tay']);
  assert.equal(out.scripts[0].name, 'Mở màn');
  assert.match(out.scripts[0].code, /__thShim\.mvuZod/);
  assert.match(out.html, /<div id="chat">/);
  assert.match(out.html, /data-btn="Sổ tay"/);
  // code script không nằm trong trang (chạy trong iframe con riêng)
  assert.doesNotMatch(out.html, /registerMvuSchema\(z\.object/);
  assert.match(out.html, /"worldName":"Sổ Eldred"/);
});

test('stBootUrl: trang khởi động data: nhận HTML theo kênh', () => {
  const u = stBootUrl('ch9');
  assert.ok(u.startsWith('data:text/html'));
  const html = decodeURIComponent(u.slice(u.indexOf(',') + 1));
  assert.match(html, /__stBoot!=="ch9"/);
  assert.match(html, /__stBootReady:"ch9"/);
});
