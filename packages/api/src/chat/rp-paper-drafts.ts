/** Browser drafts, including pictures, kept apart by author and by the paper being written. */
const DATABASE = "manytowns-paper-drafts";
const STORE = "drafts";
let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  if (opening) return opening;
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let failed = false;
    const fail = (error: unknown) => {
      failed = true;
      reject(error);
    };
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => fail(request.error ?? new Error("The draft could not be opened."));
    request.onblocked = () => fail(new Error("Another window is keeping the draft store busy."));
    request.onsuccess = () => {
      const db = request.result;
      if (failed) return db.close();
      db.onversionchange = () => {
        db.close();
        if (opening === pending) opening = undefined;
      };
      resolve(db);
    };
  });
  opening = pending;
  void pending.catch(() => {
    if (opening === pending) opening = undefined;
  });
  return pending;
}

async function transaction<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore, result: (value: T) => void) => void,
): Promise<T> {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    let result: T;
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("The draft could not be kept."));
    use(tx.objectStore(STORE), (value) => (result = value));
  });
}

/** Call only after the server has identified the author and allowed the editor to open. */
export function paperDrafts<T>(owner: string, item: string) {
  if (!owner.trim() || !item.trim()) throw new Error("A draft needs an author and a paper.");
  const key = JSON.stringify([owner, item]);
  return {
    async read(): Promise<T | null> {
      const value = await transaction<string | undefined>("readonly", (store, result) => {
        const request = store.get(key);
        request.onsuccess = () => result(request.result as string | undefined);
      });
      return value === undefined ? null : (JSON.parse(value) as T);
    },
    async write(value: T): Promise<void> {
      // Capture now: the form may change while the database opens.
      const snapshot = JSON.stringify(value);
      await transaction<void>("readwrite", (store) => {
        store.put(snapshot, key);
      });
    },
    async clear(value: T): Promise<boolean> {
      const snapshot = JSON.stringify(value);
      return transaction<boolean>("readwrite", (store, result) => {
        const request = store.get(key);
        request.onsuccess = () => {
          const matches = request.result === snapshot;
          if (matches) store.delete(key);
          result(matches);
        };
      });
    },
  };
}
