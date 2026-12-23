/**
 * SillyTavern Card & Worldbook Parser / Exporter
 * Supports:
 *  - CCv3 (chara_card_v3) & CCv2 (chara_card_v2) JSON
 *  - Standalone SillyTavern World Info JSON (entries map with `disable`)
 *  - PNG tEXt chunks (`ccv3` priority over `chara`)
 *  - .charx ZIP bundles (card.json + embedded avatar)
 */

import { deepClone, decodeBase64Utf8 } from './utils.js';

export const POSITION_LABELS = {
  0: 'Trước mô tả nhân vật',
  1: 'Sau mô tả nhân vật',
  2: "Đầu Author's Note",
  3: "Cuối Author's Note",
  4: 'Theo độ sâu trong chat (@D)',
  5: 'Trước hội thoại mẫu',
  6: 'Sau hội thoại mẫu',
  7: 'Outlet',
};

export const SELECTIVE_LOGIC_LABELS = {
  0: 'Có ít nhất một từ phụ (AND ANY)',
  1: 'Không có đủ mọi từ phụ (NOT ALL)',
  2: 'Không có từ phụ nào (NOT ANY)',
  3: 'Có đủ mọi từ phụ (AND ALL)',
};

export const ROLE_LABELS = {
  0: 'system',
  1: 'user',
  2: 'assistant',
  system: 'system',
  user: 'user',
  assistant: 'assistant',
};

/**
 * Normalize a single worldbook entry into a uniform CCv3 character_book shape
 * while keeping extensions intact.
 */
export function normalizeEntry(raw, fallbackId = 0, isStandalone = false) {
  const e = deepClone(raw || {});
  const ext = e.extensions && typeof e.extensions === 'object' ? e.extensions : {};

  // Handle enabled vs disable inversion cleanly
  let enabled = true;
  if (typeof e.enabled === 'boolean') {
    enabled = e.enabled;
  } else if (typeof e.disable === 'boolean') {
    enabled = !e.disable;
  } else if (isStandalone && e.disable !== undefined) {
    enabled = !Boolean(e.disable);
  }

  const keys = Array.isArray(e.keys)
    ? e.keys
    : Array.isArray(e.key)
      ? e.key
      : [];
  const secondaryKeys = Array.isArray(e.secondary_keys)
    ? e.secondary_keys
    : Array.isArray(e.keysecondary)
      ? e.keysecondary
      : [];

  let numericPos = 0;
  if (typeof ext.position === 'number') numericPos = ext.position;
  else if (typeof e.position === 'number') numericPos = e.position;
  else if (e.position === 'after_char') numericPos = 1;
  else if (e.position === 'before_char') numericPos = 0;

  const depth = typeof ext.depth === 'number'
    ? ext.depth
    : typeof e.depth === 'number'
      ? e.depth
      : 4;

  const role = ext.role !== undefined
    ? ext.role
    : e.role !== undefined
      ? e.role
      : 0;

  const selectiveLogic = typeof ext.selectiveLogic === 'number'
    ? ext.selectiveLogic
    : typeof e.selectiveLogic === 'number'
      ? e.selectiveLogic
      : 0;

  const order = typeof e.insertion_order === 'number'
    ? e.insertion_order
    : typeof e.order === 'number'
      ? e.order
      : 100;

  return {
    id: e.id ?? e.uid ?? fallbackId,
    keys: keys.map(String),
    secondary_keys: secondaryKeys.map(String),
    comment: e.comment ?? e.name ?? `Entry #${e.id ?? e.uid ?? fallbackId}`,
    content: String(e.content ?? ''),
    constant: Boolean(e.constant),
    selective: e.selective !== undefined ? Boolean(e.selective) : true,
    insertion_order: order,
    enabled,
    position: numericPos === 1 ? 'after_char' : 'before_char',
    use_regex: e.use_regex !== undefined ? Boolean(e.use_regex) : true,
    priority: e.priority ?? 10,
    extensions: {
      ...ext,
      position: numericPos,
      depth,
      role,
      selectiveLogic,
      prevent_recursion: Boolean(ext.prevent_recursion ?? e.preventRecursion ?? e.prevent_recursion ?? false),
      exclude_recursion: Boolean(ext.exclude_recursion ?? e.excludeRecursion ?? e.exclude_recursion ?? false),
      ignore_budget: Boolean(ext.ignore_budget ?? e.ignoreBudget ?? false),
      probability: ext.probability ?? e.probability ?? 100,
      useProbability: ext.useProbability ?? e.useProbability ?? true,
    },
    _rawHadDisableFlag: typeof e.disable === 'boolean',
  };
}

/**
 * Normalize any supported JSON object into internal CCv3 Studio state
 */
