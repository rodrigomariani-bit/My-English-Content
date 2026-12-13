// Guarda a edição em andamento no próprio aparelho (IndexedDB).
const DB = 'lapida', ST = 'kv';
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(ST);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}
function tx(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(ST, mode); const r = fn(t.objectStore(ST));
    t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
}
export const put = (k, v) => tx('readwrite', s => s.put(v, k));
export const get = k => tx('readonly', s => s.get(k));
export const del = (...ks) => tx('readwrite', s => { ks.forEach(k => s.delete(k)); });
