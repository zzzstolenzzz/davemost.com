// App wiring: storage, rendering, events. All work happens in this browser tab.
// Safety rules used throughout:
//  - every value from data is escaped before it goes into HTML (esc), and data is validated on load and on every save (sanitize)
//  - in-memory data always equals the last successful save: an action that fails part-way is rolled back (revert)
//  - files are deleted only after the data change that drops them has been saved
//  - only one tab can edit at a time (Web Locks); a second tab is read-only
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { layoutText } from './pdftext.js';
import { parseLes } from './les-parse.js';
import { parseOrders } from './orders-parse.js';
import { isSigPage, parseSig, ordersSdn, sdnKey, matchOrder } from './sig-parse.js';
import { readEval } from './eval-parse.js';
import { parseFuneral, nameDate } from './funeral-parse.js';
import { docKind } from './doc-kind.js';
import * as auto from './auto-backup.js';
import { importLes, repairRangeAlerts } from './les-match.js';
import { compute, pendingExtras, pointsBreakout, materializeDrills, ucWeek, orderCounts, nextId, ORDER_TYPES } from './navy.js';
import { diffDays, todayIso, fmt, addDays, addYears } from './dates.js';
import { openStore, chooseFolder, useFolder, FsStore, reconnect, useBrowser, freePath, safeName, fsSupported, IdbStore } from './storage.js';
import { sanitize, blank, trackedPaths } from './schema.js';
import { exportZip, readZip, download } from './backup.js';
import { demoData } from './demo.js';
import { drawCharts } from './charts.js';
import { $, esc, plural, fmtDay, modal, fieldsHtml, dataTable, popToast } from './ui.js';
import * as view from './views.js';

if (window.top !== window.self) { // never run inside another site's frame (clickjacking)
  document.body.textContent = 'For your privacy this app does not run inside another page. Open it directly.';
  throw new Error('framed');
}
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const typeName = view.typeName;
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(+v) ? null : +v);
const MAX_PDF_BYTES = 25e6;
const READ_ONLY_MSG = 'Read-only: the tracker is open in another tab or window.';
const FOLDER_BLOCKED = "This browser won't let the page use a folder (work computers often block this). Keep your records in browser storage instead, and back up often.";

let store = null, data = null, lastSaved = null, canWrite = true, saveError = null;
let pendingOrderFile = null, editOrderId = null, orderDraft = null, orderDlg = null, editAdt = false;
let ucBack = 0, fhDate = todayIso(); // weeks before the last completed one; the quick-add date
const yrOpen = new Set(), evOpen = new Set(), dutyState = { sort: 2, dir: 1, f: ['', '', '', '', '', ''] };
let orderQueue = [], heldSigs = []; // dropped orders ([file, text]) waiting for the form, and signature pages waiting for those orders
let ui = {}; // open/closed panels only
try { ui = JSON.parse(sessionStorage.getItem('ui') || '{}') || {}; } catch { ui = {}; }

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  popToast();
  clearTimeout(toast.h);
  toast.h = setTimeout(() => { t.className = ''; }, Math.max(6000, msg.length * 60)); // a whole drop's messages take longer to read
}

async function save() {
  if (!canWrite) throw new Error(READ_ONLY_MSG);
  data = sanitize(data);
  try { await store.save(data); } catch (e) { saveError = e; throw e; }
  saveError = null;
  lastSaved = structuredClone(data);
  await auto.changed();
}
async function commit(msg) { await save(); render(); if (msg) toast(msg); }
function revert() { if (lastSaved) data = structuredClone(lastSaved); } // drop unsaved changes from a failed action

// Run an action: on any error, roll back unsaved changes, re-render and say what went wrong.
async function run(fn) {
  try { await fn(); } catch (err) {
    console.error(err);
    revert();
    render();
    toast(err?.message || String(err), true);
  }
}

// ---------------- startup ----------------
// One editing tab at a time: a second tab waits read-only and takes over (with fresh data) when the first closes.
function claimTab() {
  if (!navigator.locks) return Promise.resolve();
  return new Promise(resolve => {
    navigator.locks.request('navy-tracker-tab', { ifAvailable: true }, lock => {
      if (lock) { resolve(); return new Promise(() => {}); } // held for this tab's lifetime
      canWrite = false;
      resolve();
      navigator.locks.request('navy-tracker-tab', async () => {
        canWrite = true;
        if (store) { await reload(); startAutoBackup(); }
        toast('The other tracker window closed. You can edit here now.');
        return new Promise(() => {});
      });
      return undefined;
    });
  });
}

const startAutoBackup = () => auto.open().catch(e => console.warn('automatic backup', e));
const hasBackupData = () => hasRealData() || (data && !data.demo && data.schedule.length);
auto.setup(() => (canWrite && lastSaved && hasBackupData() ? { store, data: structuredClone(lastSaved) } : null), () => { if (data && store) banner(); backupStatus(); });

function backupStatus() {
  const s = auto.state;
  $('#backup-status').textContent = s.dir
    ? `Folder: ${s.dir.name} · ${s.last ? `last backup ${new Date(s.last).toLocaleString()}` : 'no backup yet'}${s.paused ? ' · paused' : ''}${s.error ? ` · failed: ${s.error}` : ''}`
    : 'Off';
  $('#backup-off').hidden = !s.dir;
}

async function start() {
  await claimTab();
  await document.fonts.load("400 11px 'JetBrains Mono'").catch(() => {}); // the charts draw text once, so their font has to be there first
  let r;
  try { r = await openStore(); } catch { r = { store: new IdbStore() }; }
  if (r.store) return run(() => useStore(r.store));
  renderSetup(r);
}

// Restore a backup .zip into the current store. Chosen before storage was set up: it waits here until that is done.
let pendingRestore = null;
async function restoreZip(file) {
  const { data: d, files: pdfs, skipped } = await readZip(file);
  if (!confirm(`Restore this backup (${plural(d.les.length, 'LES')}, ${plural(d.orders.length, 'order')}, ${plural(pdfs.length, 'PDF')})? It replaces the tracker's current data.`)) return;
  const old = trackedPaths(data), mine = new Set(old), moved = new Map();
  for (const [p, b] of pdfs) { // never overwrite a file the tracker didn't create: use a free name instead
    const q = !mine.has(p) && (await store.exists(p)) ? await freePath(store, p) : p;
    await store.putFile(q, b);
    if (q !== p) moved.set(p, q);
  }
  remapFiles(d, moved);
  data = d;
  await save();
  const keep = new Set(trackedPaths(data));
  await deleteFiles(old.filter(p => !keep.has(p)));
  render();
  toast(`Backup restored${moved.size ? `; ${plural(moved.size, 'file')} saved under a new name so nothing was overwritten` : ''}${skipped ? `; ${plural(skipped, 'unusable file')} skipped` : ''}`);
}
async function restorePending() {
  const f = pendingRestore;
  pendingRestore = null;
  if (f) await restoreZip(f);
}

async function reload() {
  try {
    const raw = await store.load();
    data = raw ? sanitize(raw) : blank();
    lastSaved = structuredClone(data);
    render();
  } catch (e) { showLoadError(e); }
}

async function useStore(s, carry = null) {
  store = s;
  data = lastSaved = null;
  saveError = null;
  let raw;
  const report = {};
  try {
    raw = await store.load();
    data = raw ? sanitize(raw, report) : blank();
  } catch (e) { return showLoadError(e); }
  lastSaved = structuredClone(data);
  if (!raw && carry) { // switching storage: bring the current data and files along
    for (const [p, b] of carry.files) await store.putFile(p, b);
    data = carry.data;
    await save();
  }
  if (canWrite && materializeDrills(data)) await save();
  render();
  startAutoBackup();
  if (report.dropped) toast(`${plural(report.dropped, 'damaged entry')} in your data couldn't be used and were skipped.`, true);
}

// The data file exists but can't be used: show why, and never overwrite it automatically.
function showLoadError(e) {
  data = lastSaved = null;
  $('#mode').innerHTML = `<span class="dot ${esc(store.mode)}"></span>${esc(store.label)}`;
  $('#banner').innerHTML = '';
  $('#app').innerHTML = `<section class="panel setup"><h2>Your tracker data couldn't be opened</h2><p>${esc(e.message)}</p>
    <p>Nothing was changed or overwritten. You can <b>Restore</b> a backup (top right)${store.mode === 'fs' ? ', choose a different folder' : ''},
    or <b>Clear all data</b> to start over.</p>${fsSupported() ? '<p><button data-act="pick">Choose a different folder</button></p>' : ''}</section>`;
}

