// The IndexedDB store behind the working folder (see files.mjs): one record per path, keyed by
// path. Browser storage belongs to the origin, which on GitHub Pages is shared by every site of
// the same account; the database name keeps this site's records apart, not private.
const DATABASE = "ride-dyalog-files";
const STORE = "files";

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function openFileStore(name = DATABASE) {
  const opening = indexedDB.open(name, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: "path" });
  const db = await done(opening);

  function transaction(mode, work) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let result;
      Promise.resolve(work(tx.objectStore(STORE))).then((value) => { result = value; });
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }

  return {
    getAll: () => transaction("readonly", (store) => done(store.getAll())),
    count: () => transaction("readonly", (store) => done(store.count())),
    clear: () => transaction("readwrite", (store) => { store.clear(); }),
    // A path's subtree is every key from "<path>/" up to, not including, "<path>0" ("0" follows "/").
    apply: ({ puts, deletes }) => transaction("readwrite", (store) => {
      for (const path of deletes) {
        store.delete(path);
        store.delete(IDBKeyRange.bound(`${path}/`, `${path}0`, false, true));
      }
      for (const record of puts) store.put(record);
    }),
  };
}
