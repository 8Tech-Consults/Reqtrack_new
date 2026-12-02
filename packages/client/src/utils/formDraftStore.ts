// Keeps unfinished form work in this browser so people can leave a form and come
// back to it. Typed fields live in localStorage (JSON); picked files live in
// IndexedDB, which - unlike localStorage - can hold File objects.
//
// Everything here is best-effort: private windows, blocked or full storage just
// mean no draft is kept. Nothing in this module ever throws to the caller.

// Key prefix of unfinished accountability forms (cleared on logout).
export const ACCOUNTABILITY_DRAFT_PREFIX = 'accountability-draft:';

const DB_NAME = 'reqtrack-drafts';
const STORE = 'files';
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // drafts older than 14 days are dropped

type StoredFields<T> = { savedAt: number; fields: T };

export type LoadedDraft<T> = {
  fields: T;
  files: Record<string, File>;
  savedAt: number;
};

// ── IndexedDB (files) ────────────────────────────────────────────────────────
let dbPromise: Promise<IDBDatabase | null> | null = null;

const openDb = (): Promise<IDBDatabase | null> => {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
};

const withStore = async <R>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<R> | void
): Promise<R | null> => {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request ? (request.result as R) : null);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
};

// ── localStorage (fields) ────────────────────────────────────────────────────
const readFields = <T>(key: string): StoredFields<T> | null => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredFields<T>;
    return parsed && typeof parsed.savedAt === 'number' ? parsed : null;
  } catch {
    return null;
  }
};

// ── Public API ───────────────────────────────────────────────────────────────
export const saveDraft = async <T>(key: string, fields: T, files: Record<string, File | null | undefined>) => {
  try {
    localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), fields } satisfies StoredFields<T>));
  } catch {
    // Storage full or blocked: keep going without a draft.
  }
  const picked = Object.fromEntries(Object.entries(files).filter(([, file]) => file instanceof File)) as Record<
    string,
    File
  >;
  await withStore<unknown>('readwrite', (store) => {
    if (Object.keys(picked).length) store.put(picked, key);
    else store.delete(key);
  });
};

export const loadDraft = async <T>(key: string): Promise<LoadedDraft<T> | null> => {
  const stored = readFields<T>(key);
  if (!stored) return null;
  if (Date.now() - stored.savedAt > MAX_AGE_MS) {
    await clearDraft(key);
    return null;
  }
  const files = ((await withStore<Record<string, File>>('readonly', (store) => store.get(key))) || {}) as Record<
    string,
    File
  >;
  return { fields: stored.fields, files, savedAt: stored.savedAt };
};

export const clearDraft = async (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
  await withStore('readwrite', (store) => store.delete(key));
};

// Remove every draft whose key starts with the prefix (e.g. on logout).
export const clearAllDrafts = async (prefix: string) => {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .forEach((key) => localStorage.removeItem(key));
  } catch {
    // ignore
  }
  await withStore('readwrite', (store) =>
    store.delete(IDBKeyRange.bound(prefix, `${prefix}￿`))
  );
};