function renderSetup(r) {
  $('#mode').textContent = 'Not set up';
  $('#banner').innerHTML = '';
  $('#app').innerHTML = `<section class="panel setup">
    <h2>Where should your records live?</h2>
    ${pendingRestore ? `<p><b>Backup ready: ${esc(pendingRestore.name)}</b>. Choose where to keep your records and it will be restored there.</p>` : ''}
    ${r.reconnect ? `<p>Your records are in the folder <b>${esc(r.reconnect.name)}</b>. The browser needs your OK to open it again.</p>
      <p><button class="primary" data-act="reconnect">Reconnect folder</button> <button data-act="pick">Choose a different folder</button></p>` : `
    <p><b>Recommended: a new, empty folder on your computer</b> (for example Documents/Navy Tracker). Don't reuse a folder that already holds your Navy PDFs. Your data is saved there as <code>data.json</code>
      and your PDFs as normal files you can open, copy and back up yourself.</p>
    <p><button class="primary" data-act="pick">Choose a folder</button></p>
    <p class="muted">Or keep everything inside this browser instead. Clearing browser data will erase it, so back up often.</p>
    <p><button data-act="use-browser">Use browser storage</button></p>`}
    <p class="muted small">Either way nothing is uploaded: this page cannot send data anywhere.</p></section>`;
  start.pending = r;
}

// ---------------- derived ----------------
function calc() {
  const t = todayIso();
  const pick = k => data.duty.filter(d => d.kind === k && (k !== 'drill' || d.date <= t)).map(d => [d.date, d.periods || 1]);
  const funeral = pick('funeral'), drill = pick('drill'), training = pick('training'), nonpaid = pick('nonpaid');
  const ex = pendingExtras(data.years, funeral, drill, training, nonpaid);
  const C = compute(data.years, data.orders, data.profile, t, ex.funeral_pts + ex.drill_pts + ex.training_pts + ex.nonpaid_pts);
  return { C, B: pointsBreakout(data.years, data.orders, funeral, drill, C.total_points, t, training, nonpaid) };
}

const lesById = id => data.les.find(l => l.id === id);

// ---------------- render ----------------
function banner() {
  const out = [];
  if (!canWrite) out.push(`<div class="warn">The tracker is open in another tab or window, so this one is <b>read-only</b>. Close the other one to edit here.</div>`);
  if (saveError) {
    out.push(`<div class="warn bad">Your last change was <b>not saved</b>: ${esc(saveError.message)}
      ${store.mode === 'fs' ? '<button data-act="regrant">Reconnect folder</button>' : ''} Then make the change again.</div>`);
  }
  if (store.mode === 'idb') {
    out.push(`<div class="warn">Stored in this browser only. <b>Clearing browser data, private windows or switching browsers will erase it.</b>
       Use <b>Back up</b> regularly.${fsSupported() ? ' <button data-act="pick">Move to a folder instead</button>' : ''}</div>`);
  }
  if (canWrite && auto.state.paused) out.push('<div class="warn">Automatic backup is paused. <button data-act="backup-resume">Resume</button></div>');
  else if (canWrite && auto.state.error) out.push(`<div class="warn bad">Automatic backup failed: ${esc(auto.state.error)}</div>`);
  $('#banner').innerHTML = out.join('');
}

const dropBox = `<p class="drop">Drop Navy PDFs anywhere on this page (LES, orders, signature page, eval, funeral honors), or <label class="link">choose files<input type="file" data-pick="any" accept="application/pdf" multiple hidden></label>.</p>`;
const showAt = () => { try { return localStorage.getItem('navy-show-at') === '1'; } catch { return false; } };

