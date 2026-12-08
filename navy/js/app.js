// App wiring: storage, rendering, events. All work happens in this browser tab.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { layoutText } from './pdftext.js';
import { isLes, parseLes, mergeRanges } from './les-parse.js';
import { parseOrders, isDd214 } from './orders-parse.js';
import { importLes, repairRangeAlerts, lesPaidText } from './les-match.js';
import {
  compute, pendingExtras, materializeDrills, ucWeek, plannedDrillPts, orderDays, orderStatus, orderCounts, isUnverified, nextId,
  ORDER_TYPES, ELST, ELST_LABEL, AT_TYPES, TYPE_ALIASES, DEFAULT_PROFILE, PAY_2026, TARGET, INACTIVE_CAP,
} from './navy.js';
import { todayIso, fmt, addYears, addDays } from './dates.js';
import { openStore, chooseFolder, useFolder, FsStore, reconnect, useBrowser, freePath, safeName, fsSupported, IdbStore, trackedPaths } from './storage.js';
import { exportZip, readZip, download } from './backup.js';
import { demoData } from './demo.js';
import { drawCharts } from './charts.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (n === null || n === undefined ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 }));
const money2 = n => (n === null || n === undefined ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const num = v => (v === '' || v === null || v === undefined || Number.isNaN(+v) ? null : +v);
const typeName = t => (t === ELST ? ELST_LABEL : t);

let store = null, data = null, pendingOrderFile = null, editOrderId = null, orderDraft = null, editAdt = false;
const ui = JSON.parse(sessionStorage.getItem('ui') || '{}'); // open/closed panels only

const blank = () => ({
  version: 1, profile: { ...DEFAULT_PROFILE }, years: [], orders: [], duty: [], schedule: [], les: [], alerts: [], evals: [],
  adt_schools: [], uc_rate: null, show_uc: false,
});
const norm = d => ({ ...blank(), ...d, profile: { ...DEFAULT_PROFILE, ...(d?.profile || {}) } });

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => { t.className = ''; }, 5000);
}

async function save() { await store.save(data); }
async function commit(msg) { await save(); render(); if (msg) toast(msg); }

// ---------------- startup ----------------
async function start() {
  let r;
  try { r = await openStore(); } catch (e) { r = { store: new IdbStore() }; }
  if (r.store) return useStore(r.store);
  renderSetup(r);
}

async function useStore(s, carry = null) {
  store = s;
  const loaded = await store.load();
  if (!loaded && carry) { // switching storage: bring the current data and files along
    data = carry.data;
    for (const [p, b] of carry.files) await store.putFile(p, b);
    await save();
  } else data = norm(loaded || blank());
  if (materializeDrills(data)) await save();
  render();
}

