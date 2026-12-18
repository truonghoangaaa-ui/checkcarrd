/**
 * Lưu từ điển người dùng nạp (VietPhrase / Names / Phiên âm) và preset đã nạp trong IndexedDB của trình duyệt
 * — file từ điển thường vài MB, vượt giới hạn localStorage. Không gửi đi đâu cả.
 */
const DB_NAME = 'st-card-studio';
const STORE = 'dictionaries';
const PRESET_STORE = 'presets';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Trình duyệt không hỗ trợ IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
      if (!db.objectStoreNames.contains(PRESET_STORE)) db.createObjectStore(PRESET_STORE, { keyPath: 'name' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn, store = STORE) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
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

/** @returns {Promise<{name:string, text:string, addedAt:number}[]>} */
export async function listSavedPresets() {
  try {
    const all = (await tx('readonly', (s) => s.getAll(), PRESET_STORE)) || [];
    return all.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  } catch {
    return [];
  }
}

export function savePresetFile(name, text) {
  return tx('readwrite', (s) => s.put({ name, text, addedAt: Date.now() }), PRESET_STORE);
}

export function deletePresetFile(name) {
  return tx('readwrite', (s) => s.delete(name), PRESET_STORE);
}

export function clearPresetFiles() {
  return tx('readwrite', (s) => s.clear(), PRESET_STORE);
}