function render() {
  if (!data || !store) return;
  try {
    $('#mode').innerHTML = `<span class="dot ${esc(store.mode)}"></span>${esc(store.label)}${data.demo ? ' · <b>DEMO DATA</b>' : ''}${canWrite ? '' : ' · <b>READ-ONLY</b>'}`;
    banner();
    const t = todayIso(), { C, B } = calc();
    const scrolled = [...document.querySelectorAll('.dcol')].map(e => e.scrollTop);
    $('#app').innerHTML = [
      dropBox, view.tiles(data, C, B), data.show_uc ? view.ucStrip(ucWeek(data, addDays(t, -7 * ucBack), data.uc_rate), ucBack) : '',
      view.dutyPanel(data, ui, fhDate), view.evalsPanel(data, evOpen), view.pathPanel(C), view.ordersPanel(data, C, ui, showAt(), t),
      view.chartsGrid(), view.yearsPanel(data, C, B, yrOpen, t), view.benefits(data, C, editAdt), view.rules(ui), view.profilePanel(data), view.footer(C),
    ].join('');
    for (const e of document.querySelectorAll('.gib-seg')) e.style.width = e.dataset.w + '%';
    const duty = view.dutyTable(data, t);
    dataTable($('#duty'), duty.cols, duty.rows, duty.row, dutyState);
    document.querySelectorAll('.dcol').forEach((e, i) => { e.scrollTop = scrolled[i] || 0; });
    splitter();
    for (const d of document.querySelectorAll('details[data-key]')) {
      const was = d.open; // drawing an open box fires 'toggle' too: only the user's own clicks are remembered
      d.addEventListener('toggle', () => { if (d.open === was && ui[d.dataset.key] === undefined) return; ui[d.dataset.key] = d.open; try { sessionStorage.setItem('ui', JSON.stringify(ui)); } catch { /* private mode */ } });
    }
    const first = data.orders.filter(o => o.start && orderCounts(o) === 'yes').map(o => +o.start.slice(0, 4)).sort()[0];
    drawCharts(C, first, view.svcYearOf(data));
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<section class="panel setup"><h2>Something went wrong showing your data</h2><p>${esc(e.message)}</p>
      <p>Nothing was changed. Use <b>Back up</b> to save a copy, then reload the page.</p></section>`;
  }
}

// Draggable divider between the duty log and the LES column; the width is remembered, double-click resets it.
function splitter() {
  const h = $('#dsplit'), g = h.parentElement, left = g.firstElementChild, KEY = 'navy-duty-left';
  const set = w => (w === null ? g.style.removeProperty('--dl') : g.style.setProperty('--dl', w + 'px'));
  try { const w = +localStorage.getItem(KEY); if (w >= 320) set(w); } catch { /* private mode */ }
  h.onpointerdown = e => { h.setPointerCapture(e.pointerId); h.classList.add('drag'); e.preventDefault(); };
  h.onpointermove = e => {
    if (!h.hasPointerCapture(e.pointerId)) return;
    const max = g.getBoundingClientRect().width - 320 - 6 - 16;
    set(Math.round(Math.max(320, Math.min(max, e.clientX - left.getBoundingClientRect().left - 11))));
  };
  h.onpointerup = e => {
    h.classList.remove('drag');
    h.releasePointerCapture(e.pointerId);
    try { localStorage.setItem(KEY, String(Math.round(left.getBoundingClientRect().width))); } catch { /* private mode */ }
  };
  h.ondblclick = () => { set(null); try { localStorage.removeItem(KEY); } catch { /* private mode */ } };
}

// ---------------- dialogs ----------------
// An add / edit dialog. `save` gets the fields; returning false keeps it open. A failed save is rolled back like any action.
function openForm({ form, title, fields, values = {}, note = '', save }) {
  const d = modal(`<form class="dlgform" data-form="${form}"><h3>${esc(title)}</h3>${note}${fieldsHtml(fields, values)}
    <div class="row dlgbtns"><button class="btn primary">Save</button><button class="btn danger" type="button" data-x>Cancel</button></div></form>`);
  d.querySelector('[data-x]').onclick = () => d.close();
  d.querySelector('form').onsubmit = e => {
    e.preventDefault();
    e.stopPropagation();
    if (!canWrite) return toast(READ_ONLY_MSG, true);
    const f = Object.fromEntries(new FormData(e.target));
    for (const [n, , type] of fields) if (type === 'check') f[n] = n in f;
    run(async () => { if ((await save(f)) !== false) d.close(); });
  };
  return d;
}

const TYPE_GROUPS = [['yes', 'Counts toward GI Bill'], ['no', "Doesn't count"], ['training', 'Training (separate; added back at 730 total)'], ['unverified', 'Unverified (tag AT or ADT before it counts)']];

function closeOrderForm() {
  const d = orderDlg;
  orderDlg = null;
  d?.close();
  d?.remove();
}
// The add / edit / check-what-was-read dialog, from orderDraft, editOrderId and pendingOrderFile.
function showOrderForm() {
  closeOrderForm();
  if (!orderDraft) return;
  const d = orderDraft, review = !!pendingOrderFile;
  const hints = review ? Object.fromEntries(['command', 'start', 'end', 'type'].map(k => [k,
    d.confidence?.[k] === 'high' ? '<span class="found">found</span>' : `<span class="ni">${!d.confidence?.[k] || d.confidence[k] === 'none' ? 'not found' : 'check'}</span>`])) : {};
  const types = [['', '—'], ...TYPE_GROUPS.map(([k, g]) => ({ g, items: Object.entries(ORDER_TYPES).filter(([, v]) => v[1] === k).map(([n, v]) => [n, `${typeName(n)} (${v[0]})`]) }))];
  if (d.type && !ORDER_TYPES[d.type]) types.push([d.type, d.type]);
  const fields = [['command', 'Command', 'text', null, 'maxlength="80"'], ['start', 'Start', 'date'], ['end', 'End', 'date'],
    ['days', 'Days (used if dates blank)', 'number', null, 'min="0" max="2000"'], ['type', 'Type', 'select', types], ['order_no', 'Order #', 'text', null, 'maxlength="40"'],
    ['early_retire_counts', 'Earlier retired-pay age (10 USC 12731(f); usually not AT)', 'select', ['unknown', 'yes', 'no']], ['note', 'Note', 'text', null, 'maxlength="200"']];
  const clash = review && d.start && d.end ? data.orders.filter(o => o.start && o.end && d.start <= o.end && d.end >= o.start) : [];
  const head = review ? `<p class="note">PDF to attach: ${esc(pendingOrderFile.name)}. Check the fields read from the PDF, then save${orderQueue.length ? ` (${orderQueue.length} more to check)` : ''}.</p>`
    + (d.warnings || []).map(w => `<p class="warnbox">${esc(w)}</p>`).join('')
    + (clash.length ? `<div class="row">${clash.slice(0, 4).map(o => `<button type="button" class="btn sm" data-act="edit-order" data-id="${o.id}">Edit saved ${esc(typeName(o.type))} ${fmtDay(o.start)}</button>`).join('')}</div>` : '') : '';
  const buttons = orderQueue.length && !editOrderId
    ? `<button class="btn" name="all" value="1" title="Any that couldn't be read for sure, or that overlap other orders, still come up one by one">Save all ${orderQueue.length + 1} as read</button>
      <button class="btn" type="button" data-act="order-cancel">Skip this one</button><button class="btn danger" type="button" data-act="order-skip-all">Skip all</button>`
    : '<button class="btn danger" type="button" data-act="order-cancel">Cancel</button>';
  const dlg = modal(`<form class="dlgform" data-form="order"><h3>${editOrderId ? 'Edit order' : review ? `Add order from ${esc(pendingOrderFile.name)}` : 'Add order'}</h3>${head}
    <div class="dlgfields">${fieldsHtml(fields, { ...d, early_retire_counts: d.early_retire_counts || 'unknown' }, hints)}</div>
    <div class="row dlgbtns"><button class="btn primary">${editOrderId ? 'Save changes' : 'Save order'}</button>${buttons}</div></form>`, { dismiss: false, id: 'order-dlg' });
  orderDlg = dlg;
  dlg.querySelector('[name="type"]').required = true;
  // Escape cancels a typed or edited order. Orders read from a PDF are only dropped with a Skip button.
  dlg.addEventListener('cancel', e => { e.preventDefault(); if (!pendingOrderFile) run(actions['order-cancel']); });
  dlg.addEventListener('close', () => { if (orderDlg === dlg) { orderDlg = null; showOrderForm(); } });
}

function addOrder(fields) {
  editOrderId = null; pendingOrderFile = null;
  orderDraft = fields;
  showOrderForm();
}

const YEAR_F = [['from_date', 'From', 'date'], ['to_date', 'To', 'date'], ['drills', 'Drills', 'number'], ['corr_courses', 'Correspondence courses', 'number'],
  ['membership', 'Membership', 'number'], ['active_duty_pts', 'Active duty pts', 'number'], ['at_adt_pts', 'AT/ADT pts', 'number'],
  ['total_pts', 'Total pts (blank = computed)', 'number'], ['note', 'Note', 'text', null, 'maxlength="200"'], ['in_progress', 'In progress (not final)', 'check'],
  ['asosh_as_of', 'ASOSH as-of date (latest entry; logged drills after it are added)', 'date']];
function yearForm(y, values) {
  openForm({
    form: 'year', title: y ? 'Edit anniversary year' : 'Add anniversary year', fields: YEAR_F, values,
    async save(f) {
      if (!f.from_date || !f.to_date) { toast('An anniversary year needs both dates.', true); return false; }
      if (f.to_date < f.from_date) { toast('The year ends before it starts.', true); return false; }
      const rec = { from_date: f.from_date, to_date: f.to_date, note: f.note, in_progress: f.in_progress ? 1 : 0, asosh_as_of: f.asosh_as_of || null, total_pts: num(f.total_pts) };
      for (const k of ['drills', 'corr_courses', 'membership', 'active_duty_pts', 'at_adt_pts']) rec[k] = num(f[k]) ?? 0;
      const cur = y && byId(data.years, y.id);
      if (cur) Object.assign(cur, rec); else data.years.push({ id: nextId(data.years), ...rec });
      await commit('Saved');
      return true;
    },
  });
}

// Funeral honors and non-paid points are one entry per date: more that day raises its count.
function addDuty({ date, kind, periods, note = '' }) {
  const same = ['funeral', 'nonpaid'].includes(kind) && data.duty.find(d => d.kind === kind && d.date === date);
  if (same) same.periods = Math.min(20, (same.periods || 1) + periods);
  else data.duty.push({ id: nextId(data.duty), date, kind, periods, paid_periods: 0, status: 'pending', les_id: null, note, docs: [] });
}

// ---------------- PDFs ----------------
async function checkPdf(f) { // size cap and real PDF header before pdf.js or storage ever sees a file
  if (f.size > MAX_PDF_BYTES) throw new Error(`${f.name} is larger than 25 MB.`);
  const h = new Uint8Array(await f.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...h) !== '%PDF-') throw new Error(`${f.name} is not a PDF.`);
}
const pdfTexts = new WeakMap(); // a dropped file is read once, to identify it, then used again to import it
async function pdfToText(f) {
  if (!pdfTexts.has(f)) pdfTexts.set(f, await layoutText(pdfjs, new Uint8Array(await f.arrayBuffer())));
  return pdfTexts.get(f);
}
// A big drop gets one line per kind instead of one per file. Problems are never folded away.
const tally = (good, what) => (good.length > 3 ? [`${good.length} ${what}`] : good);
async function sha256(f) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''); }
const asPdf = f => (f.type === 'application/pdf' ? f : new Blob([f], { type: 'application/pdf' }));

async function importLesFiles(files) {
  const msgs = [], good = [], dups = [];
  for (const f of files) {
    const before = structuredClone(data); // each file is all-or-nothing
    try {
      await checkPdf(f);
      const text = await pdfToText(f);
      const sha = await sha256(f);
      const chk = parseLes(text).chk_date;
      const path = await freePath(store, `LES/${chk.slice(0, 4) || 'undated'}/LES ${chk || 'undated'}.pdf`);
      const s = importLes(data, text, { sha256: sha, file: path });
      if (s.duplicate) { dups.push(`LES ${fmt(s.chk_date)}: already imported`); continue; }
      await store.putFile(path, asPdf(f));
      good.push(`LES ${fmt(s.chk_date)}: ${s.paid_items} paid${s.added ? `, ${s.added} funeral added` : ''}${s.added_drill ? `, ${s.added_drill} drill periods added` : ''}${s.ranges ? `, ${plural(s.ranges, 'order range')}` : ''}${s.unmatched ? `, ${plural(s.unmatched, 'alert')}` : ''}${s.no_pay ? ' (no pay this period)' : ''}`);
    } catch (e) { data = before; msgs.push(`${f.name}: could not read (${e.message})`); }
  }
  await commit();
  return [[...tally(good, 'LESs imported'), ...tally(dups, 'LESs were already imported'), ...msgs].join(' · ')];
}

const overlapping = c => c.start && c.end && data.orders.find(o => o.start && o.end && c.start <= o.end && c.end >= o.start);

function openOrderDraft(f, text) {
  const [c, w] = parseOrders(text);
  const over = overlapping(c);
  if (over) w.push(`These dates overlap orders you already have (${typeName(over.type)} ${fmt(over.start)}–${fmt(over.end)}). Saving both counts the shared days twice.`);
  orderDraft = { ...c, warnings: w, early_retire_counts: 'unknown', sdn: ordersSdn(text), text };
  pendingOrderFile = f;
  editOrderId = null;
  showOrderForm();
}

async function newOrder(fields, draft, file) {
  const o = { id: nextId(data.orders), authority: draft?.authority || '', sdn: draft?.sdn || '', verified: '', paid_les_id: null, paid_through: null, docs: [], sig: null, ...fields };
  if (file) {
    await checkPdf(file);
    const p = await freePath(store, `Orders/${safeName(`${o.start || 'undated'} ${o.type} ${o.order_no || ''}`)}.pdf`);
    await store.putFile(p, asPdf(file));
    o.docs = [p];
  }
  data.orders.push(o);
}

// "Save all": the waiting orders that were read for sure. The rest stay in the queue for the form.
async function saveQueued() {
  const left = [];
  for (const [f, text] of orderQueue) {
    const [c] = parseOrders(text), sure = ['type', 'start', 'end'].every(k => c[k] && c.confidence[k] !== 'low');
    if (!sure || overlapping(c)) { left.push([f, text]); continue; }
    await newOrder({ type: c.type, start: c.start, end: c.end, days: null, command: c.command || '', order_no: c.order_no || '', early_retire_counts: 'unknown', note: c.note || '' },
      { authority: c.authority, sdn: ordersSdn(text) }, f);
  }
  return left;
}

// Opens the form for the next dropped orders. When none are left, the signature pages dropped with them find their orders.
async function nextOrder() {
  editOrderId = null; orderDraft = null; pendingOrderFile = null;
  const msgs = [];
  if (orderQueue.length) {
    const texts = new Map(orderQueue), [msg, , rest] = await attachToSaved([...texts.keys()], texts);
    msgs.push(msg);
    orderQueue = rest.map(f => [f, texts.get(f)]);
  }
  if (orderQueue.length) openOrderDraft(...orderQueue.shift());
  else {
    const sigs = heldSigs;
    heldSigs = [];
    closeOrderForm();
    if (sigs.length) msgs.push((await importSigFiles(sigs))[0]);
    render();
  }
  return msgs.filter(Boolean);
}

// A second PDF for orders already saved (same dates, e.g. a modification) is attached to them, never saved as another order.
async function attachToSaved(files, texts) {
  const msgs = [], good = [], dups = [], rest = [];
  let saved = 0;
  for (const f of files) {
    const [c] = parseOrders(texts.get(f)), o = c.start && c.end && data.orders.find(x => x.start === c.start && x.end === c.end);
    if (!o) { rest.push(f); continue; }
    const name = `${typeName(o.type)} ${fmt(o.start)}`, sha = await sha256(f);
    let same = false;
    for (const path of o.docs) {
      const b = await store.getFile(path);
      if (b && (await sha256(b)) === sha) same = true;
    }
    if (same) { dups.push(`${f.name}: already attached to ${name}`); continue; }
    if (o.docs.length >= 20) { msgs.push(`${f.name}: ${name} already has 20 documents`); continue; }
    const p = await freePath(store, `Orders/${safeName(`${o.start} ${o.type} ${o.order_no || ''}`)}.pdf`);
    await store.putFile(p, asPdf(f));
    o.docs.push(p);
    saved++;
    good.push(`${f.name}: attached to your saved ${name} orders`);
  }
  if (saved) await commit();
  return [[...tally(good, 'more PDFs attached to orders you already had'), ...tally(dups, 'orders PDFs were already attached'), ...msgs].join(' · '), !saved, rest];
}

async function attachSig(o, f) {
  const p = await freePath(store, `Orders/Signed/${safeName(`${o.start || 'undated'} ${o.type} ${o.order_no || ''} signed`)}.pdf`);
  await store.putFile(p, asPdf(f));
  o.sig = p;
}

// A signature page attached by hand to an order.
async function attachSigPage(o, f, text) {
  const sdn = isSigPage(text) ? parseSig(text).sdn : '';
  const same = x => x.sdn && sdnKey(x.sdn) === sdnKey(sdn);
  const other = sdn && !same(o) && data.orders.find(same);
  if (other && !confirm(`This signature page's SDN belongs to a different order (${typeName(other.type)} ${fmt(other.start)}). Attach it here anyway?`)) return;
  await attachSig(o, f);
  await commit('Signed copy attached');
}

// Signature pages are attached to their order.
const told = new WeakMap(); // files that couldn't be identified -> what the user said they are: {kind, date?}
async function askOrder(f) { // which saved orders a signature page without readable text belongs to
  const open = data.orders.filter(o => !o.sig).sort((a, b) => ((a.start || '') < (b.start || '') ? 1 : -1));
  if (!open.length) return null;
  return ask(f, 'Which orders is this signature page for?', ['order', 'Orders', 'select', open.map(o => [o.id, [fmtDay(o.start), typeName(o.type), o.command].filter(Boolean).join(' · ')])], open[0].id);
}
async function importSigFiles(files) {
  const msgs = [], good = [], dups = [];
  let attached = 0;
  for (const f of files) {
    const before = structuredClone(data); // each file is all-or-nothing
    try {
      await checkPdf(f);
      const text = await pdfToText(f);
      const p = parseSig(text), id = matchOrder(data.orders, p) || (told.has(f) ? await askOrder(f) : null), o = id && byId(data.orders, id);
      if (!o) { msgs.push(`${f.name}: no order matches this signature page, so it wasn't saved. Add the order first.`); continue; }
      const name = `${typeName(o.type)} ${fmt(o.start)}`.trim();
      if (o.sig) { dups.push(`${f.name}: ${name} already has a signed copy, left as is`); continue; }
      await attachSig(o, f);
      attached++;
      const off = (a, b) => a && b && Math.abs(diffDays(a, b)) > 1; // reporting the day after orders start (travel) is normal
      const differs = off(p.reported, o.start) || off(p.departed, o.end);
      (differs ? msgs : good).push(`Signed copy attached to ${name}${differs ? ' (check: the reported/departed dates differ from the order)' : ''}`);
    } catch (e) { data = before; msgs.push(`${f.name}: could not read (${e.message})`); }
  }
  if (attached) await commit();
  return [[...tally(good, 'signed copies attached to their orders'), ...tally(dups, 'orders already had a signed copy, left as is'), ...msgs].join(' · '), !attached];
}

async function importFuneralFiles(files) {
  const msgs = [], good = [], dups = [];
  let saved = 0;
  for (const f of files) {
    const before = structuredClone(data); // each file is all-or-nothing
    try {
      await checkPdf(f);
      const text = await pdfToText(f);
      const said = told.get(f), kind = said?.kind || 'funeral', p = parseFuneral(text);
      if (said) p.date = said.date;
      const on = k => data.duty.filter(x => x.kind === k && x.date === p.date).sort((a, b) => a.id - b.id);
      let d = on(kind)[0];
      if (!d && kind === 'training') { // an LES pays training and funerals under one label: the entry it added that day is this training
        d = on('funeral').find(x => (x.periods || 1) === 1 && !x.docs?.length && (x.note || '').startsWith('added from LES'));
        if (d) d.kind = 'training';
      }
      const added = !d;
      if (d) {
        const sha = await sha256(f);
        let same = false;
        d.docs ||= []; // rows added since the data was loaded don't have it yet
        for (const path of d.docs) {
          const b = await store.getFile(path);
          if (b && (await sha256(b)) === sha) same = true;
        }
        if (same) { dups.push(`${f.name}: already attached`); continue; }
        if (d.docs.length >= 10) { msgs.push(`${f.name}: that day already has 10 documents`); continue; }
      } else {
        d = { id: nextId(data.duty), date: p.date, kind, periods: 1, paid_periods: 0, status: 'pending', les_id: null, note: '', docs: [] };
        data.duty.push(d);
      }
      const path = await freePath(store, `Funerals/${p.date.slice(0, 4)}/${safeName(p.kind ? `${p.date} ${p.decedent || 'funeral'} ${p.kind}` : `${p.date} ${f.name.replace(/\.pdf$/i, '')}`)}.pdf`);
      await store.putFile(path, asPdf(f));
      d.docs.push(path);
      if ((p.decedent || p.location) && (!d.note || d.note === p.decedent || d.note.startsWith('added from LES'))) d.note = [p.decedent, p.location].filter(Boolean).join(' · '); // a report has no location; the sheet adds it
      saved++;
      good.push(`${kind === 'training' ? 'Funeral honors training' : 'Funeral'} ${fmt(p.date)}: ${added ? 'added' : 'document attached'}`);
    } catch (e) { data = before; msgs.push(`${f.name}: could not read (${e.message})`); }
  }
  if (saved) await commit();
  return [[...tally(good, 'funeral documents saved'), ...tally(dups, 'funeral documents were already attached'), ...msgs].join(' · '), !saved];
}

async function openPath(p) {
  const b = await store.getFile(p);
  if (!b) return toast('File not found in storage', true);
  const url = URL.createObjectURL(asPdf(b)); // always opened as a PDF, whatever the stored file claims to be
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function saveEvals(files) {
  const msgs = [];
  let saved = 0;
  const undated = [];
  for (const f of files) {
    const before = structuredClone(data); // each file is all-or-nothing
    try {
      await checkPdf(f);
      let found = { from: null, to: null, parsed: null };
      try {
        const p = await readEval(pdfjs, new Uint8Array(await f.arrayBuffer()));
        if (p.is) found = p;
      } catch (e) { console.warn('could not read eval text', e); } // still saved: the dates are typed in
      const date = found.to || todayIso(), name = f.name.replace(/\.pdf$/i, '');
      const path = await freePath(store, `Evals/${safeName(`${date} ${name}`)}.pdf`);
      await store.putFile(path, asPdf(f));
      data.evals.push({ id: nextId(data.evals), date, label: name, file: path, period_from: found.from, period_to: found.to, parsed: found.parsed || null });
      saved++;
      if (!found.from) undated.push(f.name);
    } catch (e) { data = before; msgs.push(`${f.name}: not saved (${e.message})`); }
  }
  if (saved) msgs.unshift(`${plural(saved, 'eval')} saved`);
  if (undated.length) msgs.push(`type in the dates for ${undated.join(', ')} (not found in the PDF)`);
  if (saved) await commit();
  return [msgs.join(' · '), !saved];
}

// ---------------- any dropped or chosen file ----------------
// The file itself, to look at in a new tab. The page never learns which folder a dropped file came from.
function viewUrl(f, dialog) {
  const url = URL.createObjectURL(asPdf(f));
  dialog.addEventListener('close', () => setTimeout(() => URL.revokeObjectURL(url), 60000), { once: true });
  return url;
}
// Asks for one field about a file -> its value, or null if cancelled.
function ask(f, title, field, value) {
  return new Promise(res => {
    let got = null;
    const d = openForm({
      form: 'ask', title, fields: [field], values: { [field[0]]: value }, note: `<p class="note">${esc(f.name)} · <a target="_blank" rel="noopener">Open it</a></p>`,
      save(v) { got = v[field[0]]; if (!got) toast(`${field[1]}: pick one first`, true); return !!got; },
    });
    d.querySelector('.note a').href = viewUrl(f, d);
    d.addEventListener('close', () => res(got || null));
  });
}
// Asks what a file is that couldn't be identified: 'orders', 'sig', 'eval', 'funeral', 'training' or '' (skip, also Escape).
function askKind(f) {
  const d = $('#kind-dlg');
  $('#kind-h').textContent = `Can't tell what ${f.name} is.`;
  $('#kind-open').href = viewUrl(f, d);
  d.returnValue = '';
  d.showModal();
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue), { once: true }));
}