export function normalizeCardData(json, sourceMeta = {}) {
  // Case 1: Standalone Worldbook JSON (`entries` object map or array, no `data` / `first_mes`)
  if (json && json.entries && !json.data && !json.first_mes && !json.spec) {
    const rawList = Array.isArray(json.entries)
      ? json.entries
      : Object.values(json.entries);
    const entries = rawList.map((item, idx) => normalizeEntry(item, idx, true));
    const wbName = json.name || sourceMeta.filename?.replace(/\.json$/i, '') || 'Standalone Worldbook';

    return {
      sourceType: 'worldbook',
      avatarUrl: sourceMeta.avatarUrl || null,
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: wbName,
        nickname: '',
        description: '',
        personality: '',
        scenario: '',
        first_mes: '',
        mes_example: '',
        creator_notes: 'Imported từ Standalone Worldbook JSON.',
        system_prompt: '',
        post_history_instructions: '',
        alternate_greetings: [],
        group_only_greetings: [],
        tags: ['worldbook'],
        creator: '',
        character_version: '1.0',
        extensions: {
          world: wbName,
          depth_prompt: { prompt: '', depth: 4, role: 'system' },
          regex_scripts: [],
          tavern_helper: { scripts: [], variables: {} },
        },
        character_book: {
          name: wbName,
          description: json.description || '',
          scan_depth: json.scan_depth ?? 4,
          token_budget: json.token_budget ?? 2048,
          recursive_scanning: Boolean(json.recursive_scanning),
          extensions: json.extensions || {},
          entries,
        },
      },
    };
  }

  // Case 2: CCv3 or CCv2 (has `data` object) or flat CCv1
  const isV2V3 = Boolean(json && json.data && typeof json.data === 'object');
  const d = deepClone(isV2V3 ? json.data : (json || {}));
  const ext = d.extensions && typeof d.extensions === 'object' ? d.extensions : {};

  // Normalize tavern_helper scripts (support legacy TavernHelper_scripts too)
  let thScripts = [];
  if (ext.tavern_helper && Array.isArray(ext.tavern_helper.scripts)) {
    thScripts = ext.tavern_helper.scripts;
  } else if (Array.isArray(ext.TavernHelper_scripts)) {
    thScripts = ext.TavernHelper_scripts;
  } else if (Array.isArray(ext.tavern_helper)) {
    // Handle tuple format [["scripts", [...]], ["variables", {...}]]
    const scriptPair = ext.tavern_helper.find((item) => Array.isArray(item) && item[0] === 'scripts');
    if (scriptPair && Array.isArray(scriptPair[1])) thScripts = scriptPair[1];
  }

  // Normalize character_book
  const rawBook = d.character_book && typeof d.character_book === 'object' ? d.character_book : null;
  const rawEntries = rawBook
    ? (Array.isArray(rawBook.entries) ? rawBook.entries : Object.values(rawBook.entries || {}))
    : [];
  const entries = rawEntries.map((item, idx) => normalizeEntry(item, idx, false));

  const bookName = rawBook?.name || ext.world || d.name || 'Worldbook';

  return {
    sourceType: isV2V3 ? (json.spec || 'chara_card_v2') : 'chara_card_v1',
    avatarUrl: sourceMeta.avatarUrl || null,
    spec: json.spec || 'chara_card_v3',
    spec_version: json.spec_version || '3.0',
    data: {
      name: d.name || 'Untitled Card',
      nickname: d.nickname || '',
      description: d.description || '',
      personality: d.personality || '',
      scenario: d.scenario || '',
      first_mes: d.first_mes || '',
      mes_example: d.mes_example || '',
      creator_notes: d.creator_notes || '',
      system_prompt: d.system_prompt || '',
      post_history_instructions: d.post_history_instructions || '',
      alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings : [],
      group_only_greetings: Array.isArray(d.group_only_greetings) ? d.group_only_greetings : [],
      tags: Array.isArray(d.tags) ? d.tags : [],
      creator: d.creator || '',
      character_version: d.character_version || '',
      creation_date: d.creation_date || Math.floor(Date.now() / 1000),
      modification_date: d.modification_date || Math.floor(Date.now() / 1000),
      extensions: {
        ...ext,
        world: ext.world ?? '',
        depth_prompt: ext.depth_prompt || { prompt: '', depth: 4, role: 'system' },
        regex_scripts: Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [],
        tavern_helper: {
          scripts: thScripts,
          variables: (ext.tavern_helper && !Array.isArray(ext.tavern_helper) && ext.tavern_helper.variables) || {},
        },
      },
      character_book: {
        name: bookName,
        description: rawBook?.description || '',
        scan_depth: rawBook?.scan_depth ?? 4,
        token_budget: rawBook?.token_budget ?? 2048,
        recursive_scanning: Boolean(rawBook?.recursive_scanning),
        extensions: rawBook?.extensions || {},
        entries,
      },
    },
  };
}

/**
 * Parse PNG binary buffer for `ccv3` (priority) or `chara` tEXt chunk.
 */