function renderSetup(r) {
  $('#mode').textContent = 'Not set up';
  $('#banner').innerHTML = '';
  $('#app').innerHTML = `<section class="panel setup">
    <h2>Where should your records live?</h2>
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
function render() {
  if (!data) return;
  $('#mode').innerHTML = `<span class="dot ${store.mode}"></span>${esc(store.label)}${data.demo ? ' · <b>DEMO DATA</b>' : ''}`;
  $('#banner').innerHTML = store.mode === 'idb'
    ? `<div class="warn">Stored in this browser only. <b>Clearing browser data, private windows or switching browsers will erase it.</b>
       Use <b>Back up</b> regularly.${fsSupported() ? ' <button data-act="pick">Move to a folder instead</button>' : ''}</div>` : '';
  const C = calc();
  $('#app').innerHTML = [tiles(C), data.show_uc ? ucStrip() : '', dutyPanel(), ordersPanel(), pointsPanel(C), benefitsPanel(C), evalsPanel(), profilePanel()].join('');
  for (const d of document.querySelectorAll('details[data-key]')) d.addEventListener('toggle', () => { ui[d.dataset.key] = d.open; sessionStorage.setItem('ui', JSON.stringify(ui)); });
  drawCharts(C);
}

const panel = (key, title, body, open = true, extra = '') =>
  `<details class="panel" data-key="${key}" ${(ui[key] ?? open) ? 'open' : ''}><summary><h2>${title}</h2>${extra}</summary><div class="body">${body}</div></details>`;

function tiles(C) {
  const g = C.gi.now, r = C.retire.yes;
  const age = m => `${Math.floor(m / 12)}${m % 12 ? ` y ${m % 12} m` : ''}`;
  const adtTotal = data.adt_schools.reduce((t, s) => t + (+s.days || 0), 0);
  const pay = C.proj.pay.find(p => p.grade === data.profile.rate);
  return `<section class="tiles">
    <div class="tile"><div class="label">Total retirement points</div><div class="val">${Math.round(C.total_points).toLocaleString()}</div>
      <div class="sub">${C.good_years} of ${TARGET} good years${C.extras.funeral_pts + C.extras.drill_pts + C.extras.training_pts + C.extras.nonpaid_pts ? ` · incl. ${C.extras.funeral_pts + C.extras.drill_pts + C.extras.training_pts + C.extras.nonpaid_pts} logged since last statement` : ''}</div></div>
    <div class="tile"><div class="label">Post-9/11 GI Bill tier</div><div class="val">${g.pct}%</div>
      <div class="sub">${g.tier_days} qualifying days${g.days_to_next ? ` · ${g.days_to_next} more → ${g.next_pct}%` : ''}</div></div>
    <div class="tile"><div class="label">Retired pay starts at age</div><div class="val">${age(r.age_months)}</div>
      <div class="sub">${r.reduction_months ? `${r.reduction_months} months earlier than 60` : 'No qualifying active duty yet'}${r.date ? ` · ${r.date.slice(5)}/${r.date.slice(0, 4)}` : ''}</div></div>
    <div class="tile"><div class="label">20 good years</div><div class="val">${C.proj.date ? C.proj.date.slice(0, 4) : '—'}</div>
      <div class="sub">${C.proj.date ? `${fmt(C.proj.date)} · ~${money(C.proj.monthly ?? pay?.monthly)}/mo at ${esc(data.profile.rate)} (today's $)` : 'Add anniversary years to project'}</div></div>
    <div class="tile adt"><div class="label">Potential ADT schools <button class="link" data-act="adt-edit">${editAdt ? 'done' : 'edit'}</button></div>
      <div class="tilebody"><div><div class="val">${adtTotal}</div><div class="sub">total days</div></div>
      <table class="alist">${data.adt_schools.map((s, i) => editAdt
        ? `<tr><td><input data-adt="${i}" data-k="name" value="${esc(s.name)}" aria-label="School name"></td><td><input data-adt="${i}" data-k="days" type="number" min="0" max="999" value="${esc(s.days)}" aria-label="Days" class="n"></td><td><button class="x" data-act="adt-del" data-i="${i}" aria-label="Remove">×</button></td></tr>`
        : `<tr><td>${esc(s.name)}</td><td class="r">${esc(s.days)}</td></tr>`).join('')}
        ${editAdt ? '<tr><td colspan="3"><button class="link" data-act="adt-add">+ add school</button></td></tr>' : ''}</table></div></div>
  </section>`;
}

function ucStrip() {
  const w = ucWeek(data, todayIso(), data.uc_rate);
  return `<section class="panel strip"><b>PA unemployment</b> · week ${fmt(w.week_start)}–${fmt(w.week_end)}:
    ${w.periods ? `${w.periods} drill period${w.periods === 1 ? '' : 's'} (${w.hours} h)` : 'no duty to report'}
    ${w.total !== null && w.periods ? ` · report <b>${money2(w.total)}</b>` : ''}
    <label class="inline">rate per period <input type="number" step="0.01" min="0" data-field="uc_rate" value="${esc(data.uc_rate ?? '')}" placeholder="${w.rate_source === 'les' ? esc(w.rate) : 'from LES'}" class="n"></label>
    <span class="muted small">${w.rate_source === 'les' ? `rate from LES ${fmt(w.rate_les_date)}` : w.rate_source === 'manual' ? 'manual rate' : 'import an LES with drill pay or enter a rate'}</span></section>`;
}

const KINDS = { drill: 'Drill', funeral: 'Funeral honors', training: 'FH training', other: 'Other duty', nonpaid: 'Non-paid points' };

function dutyPanel() {
  const t = todayIso();
  const open = data.alerts.filter(a => !a.info && !a.dismissed);
  const alertText = a => a.kind.startsWith('range-')
    ? `LES ${fmt(lesById(a.les_id)?.chk_date)} paid ${esc(a.label)} ${fmt(a.date)}–${fmt(a.date2)} but no matching orders. Add the orders below.`
    : a.kind === 'none' ? `LES ${fmt(lesById(a.les_id)?.chk_date)} has pay but no dated duty lines.`
      : `LES ${fmt(lesById(a.les_id)?.chk_date)} paid ${esc(a.label)} ${fmt(a.date)} (period ${a.n ?? '?'}) with nothing pending in your log.`;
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
    ${open.length ? `<div class="alerts">${open.map(a => `<div class="alert">⚠ ${alertText(a)} <button class="link" data-act="dismiss" data-id="${a.id}">dismiss</button></div>`).join('')}</div>` : ''}
    ${data.les.length ? `<h3>Pay statements</h3><table class="grid"><thead><tr><th>Check date</th><th>Net</th><th>Paid</th><th></th></tr></thead><tbody>
      ${[...data.les].sort((a, b) => (a.chk_date < b.chk_date ? 1 : -1)).map(l => {
        const rg = mergeRanges(l.parsed?.ranges || []).map(r => `${r.kind.toUpperCase()} ${fmt(r.start)}–${fmt(r.end)}`).join(', ');
        const info = data.alerts.filter(a => a.les_id === l.id && a.info && (a.kind === 'bonus')).map(a => esc(a.label)).join(', ');
        return `<tr><td>${fmt(l.chk_date) || 'undated'}</td><td>${money2(l.net)}</td><td>${[esc(lesPaidText(data, l)), esc(rg), info].filter(Boolean).join(' · ') || '<span class="muted">no duty pay</span>'}</td>
          <td class="r">${l.file ? `<button class="link" data-act="open" data-path="${esc(l.file)}">PDF</button>` : ''} <button class="x" data-act="del-les" data-id="${l.id}" title="Delete this LES">×</button></td></tr>`;
      }).join('')}</tbody></table>` : ''}
    <h3>Duty log</h3>
    <form class="row" data-form="duty"><input type="date" name="date" required aria-label="Date">
      <select name="kind" aria-label="Kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      <input type="number" name="periods" min="1" max="20" value="2" class="n" aria-label="Periods" title="Periods (drills: 2 per day)">
      <input name="note" placeholder="Note" aria-label="Note"><button>Add</button></form>
    <table class="grid"><thead><tr><th>Date</th><th>Kind</th><th>Periods</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>
    ${rows.map(r => r.ro
      ? `<tr class="ro"><td>${fmt(r.date)}–${fmt(r.end)}</td><td>${esc(r.kind)}</td><td></td><td>${badge(r.status, r.les)}</td><td>${esc(r.note)}</td><td></td></tr>`
      : `<tr><td>${fmt(r.date)}</td><td>${esc(KINDS[r.kind] || r.kind)}</td><td>${r.kind === 'drill' && r.status !== 'paid' && r.paid_periods ? `${r.paid_periods}/` : ''}${r.periods ?? ''}</td>
        <td>${badge(r.status, r.les, r.status !== 'upcoming' ? r.id : null)}</td><td>${esc(r.note)}</td><td class="r"><button class="x" data-act="del-duty" data-id="${r.id}" title="Delete">×</button></td></tr>`).join('')
      || '<tr><td colspan="6" class="muted">Nothing logged yet. Add drill dates below; past dates become pending rows automatically.</td></tr>'}</tbody></table>
    <h3>Drill schedule <span class="muted small">${planned ? `${planned} periods still ahead this fiscal year` : ''}</span></h3>
    <form class="row" data-form="sched"><input type="date" name="date" required aria-label="Drill date"><input type="number" name="periods" min="1" max="20" value="2" class="n" aria-label="Periods"><button>Add date</button>
      <span class="muted small">Past dates turn into pending rows in the duty log.</span></form>
    <div class="chips">${sched.map(s => `<span class="chip">${fmt(s.date)} · ${s.periods}<button class="x" data-act="del-sched" data-date="${s.date}" aria-label="Remove">×</button></span>`).join('') || '<span class="muted small">No upcoming drills scheduled.</span>'}</div>`;
  return panel('duty', 'Duty &amp; pay', body);
}