// Work out what each file is, then take that kind's usual import path. All messages end up in one toast.
async function importFiles(files) {
  const found = { sig: [], les: [], eval: [], funeral: [], orders: [], dd214: [], unknown: [] };
  const texts = new Map(), msgs = [];
  let ok = false;
  for (const [i, f] of files.entries()) {
    if (files.length > 3) toast(`Reading ${i + 1} of ${files.length}…`);
    if (/\.zip$/i.test(f.name)) { msgs.push(`${f.name}: only PDFs can be dropped here. To restore a backup .zip, use Restore.`); continue; }
    try {
      await checkPdf(f);
      texts.set(f, await pdfToText(f));
      found[docKind(texts.get(f)) || 'unknown'].push(f);
    } catch (e) { msgs.push(e.message.startsWith(f.name) ? e.message : `${f.name}: could not read (${e.message})`); }
  }
  const step = async (list, fn) => { // one group failing (e.g. a save error) doesn't stop the others or lose their messages
    if (!list.length) return;
    try {
      const [msg, bad] = await fn(list);
      if (msg) msgs.push(msg);
      ok ||= !bad;
    } catch (e) { console.error(e); revert(); render(); msgs.push(e.message); }
  };
  if (files.length > 3) toast('Saving…');
  await step(found.les, importLesFiles);
  await step(found.funeral, importFuneralFiles);
  await step(found.eval, saveEvals);
  msgs.push(...found.dd214.map(f => `${f.name}: looks like a DD-214, not orders`));
  for (const f of found.unknown) {
    const choice = await askKind(f);
    if (choice === 'orders') found.orders.push(f);
    else if (choice === 'sig') { told.set(f, { kind: 'sig' }); found.sig.push(f); }
    else if (choice === 'funeral' || choice === 'training') {
      const date = await ask(f, choice === 'training' ? 'Date of the training' : 'Date of the funeral', ['date', 'Date', 'date'], nameDate(f.name));
      if (!date) { msgs.push(`${f.name}: no date, nothing saved`); continue; }
      told.set(f, { kind: choice, date });
      await step([f], importFuneralFiles);
    }
    else if (choice === 'eval') await step([f], saveEvals);
    else msgs.push(`${f.name}: skipped, nothing saved`);
  }
  await step([...found.orders, ...found.sig], async list => { // last, because it opens the form
    orderQueue.push(...found.orders.map(f => [f, texts.get(f)]));
    heldSigs.push(...found.sig);
    const before = data.orders.filter(o => o.sig).length, done = orderDraft ? [] : await nextOrder();
    if (orderDraft) done.push(`${plural(orderQueue.length + 1, 'order')} to check in the form${heldSigs.length ? `; ${plural(heldSigs.length, 'signature page')} will be attached after that` : ''}`);
    return [done.join(' · '), !found.orders.length && !orderDraft && data.orders.filter(o => o.sig).length === before];
  });
  if (msgs.length) toast(msgs.join(' · '), !ok);
}
let importing = Promise.resolve(); // one drop at a time: the next one waits instead of interleaving
const queueImport = files => (importing = importing.then(() => run(() => importFiles(files))));

