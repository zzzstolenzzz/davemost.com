// Automatic backup: after changes, a copy of the backup .zip is written into a folder the user picked (e.g. one that their
// OneDrive or Dropbox app syncs). Only local file writes; nothing is sent. Only files named navy-tracker-backup-YYYY-MM-DD.zip
// are ever written or deleted there.
import { exportZip } from './backup.js';
import { kvGet, kvSet, kvDel } from './storage.js';
import { todayIso } from './dates.js';

const NAME = /^navy-tracker-backup-\d{4}-\d{2}-\d{2}\.zip$/, KEEP = 14, RW = { mode: 'readwrite' };
export const state = { dir: null, last: '', paused: false, error: '' };
let source = () => null, notify = () => {}, timer = 0, changes = 0, queue = Promise.resolve();

// getSnapshot() -> {store, data} to back up, or null when nothing should be (read-only tab, demo or empty data)
export function setup(getSnapshot, onChange) { source = getSnapshot; notify = onChange; }

async function sameAsRecords(store, dir) { return store.mode === 'fs' && store.dir.isSameEntry(dir); }
const SAME_MSG = 'The backup folder is the same as your records folder. Choose a different one.';

async function write(dir, name, blob) { // createWritable swaps the file in on close(): a partial file never replaces a good one
  let existed = true;
  try { await dir.getFileHandle(name); } catch (e) { if (e.name !== 'NotFoundError') throw e; existed = false; }
  const fh = await dir.getFileHandle(name, { create: true });
  try {
    const w = await fh.createWritable();
    try { await w.write(blob); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; }
  } catch (e) {
    if (!existed) await dir.removeEntry(name).catch(() => {}); // don't leave an empty file behind
    throw e;
  }
}

async function rotate(dir, current) {
  const old = [];
  for await (const [name, h] of dir.entries()) if (h.kind === 'file' && name !== current && NAME.test(name)) old.push(name);
  for (const name of old.sort().reverse().slice(KEEP - 1)) await dir.removeEntry(name);
}

async function backup() {
  const dir = state.dir;
  if (!dir || !(await kvGet('backupDirty'))) return;
  const seen = changes, snap = source();
  if (!snap) return;
  if ((await dir.queryPermission(RW)) !== 'granted') { state.paused = true; notify(); return; }
  if (await sameAsRecords(snap.store, dir)) throw new Error(SAME_MSG);
  const name = `navy-tracker-backup-${todayIso()}.zip`;
  await write(dir, name, await exportZip(snap.store, snap.data));
  await rotate(dir, name);
  Object.assign(state, { last: new Date().toISOString(), paused: false, error: '' });
  await kvSet('backupLast', state.last);
  if (seen === changes) await kvSet('backupDirty', false); // a change made meanwhile keeps it dirty
  notify();
}

// One at a time. A failure is shown in a banner and never disturbs the main save.
export function run() {
  queue = queue.then(backup).catch(e => { console.warn('automatic backup failed', e); state.error = e?.message || String(e); notify(); });
  return queue;
}

function later() {
  clearTimeout(timer);
  timer = setTimeout(run, globalThis.BACKUP_DELAY_MS ?? 20000); // BACKUP_DELAY_MS: for tests
}

export async function changed() { // after every successful save
  changes++;
  try { await kvSet('backupDirty', true); } catch (e) { console.warn('could not mark for backup', e); }
  later();
}

export async function open() { // at startup: pick up the folder, and run a backup that was interrupted
  state.dir = (await kvGet('backupDir')) || null;
  state.last = (await kvGet('backupLast')) || '';
  state.paused = !!state.dir && (await state.dir.queryPermission(RW)) !== 'granted';
  notify();
  await run();
}

export async function choose(h, store) {
  if (await sameAsRecords(store, h)) throw new Error(SAME_MSG);
  await kvSet('backupDir', h);
  await kvSet('backupDirty', true);
  await kvDel('backupLast');
  Object.assign(state, { dir: h, last: '', paused: false, error: '' });
  notify();
  await run();
}

export async function resume() { // needs a click
  if ((await state.dir.requestPermission(RW)) !== 'granted') throw new Error('Permission to the backup folder was not granted.');
  state.paused = false;
  notify();
  await run();
}

export async function turnOff() {
  clearTimeout(timer);
  await kvDel('backupDir');
  await kvDel('backupLast');
  Object.assign(state, { dir: null, last: '', paused: false, error: '' });
  notify();
}
