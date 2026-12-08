// Storage, all on this device. Two backends with the same interface:
//   FsStore  - a folder the user picks (File System Access API, Chrome/Edge): data.json + the original PDFs as normal files.
//   IdbStore - the browser's IndexedDB (other browsers). Cleared if the user clears site data.
// Interface: load() -> data|null, save(data), putFile(path, blob), getFile(path) -> Blob|null, deleteFile(path),
//            listFiles() -> [path], exists(path), clear().
const DB = 'navy-tracker';
const FOLDERS = ['LES', 'Orders', 'Evals'];

function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { for (const s of ['kv', 'files']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
let dbp = null;
async function tx(store, mode, fn) {
  const db = await (dbp ||= openDb());
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req ? req.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
export const kvGet = k => tx('kv', 'readonly', s => s.get(k));
export const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
const kvDel = k => tx('kv', 'readwrite', s => s.delete(k));

export class IdbStore {
  mode = 'idb';
  label = 'This browser (IndexedDB)';
  load() { return kvGet('data').then(d => d || null); }
  save(d) { return kvSet('data', JSON.parse(JSON.stringify(d))); }
  putFile(p, blob) { return tx('files', 'readwrite', s => s.put(blob, p)); }
  getFile(p) { return tx('files', 'readonly', s => s.get(p)).then(b => b || null); }
  deleteFile(p) { return tx('files', 'readwrite', s => s.delete(p)); }
  listFiles() { return tx('files', 'readonly', s => s.getAllKeys()); }
  async exists(p) { return (await this.getFile(p)) !== null; }
  async clear() { await kvDel('data'); await tx('files', 'readwrite', s => s.clear()); }
}

export class FsStore {
  mode = 'fs';
  constructor(dir) { this.dir = dir; this.label = `Folder: ${dir.name}`; }
  async handle(path, create = false) {
    const parts = path.split('/');
    let d = this.dir;
    for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p, { create });
    return [d, await d.getFileHandle(parts.at(-1), { create })];
  }
  async write(path, data) {
    const [, fh] = await this.handle(path, true);
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
  }
  async load() {
    try { return JSON.parse(await (await (await this.handle('data.json'))[1].getFile()).text()); } catch (e) {
      if (e.name === 'NotFoundError') return null;
      throw e;
    }
  }
  save(d) { return this.write('data.json', JSON.stringify(d, null, 1)); }
  putFile(p, blob) { return this.write(p, blob); }
  async getFile(p) {
    try { return await (await this.handle(p))[1].getFile(); } catch (e) { if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') return null; throw e; }
  }
  async deleteFile(p) {
    try { const [d] = await this.handle(p); await d.removeEntry(p.split('/').at(-1)); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
  }
  async exists(p) { return (await this.getFile(p)) !== null; }
  async listFiles() {
    const out = [];
    const walk = async (d, pre) => {
      for await (const [name, h] of d.entries()) {
        if (h.kind === 'directory') await walk(h, pre + name + '/');
        else out.push(pre + name);
      }
    };
    for (const f of FOLDERS) {
      try { await walk(await this.dir.getDirectoryHandle(f), f + '/'); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
    }
    return out;
  }
  // Deletes data.json and only the files the tracker saved (`tracked` paths), then any folders left empty.
  // Anything else in the folder (your own files, even inside LES/Orders/Evals) is never touched.
  async clear(tracked = []) {
    for (const p of ['data.json', ...tracked]) await this.deleteFile(p);
    const prune = async (d, name) => {
      let h;
      try { h = await d.getDirectoryHandle(name); } catch (e) { if (e.name === 'NotFoundError') return; throw e; }
      for await (const [n, c] of h.entries()) if (c.kind === 'directory') await prune(h, n);
      for await (const _ of h.entries()) return; // not empty: keep
      await d.removeEntry(name);
    };
    for (const f of FOLDERS) await prune(this.dir, f);
  }
  // Files in the folder that the tracker doesn't know about (anything but data.json and `tracked`), at any depth
  async otherFiles(tracked = []) {
    const known = new Set(['data.json', ...tracked]), out = [];
    const walk = async (d, pre) => {
      for await (const [name, h] of d.entries()) {
        if (h.kind === 'directory') await walk(h, pre + name + '/');
        else if (!known.has(pre + name)) out.push(pre + name);
      }
    };
    await walk(this.dir, '');
    return out;
  }
}

// Every file path the tracker data points at (LES, orders, signed copies, evals)
export const trackedPaths = d => [
  ...(d?.les || []).map(l => l.file), ...(d?.orders || []).flatMap(o => [...(o.docs || []), o.sig]), ...(d?.evals || []).map(e => e.file),
].filter(Boolean);

export const fsSupported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

// -> {store} ready to use, or {choose: true} (first run, folder support), or {reconnect: handle} (permission needs a click)
export async function openStore() {
  const pref = await kvGet('mode');
  if (pref === 'fs' && fsSupported()) {
    const h = await kvGet('dirHandle');
    if (h) {
      if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') return { store: new FsStore(h) };
      return { reconnect: h };
    }
  }
  if (pref === 'idb' || !fsSupported()) return { store: new IdbStore() };
  return { choose: true };
}

export const chooseFolder = () => window.showDirectoryPicker({ id: 'navy-tracker', mode: 'readwrite', startIn: 'documents' });
export async function useFolder(h) { // remember the folder (only after the user confirmed it)
  await kvSet('dirHandle', h);
  await kvSet('mode', 'fs');
}
export async function reconnect(h) {
  if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('Permission to the folder was not granted.');
  return new FsStore(h);
}
export async function useBrowser() { await kvSet('mode', 'idb'); return new IdbStore(); }

// A free path: "LES/2026/LES 2026-11-15.pdf", then "... (2).pdf", ...
export async function freePath(store, path) {
  const dot = path.lastIndexOf('.');
  for (let i = 1; i < 100; i++) {
    const p = i === 1 ? path : `${path.slice(0, dot)} (${i})${path.slice(dot)}`;
    if (!(await store.exists(p))) return p;
  }
  throw new Error('Too many files with the same name');
}
export const safeName = s => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'file';
