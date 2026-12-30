// App wiring: storage, rendering, events. All work happens in this browser tab.
// Safety rules used throughout:
//  - every value from data is escaped before it goes into HTML (esc), and data is validated on load and on every save (sanitize)
//  - in-memory data always equals the last successful save: an action that fails part-way is rolled back (revert)
//  - files are deleted only after the data change that drops them has been saved
//  - only one tab can edit at a time (Web Locks); a second tab is read-only
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { layoutText } from './pdftext.js';
import { isLes, parseLes, mergeRanges } from './les-parse.js';
import { parseOrders, isDd214 } from './orders-parse.js';
import { importLes, repairRangeAlerts, lesPaidText } from './les-match.js';
import {
  compute, pendingExtras, materializeDrills, ucWeek, plannedDrillPts, orderDays, orderStatus, orderCounts, isUnverified, nextId,
  ORDER_TYPES, ELST, ELST_LABEL, AT_TYPES, TYPE_ALIASES, PAY_2026, TARGET, INACTIVE_CAP,
} from './navy.js';
import { todayIso, fmt, addYears, addDays } from './dates.js';
import { openStore, chooseFolder, useFolder, FsStore, reconnect, useBrowser, freePath, safeName, fsSupported, IdbStore } from './storage.js';
import { sanitize, blank, trackedPaths } from './schema.js';
import { exportZip, readZip, download } from './backup.js';
import { demoData } from './demo.js';
import { drawCharts } from './charts.js';

if (window.top !== window.self) { // never run inside another site's frame (clickjacking)
  document.body.textContent = 'For your privacy this app does not run inside another page. Open it directly.';
  throw new Error('framed');
}
pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (n === null || n === undefined ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 }));
const money2 = n => (n === null || n === undefined ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(+v) ? null : +v);
const typeName = t => (t === ELST ? ELST_LABEL : t);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MAX_PDF_BYTES = 25e6;
const READ_ONLY_MSG = 'Read-only: the tracker is open in another tab or window.';
const FOLDER_BLOCKED = "This browser won't let the page use a folder (work computers often block this). Keep your records in browser storage instead, and back up often.";

let store = null, data = null, lastSaved = null, canWrite = true, saveError = null;
let pendingOrderFile = null, editOrderId = null, orderDraft = null, editAdt = false;
let ui = {}; // open/closed panels only
try { ui = JSON.parse(sessionStorage.getItem('ui') || '{}') || {}; } catch { ui = {}; }

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => { t.className = ''; }, 6000);
}

async function save() {
  if (!canWrite) throw new Error(READ_ONLY_MSG);
  data = sanitize(data);
  try { await store.save(data); } catch (e) { saveError = e; throw e; }
  saveError = null;
  lastSaved = structuredClone(data);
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
        if (store) await reload();
        toast('The other tracker window closed. You can edit here now.');
        return new Promise(() => {});
      });
      return undefined;
    });
  });
}

async function start() {
  await claimTab();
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
  const ex = pendingExtras(data.years, pick('funeral'), pick('drill'), pick('training'), pick('nonpaid'));
  const c = compute(data.years, data.orders, data.profile, t, ex.funeral_pts + ex.drill_pts + ex.training_pts + ex.nonpaid_pts);
  return { ...c, extras: ex };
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
  $('#banner').innerHTML = out.join('');
}

