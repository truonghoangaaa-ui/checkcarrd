/**
 * Lưu từ điển người dùng nạp (VietPhrase / Names / Phiên âm), preset đã nạp và card đang làm dở trong IndexedDB
 * của trình duyệt — file thường vài MB trở lên, vượt giới hạn localStorage. Không gửi đi đâu cả.
 */
const DB_NAME = 'st-card-studio';
const STORE = 'dictionaries';
const PRESET_STORE = 'presets';
const SESSION_STORE = 'session';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Trình duyệt không hỗ trợ IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
      if (!db.objectStoreNames.contains(PRESET_STORE)) db.createObjectStore(PRESET_STORE, { keyPath: 'name' });
      if (!db.objectStoreNames.contains(SESSION_STORE)) db.createObjectStore(SESSION_STORE, { keyPath: 'name' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close(); // tab khác đang nâng cấp → nhường
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Đang mở app ở một tab khác bằng bản cũ — hãy đóng tab đó'));
  });
}

async function tx(mode, fn, store = STORE) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => {
      db.close();
      resolve(result?.result ?? (result instanceof IDBRequest ? undefined : result));
    };
    t.onerror = t.onabort = () => {
      db.close();
      reject(t.error);
    };
  });
}

/** @returns {Promise<{name:string, kind:string, text:string, addedAt:number}[]>} */
export async function listDictionaries() {
  try {
    return (await tx('readonly', (s) => s.getAll())) || [];
  } catch {
    return [];
  }
}

export function saveDictionary(dict) {
  return tx('readwrite', (s) => s.put({ ...dict, addedAt: Date.now() }));
}

export function deleteDictionary(name) {
  return tx('readwrite', (s) => s.delete(name));
}

/* Preset đã nạp ở tab Preset (giữ lại giữa các lần mở app) */

/** @returns {Promise<{name:string, text:string, addedAt:number, edited?:boolean}[]>} */
export async function listSavedPresets() {
  try {
    const all = (await tx('readonly', (s) => s.getAll(), PRESET_STORE)) || [];
    return all.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  } catch {
    return [];
  }
}

/** edited: đã sửa trong app, khác file gốc; giữ addedAt cũ để thứ tự preset không đổi. */
export function savePresetFile(name, text, { edited = false, addedAt = Date.now() } = {}) {
  return tx('readwrite', (s) => s.put({ name, text, addedAt, edited }), PRESET_STORE);
}

export function deletePresetFile(name) {
  return tx('readwrite', (s) => s.delete(name), PRESET_STORE);
}

export function clearPresetFiles() {
  return tx('readwrite', (s) => s.clear(), PRESET_STORE);
}

/* Card đang làm dở — để mở lại sau khi lỡ đóng tab hoặc tải lại trang */

const INFO = 'info'; // phần nhẹ, đọc nhanh lúc mở app
const CARD = 'card';

/** @param {{ cardName: string, fileName: string, edited: boolean, card: object, avatar: Blob|null }} session */
export function saveSession({ card, avatar = null, ...info }) {
  return tx(
    'readwrite',
    (s) => {
      s.put({ name: CARD, card, avatar });
      return s.put({ name: INFO, ...info, savedAt: Date.now() });
    },
    SESSION_STORE
  );
}

export async function sessionInfo() {
  try {
    return (await tx('readonly', (s) => s.get(INFO), SESSION_STORE)) || null;
  } catch {
    return null;
  }
}

export async function loadSession() {
  return (await tx('readonly', (s) => s.get(CARD), SESSION_STORE)) || null;
}

export function clearSession() {
  return tx(
    'readwrite',
    (s) => {
      s.delete(CARD);
      return s.delete(INFO);
    },
    SESSION_STORE
  );
}

/* Truyện đang đọc: danh sách chương, mục lục, chỗ đọc dở */

const STORY = 'story';

export function saveStory(story) {
  return tx('readwrite', (s) => s.put({ name: STORY, ...story }), SESSION_STORE);
}

export async function loadStory() {
  try {
    return (await tx('readonly', (s) => s.get(STORY), SESSION_STORE)) || null;
  } catch {
    return null;
  }
}