function badge(st, les, toggleId = null) {
  const b = `<span class="badge ${st}">${st}${st === 'paid' && les ? ` · LES ${fmt(les.chk_date)}` : ''}</span>`;
  return toggleId ? `${b} <button class="link small" data-act="toggle-paid" data-id="${toggleId}" title="Mark ${st === 'paid' ? 'pending' : 'paid'} by hand">${st === 'paid' ? 'unmark' : 'mark paid'}</button>` : b;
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
        <label>Start<input type="date" name="start" value="${esc(d.start)}"></label>
        <label>End<input type="date" name="end" value="${esc(d.end)}"></label>
        <label>Days <span class="muted small">(only if no dates)</span><input type="number" name="days" min="0" max="2000" value="${esc(d.days ?? '')}" class="n"></label>
        <label>Command<input name="command" value="${esc(d.command)}"></label>
        <label>Order #<input name="order_no" value="${esc(d.order_no)}"></label>
        <label title="Counts toward an earlier retired-pay age (10 USC 12731(f)): qualifying active duty, usually not AT">Earlier retired-pay age<select name="early_retire_counts">${['unknown', 'yes', 'no'].map(v => `<option ${v === (d.early_retire_counts || 'unknown') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Note<input name="note" value="${esc(d.note)}"></label>
      </div>
      <p>${pendingOrderFile ? `<span class="muted small">PDF to attach: ${esc(pendingOrderFile.name)}</span> ` : ''}<button class="primary">${editOrderId ? 'Save changes' : 'Save order'}</button>
        ${editOrderId || orderDraft ? '<button type="button" data-act="order-cancel">Cancel</button>' : ''}</p>
    </form>
    <table class="grid"><thead><tr><th>Type</th><th>Command</th><th>Order #</th><th>Dates</th><th>Days</th><th>Status</th><th>Paid</th><th>Files</th><th></th></tr></thead><tbody>
    ${[...data.orders].sort((a, b) => ((a.start || '0') < (b.start || '0') ? 1 : -1)).map(o => {
      const st = orderStatus(o, t), les = lesById(o.paid_les_id);
      return `<tr><td>${esc(typeName(o.type))}${isUnverified(o) ? ' <span class="badge pending" title="Not counted until confirmed">unverified</span>' : ''}<div class="muted small">${esc(ORDER_TYPES[TYPE_ALIASES[o.type] ?? o.type]?.[0] || '')}</div></td>
        <td>${esc(o.command)}</td><td>${esc(o.order_no)}</td><td>${o.start ? `${fmt(o.start)}–${fmt(o.end)}` : '<span class="muted">undated</span>'}</td><td>${orderDays(o) || ''}</td>
        <td>${st}</td><td>${o.paid_les_id ? `<span class="badge paid">${o.paid_through ? `through ${fmt(o.paid_through)}` : 'paid'}${les ? ` · LES ${fmt(les.chk_date)}` : ''}</span>` : st === 'upcoming' || !o.start || o.end < addDays(t, -400) ? '' : AT_TYPES.includes(TYPE_ALIASES[o.type] ?? o.type) || orderCounts(o) === 'yes' ? '<span class="badge pending">not on an LES yet</span>' : ''}</td>
        <td class="files">${(o.docs || []).map((p, i) => `<button class="link" data-act="open" data-path="${esc(p)}">orders${o.docs.length > 1 ? ' ' + (i + 1) : ''}</button>`).join(' ')}
          ${o.sig ? `<button class="link" data-act="open" data-path="${esc(o.sig)}">signed</button>` : o.start ? `<button class="link" data-act="attach-sig" data-id="${o.id}">attach signed</button>` : ''}</td>
        <td class="r"><button class="link" data-act="edit-order" data-id="${o.id}">edit</button> <button class="x" data-act="del-order" data-id="${o.id}" title="Delete">×</button></td></tr>`;
    }).join('') || '<tr><td colspan="9" class="muted">No orders yet.</td></tr>'}</tbody></table>`;
  return panel('orders', 'Orders', body);
}

function pointsPanel(C) {
  const y = C.years, src = Object.fromEntries(data.years.map(r => [r.id, r]));
  const cell = (r, k, w = 'n') => `<input type="number" min="0" max="400" data-year="${r.id}" data-k="${k}" value="${esc(src[r.id][k] ?? '')}" class="${w}" aria-label="${k}">`;
  const body = `
    <div class="charts"><figure><figcaption>Cumulative points by anniversary year <span class="muted small">(dashed = projection at minimum participation + scheduled orders)</span></figcaption><div class="cv"><canvas id="cum"></canvas></div></figure>
      <figure><figcaption>Points per year <span class="muted small">(50 = good year)</span></figcaption><div class="cv"><canvas id="per"></canvas></div></figure></div>
    <h3>Anniversary years <span class="muted small">from your Annual Statement of Service History (ASOSH) / points statement</span></h3>
    <div class="scroll"><table class="grid years"><thead><tr><th>Year</th><th>From</th><th>To</th><th title="Drill (IDT) points">Drills</th><th title="Correspondence courses">Corr.</th><th>Member&shy;ship</th>
      <th title="AT/ADT points">AT/ADT</th><th title="Other active duty points (e.g. IADT)">Active</th><th title="Leave blank to add up the columns">Total</th><th>In progress</th><th title="Statement as-of date (in-progress year): logged drills after this date are added">As of</th><th>Good</th><th></th></tr></thead><tbody>
    ${y.map(r => `<tr class="${r.good ? '' : r.in_progress ? '' : 'bad'}"><td>${esc(r.label)}</td>
      <td><input type="date" data-year="${r.id}" data-k="from_date" value="${esc(src[r.id].from_date)}"></td><td><input type="date" data-year="${r.id}" data-k="to_date" value="${esc(src[r.id].to_date)}"></td>
      <td>${cell(r, 'drills')}</td><td>${cell(r, 'corr_courses')}</td><td>${cell(r, 'membership')}</td><td>${cell(r, 'at_adt_pts')}${r.at_adt !== r.asosh_at_adt ? `<div class="muted small" title="Order days exceed the statement">orders: ${r.at_adt}</div>` : ''}</td>
      <td>${cell(r, 'active_duty_pts')}</td><td>${cell(r, 'total_pts')}<div class="muted small">${r.total}</div></td>
      <td><input type="checkbox" data-year="${r.id}" data-k="in_progress" ${r.in_progress ? 'checked' : ''} aria-label="In progress"></td>
      <td>${r.in_progress ? `<input type="date" data-year="${r.id}" data-k="asosh_as_of" value="${esc(src[r.id].asosh_as_of || '')}">` : ''}</td>
      <td>${r.in_progress ? '<span class="badge upcoming">open</span>' : r.good ? '<span class="badge paid">good</span>' : '<span class="badge bad">no</span>'}${r.over_cap ? ` <span class="badge pending" title="Inactive points over the ${INACTIVE_CAP} cap">cap</span>` : ''}</td>
      <td><button class="x" data-act="del-year" data-id="${r.id}" title="Delete">×</button></td></tr>`).join('')}</tbody></table></div>
    <p><button data-act="add-year">+ Add anniversary year</button> <span class="muted small">${C.final_points} points in finalized years · ${C.good_years} good years · projection adds ${C.baseline_pts} points/yr (drills ${48}, AT 14, membership 15) plus ADT orders</span></p>`;
  return panel('points', 'Points', body);
}

function benefitsPanel(C) {
  const g = C.gi, r = C.retire, p = C.proj;
  const tierRow = (lbl, v) => `<tr><td>${lbl}</td><td>${v.pct}%</td><td>${v.base_days}</td><td>${v.training_days}${v.addback_active ? ' (added back)' : v.training_days ? ` (added back at 730 total: ${v.addback_in} to go)` : ''}</td><td>${v.days_to_next ? `${v.days_to_next} days → ${v.next_pct}%` : v.pct === 100 ? 'max' : '—'}</td></tr>`;
  const age = m => `${Math.floor(m / 12)} y ${m % 12} m`;
  const body = `<div class="cols">
    <div><h3>Post-9/11 GI Bill (reservists)</h3>
      <table class="grid"><thead><tr><th></th><th>Tier</th><th>Qualifying days</th><th>IADT days</th><th>Next tier</th></tr></thead><tbody>
      ${tierRow('Served to date', g.now)}${tierRow('Incl. scheduled orders', g.sched)}</tbody></table>
      ${g.now.unverified_days ? `<p class="muted small">${g.now.unverified_days} unverified AT/ADT days not counted; if they were ADT: ${g.now.if_adt.pct}%.</p>` : ''}
      <p class="small">Counts active service under 10 USC 12301(d)/(h), 12302, 12304, 12304a/b after 9/10/2001 (not AT or drills). Boot camp/A-School (IADT) days count only once the total reaches 730.
        Entitlement left: <b>${g.entitlement_months}</b> months. ${C.teb.date ? `Transfer (TEB) eligibility at 6 years: ${fmt(C.teb.date)}${C.teb.eligible_now ? ' (now)' : ''}.` : ''}</p></div>
    <div><h3>Reserve retired-pay age <span class="muted small">10 USC 12731(f)</span></h3>
      <table class="grid"><tbody><tr><td>Orders marked "yes"</td><td>${r.yes.days} days</td><td>−${r.yes.reduction_months} months</td><td>age ${age(r.yes.age_months)}${r.yes.date ? ` · ${r.yes.date.slice(5)}/${r.yes.date.slice(0, 4)}` : ''}</td></tr>
      <tr><td>If "unknown" orders also count</td><td>${r.if_unknown_counts.days} days</td><td>−${r.if_unknown_counts.reduction_months} months</td><td>age ${age(r.if_unknown_counts.age_months)}${r.if_unknown_counts.date ? ` · ${r.if_unknown_counts.date.slice(5)}/${r.if_unknown_counts.date.slice(0, 4)}` : ''}</td></tr></tbody></table>
      <p class="small">60 minus 3 months for each 90 days of qualifying active duty after 1/28/2008 in a fiscal year (or two consecutive fiscal years after 9/30/2014). Floor: 50. ${r.yes.date ? '' : 'Add your birth month/year in Profile for a date.'}</p></div>
    <div><h3>Retirement pay (${esc(C.plan)})</h3>
      ${p.points !== null ? `<p>${p.date ? `20th good year ends ${fmt(p.date)}. ` : ''}<b>${Math.round(p.points).toLocaleString()}</b> points → ${p.equiv_years} equivalent years × ${C.mult_rate_pct}% = <b>${p.multiplier_pct}%</b> multiplier.</p>
        <table class="grid"><thead><tr><th>High-36 (2026 pay, 20 yrs)</th><th>Monthly</th><th>Yearly</th></tr></thead><tbody>
        ${p.pay.map(x => `<tr class="${x.grade === data.profile.rate ? 'hl' : ''}"><td>${x.grade} · ${money(x.base)}/mo</td><td>${money(x.monthly)}</td><td>${money(x.yearly)}</td></tr>`).join('')}
        ${C.high36 ? `<tr class="hl"><td>Your high-36 · ${money(C.high36)}/mo</td><td>${money(p.monthly)}</td><td>${money(p.monthly * 12)}</td></tr>` : ''}</tbody></table>
        <p class="muted small">Today's dollars, no COLA, starts at the age above. Projection assumes minimum participation (48 drill points, 14 AT, 15 membership a year) plus your entered ADT orders.</p>`
      : '<p class="muted">Add your anniversary years to see a projection.</p>'}</div></div>`;
  return panel('benefits', 'Benefits', body);
}

function evalsPanel() {
  const body = `<form class="row" data-form="eval"><input type="date" name="date" aria-label="Eval date"><input name="label" placeholder="e.g. Periodic eval (FITREP/EVAL)" aria-label="Label">
      <label class="btn">Choose PDF<input type="file" name="file" accept="application/pdf" hidden></label><button>Save eval</button></form>
    <div class="drop small" data-drop="eval">…or drop eval PDFs here (dated today; edit the label after).</div>
    <table class="grid"><tbody>${[...data.evals].sort((a, b) => (a.date < b.date ? 1 : -1)).map(e => `<tr><td>${fmt(e.date)}</td><td>${esc(e.label)}</td>
      <td class="r"><button class="link" data-act="open" data-path="${esc(e.file)}">PDF</button> <button class="x" data-act="del-eval" data-id="${e.id}" title="Delete">×</button></td></tr>`).join('')
      || '<tr><td class="muted">No evals stored.</td></tr>'}</tbody></table>`;
  return panel('evals', 'Evals', body, false);
}

function profilePanel() {
  const p = data.profile;
  const f = (k, label, type = 'text', extra = '') => `<label>${label}<input type="${type}" data-field="profile.${k}" value="${esc(p[k] ?? '')}" ${extra}></label>`;
  const body = `<div class="fields">
    ${f('name', 'Name (optional, stays on this device)')}
    <label>Pay grade for estimates<select data-field="profile.rate">${Object.keys(PAY_2026).map(g => `<option ${g === p.rate ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    <label>Retirement plan<select data-field="profile.plan">${['BRS', 'High-3'].map(g => `<option ${g === p.plan ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    ${f('join_date', 'Date joined (pay entry / anniversary)', 'date')}
    ${f('birth_month', 'Birth month (1-12)', 'number', 'min="1" max="12" class="n"')}${f('birth_year', 'Birth year', 'number', 'min="1940" max="2010" class="n"')}
    ${f('high36', 'Your high-36 monthly base pay (optional)', 'number', 'min="0" step="0.01"')}
    ${f('gi_used', 'GI Bill months used', 'number', 'min="0" max="36" step="0.5" class="n"')}${f('gi_transferred', 'GI Bill months transferred', 'number', 'min="0" max="36" step="0.5" class="n"')}
    <label class="check"><input type="checkbox" data-field="show_uc" ${data.show_uc ? 'checked' : ''}> Show the PA unemployment (UC) strip</label></div>`;
  return panel('profile', 'Profile', body, false);
}

// ---------------- PDFs ----------------
const isPdf = async f => { const h = new Uint8Array(await f.slice(0, 5).arrayBuffer()); return String.fromCharCode(...h) === '%PDF-'; };
async function pdfToText(f) { return layoutText(pdfjs, new Uint8Array(await f.arrayBuffer())); }
async function sha256(f) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''); }
const asPdf = f => (f.type === 'application/pdf' ? f : new Blob([f], { type: 'application/pdf' }));

async function importLesFiles(files) {
  const msgs = [];
  for (const f of files) {
    try {
      if (f.size > 15e6 || !(await isPdf(f))) { msgs.push(`${f.name}: not a PDF`); continue; }
      const text = await pdfToText(f);
      if (!isLes(text)) { msgs.push(`${f.name}: not an LES`); continue; }
      const sha = await sha256(f);
      const chk = parseLes(text).chk_date;
      const path = await freePath(store, `LES/${chk.slice(0, 4) || 'undated'}/LES ${chk || 'undated'}.pdf`);
      const s = importLes(data, text, { sha256: sha, file: path });
      if (s.duplicate) { msgs.push(`LES ${fmt(s.chk_date)}: already imported`); continue; }
      await store.putFile(path, asPdf(f));
      msgs.push(`LES ${fmt(s.chk_date)}: ${s.paid_items} paid${s.added ? `, ${s.added} funeral added` : ''}${s.added_drill ? `, ${s.added_drill} drill periods added` : ''}${s.ranges ? `, ${s.ranges} order range${s.ranges === 1 ? '' : 's'}` : ''}${s.unmatched ? `, ${s.unmatched} alert${s.unmatched === 1 ? '' : 's'}` : ''}${s.no_pay ? ' (no pay this period)' : ''}`);
    } catch (e) { msgs.push(`${f.name}: could not read (${e.message})`); }
  }
  await commit(msgs.join(' · '));
}

async function readOrdersFile(f) {
  if (!(await isPdf(f))) return toast('Not a PDF', true);
  const text = await pdfToText(f);
  if (isDd214(text)) return toast('That looks like a DD-214, not orders.', true);
  const [c, w] = parseOrders(text);
  orderDraft = { ...c, warnings: w, early_retire_counts: 'unknown' };
  pendingOrderFile = f;
  editOrderId = null;
  ui.orders = true;
  render();
  document.querySelector('[data-form="order"]').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function openPath(p) {
  const b = await store.getFile(p);
  if (!b) return toast('File not found in storage', true);
  const url = URL.createObjectURL(asPdf(b));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------------- actions ----------------
const byId = (arr, id) => arr.find(x => x.id === +id);
const listSome = a => a.slice(0, 6).join('\n') + (a.length > 6 ? '\n…' : '');
const confirmTxt = (msg, word) => (prompt(`${msg}\n\nType ${word} to confirm.`) || '').trim().toUpperCase() === word;

const actions = {
  async pick() {
    try {
      const h = await chooseFolder();
      const s = new FsStore(h);
      const existing = await s.load();
      if (existing) {
        if (data && (data.duty.length || data.orders.length || data.years.length)
          && !confirm(`"${h.name}" already has tracker data (data.json). Open it? Your current data stays where it is and isn't copied over.`)) return;
      } else {
        const other = await s.otherFiles();
        if (other.length && !confirm(`"${h.name}" already has ${other.length} file${other.length === 1 ? '' : 's'} in it, e.g.:\n\n${listSome(other)}\n\n`
          + 'The tracker adds data.json plus LES, Orders and Evals folders here. It never deletes or replaces files it did not create, '
          + 'but a separate, empty folder (e.g. Documents/Navy Tracker) is safer.\n\nUse this folder anyway?')) return;
      }
      const carry = data && !existing ? { data, files: await Promise.all((await store.listFiles()).map(async p => [p, await store.getFile(p)])) } : null;
      await useFolder(h);
      await useStore(s, carry);
      toast('Using folder ' + store.dir.name);
    } catch (e) { if (e.name !== 'AbortError') toast(e.message, true); }
  },
  async reconnect() { try { await useStore(await reconnect(start.pending.reconnect)); } catch (e) { toast(e.message, true); } },
  async 'use-browser'() { await useStore(await useBrowser()); },
  async backup() {
    if (!data) return;
    download(await exportZip(store, data), `navy-tracker-backup-${todayIso()}.zip`);
  },
  async demo() {
    if (!data) return toast('Choose where to store data first', true);
    if (data.duty.length + data.orders.length + data.years.length && !confirm('Replace everything with demo data? Back up first if you need your data.')) return;
    await store.clear(trackedPaths(data));
    data = norm(demoData());
    materializeDrills(data);
    // import the sample August LES so the pay matching shows up; the November LES and orders PDF are left for you to try
    try {
      const r = await fetch('demo/LES-demo-2026-08.pdf');
      await importLesFiles([new File([await r.blob()], 'LES-demo-2026-08.pdf', { type: 'application/pdf' })]);
    } catch { await commit(); }
    toast('Demo data loaded (fake person). Try dropping demo/LES-demo-2026-11.pdf and the sample orders.');
  },
  async clear() {
    if (!data) return;
    const tracked = trackedPaths(data);
    const other = store.mode === 'fs' ? await store.otherFiles(tracked) : [];
    const what = store.mode === 'fs'
      ? `Delete ALL tracker data in "${store.dir.name}": data.json and the ${tracked.length} PDF${tracked.length === 1 ? '' : 's'} the tracker saved?${other.length ? `\n\n${other.length} other file${other.length === 1 ? '' : 's'} in the folder will NOT be touched.` : ''}`
      : `Delete ALL tracker data and the ${tracked.length} PDF${tracked.length === 1 ? '' : 's'} stored in this browser?`;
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
    if (l.file) await store.deleteFile(l.file);
    await commit('LES deleted');
  },
  async 'edit-order'(el) {
    const o = byId(data.orders, el.dataset.id);
    editOrderId = o.id; orderDraft = { ...o }; pendingOrderFile = null;
    render();
    document.querySelector('[data-form="order"]').scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  'order-cancel'() { editOrderId = null; orderDraft = null; pendingOrderFile = null; render(); },
  async 'del-order'(el) {
    const o = byId(data.orders, el.dataset.id);
    if (!confirm(`Delete ${typeName(o.type)} ${o.start ? fmt(o.start) : ''} and its attached PDFs?`)) return;
    for (const p of [...(o.docs || []), o.sig].filter(Boolean)) await store.deleteFile(p);
    data.orders = data.orders.filter(x => x !== o);
    await commit('Order deleted');
  },
  'attach-sig'(el) { const i = $('#sig-file'); i.dataset.id = el.dataset.id; i.value = ''; i.click(); },
  async 'del-eval'(el) {
    const e = byId(data.evals, el.dataset.id);
    if (!confirm(`Delete eval ${fmt(e.date)}?`)) return;
    await store.deleteFile(e.file);
    data.evals = data.evals.filter(x => x !== e);
    await commit();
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

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  try { await actions[el.dataset.act]?.(el); } catch (err) { console.error(err); toast(err.message, true); }
});

document.addEventListener('submit', async e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const f = Object.fromEntries(new FormData(form));
  try {
    if (form.dataset.form === 'duty') {
      data.duty.push({ id: nextId(data.duty), date: f.date, kind: f.kind, periods: +f.periods || 1, paid_periods: 0, status: 'pending', les_id: null, note: f.note });
      await commit();
    } else if (form.dataset.form === 'sched') {
      if (!data.schedule.some(s => s.date === f.date)) data.schedule.push({ date: f.date, periods: +f.periods || 2 });
      data.schedule.sort((a, b) => (a.date < b.date ? -1 : 1));
      materializeDrills(data);
      await commit();
    } else if (form.dataset.form === 'order') {
      if (f.start && f.end && f.end < f.start) return toast('End date is before the start date', true);
      if (!f.start !== !f.end) return toast('Enter both dates, or neither (then days)', true);
      const fields = { type: f.type, start: f.start || null, end: f.end || null, days: f.start ? null : num(f.days), command: f.command.trim(), order_no: f.order_no.trim(), early_retire_counts: f.early_retire_counts, note: f.note };
      let o;
      if (editOrderId) { o = byId(data.orders, editOrderId); Object.assign(o, fields); } else {
        o = { id: nextId(data.orders), authority: orderDraft?.authority || '', verified: '', paid_les_id: null, paid_through: null, docs: [], sig: null, ...fields };
        data.orders.push(o);
      }
      if (pendingOrderFile) {
        const p = await freePath(store, `Orders/${safeName(`${o.start || 'undated'} ${o.type} ${o.order_no || ''}`)}.pdf`);
        await store.putFile(p, asPdf(pendingOrderFile));
        o.docs = [...(o.docs || []), p];
      }
      const n = repairRangeAlerts(data);
      editOrderId = null; orderDraft = null; pendingOrderFile = null;
      await commit(`Order saved${n ? `; ${n} LES payment${n === 1 ? '' : 's'} now matched` : ''}`);
    } else if (form.dataset.form === 'eval') {
      const file = form.querySelector('input[type=file]').files[0];
      if (!file || !(await isPdf(file))) return toast('Choose a PDF', true);
      await saveEval(file, f.date || todayIso(), f.label || file.name.replace(/\.pdf$/i, ''));
    }
  } catch (err) { console.error(err); toast(err.message, true); }
});

async function saveEval(file, date, label) {
  const p = await freePath(store, `Evals/${safeName(`${date} ${label}`)}.pdf`);
  await store.putFile(p, asPdf(file));
  data.evals.push({ id: nextId(data.evals), date, label, file: p });
  await commit('Eval saved');
}

document.addEventListener('change', async e => {
  const el = e.target;
  try {
    if (el.id === 'restore-file' && el.files[0]) {
      const { data: d, files } = await readZip(el.files[0]);
      el.value = '';
      if (!store) return toast('Choose where to store data first', true);
      const mine = new Set(trackedPaths(data));
      const clash = [];
      for (const [p] of files) if (!mine.has(p) && await store.exists(p)) clash.push(p);
      if (!confirm(`Restore this backup (${d.les?.length || 0} LES, ${d.orders.length} orders, ${files.length} files)? It replaces the tracker's current data.`
        + (clash.length ? `\n\n${clash.length} existing file${clash.length === 1 ? '' : 's'} not created by the tracker would be overwritten:\n${listSome(clash)}` : ''))) return;
      await store.clear([...mine]);
      for (const [p, b] of files) await store.putFile(p, b);
      data = norm(d);
      return commit('Backup restored');
    }
    if (el.id === 'sig-file' && el.files[0]) {
      const o = byId(data.orders, el.dataset.id);
      if (!(await isPdf(el.files[0]))) return toast('Choose a PDF', true);
      const p = await freePath(store, `Orders/Signed/${safeName(`${o.start} ${o.type} ${o.order_no || ''} signed`)}.pdf`);
      await store.putFile(p, asPdf(el.files[0]));
      o.sig = p;
      return commit('Signed copy attached');
    }
    if (el.dataset.pick === 'les') return importLesFiles([...el.files]);
    if (el.dataset.pick === 'orders' && el.files[0]) return readOrdersFile(el.files[0]);
    if (el.dataset.field) {
      const [a, b] = el.dataset.field.split('.');
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? num(el.value) ?? '' : el.value;
      if (b) data.profile[b] = v; else data[a] = a === 'uc_rate' ? num(el.value) : v;
      return commit();
    }
    if (el.dataset.year) {
      const y = byId(data.years, el.dataset.year), k = el.dataset.k;
      y[k] = el.type === 'checkbox' ? (el.checked ? 1 : 0) : el.type === 'date' ? el.value || null : k === 'total_pts' ? num(el.value) : num(el.value) ?? 0;
      return commit();
    }
    if (el.dataset.adt) {
      const s = data.adt_schools[+el.dataset.adt];
      s[el.dataset.k] = el.dataset.k === 'days' ? num(el.value) ?? 0 : el.value;
      return commit();
    }
  } catch (err) { console.error(err); toast(err.message, true); }
});

// drag and drop
document.addEventListener('dragover', e => { const z = e.target.closest('[data-drop]'); if (z) { e.preventDefault(); z.classList.add('over'); } });
document.addEventListener('dragleave', e => { const z = e.target.closest('[data-drop]'); if (z) z.classList.remove('over'); });
document.addEventListener('drop', async e => {
  const z = e.target.closest('[data-drop]');
  if (!z) return;
  e.preventDefault();
  z.classList.remove('over');
  if (!store) return toast('Choose where to store data first', true);
  const files = [...e.dataTransfer.files].filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!files.length) return toast('Drop PDF files', true);
  try {
    if (z.dataset.drop === 'les') await importLesFiles(files);
    else if (z.dataset.drop === 'orders') await readOrdersFile(files[0]);
    else if (z.dataset.drop === 'eval') for (const f of files) await saveEval(f, todayIso(), f.name.replace(/\.pdf$/i, ''));
  } catch (err) { console.error(err); toast(err.message, true); }
});
window.addEventListener('dragover', e => e.preventDefault()); // a missed drop never navigates away from the app
window.addEventListener('drop', e => e.preventDefault());

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
