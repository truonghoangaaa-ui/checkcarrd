/**
 * Kiểm thử xuất card thành ảnh PNG — npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';

import { embedCardInPng, readPngChunks, writePngChunks, listCardChunks, crc32, toCharaV2 } from '../public/js/png-card.js';
import { parsePngCardBuffer, normalizeCardData, exportCardV3Json } from '../public/js/card-parser.js';
import { createDemoCard } from '../public/js/demo-card.js';

/** PNG RGBA thật, w×h, dùng zlib của Node. */
function makePng(w = 4, h = 3) {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([x * 60, y * 80, 200, 255], y * (1 + w * 4) + 1 + x * 4);
  return writePngChunks([
    { type: 'IHDR', data: ihdr },
    { type: 'IDAT', data: new Uint8Array(deflateSync(raw)) },
    { type: 'IEND', data: new Uint8Array(0) },
  ]);
}

const toArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

test('crc32 matches the standard check value', () => {
  assert.equal((crc32(new TextEncoder().encode('123456789')) ^ 0xffffffff) >>> 0, 0xcbf43926);
});

test('embed → parsePngCardBuffer round-trips a full CCv3 card (Unicode, worldbook, scripts)', () => {
  const card = normalizeCardData(createDemoCard());
  card.data.name = 'Thử nghiệm 天元 ✨';
  const json = exportCardV3Json(card);
  const png = embedCardInPng(makePng(), json);
  const back = parsePngCardBuffer(toArrayBuffer(png));
  assert.equal(back.chunkUsed, 'ccv3');
  assert.deepEqual(back.json, JSON.parse(json));
  assert.deepEqual(listCardChunks(png), ['chara', 'ccv3']);
});

test('file xuất chỉ có phần thuộc chuẩn card, không lẫn dữ liệu riêng của app', () => {
  const card = normalizeCardData(createDemoCard(), { filename: 'a.json' });
  Object.assign(card, { avatarUrl: 'blob:x', fileName: 'a.json', thRuntime: { scripts: [] } });
  assert.deepEqual(Object.keys(JSON.parse(exportCardV3Json(card))), ['spec', 'spec_version', 'data']);
});

test('chara (V2) chunk carries a valid chara_card_v2 copy', () => {
  const card = JSON.parse(exportCardV3Json(normalizeCardData(createDemoCard())));
  const png = embedCardInPng(makePng(), card);
  const chunks = readPngChunks(png);
  const chara = chunks.find((c) => new TextDecoder().decode(c.data.subarray(0, 6)) === 'chara\0');
  const v2 = JSON.parse(Buffer.from(new TextDecoder().decode(chara.data.subarray(6)), 'base64').toString('utf8'));
  assert.equal(v2.spec, 'chara_card_v2');
  assert.equal(v2.data.name, card.data.name);
  assert.equal(v2.data.character_book.entries.length, card.data.character_book.entries.length);
  assert.deepEqual(toCharaV2(card).data.first_mes, card.data.first_mes);
});

test('re-exporting replaces old card chunks instead of stacking them; image data untouched', () => {
  const base = makePng();
  const first = embedCardInPng(base, { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'A' } });
  const second = embedCardInPng(first, { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'B' } });
  assert.deepEqual(listCardChunks(second), ['chara', 'ccv3']);
  assert.equal(parsePngCardBuffer(toArrayBuffer(second)).json.data.name, 'B');
  const idat = (b) => readPngChunks(b).find((c) => c.type === 'IDAT').data;
  assert.deepEqual(idat(second), idat(base));
  const types = readPngChunks(second).map((c) => c.type);
  assert.equal(types[0], 'IHDR');
  assert.equal(types[types.length - 1], 'IEND');
});

test('every chunk CRC in the output is valid', () => {
  const png = embedCardInPng(makePng(), { spec: 'chara_card_v3', data: { name: 'CRC' } });
  const view = new DataView(png.buffer);
  let off = 8;
  while (off < png.length) {
    const len = view.getUint32(off);
    const stored = view.getUint32(off + 8 + len);
    const calc = (crc32(png.subarray(off + 4, off + 8 + len)) ^ 0xffffffff) >>> 0;
    assert.equal(stored, calc);
    off += 12 + len;
  }
});

test('large cards (multi-MB) embed fine', () => {
  const big = { spec: 'chara_card_v3', data: { name: 'Big', description: 'Đ'.repeat(1_500_000) } };
  const png = embedCardInPng(makePng(), big);
  assert.equal(parsePngCardBuffer(toArrayBuffer(png)).json.data.description.length, 1_500_000);
});

test('rejects non-PNG input', () => {
  assert.throws(() => embedCardInPng(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), { data: {} }), /PNG/);
});