async function deleteFiles(paths) { // after the data change is saved; a leftover file is harmless, a missing one isn't
  for (const p of paths) await store.deleteFile(p).catch(e => console.warn('could not delete', p, e));
}

// ---------------- actions ----------------
const byId = (arr, id) => arr.find(x => x.id === +id);
const dutyOf = el => el.dataset.id.split(',').map(id => byId(data.duty, id)); // a drill weekend's row holds several days
const listSome = a => a.slice(0, 6).join('\n') + (a.length > 6 ? '\n…' : '');
const confirmTxt = (msg, word) => (prompt(`${msg}\n\nType ${word} to confirm.`) || '').trim().toUpperCase() === word;
const hasRealData = () => data && !data.demo && (data.years.length || data.orders.length || data.duty.length || data.les.length || data.evals.length);

function remapFiles(d, moved) {
  const f = p => moved.get(p) ?? p;
  for (const l of d.les) l.file = l.file && f(l.file);
  for (const o of d.orders) { o.docs = o.docs.map(f); o.sig = o.sig && f(o.sig); }
  for (const e of d.evals) e.file = f(e.file);
  for (const x of d.duty) x.docs = x.docs.map(f);
}

const actions = {
  restore() { $('#restore-fs').hidden = !fsSupported(); $('#restore-dlg').showModal(); },
  'restore-close'() { $('#restore-dlg').close(); },
  async 'restore-folder'(el) { $('#restore-dlg').close(); await actions.pick(el, true); },
  async pick(el, mustExist = false) { // mustExist: restoring, so an empty or wrong folder is refused instead of set up
    let h;
    try { h = await chooseFolder(); } catch (e) {
      if (e.name === 'AbortError' || /already active/i.test(e.message)) return; // cancelled, or the picker is already open
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return toast(FOLDER_BLOCKED, true); // e.g. blocked by IT policy
      throw e;
    }
    const s = new FsStore(h);
    const existing = await s.load();
    if (mustExist && !existing) return toast(`"${h.name}" has no tracker records (no data.json). Pick the folder you used before, or restore a backup .zip.`, true);
    if (existing) {
      if (hasRealData() && !confirm(`"${h.name}" already has tracker data (data.json). Open it? Your current data stays where it is and isn't copied over.`)) return;
    } else {
      const other = await s.otherFiles();
      if (other.length && !confirm(`"${h.name}" already has ${plural(other.length, 'file')} in it, e.g.:\n\n${listSome(other)}\n\n`
        + 'The tracker adds data.json plus LES, Orders, Evals and Funerals folders here. It never deletes or replaces files it did not create, '
        + 'but a separate, empty folder (e.g. Documents/Navy Tracker) is safer.\n\nUse this folder anyway?')) return;
    }
    const carry = data && !existing
      ? { data, files: (await Promise.all(trackedPaths(data).map(async p => [p, await store.getFile(p)]))).filter(([, b]) => b) } : null;
    await useFolder(h);
    await useStore(s, carry);
    toast('Using folder ' + h.name);
    await restorePending();
  },
  async reconnect() { await useStore(await reconnect(start.pending.reconnect)); await restorePending(); },
  async 'use-browser'() { await useStore(await useBrowser()); await restorePending(); },
  async regrant() {
    if ((await store.dir.requestPermission({ mode: 'readwrite' })) !== 'granted') return toast('Permission to the folder was not granted.', true);
    saveError = null;
    render();
    toast('Folder reconnected. Make your last change again.');
  },
  backup() {
    $('#backup-auto').hidden = !fsSupported();
    $('#backup-unsupported').hidden = fsSupported();
    backupStatus();
    $('#backup-dlg').showModal();
  },
  'backup-close'() { $('#backup-dlg').close(); },
  'kind-choose'(el) { $('#kind-dlg').close(el.value); },
  async 'download-zip'() { download(await exportZip(store, data), `navy-tracker-backup-${todayIso()}.zip`); },
  async 'backup-folder'() {
    let h;
    try { h = await window.showDirectoryPicker({ id: 'navy-tracker-backup', mode: 'readwrite' }); } catch (e) {
      if (e.name === 'AbortError' || /already active/i.test(e.message)) return;
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') return toast("This browser won't let the page use a folder (work computers often block this).", true);
      throw e;
    }
    $('#backup-dlg').close(); // so the toast and any banner are visible
    await auto.choose(h, store);
    if (!auto.state.error) toast(auto.state.last ? `Backed up to ${h.name}` : `Automatic backup will use ${h.name}. Nothing is backed up while the tracker is empty or showing demo data.`);
  },
  async 'backup-off'() { await auto.turnOff(); toast('Automatic backup turned off. Files already saved are kept.'); },
  'backup-resume'() { return auto.resume(); },
  async demo() {
    if (!store) return toast('Choose where to store your data first.', true);
    if (hasRealData()) {
      if (!confirmTxt('Load demo data? This DELETES your current tracker data and the PDFs it saved. Back up first if you need them.', 'DELETE')) return;
    } else if (!data && !confirm('Your data file could not be opened. Replace it with demo data?')) return;
    const old = trackedPaths(data);
    data = sanitize(demoData());
    materializeDrills(data);
    await save();
    await deleteFiles(old);
    // import the sample August LES so the pay matching shows up; the November LES and orders PDF are left for you to try
    try {
      const r = await fetch('demo/LES-demo-2026-08.pdf');
      if (!r.ok) throw new Error(r.statusText);
      await importLesFiles([new File([await r.blob()], 'LES-demo-2026-08.pdf', { type: 'application/pdf' })]);
    } catch { render(); }
    toast('Demo data loaded (fake person). Try dropping demo/LES-demo-2026-11.pdf and the sample orders.');
  },
  async clear() {
    if (!store) return toast('Nothing is stored yet.', true);
    const tracked = trackedPaths(data);
    const other = store.mode === 'fs' ? await store.otherFiles(tracked) : [];
    const what = store.mode === 'fs'
      ? `Delete ALL tracker data in "${store.dir.name}": data.json and the ${plural(tracked.length, 'PDF')} the tracker saved?${other.length ? `\n\n${plural(other.length, 'other file')} in the folder will NOT be touched.` : ''}`
      : `Delete ALL tracker data and the ${plural(tracked.length, 'PDF')} stored in this browser?`;
    if (!confirmTxt(what, 'DELETE')) return;
    await store.clear(tracked);
    data = blank();
    await commit('All data cleared');
  },
  async dismiss(el) {
    for (const id of el.dataset.ids.split(',')) byId(data.alerts, id).dismissed = 1;
    await commit();
  },
  async 'alert-add'(el) { // alerts for the same kind and date become one completed, paid entry
    const list = el.dataset.ids.split(',').map(id => byId(data.alerts, id)).filter(a => a && !a.info && a.date && !a.kind.startsWith('range'));
    if (!list.length) return toast('This alert has no date to add', true);
    const a = list[0], n = list.length, kind = ['drill', 'funeral', 'training', 'other'].includes(a.kind) ? a.kind : 'other';
    data.duty.push({ id: nextId(data.duty), date: a.date, kind, periods: n, paid_periods: n, status: 'paid', les_id: a.les_id, note: a.label, docs: [] });
    for (const x of list) x.dismissed = 1;
    await commit('Added as completed & paid');
  },
  'alert-order'(el) {
    const a = byId(data.alerts, el.dataset.id);
    addOrder({ type: a.kind === 'range-at' ? 'AT' : 'ADT', start: a.date, end: a.date2 });
  },
  async 'fh-add'() { await quickAdd('funeral'); },
  async 'np-add'() { await quickAdd('nonpaid'); },
  'duty-other'() {
    const d = openForm({
      form: 'duty', title: 'Other duty',
      fields: [['date', 'Date', 'date'], ['kind', 'Kind', 'select', [['drill', 'Drill'], ['funeral', 'Funeral honors'], ['training', 'FH training'], ['other', 'Other duty'], ['nonpaid', 'Non-paid point']]],
        ['periods', 'Periods (drills: 2 per day)', 'number', null, 'min="1" max="20" step="1"'], ['note', 'Note', 'text', null, 'maxlength="200"']],
      values: { date: fhDate, kind: 'drill', periods: 2 },
      async save(f) {
        if (!f.date) { toast('Pick the date', true); return false; }
        addDuty({ date: f.date, kind: f.kind, periods: +f.periods || 1, note: f.note });
        await commit('Added');
        return true;
      },
    });
    d.querySelector('[name="kind"]').onchange = e => { d.querySelector('[name="periods"]').value = e.target.value === 'drill' ? 2 : 1; };
  },
  'drill-edit'() {
    const t = todayIso(), cur = data.schedule.filter(s => s.date > t).map(s => (s.periods === 2 ? s.date : `${s.date} ${s.periods}`)).join('\n');
    openForm({
      form: 'drills', title: 'Edit drill schedule', fields: [],
      note: `<p class="note">Replaces the future dates. One per line: YYYY-MM-DD, optional period count (default 2). Past dates turn into pending rows in the duty log.</p>
        <textarea name="text" rows="14" aria-label="Drill dates">${esc(cur)}</textarea>`,
      async save(f) {
        const out = new Map();
        for (const line of f.text.split('\n').map(x => x.trim()).filter(Boolean)) {
          const m = line.match(/^(\d{4}-\d{2}-\d{2})(?:[ ,]+(\d+))?$/), n = m?.[2] ? +m[2] : 2;
          if (!m || Number.isNaN(Date.parse(m[1])) || n < 1 || n > 20) { toast('Bad line: ' + line, true); return false; }
          if (m[1] <= t) { toast(`${m[1]} is not in the future`, true); return false; }
          out.set(m[1], n);
        }
        if (out.size > 200) { toast('Too many dates (200 at most)', true); return false; }
        data.schedule = [...data.schedule.filter(s => s.date <= t), ...[...out].map(([date, periods]) => ({ date, periods }))];
        await commit('Drill schedule saved');
        return true;
      },
    });
  },
  'uc-prev'() { ucBack++; render(); },
  'uc-next'() { if (ucBack) ucBack--; render(); },
  async 'uc-copy'(el) { await navigator.clipboard.writeText(el.dataset.v); toast('Copied'); },
  async 'uc-edit'() {
    const v = prompt('Pay per period (blank = use the LES rate):');
    if (v === null) return;
    const s = v.replace('$', '').trim(), r = Number(s);
    if (s && !(r > 0 && r < 1000)) return toast('The rate must be a number between 0 and 1000', true);
    data.uc_rate = s ? Math.round(r * 100) / 100 : null;
    await commit();
  },
  async 'del-duty'(el) {
    const ds = dutyOf(el), docs = ds.flatMap(d => d.docs || []);
    if (el.dataset.one && ds[0].periods > 1) { // one funeral (or non-paid point) of several that day
      ds[0].periods -= 1;
      ds[0].paid_periods = Math.min(ds[0].paid_periods, ds[0].periods);
      return commit();
    }
    const what = ds.length > 1 ? `Delete all ${ds.length} drill days, ${fmt(ds[0].date)}–${fmt(ds.at(-1).date)}?` : 'Delete this entry?';
    if (!confirm(docs.length ? `${what} Its attached PDFs are deleted too.` : what)) return;
    data.duty = data.duty.filter(x => !ds.includes(x));
    await commit();
    await deleteFiles(docs);
  },
  async 'toggle-paid'(el) {
    const ds = dutyOf(el), paid = ds.every(d => d.status === 'paid');
    for (const d of ds) {
      if (paid) Object.assign(d, { status: 'pending', paid_periods: 0, les_id: null });
      else if (d.status !== 'paid') Object.assign(d, { status: 'paid', paid_periods: d.periods, note: d.note || 'marked paid by hand' });
    }
    await commit();
  },
  async 'del-les'(el) {
    const id = +el.dataset.id, l = lesById(id);
    if (!confirm(`Delete LES ${fmt(l.chk_date)}? Items it paid go back to pending.`)) return;
    data.duty = data.duty.filter(d => !(d.les_id === id && (d.note || '').startsWith('added from LES') && !d.docs?.length));
    for (const d of data.duty) if (d.les_id === id) Object.assign(d, { status: 'pending', paid_periods: 0, les_id: null });
    for (const o of data.orders) if (o.paid_les_id === id) Object.assign(o, { paid_les_id: null, paid_through: null });
    data.alerts = data.alerts.filter(a => a.les_id !== id);
    data.les = data.les.filter(x => x.id !== id);
    await commit('LES deleted');
    await deleteFiles([l.file].filter(Boolean));
  },
  async 'edit-order'(el) {
    const o = byId(data.orders, el.dataset.id);
    if (pendingOrderFile) orderQueue.unshift([pendingOrderFile, orderDraft.text]); // comes back after this edit
    editOrderId = o.id; orderDraft = { ...o }; pendingOrderFile = null;
    showOrderForm();
  },
  'add-order'() { addOrder({ type: 'AT' }); },
  async 'verify-order'(el) { byId(data.orders, el.dataset.id).verified = ''; await commit(); },
  async 'del-doc'(el) {
    const o = byId(data.orders, el.dataset.id), path = o.docs[+el.dataset.i];
    if (!path || !confirm('Delete this document?')) return;
    o.docs.splice(+el.dataset.i, 1);
    await commit('Document deleted');
    await deleteFiles([path]);
  },
  'attach-doc'(el) { pickPdf(el.dataset.id, 'doc'); },
  async 'order-cancel'() { const m = await nextOrder(); if (m.length) toast(m.join(' · ')); },
  async 'order-skip-all'() { orderQueue = []; await actions['order-cancel'](); },
  async 'del-order'(el) {
    const o = byId(data.orders, el.dataset.id);
    if (!confirm(`Delete ${typeName(o.type)} ${o.start ? fmt(o.start) : ''} and its attached PDFs?`)) return;
    data.orders = data.orders.filter(x => x !== o);
    await commit('Order deleted');
    await deleteFiles([...(o.docs || []), o.sig].filter(Boolean));
  },
  'attach-sig'(el) { pickPdf(el.dataset.id, 'sig'); },
  'edit-eval'(el) {
    const id = +el.dataset.id, cur = byId(data.evals, id);
    openForm({
      form: 'eval', title: 'Edit eval', values: cur,
      fields: [['period_from', 'Period from', 'date'], ['period_to', 'Period to', 'date'], ['label', 'Label', 'text', null, 'maxlength="120"']],
      async save(f) {
        if (f.period_from && f.period_to && f.period_to < f.period_from) { toast('The period ends before it starts.', true); return false; }
        const e = byId(data.evals, id);
        if (!e) return true;
        Object.assign(e, { period_from: f.period_from || null, period_to: f.period_to || null, label: f.label.trim() });
        await commit('Saved');
        return true;
      },
    });
  },
  async 'del-eval'(el) {
    const e = byId(data.evals, el.dataset.id);
    if (!confirm(`Delete this eval (${e.label || fmt(e.date)}) and its saved PDF?`)) return;
    data.evals = data.evals.filter(x => x !== e);
    await commit();
    await deleteFiles([e.file]);
  },
  'add-year'() {
    const last = [...data.years].sort((a, b) => (a.from_date < b.from_date ? 1 : -1))[0];
    const from = last ? addDays(last.to_date, 1) : data.profile.join_date || todayIso();
    yearForm(null, { from_date: from, to_date: addDays(addYears(from, 1), -1), membership: 15, in_progress: from <= todayIso() && addYears(from, 1) > todayIso() });
  },
  'edit-year'(el) { const y = byId(data.years, el.dataset.id); yearForm(y, y); },
  async 'del-year'(el) { if (confirm('Delete this anniversary year?')) { data.years = data.years.filter(y => y.id !== +el.dataset.id); await commit(); } },
  'adt-edit'() { editAdt = !editAdt; render(); },
  async 'adt-add'() { data.adt_schools.push({ name: 'New school', days: 0 }); await commit(); },
  async 'adt-del'(el) { data.adt_schools.splice(+el.dataset.i, 1); await commit(); },
  open(el) { return openPath(el.dataset.path); },
};
const READ_ONLY_OK = new Set(['uc-prev', 'uc-next', 'uc-copy', 'open', 'backup', 'backup-close', 'download-zip', 'adt-edit', 'order-cancel', 'pick', 'reconnect', 'use-browser', 'regrant']);
const NO_DATA_OK = new Set(['restore', 'restore-close', 'restore-folder', 'pick', 'reconnect', 'use-browser', 'demo', 'clear']);

