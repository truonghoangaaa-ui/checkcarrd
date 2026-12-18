/**
 * Đọc extension Tavern Helper (JS-Slash-Runner) đã cài trong SillyTavern và sinh ra
 * public/js/th-api.js — danh mục API thật (tên hàm, sự kiện, API đã bỏ) cho app dùng
 * để giả lập môi trường TH và kiểm tra script.
 *
 *   node scripts/sync-th-api.mjs "D:/1 SLTV/SillyTavern-1.14/public/scripts/extensions/third-party/JS-Slash-Runner"
 *
 * Chạy lại mỗi khi cập nhật Tavern Helper.
 */
import fs from 'node:fs';
import path from 'node:path';

const extDir = process.argv[2] || 'D:/1 SLTV/SillyTavern-1.14/public/scripts/extensions/third-party/JS-Slash-Runner';
const read = (p) => fs.readFileSync(path.join(extDir, p), 'utf8');

const manifest = JSON.parse(read('manifest.json'));

/** Lấy khối object literal bắt đầu từ vị trí `{` (đếm ngoặc, bỏ qua chuỗi/comment đơn giản). */
function objectBlock(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i);
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(openIdx + 1, i);
  }
  throw new Error('unbalanced');
}

/** Khóa cấp 1 của object literal (`name,` hoặc `name: value,`), bỏ qua khối con. */
function topKeys(body) {
  const keys = [];
  let depth = 0;
  let token = '';
  let atStart = true;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '/' && body[i + 1] === '/') {
      i = body.indexOf('\n', i);
      if (i < 0) break;
      continue;
    }
    if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c)) depth--;
    if (depth !== 0) continue;
    if (atStart && /[\w$]/.test(c)) token += c;
    else if (atStart && token && (c === ',' || c === ':' || /\s/.test(c))) {
      keys.push(token);
      token = '';
      atStart = false;
    }
    if (c === ',' && depth === 0) {
      atStart = true;
      token = '';
    }
  }
  if (token) keys.push(token);
  return keys;
}

const indexTs = read('src/function/index.ts');
const fnStart = indexTs.indexOf('function getTavernHelper()');
const retObj = objectBlock(indexTs, indexTs.indexOf('{', indexTs.indexOf('return', fnStart)));
const topLevel = topKeys(retObj).filter((k) => !k.startsWith('_'));
const bindBody = objectBlock(retObj, retObj.indexOf('{', retObj.indexOf('_bind:')));
const bound = topKeys(bindBody).map((k) => k.replace(/^_/, ''));

function eventMap(name) {
  const src = read('src/function/event.ts');
  const at = src.indexOf(`export const ${name} =`);
  const body = objectBlock(src, src.indexOf('{', at));
  const out = {};
  for (const m of body.matchAll(/([A-Z0-9_]+)\s*:\s*'([^']+)'/g)) out[m[1]] = m[2];
  return out;
}

const deprecated = {};
for (const dir of ['@types/function', '@types/iframe']) {
  for (const f of fs.readdirSync(path.join(extDir, dir))) {
    const src = read(`${dir}/${f}`);
    // chỉ lấy khối /** … @deprecated … */ đứng NGAY trước declare (không bắt nhầm thuộc tính)
    for (const m of src.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*?@deprecated((?:(?!\*\/)[^\n])*)(?:(?!\*\/)[\s\S])*)\*\/\s*declare\s+(?:function|const)\s+([\w$]+)/g)) {
      deprecated[m[3]] = m[2].replace(/[\s*]+$/, '').trim();
    }
  }
}

// thư viện TH cấp sẵn trong iframe (predefine.js + third_party_*.html)
const libs = ['_', '$', 'jQuery', 'z', 'YAML', 'toastr', 'showdown', 'EjsTemplate', 'SillyTavern', 'TavernHelper', 'Mvu', 'Vue', 'VueRouter'];
const api = {
  version: manifest.version,
  source: 'JS-Slash-Runner',
  globals: [...new Set([...topLevel, ...bound])].sort(),
  bound: bound.sort(),
  libs,
  tavern_events: eventMap('tavern_events'),
  iframe_events: eventMap('iframe_events'),
  deprecated,
};

const out = `/* Sinh tự động bởi scripts/sync-th-api.mjs từ Tavern Helper ${api.version} — đừng sửa tay. */
export const TH_API = ${JSON.stringify(api, null, 2)};
`;
fs.writeFileSync('public/js/th-api.js', out);
console.log(`Tavern Helper ${api.version}: ${api.globals.length} hàm, ${Object.keys(api.tavern_events).length} tavern_events, ${Object.keys(api.iframe_events).length} iframe_events, ${Object.keys(deprecated).length} API cũ`);