function render() {
  if (!data || !store) return;
  try {
    $('#mode').innerHTML = `<span class="dot ${esc(store.mode)}"></span>${esc(store.label)}${data.demo ? ' · <b>DEMO DATA</b>' : ''}${canWrite ? '' : ' · <b>READ-ONLY</b>'}`;
    banner();
    const C = calc();
    $('#app').innerHTML = [tiles(C), data.show_uc ? ucStrip() : '', dutyPanel(), ordersPanel(), pointsPanel(C), benefitsPanel(C), evalsPanel(), profilePanel()].join('');
    for (const d of document.querySelectorAll('details[data-key]')) {
      d.addEventListener('toggle', () => { ui[d.dataset.key] = d.open; try { sessionStorage.setItem('ui', JSON.stringify(ui)); } catch { /* private mode */ } });
    }
    drawCharts(C);
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<section class="panel setup"><h2>Something went wrong showing your data</h2><p>${esc(e.message)}</p>
      <p>Nothing was changed. Use <b>Back up</b> to save a copy, then reload the page.</p></section>`;
  }
}

const panel = (key, title, body, open = true) =>
  `<details class="panel" data-key="${esc(key)}" ${(ui[key] ?? open) ? 'open' : ''}><summary><h2>${title}</h2></summary><div class="body">${body}</div></details>`;

function tiles(C) {
  const g = C.gi.now, r = C.retire.yes;
  const age = m => `${Math.floor(m / 12)}${m % 12 ? ` y ${m % 12} m` : ''}`;
  const adtTotal = data.adt_schools.reduce((t, s) => t + (+s.days || 0), 0);
  const pay = C.proj.pay.find(p => p.grade === data.profile.rate);
  const logged = C.extras.funeral_pts + C.extras.drill_pts + C.extras.training_pts + C.extras.nonpaid_pts;
  return `<section class="tiles">
    <div class="tile"><div class="label">Total retirement points</div><div class="val">${esc(Math.round(C.total_points).toLocaleString())}</div>
      <div class="sub">${esc(C.good_years)} of ${TARGET} good years${logged ? ` · incl. ${esc(logged)} logged since last statement` : ''}</div></div>
    <div class="tile"><div class="label">Post-9/11 GI Bill tier</div><div class="val">${esc(g.pct)}%</div>
      <div class="sub">${esc(g.tier_days)} qualifying days${g.days_to_next ? ` · ${esc(g.days_to_next)} more → ${esc(g.next_pct)}%` : ''}</div></div>
    <div class="tile"><div class="label">Retired pay starts at age</div><div class="val">${esc(age(r.age_months))}</div>
      <div class="sub">${r.reduction_months ? `${esc(r.reduction_months)} months earlier than 60` : 'No qualifying active duty yet'}${r.date ? ` · ${esc(r.date.slice(5))}/${esc(r.date.slice(0, 4))}` : ''}</div></div>
    <div class="tile"><div class="label">20 good years</div><div class="val">${C.proj.date ? esc(C.proj.date.slice(0, 4)) : '—'}</div>
      <div class="sub">${C.proj.date ? `${fmt(C.proj.date)} · ~${esc(money(C.proj.monthly ?? pay?.monthly))}/mo at ${esc(data.profile.rate)} (today's $)` : 'Add anniversary years to project'}</div></div>
    <div class="tile adt"><div class="label">Potential ADT schools <button class="link" data-act="adt-edit">${editAdt ? 'done' : 'edit'}</button></div>
      <div class="tilebody"><div><div class="val">${esc(adtTotal)}</div><div class="sub">total days</div></div>
      <table class="alist">${data.adt_schools.map((s, i) => editAdt
        ? `<tr><td><input data-adt="${i}" data-k="name" value="${esc(s.name)}" maxlength="80" aria-label="School name"></td><td><input data-adt="${i}" data-k="days" type="number" min="0" max="999" value="${esc(s.days)}" aria-label="Days" class="n"></td><td><button class="x" data-act="adt-del" data-i="${i}" aria-label="Remove">×</button></td></tr>`
        : `<tr><td>${esc(s.name)}</td><td class="r">${esc(s.days)}</td></tr>`).join('')}
        ${editAdt ? '<tr><td colspan="3"><button class="link" data-act="adt-add">+ add school</button></td></tr>' : ''}</table></div></div>
  </section>`;
}

function ucStrip() {
  const w = ucWeek(data, todayIso(), data.uc_rate);
  return `<section class="panel strip"><b>PA unemployment</b> · week ${fmt(w.week_start)}–${fmt(w.week_end)}:
    ${w.periods ? `${esc(plural(w.periods, 'drill period'))} (${esc(w.hours)} h)` : 'no duty to report'}
    ${w.total !== null && w.periods ? ` · report <b>${esc(money2(w.total))}</b>` : ''}
    <label class="inline">rate per period <input type="number" step="0.01" min="0" data-field="uc_rate" value="${esc(data.uc_rate ?? '')}" placeholder="${w.rate_source === 'les' ? esc(w.rate) : 'from LES'}" class="n"></label>
    <span class="muted small">${w.rate_source === 'les' ? `rate from LES ${fmt(w.rate_les_date)}` : w.rate_source === 'manual' ? 'manual rate' : 'import an LES with drill pay or enter a rate'}</span></section>`;
}

const KINDS = Object.assign(Object.create(null), { drill: 'Drill', funeral: 'Funeral honors', training: 'FH training', other: 'Other duty', nonpaid: 'Non-paid points' });

function dutyPanel() {
  const t = todayIso();
  const open = data.alerts.filter(a => !a.info && !a.dismissed);
  const chk = a => fmt(lesById(a.les_id)?.chk_date);
  const alertText = a => a.kind.startsWith('range-')
    ? `LES ${chk(a)} paid ${esc(a.label)} ${fmt(a.date)}–${fmt(a.date2)} but no matching orders. Add the orders below.`
    : a.kind === 'none' ? `LES ${chk(a)} has pay but no dated duty lines.`
      : `LES ${chk(a)} paid ${esc(a.label)} ${fmt(a.date)} (period ${esc(a.n ?? '?')}) with nothing pending in your log.`;
  const orderRows = data.orders.filter(o => o.start && o.end && (AT_TYPES.includes(TYPE_ALIASES[o.type] ?? o.type) || orderCounts(o) === 'yes') && o.end >= addDays(t, -400))
    .map(o => ({ ro: true, date: o.start, end: o.end, kind: `${typeName(o.type)} orders`, status: o.paid_les_id && !o.paid_through ? 'paid' : orderStatus(o, t) === 'upcoming' ? 'upcoming' : 'pending',
      les: lesById(o.paid_les_id), note: [o.command, o.order_no ? `Order ${o.order_no}` : '', o.paid_through ? `paid through ${fmt(o.paid_through)}` : ''].filter(Boolean).join(' · ') }));
  const rows = [...data.duty.map(d => ({ ...d, les: lesById(d.les_id), status: d.date > t && d.status !== 'paid' ? 'upcoming' : d.status })), ...orderRows]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const sched = data.schedule.filter(s => s.date > t);
  const planned = plannedDrillPts(data, t);
  const body = `
    <div class="drop" data-drop="les"><b>Import LES</b> — drop myPay LES PDFs here or <label class="link">choose files<input type="file" data-pick="les" accept="application/pdf" multiple hidden></label>.
      <span class="muted small">Read on this device only.</span></div>
    ${open.length ? `<div class="alerts">${open.map(a => `<div class="alert">⚠ ${alertText(a)} <button class="link" data-act="dismiss" data-id="${esc(a.id)}">dismiss</button></div>`).join('')}</div>` : ''}
    ${data.les.length ? `<h3>Pay statements</h3><table class="grid"><thead><tr><th>Check date</th><th>Net</th><th>Paid</th><th></th></tr></thead><tbody>
      ${[...data.les].sort((a, b) => (a.chk_date < b.chk_date ? 1 : -1)).map(l => {
        const rg = mergeRanges(l.parsed?.ranges || []).map(r => `${r.kind.toUpperCase()} ${fmt(r.start)}–${fmt(r.end)}`).join(', ');
        const info = data.alerts.filter(a => a.les_id === l.id && a.info && a.kind === 'bonus').map(a => esc(a.label)).join(', ');
        return `<tr><td>${fmt(l.chk_date) || 'undated'}</td><td>${esc(money2(l.net))}</td><td>${[esc(lesPaidText(data, l)), esc(rg), info].filter(Boolean).join(' · ') || '<span class="muted">no duty pay</span>'}</td>
          <td class="r">${l.file ? `<button class="link" data-act="open" data-path="${esc(l.file)}">PDF</button>` : ''} <button class="x" data-act="del-les" data-id="${esc(l.id)}" title="Delete this LES">×</button></td></tr>`;
      }).join('')}</tbody></table>` : ''}
    <h3>Duty log</h3>
    <form class="row" data-form="duty"><input type="date" name="date" required min="1940-01-01" max="2100-12-31" aria-label="Date">
      <select name="kind" aria-label="Kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input type="number" name="periods" min="1" max="20" value="2" class="n" aria-label="Periods" title="Periods (drills: 2 per day)">
      <input name="note" placeholder="Note" maxlength="200" aria-label="Note"><button>Add</button></form>
    <table class="grid"><thead><tr><th>Date</th><th>Kind</th><th>Periods</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>
    ${rows.map(r => r.ro
      ? `<tr class="ro"><td>${fmt(r.date)}–${fmt(r.end)}</td><td>${esc(r.kind)}</td><td></td><td>${badge(r.status, r.les)}</td><td>${esc(r.note)}</td><td></td></tr>`
      : `<tr><td>${fmt(r.date)}</td><td>${esc(KINDS[r.kind] || r.kind)}</td><td>${r.kind === 'drill' && r.status !== 'paid' && r.paid_periods ? `${esc(r.paid_periods)}/` : ''}${esc(r.periods ?? '')}</td>
        <td>${badge(r.status, r.les, r.status !== 'upcoming' ? r.id : null)}</td><td>${esc(r.note)}</td><td class="r"><button class="x" data-act="del-duty" data-id="${esc(r.id)}" title="Delete">×</button></td></tr>`).join('')
      || '<tr><td colspan="6" class="muted">Nothing logged yet. Add drill dates below; past dates become pending rows automatically.</td></tr>'}</tbody></table>
    <h3>Drill schedule <span class="muted small">${planned ? `${esc(planned)} periods still ahead this fiscal year` : ''}</span></h3>
    <form class="row" data-form="sched"><input type="date" name="date" required min="1940-01-01" max="2100-12-31" aria-label="Drill date"><input type="number" name="periods" min="1" max="20" value="2" class="n" aria-label="Periods"><button>Add date</button>
      <span class="muted small">Past dates turn into pending rows in the duty log.</span></form>
    <div class="chips">${sched.map(s => `<span class="chip">${fmt(s.date)} · ${esc(s.periods)}<button class="x" data-act="del-sched" data-date="${esc(s.date)}" aria-label="Remove">×</button></span>`).join('') || '<span class="muted small">No upcoming drills scheduled.</span>'}</div>`;
  return panel('duty', 'Duty &amp; pay', body);
}

function badge(st, les, toggleId = null) {
  const b = `<span class="badge ${esc(st)}">${esc(st)}${st === 'paid' && les ? ` · LES ${fmt(les.chk_date)}` : ''}</span>`;
  return toggleId ? `${b} <button class="link small" data-act="toggle-paid" data-id="${esc(toggleId)}" title="Mark ${st === 'paid' ? 'pending' : 'paid'} by hand">${st === 'paid' ? 'unmark' : 'mark paid'}</button>` : b;
}

function ordersPanel() {
  const t = todayIso();
  const d = orderDraft || {};
  const unsigned = data.orders.filter(o => o.start && o.end && orderStatus(o, t) === 'completed' && o.type !== ELST && !o.sig && o.end >= addDays(t, -730));
  const conf = d.confidence ? Object.entries(d.confidence).filter(([, v]) => v !== 'high').map(([k, v]) => `${k}: ${v}`).join(', ') : '';
  const body = `
    <div class="drop" data-drop="orders"><b>Read orders from a PDF</b> — drop it here or <label class="link">choose a file<input type="file" data-pick="orders" accept="application/pdf" hidden></label>. You check the fields before saving.</div>
    ${unsigned.length ? `<div class="alerts"><div class="alert">⚠ No signed copy attached for completed orders: ${unsigned.map(o => `${esc(typeName(o.type))} ${fmt(o.start)}–${fmt(o.end)}`).join('; ')}. Attach the endorsed signature page so you can prove the orders were completed.</div></div>` : ''}
    <form class="orderform" data-form="order">
      <h3>${editOrderId ? 'Edit order' : orderDraft ? 'Check the fields read from the PDF, then save' : 'Add an order'}</h3>
      ${d.warnings?.length ? `<p class="warnline">${d.warnings.map(esc).join(' ')}</p>` : ''}${conf ? `<p class="muted small">Less sure about: ${esc(conf)}</p>` : ''}
      <div class="fields">
        <label>Type<select name="type" required><option value="">—</option>${Object.keys(ORDER_TYPES).map(k => `<option value="${esc(k)}" ${k === d.type ? 'selected' : ''}>${esc(typeName(k))}</option>`).join('')}</select></label>
        <label>Start<input type="date" name="start" min="1940-01-01" max="2100-12-31" value="${esc(d.start)}"></label>
        <label>End<input type="date" name="end" min="1940-01-01" max="2100-12-31" value="${esc(d.end)}"></label>
        <label>Days <span class="muted small">(only if no dates)</span><input type="number" name="days" min="0" max="2000" value="${esc(d.days ?? '')}" class="n"></label>
        <label>Command<input name="command" maxlength="80" value="${esc(d.command)}"></label>
        <label>Order #<input name="order_no" maxlength="40" value="${esc(d.order_no)}"></label>
        <label title="Counts toward an earlier retired-pay age (10 USC 12731(f)): qualifying active duty, usually not AT">Earlier retired-pay age<select name="early_retire_counts">${['unknown', 'yes', 'no'].map(v => `<option ${v === (d.early_retire_counts || 'unknown') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Note<input name="note" maxlength="200" value="${esc(d.note)}"></label>
      </div>
      <p>${pendingOrderFile ? `<span class="muted small">PDF to attach: ${esc(pendingOrderFile.name)}</span> ` : ''}<button class="primary">${editOrderId ? 'Save changes' : 'Save order'}</button>
        ${editOrderId || orderDraft ? '<button type="button" data-act="order-cancel">Cancel</button>' : ''}</p>
    </form>
    <table class="grid"><thead><tr><th>Type</th><th>Command</th><th>Order #</th><th>Dates</th><th>Days</th><th>Status</th><th>Paid</th><th>Files</th><th></th></tr></thead><tbody>
    ${[...data.orders].sort((a, b) => ((a.start || '0') < (b.start || '0') ? 1 : -1)).map(o => {
      const st = orderStatus(o, t), les = lesById(o.paid_les_id), id = esc(o.id);
      return `<tr><td>${esc(typeName(o.type))}${isUnverified(o) ? ' <span class="badge pending" title="Not counted until confirmed">unverified</span>' : ''}<div class="muted small">${esc(ORDER_TYPES[TYPE_ALIASES[o.type] ?? o.type]?.[0] || '')}</div></td>
        <td>${esc(o.command)}</td><td>${esc(o.order_no)}</td><td>${o.start ? `${fmt(o.start)}–${fmt(o.end)}` : '<span class="muted">undated</span>'}</td><td>${esc(orderDays(o) || '')}</td>
        <td>${esc(st)}</td><td>${o.paid_les_id ? `<span class="badge paid">${o.paid_through ? `through ${fmt(o.paid_through)}` : 'paid'}${les ? ` · LES ${fmt(les.chk_date)}` : ''}</span>` : st === 'upcoming' || !o.start || o.end < addDays(t, -400) ? '' : AT_TYPES.includes(TYPE_ALIASES[o.type] ?? o.type) || orderCounts(o) === 'yes' ? '<span class="badge pending">not on an LES yet</span>' : ''}</td>
        <td class="files">${(o.docs || []).map((p, i) => `<button class="link" data-act="open" data-path="${esc(p)}">orders${o.docs.length > 1 ? ' ' + (i + 1) : ''}</button>`).join(' ')}
          ${o.sig ? `<button class="link" data-act="open" data-path="${esc(o.sig)}">signed</button>` : o.start ? `<button class="link" data-act="attach-sig" data-id="${id}">attach signed</button>` : ''}</td>
        <td class="r"><button class="link" data-act="edit-order" data-id="${id}">edit</button> <button class="x" data-act="del-order" data-id="${id}" title="Delete">×</button></td></tr>`;
    }).join('') || '<tr><td colspan="9" class="muted">No orders yet.</td></tr>'}</tbody></table>`;
  return panel('orders', 'Orders', body);
}

function pointsPanel(C) {
  const src = Object.fromEntries(data.years.map(r => [r.id, r]));
  const cell = (r, k) => `<input type="number" min="0" max="1000" data-year="${esc(r.id)}" data-k="${k}" value="${esc(src[r.id][k] ?? '')}" class="n" aria-label="${k}">`;
  const dateCell = (r, k) => `<input type="date" min="1940-01-01" max="2100-12-31" data-year="${esc(r.id)}" data-k="${k}" value="${esc(src[r.id][k] || '')}">`;
  const body = `
    <div class="charts"><figure><figcaption>Cumulative points by anniversary year <span class="muted small">(dashed = projection at minimum participation + scheduled orders)</span></figcaption><div class="cv"><canvas id="cum"></canvas></div></figure>
      <figure><figcaption>Points per year <span class="muted small">(50 = good year)</span></figcaption><div class="cv"><canvas id="per"></canvas></div></figure></div>
    <h3>Anniversary years <span class="muted small">from your Annual Statement of Service History (ASOSH) / points statement</span></h3>
    <div class="scroll"><table class="grid years"><thead><tr><th>Year</th><th>From</th><th>To</th><th title="Drill (IDT) points">Drills</th><th title="Correspondence courses">Corr.</th><th>Member&shy;ship</th>
      <th title="AT/ADT points">AT/ADT</th><th title="Other active duty points (e.g. IADT)">Active</th><th title="Leave blank to add up the columns">Total</th><th>In progress</th><th title="Statement as-of date (in-progress year): logged drills after this date are added">As of</th><th>Good</th><th></th></tr></thead><tbody>
    ${C.years.map(r => `<tr class="${r.good || r.in_progress ? '' : 'bad'}"><td>${esc(r.label)}</td>
      <td>${dateCell(r, 'from_date')}</td><td>${dateCell(r, 'to_date')}</td>
      <td>${cell(r, 'drills')}</td><td>${cell(r, 'corr_courses')}</td><td>${cell(r, 'membership')}</td><td>${cell(r, 'at_adt_pts')}${r.at_adt !== r.asosh_at_adt ? `<div class="muted small" title="Order days exceed the statement">orders: ${esc(r.at_adt)}</div>` : ''}</td>
      <td>${cell(r, 'active_duty_pts')}</td><td>${cell(r, 'total_pts')}<div class="muted small">${esc(r.total)}</div></td>
      <td><input type="checkbox" data-year="${esc(r.id)}" data-k="in_progress" ${r.in_progress ? 'checked' : ''} aria-label="In progress"></td>
      <td>${r.in_progress ? dateCell(r, 'asosh_as_of') : ''}</td>
      <td>${r.in_progress ? '<span class="badge upcoming">open</span>' : r.good ? '<span class="badge paid">good</span>' : '<span class="badge bad">no</span>'}${r.over_cap ? ` <span class="badge pending" title="Inactive points over the ${INACTIVE_CAP} cap">cap</span>` : ''}</td>
      <td><button class="x" data-act="del-year" data-id="${esc(r.id)}" title="Delete">×</button></td></tr>`).join('')}</tbody></table></div>
    <p><button data-act="add-year">+ Add anniversary year</button> <span class="muted small">${esc(C.final_points)} points in finalized years · ${esc(C.good_years)} good years · projection adds ${C.baseline_pts} points/yr (drills 48, AT 14, membership 15) plus ADT orders</span></p>`;
  return panel('points', 'Points', body);
}

function benefitsPanel(C) {
  const g = C.gi, r = C.retire, p = C.proj;
  const tierRow = (lbl, v) => `<tr><td>${lbl}</td><td>${esc(v.pct)}%</td><td>${esc(v.base_days)}</td><td>${esc(v.training_days)}${v.addback_active ? ' (added back)' : v.training_days ? ` (added back at 730 total: ${esc(v.addback_in)} to go)` : ''}</td><td>${v.days_to_next ? `${esc(v.days_to_next)} days → ${esc(v.next_pct)}%` : v.pct === 100 ? 'max' : '—'}</td></tr>`;
  const age = m => `${Math.floor(m / 12)} y ${m % 12} m`;
  const when = x => (x.date ? ` · ${esc(x.date.slice(5))}/${esc(x.date.slice(0, 4))}` : '');
  const body = `<div class="cols">
    <div><h3>Post-9/11 GI Bill (reservists)</h3>
      <table class="grid"><thead><tr><th></th><th>Tier</th><th>Qualifying days</th><th>IADT days</th><th>Next tier</th></tr></thead><tbody>
      ${tierRow('Served to date', g.now)}${tierRow('Incl. scheduled orders', g.sched)}</tbody></table>
      ${g.now.unverified_days ? `<p class="muted small">${esc(g.now.unverified_days)} unverified AT/ADT days not counted; if they were ADT: ${esc(g.now.if_adt.pct)}%.</p>` : ''}
      <p class="small">Counts active service under 10 USC 12301(d)/(h), 12302, 12304, 12304a/b after 9/10/2001 (not AT or drills). Boot camp/A-School (IADT) days count only once the total reaches 730.
        Entitlement left: <b>${esc(g.entitlement_months)}</b> months. ${C.teb.date ? `Transfer (TEB) eligibility at 6 years: ${fmt(C.teb.date)}${C.teb.eligible_now ? ' (now)' : ''}.` : ''}</p></div>
    <div><h3>Reserve retired-pay age <span class="muted small">10 USC 12731(f)</span></h3>
      <table class="grid"><tbody><tr><td>Orders marked "yes"</td><td>${esc(r.yes.days)} days</td><td>−${esc(r.yes.reduction_months)} months</td><td>age ${esc(age(r.yes.age_months))}${when(r.yes)}</td></tr>
      <tr><td>If "unknown" orders also count</td><td>${esc(r.if_unknown_counts.days)} days</td><td>−${esc(r.if_unknown_counts.reduction_months)} months</td><td>age ${esc(age(r.if_unknown_counts.age_months))}${when(r.if_unknown_counts)}</td></tr></tbody></table>
      <p class="small">60 minus 3 months for each 90 days of qualifying active duty after 1/28/2008 in a fiscal year (or two consecutive fiscal years after 9/30/2014). Floor: 50. ${r.yes.date ? '' : 'Add your birth month/year in Profile for a date.'}</p></div>
    <div><h3>Retirement pay (${esc(C.plan)})</h3>
      ${p.points !== null ? `<p>${p.date ? `20th good year ends ${fmt(p.date)}. ` : ''}<b>${esc(Math.round(p.points).toLocaleString())}</b> points → ${esc(p.equiv_years)} equivalent years × ${esc(C.mult_rate_pct)}% = <b>${esc(p.multiplier_pct)}%</b> multiplier.</p>
        <table class="grid"><thead><tr><th>High-36 (2026 pay, 20 yrs)</th><th>Monthly</th><th>Yearly</th></tr></thead><tbody>
        ${p.pay.map(x => `<tr class="${x.grade === data.profile.rate ? 'hl' : ''}"><td>${esc(x.grade)} · ${esc(money(x.base))}/mo</td><td>${esc(money(x.monthly))}</td><td>${esc(money(x.yearly))}</td></tr>`).join('')}
        ${C.high36 ? `<tr class="hl"><td>Your high-36 · ${esc(money(C.high36))}/mo</td><td>${esc(money(p.monthly))}</td><td>${esc(money(p.monthly === null ? null : p.monthly * 12))}</td></tr>` : ''}</tbody></table>
        <p class="muted small">Today's dollars, no COLA, starts at the age above. Projection assumes minimum participation (48 drill points, 14 AT, 15 membership a year) plus your entered ADT orders.</p>`
      : '<p class="muted">Add your anniversary years to see a projection.</p>'}</div></div>`;
  return panel('benefits', 'Benefits', body);
}

function evalsPanel() {
  const body = `<form class="row" data-form="eval"><input type="date" name="date" min="1940-01-01" max="2100-12-31" aria-label="Eval date"><input name="label" maxlength="120" placeholder="e.g. Periodic eval (FITREP/EVAL)" aria-label="Label">
      <label class="btn">Choose PDF<input type="file" name="file" accept="application/pdf" hidden></label><button>Save eval</button></form>
    <div class="drop small" data-drop="eval">…or drop eval PDFs here (dated today; edit the label after).</div>
    <table class="grid"><tbody>${[...data.evals].sort((a, b) => (a.date < b.date ? 1 : -1)).map(e => `<tr><td>${fmt(e.date)}</td><td>${esc(e.label)}</td>
      <td class="r"><button class="link" data-act="open" data-path="${esc(e.file)}">PDF</button> <button class="x" data-act="del-eval" data-id="${esc(e.id)}" title="Delete">×</button></td></tr>`).join('')
      || '<tr><td class="muted">No evals stored.</td></tr>'}</tbody></table>`;
  return panel('evals', 'Evals', body, false);
}

function profilePanel() {
  const p = data.profile;
  const f = (k, label, type = 'text', extra = '') => `<label>${label}<input type="${type}" data-field="profile.${k}" value="${esc(p[k] ?? '')}" ${extra}></label>`;
  const body = `<div class="fields">
    ${f('name', 'Name (optional, stays on this device)', 'text', 'maxlength="80"')}
    <label>Pay grade for estimates<select data-field="profile.rate">${Object.keys(PAY_2026).map(g => `<option ${g === p.rate ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    <label>Retirement plan<select data-field="profile.plan">${['BRS', 'High-3'].map(g => `<option ${g === p.plan ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    ${f('join_date', 'Date joined (pay entry / anniversary)', 'date', 'min="1940-01-01" max="2100-12-31"')}
    ${f('birth_month', 'Birth month (1-12)', 'number', 'min="1" max="12" class="n"')}${f('birth_year', 'Birth year', 'number', 'min="1940" max="2010" class="n"')}
    ${f('high36', 'Your high-36 monthly base pay (optional)', 'number', 'min="0" step="0.01"')}
    ${f('gi_used', 'GI Bill months used', 'number', 'min="0" max="36" step="0.5" class="n"')}${f('gi_transferred', 'GI Bill months transferred', 'number', 'min="0" max="36" step="0.5" class="n"')}
    <label class="check"><input type="checkbox" data-field="show_uc" ${data.show_uc ? 'checked' : ''}> Show the PA unemployment (UC) strip</label></div>`;
  return panel('profile', 'Profile', body, false);
}

// ---------------- PDFs ----------------
async function checkPdf(f) { // size cap and real PDF header before pdf.js or storage ever sees a file
  if (f.size > MAX_PDF_BYTES) throw new Error(`${f.name} is larger than 25 MB.`);
  const h = new Uint8Array(await f.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...h) !== '%PDF-') throw new Error(`${f.name} is not a PDF.`);
}
async function pdfToText(f) { return layoutText(pdfjs, new Uint8Array(await f.arrayBuffer())); }
async function sha256(f) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''); }
const asPdf = f => (f.type === 'application/pdf' ? f : new Blob([f], { type: 'application/pdf' }));

async function importLesFiles(files) {
  const msgs = [];
  for (const f of files) {
    const before = structuredClone(data); // each file is all-or-nothing
    try {
      await checkPdf(f);
      const text = await pdfToText(f);
      if (!isLes(text)) { msgs.push(`${f.name}: not an LES`); continue; }
      const sha = await sha256(f);
      const chk = parseLes(text).chk_date;
      const path = await freePath(store, `LES/${chk.slice(0, 4) || 'undated'}/LES ${chk || 'undated'}.pdf`);
      const s = importLes(data, text, { sha256: sha, file: path });
      if (s.duplicate) { msgs.push(`LES ${fmt(s.chk_date)}: already imported`); continue; }
      await store.putFile(path, asPdf(f));
      msgs.push(`LES ${fmt(s.chk_date)}: ${s.paid_items} paid${s.added ? `, ${s.added} funeral added` : ''}${s.added_drill ? `, ${s.added_drill} drill periods added` : ''}${s.ranges ? `, ${plural(s.ranges, 'order range')}` : ''}${s.unmatched ? `, ${plural(s.unmatched, 'alert')}` : ''}${s.no_pay ? ' (no pay this period)' : ''}`);
    } catch (e) { data = before; msgs.push(`${f.name}: could not read (${e.message})`); }
  }
  await commit(msgs.join(' · '));
}

async function readOrdersFile(f) {
  await checkPdf(f);
  const text = await pdfToText(f);
  if (isDd214(text)) return toast('That looks like a DD-214, not orders.', true);
  const [c, w] = parseOrders(text);
  orderDraft = { ...c, warnings: w, early_retire_counts: 'unknown' };
  pendingOrderFile = f;
  editOrderId = null;
  ui.orders = true;
  render();
  document.querySelector('[data-form="order"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function openPath(p) {
  const b = await store.getFile(p);
  if (!b) return toast('File not found in storage', true);
  const url = URL.createObjectURL(asPdf(b)); // always opened as a PDF, whatever the stored file claims to be
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function saveEval(file, date, label) {
  await checkPdf(file);
  const p = await freePath(store, `Evals/${safeName(`${date} ${label}`)}.pdf`);
  await store.putFile(p, asPdf(file));
  data.evals.push({ id: nextId(data.evals), date, label, file: p });
  await commit('Eval saved');
}

async function deleteFiles(paths) { // after the data change is saved; a leftover file is harmless, a missing one isn't
  for (const p of paths) await store.deleteFile(p).catch(e => console.warn('could not delete', p, e));
}

// ---------------- actions ----------------
const byId = (arr, id) => arr.find(x => x.id === +id);
const listSome = a => a.slice(0, 6).join('\n') + (a.length > 6 ? '\n…' : '');
const confirmTxt = (msg, word) => (prompt(`${msg}\n\nType ${word} to confirm.`) || '').trim().toUpperCase() === word;
const hasRealData = () => data && !data.demo && (data.years.length || data.orders.length || data.duty.length || data.les.length || data.evals.length);

function remapFiles(d, moved) {
  const f = p => moved.get(p) ?? p;
  for (const l of d.les) l.file = l.file && f(l.file);
  for (const o of d.orders) { o.docs = o.docs.map(f); o.sig = o.sig && f(o.sig); }
  for (const e of d.evals) e.file = f(e.file);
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
        + 'The tracker adds data.json plus LES, Orders and Evals folders here. It never deletes or replaces files it did not create, '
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
  async backup() { download(await exportZip(store, data), `navy-tracker-backup-${todayIso()}.zip`); },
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
  async dismiss(el) { byId(data.alerts, el.dataset.id).dismissed = 1; await commit(); },
  async 'del-duty'(el) { data.duty = data.duty.filter(d => d.id !== +el.dataset.id); await commit(); },
  async 'toggle-paid'(el) {
    const d = byId(data.duty, el.dataset.id);
    if (d.status === 'paid') Object.assign(d, { status: 'pending', paid_periods: 0, les_id: null });
    else Object.assign(d, { status: 'paid', paid_periods: d.periods, note: d.note || 'marked paid by hand' });
    await commit();
  },
  async 'del-sched'(el) { data.schedule = data.schedule.filter(s => s.date !== el.dataset.date); await commit(); },
  async 'del-les'(el) {
    const id = +el.dataset.id, l = lesById(id);
    if (!confirm(`Delete LES ${fmt(l.chk_date)}? Items it paid go back to pending.`)) return;
    data.duty = data.duty.filter(d => !(d.les_id === id && (d.note || '').startsWith('added from LES')));
    for (const d of data.duty) if (d.les_id === id) Object.assign(d, { status: 'pending', paid_periods: 0, les_id: null });
    for (const o of data.orders) if (o.paid_les_id === id) Object.assign(o, { paid_les_id: null, paid_through: null });
    data.alerts = data.alerts.filter(a => a.les_id !== id);
    data.les = data.les.filter(x => x.id !== id);
    await commit('LES deleted');
    await deleteFiles([l.file].filter(Boolean));
  },
  async 'edit-order'(el) {
    const o = byId(data.orders, el.dataset.id);
    editOrderId = o.id; orderDraft = { ...o }; pendingOrderFile = null;
    render();
    document.querySelector('[data-form="order"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  'order-cancel'() { editOrderId = null; orderDraft = null; pendingOrderFile = null; render(); },
  async 'del-order'(el) {
    const o = byId(data.orders, el.dataset.id);
    if (!confirm(`Delete ${typeName(o.type)} ${o.start ? fmt(o.start) : ''} and its attached PDFs?`)) return;
    data.orders = data.orders.filter(x => x !== o);
    await commit('Order deleted');
    await deleteFiles([...(o.docs || []), o.sig].filter(Boolean));
  },
  'attach-sig'(el) { const i = $('#sig-file'); i.dataset.id = el.dataset.id; i.value = ''; i.click(); },
  async 'del-eval'(el) {
    const e = byId(data.evals, el.dataset.id);
    if (!confirm(`Delete eval ${fmt(e.date)}?`)) return;
    data.evals = data.evals.filter(x => x !== e);
    await commit();
    await deleteFiles([e.file]);
  },
  async 'add-year'() {
    const last = [...data.years].sort((a, b) => (a.from_date < b.from_date ? 1 : -1))[0];
    const from = last ? addDays(last.to_date, 1) : data.profile.join_date || todayIso();
    data.years.push({ id: nextId(data.years), from_date: from, to_date: addDays(addYears(from, 1), -1), drills: 0, corr_courses: 0, membership: 15, active_duty_pts: 0, at_adt_pts: 0, total_pts: null, note: '', in_progress: from <= todayIso() && addYears(from, 1) > todayIso() ? 1 : 0 });
    await commit();
  },
  async 'del-year'(el) { if (confirm('Delete this anniversary year?')) { data.years = data.years.filter(y => y.id !== +el.dataset.id); await commit(); } },
  'adt-edit'() { editAdt = !editAdt; render(); },
  async 'adt-add'() { data.adt_schools.push({ name: 'New school', days: 0 }); await commit(); },
  async 'adt-del'(el) { data.adt_schools.splice(+el.dataset.i, 1); await commit(); },
  open(el) { return openPath(el.dataset.path); },
};
const READ_ONLY_OK = new Set(['open', 'backup', 'adt-edit', 'order-cancel', 'pick', 'reconnect', 'use-browser', 'regrant']);
const NO_DATA_OK = new Set(['restore', 'restore-close', 'restore-folder', 'pick', 'reconnect', 'use-browser', 'demo', 'clear']);

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || !Object.hasOwn(actions, el.dataset.act)) return;
  const act = el.dataset.act;
  e.preventDefault();
  if (!canWrite && !READ_ONLY_OK.has(act)) return toast(READ_ONLY_MSG, true);
  if (!data && !NO_DATA_OK.has(act)) return;
  run(() => actions[act](el));
});

document.addEventListener('submit', e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  if (!canWrite) return toast(READ_ONLY_MSG, true);
  if (!data) return;
  const f = Object.fromEntries(new FormData(form));
  run(async () => {
    if (form.dataset.form === 'duty') {
      data.duty.push({ id: nextId(data.duty), date: f.date, kind: f.kind, periods: +f.periods || 1, paid_periods: 0, status: 'pending', les_id: null, note: f.note });
      await commit();
    } else if (form.dataset.form === 'sched') {
      if (!data.schedule.some(s => s.date === f.date)) data.schedule.push({ date: f.date, periods: +f.periods || 2 });
      materializeDrills(data);
      await commit();
    } else if (form.dataset.form === 'order') {
      if (f.start && f.end && f.end < f.start) return toast('End date is before the start date', true);
      if (!f.start !== !f.end) return toast('Enter both dates, or neither (then days)', true);
      const fields = { type: f.type, start: f.start || null, end: f.end || null, days: f.start ? null : num(f.days), command: (f.command || '').trim(), order_no: (f.order_no || '').trim(), early_retire_counts: f.early_retire_counts, note: f.note };
      let o;
      if (editOrderId) {
        o = byId(data.orders, editOrderId);
        if (!o) throw new Error('That order no longer exists.');
        Object.assign(o, fields);
      } else {
        o = { id: nextId(data.orders), authority: orderDraft?.authority || '', verified: '', paid_les_id: null, paid_through: null, docs: [], sig: null, ...fields };
        data.orders.push(o);
      }
      if (pendingOrderFile) {
        await checkPdf(pendingOrderFile);
        const p = await freePath(store, `Orders/${safeName(`${o.start || 'undated'} ${o.type} ${o.order_no || ''}`)}.pdf`);
        await store.putFile(p, asPdf(pendingOrderFile));
        o.docs = [...(o.docs || []), p];
      }
      const n = repairRangeAlerts(data);
      await commit(`Order saved${n ? `; ${plural(n, 'LES payment')} now matched` : ''}`);
      editOrderId = null; orderDraft = null; pendingOrderFile = null;
      render();
    } else if (form.dataset.form === 'eval') {
      const file = form.querySelector('input[type=file]').files[0];
      if (!file) return toast('Choose a PDF', true);
      await saveEval(file, f.date || todayIso(), f.label || file.name.replace(/\.pdf$/i, ''));
    }
  });
});

document.addEventListener('change', e => {
  const el = e.target;
  const kind = el.id === 'restore-file' ? 'restore' : el.id === 'sig-file' ? 'sig' : el.dataset.pick ? 'pick' : el.dataset.field ? 'field' : el.dataset.year ? 'year' : el.dataset.adt ? 'adt' : null;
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
  run(async () => {
    if (kind === 'restore' && files[0]) {
      await restoreZip(files[0]);
    } else if (kind === 'sig' && files[0]) {
      const o = byId(data.orders, el.dataset.id);
      if (!o) throw new Error('That order no longer exists.');
      await checkPdf(files[0]);
      const p = await freePath(store, `Orders/Signed/${safeName(`${o.start} ${o.type} ${o.order_no || ''} signed`)}.pdf`);
      await store.putFile(p, asPdf(files[0]));
      o.sig = p;
      await commit('Signed copy attached');
    } else if (kind === 'pick') {
      if (el.dataset.pick === 'les' && files.length) await importLesFiles(files);
      if (el.dataset.pick === 'orders' && files[0]) await readOrdersFile(files[0]);
    } else if (kind === 'field') {
      const [a, b] = el.dataset.field.split('.');
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? num(el.value) ?? '' : el.value;
      if (a === 'profile' && b && Object.hasOwn(data.profile, b)) data.profile[b] = v;
      else if (a === 'uc_rate') data.uc_rate = num(el.value);
      else if (a === 'show_uc') data.show_uc = !!v;
      await commit();
    } else if (kind === 'year') {
      const y = byId(data.years, el.dataset.year), k = el.dataset.k;
      if (!y || !['from_date', 'to_date', 'asosh_as_of', 'in_progress', 'drills', 'corr_courses', 'membership', 'active_duty_pts', 'at_adt_pts', 'total_pts'].includes(k)) return;
      if (el.type === 'date' && !el.value && k !== 'asosh_as_of') { render(); return toast('An anniversary year needs both dates.', true); }
      y[k] = el.type === 'checkbox' ? (el.checked ? 1 : 0) : el.type === 'date' ? el.value || null : k === 'total_pts' ? num(el.value) : num(el.value) ?? 0;
      await commit();
    } else if (kind === 'adt') {
      const s = data.adt_schools[+el.dataset.adt];
      if (!s || !['name', 'days'].includes(el.dataset.k)) return;
      s[el.dataset.k] = el.dataset.k === 'days' ? num(el.value) ?? 0 : el.value;
      await commit();
    }
  });
});

// drag and drop
document.addEventListener('dragover', e => { const z = e.target.closest('[data-drop]'); if (z) { e.preventDefault(); z.classList.add('over'); } });
document.addEventListener('dragleave', e => { const z = e.target.closest('[data-drop]'); if (z) z.classList.remove('over'); });
document.addEventListener('drop', e => {
  const z = e.target.closest('[data-drop]');
  if (!z) return;
  e.preventDefault();
  z.classList.remove('over');
  if (!canWrite) return toast(READ_ONLY_MSG, true);
  if (!store || !data) return toast('Choose where to store your data first.', true);
  const files = [...e.dataTransfer.files].filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!files.length) return toast('Drop PDF files', true);
  run(async () => {
    if (z.dataset.drop === 'les') await importLesFiles(files);
    else if (z.dataset.drop === 'orders') await readOrdersFile(files[0]);
    else if (z.dataset.drop === 'eval') for (const f of files) await saveEval(f, todayIso(), f.name.replace(/\.pdf$/i, ''));
  });
});
window.addEventListener('dragover', e => e.preventDefault()); // a missed drop never navigates away from the app
window.addEventListener('drop', e => e.preventDefault());

// Nothing fails silently
window.addEventListener('error', e => { if (!/ResizeObserver loop/.test(e.message)) toast(`Something went wrong: ${e.message}`, true); }); // charts' resize notices are harmless
window.addEventListener('unhandledrejection', e => toast(`Something went wrong: ${e.reason?.message || e.reason}`, true));

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