function pickPdf(id, mode) {
  const i = $('#sig-file');
  Object.assign(i.dataset, { id, mode });
  i.value = '';
  i.click();
}
async function quickAdd(kind) {
  if (!fhDate) return toast('Pick the date', true);
  addDuty({ date: fhDate, kind, periods: 1 });
  await commit(`${kind === 'funeral' ? 'Funeral honors' : 'Non-paid point'} added for ${fmt(fhDate)}`);
}

// Click a note or command cell to edit it in place: Enter or leaving saves, Escape cancels.
function editCell(td, current, max, save) {
  if (td.querySelector('input')) return;
  if (!canWrite) return toast(READ_ONLY_MSG, true);
  const inp = Object.assign(document.createElement('input'), { value: current, maxLength: max, className: 'celledit' });
  inp.setAttribute('aria-label', 'Edit');
  td.textContent = '';
  td.append(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = ok => {
    if (done || !inp.isConnected) return;
    done = true;
    const v = inp.value.trim();
    if (ok && v !== current) run(async () => { save(v); await commit(); });
    else render();
  };
  inp.onkeydown = ev => { if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') finish(false); };
  inp.onblur = () => finish(true);
}

function rowClick(e) {
  const dnote = e.target.closest('td.dnote'), cell = e.target.closest('td.cmd, td.onote');
  if (dnote) {
    const ds = dnote.dataset.id.split(',').map(id => byId(data.duty, id));
    const current = [...new Set(ds.map(d => d.note).filter(n => n && !n.startsWith('added from LES')))].join(' · ');
    return editCell(dnote, current, 200, v => ds.forEach((d, i) => { if (!d.note.startsWith('added from LES') || !i) d.note = i ? '' : v; }));
  }
  if (cell) {
    const o = byId(data.orders, cell.dataset.id), k = cell.classList.contains('cmd') ? 'command' : 'note';
    return editCell(cell, o[k], k === 'command' ? 80 : 200, v => { byId(data.orders, o.id)[k] = v; });
  }
  if (e.target.closest('button, a, input')) return undefined;
  const yr = e.target.closest('tr.yrow'), ev = e.target.closest('tr.evrow');
  if (!yr && !ev) return undefined;
  const set = yr ? yrOpen : evOpen, id = +(yr ? yr.dataset.yr : ev.dataset.id);
  if (set.has(id)) set.delete(id); else set.add(id);
  return render();
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) { if (data && store) rowClick(e); return undefined; }
  if (!Object.hasOwn(actions, el.dataset.act)) return undefined;
  const act = el.dataset.act;
  e.preventDefault();
  if (!canWrite && !READ_ONLY_OK.has(act)) return toast(READ_ONLY_MSG, true);
  if (!data && !NO_DATA_OK.has(act)) return undefined;
  return run(() => actions[act](el));
});
document.addEventListener('input', e => { if (e.target.id === 'fh-date') fhDate = e.target.value; });

