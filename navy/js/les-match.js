// LES import: match a parsed LES to the duty log and orders, and write alerts. Port of les.py (matching part).
// Works on the in-memory data object: {duty, orders, les, alerts}. Mutates it.
import { parseLes } from './les-parse.js';
import { TYPE_ALIASES, AT_TYPES, orderCounts, nextId } from './navy.js';
import { diffDays, minIso, maxIso } from './dates.js';

const pending = (data, kinds, d) => data.duty.filter(x => x.status === 'pending' && x.date === d && kinds.includes(x.kind)).sort((a, b) => a.id - b.id);
const key = e => JSON.stringify(e);

// Content signature of a parsed LES: re-downloads of the same statement share it.
export function sig(p) {
  const duty = (p.duty || []).map(e => [e.kind, e.date, e.n].join('|')).sort();
  const rng = (p.ranges || []).map(r => [r.kind, r.start, r.end].join('|')).sort();
  return JSON.stringify([p.chk_date, p.net, duty, rng]);
}

function seen(data, skipId) { // duty already credited by other LES files
  const drill = new Set(), funeral = new Set();
  for (const l of data.les) {
    if (l.id === skipId) continue;
    for (const e of l.parsed?.duty || []) {
      if (e.kind === 'drill') drill.add(e.date + '|' + e.n);
      else if (e.kind === 'funeral') funeral.add(e.date);
    }
  }
  return [drill, funeral];
}

// Pay `count` drill periods on date d: pending items first, the rest extend (or create) a paid item.
function applyDrill(data, lid, chk, d, count) {
  let paid = 0, avail = count;
  for (const it of pending(data, ['drill'], d)) {
    const have = it.paid_periods || 0, need = it.periods || 1;
    const take = Math.min(avail, need - have);
    if (take <= 0) break;
    avail -= take;
    const done = have + take >= need;
    Object.assign(it, { paid_periods: have + take, status: done ? 'paid' : 'pending', les_id: done ? lid : it.les_id });
    paid += done ? 1 : 0;
  }
  if (avail) {
    const last = data.duty.filter(x => x.kind === 'drill' && x.date === d && x.status === 'paid').sort((a, b) => b.id - a.id)[0];
    if (last) { last.periods += avail; last.paid_periods = (last.paid_periods || 0) + avail; } else {
      data.duty.push({ id: nextId(data.duty), date: d, kind: 'drill', periods: avail, paid_periods: avail, status: 'paid', les_id: lid, note: `added from LES ${chk}` });
    }
  }
  return [paid, avail];
}

// Mark pending duty items paid from this LES's duty entries -> [paid count, unmatched entries, drill entries added]
function match(data, lid, p) {
  let paid = 0;
  const left = [], drill = new Map(), fdates = new Set();
  const [seenD, seenF] = seen(data, lid);
  for (const e of p.duty) {
    if (e.kind === 'drill') {
      const list = drill.get(e.date) || [];
      if (!seenD.has(e.date + '|' + e.n) && !list.some(x => key(x) === key(e))) { list.push(e); drill.set(e.date, list); }
      continue;
    }
    if (e.kind === 'funeral') {
      if (seenF.has(e.date) || fdates.has(e.date)) continue; // one funeral entry per date, however many LES list it
      fdates.add(e.date);
    }
    let items = pending(data, e.kind === 'funeral' ? ['funeral'] : ['other', 'at', 'adt'], e.date);
    if (!items.length && e.kind === 'funeral') items = pending(data, ['training'], e.date); // FH training paid under the same label
    if (items.length) { Object.assign(items[0], { status: 'paid', les_id: lid, paid_periods: items[0].periods }); paid++; } else left.push(e);
  }
  const added = [];
  for (const [d, entries] of drill) {
    const [pd, ad] = applyDrill(data, lid, p.chk_date, d, entries.length);
    paid += pd;
    if (ad) added.push(...entries.slice(entries.length - ad));
  }
  return [paid, left, added];
}

export const orderRef = o => (o.order_no ? `Order ${o.order_no}` : `${o.type || 'order'} ${o.start}`);

// The order a paid AT/ADT range belongs to: overlapping AT-class or counting order (never ELST); same kind wins, then most overlap.
function bestOrder(data, r) {
  if (!['at', 'adt'].includes(r.kind)) return null;
  let best = null;
  for (const o of data.orders) {
    if (!o.start || !o.end) continue;
    const t = TYPE_ALIASES[o.type] ?? o.type, isAt = AT_TYPES.includes(t);
    if (!(isAt || orderCounts(o) === 'yes') || !(o.start <= r.end && o.end >= r.start)) continue;
    const n = diffDays(maxIso(o.start, r.start), minIso(o.end, r.end));
    const k = [(r.kind === 'at') === isAt ? 1 : 0, n];
    if (!best || k[0] > best[0][0] || (k[0] === best[0][0] && k[1] > best[0][1])) best = [k, o];
  }
  return best ? best[1] : null;
}

