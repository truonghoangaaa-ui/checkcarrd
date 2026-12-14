/**
 * Ghi Character Card vào ảnh PNG theo chuẩn SillyTavern:
 *  - chunk tEXt "chara" = base64(JSON chara_card_v2)  → tương thích ST bản cũ / các app khác
 *  - chunk tEXt "ccv3"  = base64(JSON chara_card_v3)  → ST đọc ưu tiên chunk này
 * Mọi chunk metadata card cũ (tEXt/iTXt/zTXt "chara"/"ccv3") bị gỡ trước khi chèn chunk mới ngay trước IEND.
 * Module thuần (không DOM) — phần vẽ ảnh nền nằm ở card-image.js.
 */

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CARD_KEYWORDS = new Set(['chara', 'ccv3']);

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}

export function crc32(bytes, crc = 0xffffffff) {
  const t = crcTable();
  for (let i = 0; i < bytes.length; i++) crc = t[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return crc >>> 0;
}

export function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return btoa(bin);
}

export function isPng(bytes) {
  return bytes.length > 8 && PNG_SIG.every((b, i) => bytes[i] === b);
}

/** Tách PNG thành danh sách chunk { type, data } (data = Uint8Array, không gồm length/CRC). */
export function readPngChunks(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isPng(bytes)) throw new Error('Dữ liệu không phải ảnh PNG hợp lệ.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let off = 8;
  while (off + 12 <= bytes.length) {
    const len = view.getUint32(off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const end = off + 8 + len;
    if (end + 4 > bytes.length) throw new Error(`PNG bị cắt cụt ở chunk ${type}.`);
    chunks.push({ type, data: bytes.subarray(off + 8, end) });
    off = end + 4;
    if (type === 'IEND') break;
  }
  if (!chunks.length || chunks[0].type !== 'IHDR') throw new Error('PNG thiếu chunk IHDR.');
  if (chunks[chunks.length - 1].type !== 'IEND') throw new Error('PNG thiếu chunk IEND.');
  return chunks;
}

export function writePngChunks(chunks) {
  const total = 8 + chunks.reduce((n, c) => n + 12 + c.data.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(PNG_SIG, 0);
  let off = 8;
  for (const c of chunks) {
    view.setUint32(off, c.data.length);
    const typeBytes = new Uint8Array([...c.type].map((ch) => ch.charCodeAt(0)));
    out.set(typeBytes, off + 4);
    out.set(c.data, off + 8);
    const crcInput = new Uint8Array(4 + c.data.length);
    crcInput.set(typeBytes, 0);
    crcInput.set(c.data, 4);
    view.setUint32(off + 8 + c.data.length, crc32(crcInput) ^ 0xffffffff);
    off += 12 + c.data.length;
  }
  return out;
}

function textChunk(keyword, text) {
  const k = new TextEncoder().encode(keyword); // keyword ASCII
  const v = new TextEncoder().encode(text); // base64 → ASCII
  const data = new Uint8Array(k.length + 1 + v.length);
  data.set(k, 0);
  data[k.length] = 0;
  data.set(v, k.length + 1);
  return { type: 'tEXt', data };
}

function chunkKeyword(c) {
  if (!['tEXt', 'iTXt', 'zTXt'].includes(c.type)) return null;
  const nul = c.data.indexOf(0);
  if (nul <= 0) return null;
  return String.fromCharCode(...c.data.subarray(0, Math.min(nul, 79))).toLowerCase();
}

/** Bản V2 của card để ghi chunk "chara" (ST và nhiều frontend cũ chỉ đọc chunk này). */
export function toCharaV2(cardV3) {
  const data = JSON.parse(JSON.stringify(cardV3.data || {}));
  delete data.group_only_greetings;
  delete data.assets;
  delete data.nickname;
  delete data.creator_notes_multilingual;
  delete data.source;
  delete data.creation_date;
  delete data.modification_date;
  return { spec: 'chara_card_v2', spec_version: '2.0', data };
}

/**
 * Nhúng card vào PNG.
 * @param {Uint8Array|ArrayBuffer} pngBytes ảnh nền PNG
 * @param {object|string} cardV3 object hoặc chuỗi JSON chara_card_v3 (đã sạch, như exportCardV3Json)
 * @param {{ includeV2?: boolean }} opts
 */
export function embedCardInPng(pngBytes, cardV3, { includeV2 = true } = {}) {
  const card = typeof cardV3 === 'string' ? JSON.parse(cardV3) : cardV3;
  const chunks = readPngChunks(pngBytes).filter((c) => !CARD_KEYWORDS.has(chunkKeyword(c)));
  const extra = [];
  if (includeV2) extra.push(textChunk('chara', encodeBase64Utf8(JSON.stringify(toCharaV2(card)))));
  extra.push(textChunk('ccv3', encodeBase64Utf8(JSON.stringify(card))));
  chunks.splice(chunks.length - 1, 0, ...extra);
  return writePngChunks(chunks);
}

/** Đọc lại các keyword metadata card trong PNG (để kiểm tra sau khi ghi). */
export function listCardChunks(pngBytes) {
  return readPngChunks(pngBytes)
    .map(chunkKeyword)
    .filter((k) => k && CARD_KEYWORDS.has(k));
}