document.addEventListener('submit', e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  if (!canWrite) return toast(READ_ONLY_MSG, true);
  if (!data) return;
  const f = Object.fromEntries(new FormData(form));
  run(async () => {
    if (form.dataset.form === 'profile') {
      const { show_uc: uc, ...fields } = f;
      data.profile = { ...data.profile, ...fields };
      data.show_uc = !!uc;
      await commit('Saved');
    } else if (form.dataset.form === 'order') {
      if (f.start && f.end && f.end < f.start) return toast('End date is before the start date', true);
      if (!f.start !== !f.end) return toast('Enter both dates, or neither (then days)', true);
      const fields = { type: f.type, start: f.start || null, end: f.end || null, days: f.start ? null : num(f.days), command: (f.command || '').trim(), order_no: (f.order_no || '').trim(), early_retire_counts: f.early_retire_counts, note: f.note };
      const had = data.orders.length;
      if (editOrderId) {
        const o = byId(data.orders, editOrderId);
        if (!o) throw new Error('That order no longer exists.');
        Object.assign(o, fields);
      } else await newOrder(fields, orderDraft, pendingOrderFile);
      const left = e.submitter?.name === 'all' ? await saveQueued() : orderQueue;
      const n = repairRangeAlerts(data), added = data.orders.length - had;
      await commit();
      orderQueue = left; // only once saved: a failed save keeps the form and the queue
      const more = await nextOrder();
      toast([`${added > 1 ? `${added} orders` : 'Order'} saved${n ? `; ${plural(n, 'LES payment')} now matched` : ''}`, ...more, orderDraft ? `${plural(orderQueue.length + 1, 'order')} left to check` : ''].filter(Boolean).join(' · '));
    }
  });
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'show-at') {
    try { localStorage.setItem('navy-show-at', el.checked ? '1' : '0'); } catch { /* private mode */ }
    return render();
  }
  const kind = el.id === 'restore-file' ? 'restore' : el.id === 'sig-file' ? el.dataset.mode : el.dataset.pick ? 'pick' : el.dataset.adt ? 'adt' : null;
  if (!kind) return;
  const files = el.files ? [...el.files] : [];
  if (el.type === 'file') el.value = ''; // the same file can be chosen again
  if (!canWrite) { toast(READ_ONLY_MSG, true); render(); return; }
  if (kind === 'restore') $('#restore-dlg').close();
  if (!store) {
    if (kind !== 'restore') return toast('Choose where to store your data first.', true);
    if (files[0] && start.pending) run(async () => { await readZip(files[0]); pendingRestore = files[0]; renderSetup(start.pending); }); // checked now, restored once storage is chosen
    return;
  }
  if (!data && kind !== 'restore') return;
  if (kind === 'pick') { if (files.length) queueImport(files); return; }
  run(async () => {
    if (kind === 'restore' && files[0]) {
      await restoreZip(files[0]);
    } else if (kind === 'sig' && files[0]) {
      const o = byId(data.orders, el.dataset.id);
      if (!o) throw new Error('That order no longer exists.');
      await checkPdf(files[0]);
      let text = '';
      try { text = await pdfToText(files[0]); } catch (e) { console.warn('no readable text', e); } // attached anyway
      await attachSigPage(o, files[0], text);
    } else if (kind === 'doc' && files[0]) {
      const o = byId(data.orders, el.dataset.id), f = files[0];
      if (!o) throw new Error('That order no longer exists.');
      await checkPdf(f);
      let text = '';
      try { text = await pdfToText(f); } catch (e) { console.warn('no readable text', e); }
      if (isSigPage(text)) return attachSigPage(o, f, text);
      const sha = await sha256(f);
      for (const path of o.docs) {
        const b = await store.getFile(path);
        if (b && (await sha256(b)) === sha) return toast('That PDF is already attached');
      }
      if (o.docs.length >= 20) return toast('This order already has 20 documents', true);
      const p = await freePath(store, `Orders/${safeName(`${o.start || 'undated'} ${o.type} ${o.order_no || ''}`)}.pdf`);
      await store.putFile(p, asPdf(f));
      o.docs.push(p);
      await commit('PDF attached');
    } else if (kind === 'adt') {
      const s = data.adt_schools[+el.dataset.adt];
      if (!s || !['name', 'days'].includes(el.dataset.k)) return;
      s[el.dataset.k] = el.dataset.k === 'days' ? num(el.value) ?? 0 : el.value;
      await commit();
    }
  });
});

