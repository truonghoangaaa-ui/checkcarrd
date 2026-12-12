/**
 * Lưu từ điển người dùng nạp (VietPhrase / Names / Phiên âm) trong IndexedDB của trình duyệt
 * — file từ điển thường vài MB, vượt giới hạn localStorage. Không gửi đi đâu cả.
 */
const DB_NAME = 'st-card-studio';
const STORE = 'dictionaries';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Trình duyệt không hỗ trợ IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'name' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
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
