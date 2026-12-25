/**
 * Persistent archive storage.
 *
 * The archive holds whole puzzle libraries, generated puzzles and the solved
 * set, which easily exceeds the roughly 4 KB a cookie may carry (Default.json
 * alone is around 1 MB), so it is stored in IndexedDB rather than a cookie.
 * Writes are serialized in call order: a slow earlier write can never land
 * after a later one and resurrect stale books. If IndexedDB is unavailable or
 * fails, the same plain JSON value is kept in localStorage instead; storage
 * problems never crash the app.
 */
const DB_NAME = 'pane-by-pane';
const DB_VERSION = 1;
const STORE_NAME = 'archive';
const ARCHIVE_KEY = 'archive';
const FALLBACK_KEY = 'pbp:archive';
const OPEN_TIMEOUT_MS = 3000;

let dbPromise: Promise<IDBDatabase | null> | null = null;
let useFallback = false;
let writeChain: Promise<void> = Promise.resolve();

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null): void => {
      if (settled) {
        db?.close();
        return;
      }
      settled = true;
      resolve(db);
    };
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => finish(request.result);
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
      setTimeout(() => finish(null), OPEN_TIMEOUT_MS);
    } catch {
      finish(null);
    }
  });
}

async function database(): Promise<IDBDatabase | null> {
  if (!dbPromise) dbPromise = openDatabase();
  const db = await dbPromise;
  if (!db) useFallback = true;
  return db;
}

function readWithDb(db: IDBDatabase): Promise<unknown> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).get(ARCHIVE_KEY);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('archive read failed'));
      tx.onabort = () => reject(tx.error ?? new Error('archive read aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

function writeWithDb(db: IDBDatabase, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, ARCHIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('archive write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('archive write aborted'));
    } catch (error) {
      reject(error);
    }
  });
}

function readFallback(): unknown {
  try {
    const text = localStorage.getItem(FALLBACK_KEY);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeFallback(value: unknown): void {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage disabled: keep playing, persistence is best effort.
  }
}

/** Load the stored archive value, or null when nothing usable is saved. */
export async function loadArchive(): Promise<unknown> {
  try {
    const db = await database();
    if (db && !useFallback) {
      try {
        const value = await readWithDb(db);
        if (value !== undefined && value !== null) return value;
      } catch {
        useFallback = true;
      }
    }
    return readFallback();
  } catch {
    return readFallback();
  }
}

function cloneArchive(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

async function writeArchive(value: unknown): Promise<void> {
  try {
    const db = useFallback ? null : await database();
    if (db) {
      try {
        await writeWithDb(db, value);
        return;
      } catch {
        useFallback = true;
      }
    }
  } catch {
    useFallback = true;
  }
  writeFallback(value);
}

/**
 * Queue a whole-archive write. The value is snapshotted synchronously so a
 * caller mutating its state afterwards cannot change what is written; the
 * queued write runs after every earlier write.
 */
export function saveArchive(value: unknown): Promise<void> {
  const snapshot = cloneArchive(value);
  if (snapshot === null) return Promise.resolve();
  writeChain = writeChain.then(
    () => writeArchive(snapshot),
    () => writeArchive(snapshot),
  );
  return writeChain;
}