// drag and drop: anywhere on the page
const isFileDrag = e => !!e.dataTransfer?.types.includes('Files');
const highlight = on => document.body.classList.toggle('dragging', on);
window.addEventListener('dragenter', e => { if (isFileDrag(e)) { e.preventDefault(); highlight(true); } });
window.addEventListener('dragover', e => { e.preventDefault(); if (isFileDrag(e)) highlight(true); });
window.addEventListener('dragleave', e => { if (!e.relatedTarget) highlight(false); }); // left the window
window.addEventListener('dragend', () => highlight(false));
window.addEventListener('keydown', e => { if (e.key === 'Escape') highlight(false); });
window.addEventListener('drop', e => {
  e.preventDefault(); // a drop never navigates away from the app
  highlight(false);
  if (!isFileDrag(e)) return;
  if (!canWrite) return toast(READ_ONLY_MSG, true);
  if (!store || !data) return toast('Choose where to store your data first.', true);
  const files = [...e.dataTransfer.files];
  if (files.length) queueImport(files);
});

// Nothing fails silently
window.addEventListener('error', e => { if (!/ResizeObserver loop/.test(e.message)) toast(`Something went wrong: ${e.message}`, true); }); // charts' resize notices are harmless
window.addEventListener('unhandledrejection', e => toast(`Something went wrong: ${e.reason?.message || e.reason}`, true));

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