function markPaid(o, lid, r) { // partial coverage sets paid_through
  if (r.end >= o.end) { o.paid_les_id = lid; o.paid_through = null; }
  else if (!(o.paid_les_id && !o.paid_through) && (o.paid_through || '') < r.end) { o.paid_les_id = lid; o.paid_through = r.end; }
  return orderRef(o);
}

function matchRanges(data, lid, ranges) {
  const out = [];
  for (const r of ranges) {
    const k = 'range-' + r.kind;
    if (data.alerts.some(a => a.les_id === lid && a.kind === k && a.date === r.start && a.date2 === r.end)) continue;
    const o = bestOrder(data, r);
    const ref = o ? markPaid(o, lid, r) : '';
    addAlert(data, { les_id: lid, kind: k, label: o ? (TYPE_ALIASES[o.type] ?? o.type) : r.label, date: r.start, date2: r.end, ref, info: o ? 1 : 0 });
    out.push([r.kind, r.start, r.end, !!o]);
  }
  return out;
}

// Re-try open "no matching orders" range alerts (after an order is added). Returns the number matched.
export function repairRangeAlerts(data) {
  let n = 0;
  for (const a of data.alerts) {
    if (!a.kind.startsWith('range-') || a.info || a.dismissed) continue;
    const o = bestOrder(data, { kind: a.kind.slice(6), start: a.date, end: a.date2 });
    if (!o) continue;
    Object.assign(a, { ref: markPaid(o, a.les_id, { start: a.date, end: a.date2 }), label: TYPE_ALIASES[o.type] ?? o.type, info: 1 });
    n++;
  }
  return n;
}

function addAlert(data, a) {
  data.alerts.push({ id: nextId(data.alerts), les_id: null, kind: '', label: '', date: null, date2: null, n: null, ref: '', info: 0, dismissed: 0, ...a });
}

function addPaidFuneral(data, d, lid, chk) {
  if (data.duty.some(x => ['funeral', 'training'].includes(x.kind) && x.date === d)) return; // one item per date
  data.duty.push({ id: nextId(data.duty), date: d, kind: 'funeral', periods: 1, paid_periods: 1, status: 'paid', les_id: lid, note: `added from LES ${chk}` });
}

const bonusLabel = p => [...new Set((p.entitlements || []).filter(e => e.type.toUpperCase().includes('BONUS')).map(e => e.type))].join(', ');

// Import one LES from its layout text. Returns a summary; `file` is the stored PDF path.
export function importLes(data, text, { sha256 = '', file = '' } = {}) {
  if (sha256 && data.les.some(l => l.sha256 === sha256)) return { duplicate: true, chk_date: data.les.find(l => l.sha256 === sha256).chk_date };
  const p = parseLes(text);
  if (data.les.some(l => l.chk_date === p.chk_date && sig(l.parsed || {}) === sig(p))) return { duplicate: true, content_dup: true, chk_date: p.chk_date };
  const lid = nextId(data.les);
  data.les.push({ id: lid, chk_date: p.chk_date, sha256, file, net: p.net, parsed: p });
  const [paid, left, dadd] = match(data, lid, p);
  let alerts = 0;
  for (const e of left) {
    if (e.kind === 'funeral') { addPaidFuneral(data, e.date, lid, p.chk_date); addAlert(data, { les_id: lid, kind: e.kind, label: e.label, date: e.date, n: e.n, info: 1 }); }
    else { addAlert(data, { les_id: lid, kind: e.kind, label: e.label, date: e.date, n: e.n }); alerts++; }
  }
  for (const e of dadd) addAlert(data, { les_id: lid, kind: e.kind, label: e.label, date: e.date, n: e.n, info: 1 });
  if (p.entitlements.length && !p.duty.length && !p.ranges.length) {
    const b = bonusLabel(p);
    if (b) addAlert(data, { les_id: lid, kind: 'bonus', label: b, info: 1 });
    else { addAlert(data, { les_id: lid, kind: 'none', label: 'no dated duty lines' }); alerts++; }
  }
  const rm = matchRanges(data, lid, p.ranges);
  alerts += rm.filter(x => !x[3]).length;
  return {
    duplicate: false, id: lid, chk_date: p.chk_date, paid_items: paid, unmatched: alerts,
    added: left.filter(e => e.kind === 'funeral').length, added_drill: dadd.length, ranges: p.ranges.length,
    no_pay: !p.entitlements.length && !p.duty.length && !p.ranges.length,
  };
}

// What an LES paid, for display: "3 drill periods, 1 funeral" plus merged order ranges.
export function lesPaidText(data, l) {
  const items = data.duty.filter(d => d.les_id === l.id);
  const per = items.filter(d => d.kind === 'drill').reduce((t, d) => t + (d.paid_periods || 0), 0);
  const fun = items.filter(d => d.kind === 'funeral' || d.kind === 'training').length;
  const oth = items.filter(d => !['drill', 'funeral', 'training'].includes(d.kind)).length;
  const parts = [];
  if (per) parts.push(`${per} drill period${per === 1 ? '' : 's'}`);
  if (fun) parts.push(`${fun} funeral${fun === 1 ? '' : 's'}`);
  if (oth) parts.push(`${oth} other`);
  return parts.join(', ');
}