export function parsePngCardBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  // Check PNG signature
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== sig[i]) {
      throw new Error('File không phải ảnh PNG hợp lệ.');
    }
  }

  const view = new DataView(arrayBuffer);
  let offset = 8;
  const chunks = {};

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.length) break;

    if (type === 'tEXt') {
      const chunkData = bytes.subarray(dataStart, dataEnd);
      const nulIdx = chunkData.indexOf(0);
      if (nulIdx > 0) {
        const keyword = new TextDecoder('latin1').decode(chunkData.subarray(0, nulIdx)).toLowerCase();
        const textVal = new TextDecoder('latin1').decode(chunkData.subarray(nulIdx + 1));
        chunks[keyword] = textVal;
      }
    }

    offset = dataEnd + 4; // skip CRC
    if (type === 'IEND') break;
  }

  const rawBase64 = chunks.ccv3 || chunks.chara;
  if (!rawBase64) {
    throw new Error('Không tìm thấy chunk tEXt "ccv3" hoặc "chara" trong ảnh PNG (ảnh có thể đã bị nén mất metadata).');
  }

  const jsonStr = decodeBase64Utf8(rawBase64);
  const parsed = JSON.parse(jsonStr);
  return {
    json: parsed,
    chunkUsed: chunks.ccv3 ? 'ccv3' : 'chara',
  };
}

/**
 * Minimal browser-native ZIP reader for .charx (CCv3 ZIP) using DecompressionStream
 */
export async function parseCharxBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Locate End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('File .charx không phải định dạng ZIP hợp lệ.');
  }

  const cdEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const files = new Map();

  for (let i = 0; i < cdEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const name = new TextDecoder('utf-8').decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    // Zip Slip defense
    if (name.includes('..') || name.startsWith('/')) continue;

    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const compData = bytes.subarray(dataStart, dataStart + compSize);

    files.set(name, { method, compData });
  }

  const cardFile = files.get('card.json');
  if (!cardFile) {
    throw new Error('Không tìm thấy card.json ở thư mục gốc của file .charx.');
  }

  const cardBytes = await decompressZipEntry(cardFile);
  const json = JSON.parse(new TextDecoder('utf-8').decode(cardBytes));

  // Optional embedded avatar
  let avatarUrl = null;
  for (const [name, entry] of files.entries()) {
    if (/^assets\/icon\/.*\.(png|jpg|jpeg|webp)$/i.test(name)) {
      const imgBytes = await decompressZipEntry(entry);
      const ext = name.split('.').pop().toLowerCase();
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      avatarUrl = URL.createObjectURL(new Blob([imgBytes], { type: mime }));
      break;
    }
  }

  return { json, avatarUrl };
}

async function decompressZipEntry({ method, compData }) {
  if (method === 0) return compData;
  if (method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Trình duyệt không hỗ trợ DecompressionStream để giải nén .charx.');
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([compData]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error(`Phương thức nén ZIP (${method}) chưa được hỗ trợ.`);
}

/**
 * Export normalized card state to clean CCv3 JSON
 */
export function exportCardV3Json(cardState) {
  // chỉ ghi phần thuộc chuẩn card, không lẫn dữ liệu riêng của app (avatarUrl, fileName, thRuntime…)
  const out = { spec: 'chara_card_v3', spec_version: '3.0', data: deepClone(cardState.data) };
  out.data.modification_date = Math.floor(Date.now() / 1000);

  // Clean internal flags from entries
  if (out.data.character_book && Array.isArray(out.data.character_book.entries)) {
    out.data.character_book.entries = out.data.character_book.entries.map((entry) => {
      const clean = deepClone(entry);
      delete clean._rawHadDisableFlag;
      return clean;
    });
  }

  return JSON.stringify(out, null, 2);
}

/**
 * Export Worldbook to Standalone SillyTavern World Info JSON (entries map with `disable`)
 */
export function exportStandaloneWorldbookJson(cardState) {
  const book = cardState.data.character_book || { entries: [] };
  const entriesMap = {};
  (book.entries || []).forEach((e, idx) => {
    const uid = e.id ?? idx;
    entriesMap[String(uid)] = {
      uid,
      key: e.keys || [],
      keysecondary: e.secondary_keys || [],
      comment: e.comment || '',
      content: e.content || '',
      constant: Boolean(e.constant),
      selective: Boolean(e.selective),
      selectiveLogic: e.extensions?.selectiveLogic ?? 0,
      order: e.insertion_order ?? 100,
      position: e.extensions?.position ?? (e.position === 'after_char' ? 1 : 0),
      disable: !e.enabled,
      excludeRecursion: Boolean(e.extensions?.exclude_recursion),
      preventRecursion: Boolean(e.extensions?.prevent_recursion),
      ignoreBudget: Boolean(e.extensions?.ignore_budget),
      probability: e.extensions?.probability ?? 100,
      useProbability: e.extensions?.useProbability ?? true,
      depth: e.extensions?.depth ?? 4,
      role: e.extensions?.role ?? 0,
    };
  });

  return JSON.stringify(
    {
      name: book.name || cardState.data.name || 'Worldbook',
      entries: entriesMap,
    },
    null,
    2
  );
}
