// Validation for everything that comes from storage or a backup file. Data is coerced to the expected shape, so a damaged
// or hostile data.json can't crash the app, inject markup, or point the tracker at files outside its own folders.
import { addDays, addYears } from './dates.js';

export const DATA_VERSION = 2;
const LIMIT = { years: 200, orders: 2000, duty: 20000, schedule: 2000, les: 2000, alerts: 20000, evals: 1000, adt: 100 };

// ---- primitives ----
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export function isoOr(v, dflt = null) {
  if (typeof v !== 'string' || !ISO.test(v)) return dflt;
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return dflt;
  const y = +v.slice(0, 4);
  return y >= 1940 && y <= 2100 ? v : dflt; // also keeps day-by-day loops bounded
}
const str = (v, max = 200) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, max);
function numOr(v, dflt, min = -Infinity, max = Infinity) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : dflt;
}
const int = (v, dflt, min, max) => { const n = numOr(v, null, min, max); return n === null ? dflt : Math.trunc(n); };
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// A stored-file path the tracker may read, write or delete: LES/, Orders/, Evals/ or Funerals/ ... .pdf, plain names only.
const SEG = /^[^\\/:*?"<>|\x00-\x1f]+$/;
export function validPath(p) {
  if (typeof p !== 'string' || p.length > 300 || !/\.pdf$/i.test(p)) return false;
  const parts = p.split('/');
  return ['LES', 'Orders', 'Evals', 'Funerals'].includes(parts[0]) && parts.length >= 2 && parts.length <= 4
    && parts.every(s => SEG.test(s) && s.trim() === s && !/^\.+$/.test(s));
}
const pathOr = v => (validPath(v) ? v : null);

// Unique positive integer ids; missing, bad or duplicate ones get fresh ids.
function withIds(list) {
  const seen = new Set();
  let max = 0;
  for (const x of list) {
    const i = int(x.id, 0, 1, 1e9);
    x.id = i && !seen.has(i) ? i : 0;
    if (x.id) { seen.add(x.id); max = Math.max(max, x.id); }
  }
  for (const x of list) if (!x.id) x.id = ++max;
  return list;
}

// ---- records ----
const DUTY_KINDS = ['drill', 'funeral', 'training', 'other', 'nonpaid', 'at', 'adt'];
const ALERT_KINDS = ['drill', 'funeral', 'other', 'none', 'bonus', 'range-at', 'range-adt', 'range-other'];

function parsedLes(raw) {
  const p = obj(raw);
  return {
    chk_date: isoOr(p.chk_date, ''), net: numOr(p.net, null, -1e7, 1e7), deposit_date: isoOr(p.deposit_date, ''),
    entitlements: arr(p.entitlements, 200).map(obj).map(e => ({ type: str(e.type, 80), amount: numOr(e.amount, 0, -1e7, 1e7) })),
    duty: arr(p.duty, 500).map(obj).map(e => ({ kind: oneOf(e.kind, ['drill', 'funeral', 'other'], 'other'), label: str(e.label, 80), date: isoOr(e.date), n: int(e.n, 0, 0, 99) }))
      .filter(e => e.date),
    ranges: arr(p.ranges, 200).map(obj).map(r => ({ kind: oneOf(r.kind, ['at', 'adt', 'other'], 'other'), label: str(r.label, 80), start: isoOr(r.start), end: isoOr(r.end) }))
      .filter(r => r.start && r.end && r.end >= r.start),
  };
}

// What was read from an eval's text. Every field is optional; missing or unusable ones are null. -> object, or null if none.
function parsedEval(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = (v, max) => str(v, max) || null;
  return {
    rate: text(raw.rate, 10), occasion: text(raw.occasion, 80), promo: text(raw.promo, 20), promo_n: int(raw.promo_n, null, 0, 999),
    promo_total: int(raw.promo_total, null, 0, 999), trait_avg: numOr(raw.trait_avg, null, 0, 5), senior: text(raw.senior, 80),
    traits: arr(raw.traits, 20).map(obj).map(t => ({ name: str(t.name, 60), grade: typeof t.grade === 'string' ? text(t.grade, 10) : numOr(t.grade, null, 0, 5) }))
      .filter(t => t.name),
    warnings: arr(raw.warnings, 20).map(w => str(w, 120)).filter(Boolean),
  };
}

// -> clean data. Throws only if `raw` isn't tracker data at all, or was written by a newer version.
// `report.dropped` counts entries that were unusable and left out.
export function sanitize(raw, report = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('This is not tracker data.');
  const version = int(raw.version, 1, 0, 1e6);
  if (version > DATA_VERSION) throw new Error(`This data was saved by a newer version of the tracker (format ${version}). Reload the page to update the app, then try again.`);
  report.dropped = 0;
  const keep = x => { if (!x) report.dropped++; return !!x; };
  const p = obj(raw.profile);
  const profile = {
    name: str(p.name, 80), rate: typeof p.rate === 'string' && /^[A-Za-z0-9-]{1,10}$/.test(p.rate) ? p.rate : 'E-6', plan: oneOf(p.plan, ['BRS', 'High-3'], 'BRS'),
    birth_month: int(p.birth_month, '', 1, 12), birth_year: int(p.birth_year, '', 1900, 2100), high36: numOr(p.high36, '', 0, 1e6),
    gi_used: numOr(p.gi_used, 0, 0, 36), gi_transferred: numOr(p.gi_transferred, 0, 0, 36), join_date: isoOr(p.join_date, ''),
    planned_adt_days_per_year: numOr(p.planned_adt_days_per_year, '', 0, 366),
    dependent_label: str(p.dependent_label, 30), dependent_grade: int(p.dependent_grade, '', 1, 12),
  };
  const years = withIds(arr(raw.years, LIMIT.years).map(obj).map(y => {
    const from = isoOr(y.from_date);
    if (!from) return null;
    let to = isoOr(y.to_date);
    if (!to || to < from) to = addDays(addYears(from, 1), -1);
    const pts = k => numOr(y[k], 0, 0, 1000);
    return {
      id: y.id, from_date: from, to_date: to, drills: pts('drills'), corr_courses: pts('corr_courses'), membership: pts('membership'),
      active_duty_pts: pts('active_duty_pts'), at_adt_pts: pts('at_adt_pts'), total_pts: numOr(y.total_pts, null, 0, 1000),
      note: str(y.note), in_progress: y.in_progress ? 1 : 0, asosh_as_of: isoOr(y.asosh_as_of),
    };
  }).filter(keep));
  const les = withIds(arr(raw.les, LIMIT.les).map(obj).map(l => ({
    id: l.id, chk_date: isoOr(l.chk_date, ''), sha256: typeof l.sha256 === 'string' && /^[0-9a-f]{64}$/.test(l.sha256) ? l.sha256 : '',
    file: pathOr(l.file), net: numOr(l.net, null, -1e7, 1e7), parsed: parsedLes(l.parsed),
  })));
  const lesIds = new Set(les.map(l => l.id));
  const lesRef = v => { const i = int(v, null, 1, 1e9); return lesIds.has(i) ? i : null; };
  const orders = withIds(arr(raw.orders, LIMIT.orders).map(obj).map(o => {
    let s = isoOr(o.start), e = isoOr(o.end);
    if (!s || !e) s = e = null;
    else if (e < s) [s, e] = [e, s];
    const paid = lesRef(o.paid_les_id);
    return {
      id: o.id, type: str(o.type, 60), start: s, end: e, days: s ? null : numOr(o.days, null, 0, 5000),
      command: str(o.command, 80), order_no: str(o.order_no, 40), authority: str(o.authority, 80), note: str(o.note),
      verified: oneOf(o.verified, ['', 'unverified'], ''), early_retire_counts: oneOf(o.early_retire_counts, ['yes', 'no', 'unknown'], 'unknown'),
      paid_les_id: paid, paid_through: paid ? isoOr(o.paid_through) : null,
      docs: arr(o.docs, 20).filter(validPath), sig: pathOr(o.sig), sdn: str(o.sdn, 40),
    };
  }));
  const duty = withIds(arr(raw.duty, LIMIT.duty).map(obj).map(x => {
    const date = isoOr(x.date);
    if (!date) return null;
    return {
      id: x.id, date, kind: oneOf(x.kind, DUTY_KINDS, 'other'), periods: int(x.periods, 1, 0, 50), paid_periods: int(x.paid_periods, 0, 0, 50),
      status: oneOf(x.status, ['pending', 'paid'], 'pending'), les_id: lesRef(x.les_id), note: str(x.note), docs: arr(x.docs, 10).filter(validPath),
    };
  }).filter(keep));
  const seen = new Set();
  const schedule = arr(raw.schedule, LIMIT.schedule).map(obj).map(s => ({ date: isoOr(s.date), periods: int(s.periods, 2, 1, 20) }))
    .filter(s => keep(s.date) && !seen.has(s.date) && seen.add(s.date)).sort((a, b) => (a.date < b.date ? -1 : 1));
  const alerts = withIds(arr(raw.alerts, LIMIT.alerts).map(obj).map(a => (lesRef(a.les_id) === null && a.les_id !== null && a.les_id !== undefined ? null : {
    id: a.id, les_id: lesRef(a.les_id), kind: oneOf(a.kind, ALERT_KINDS, 'other'), label: str(a.label, 120), date: isoOr(a.date), date2: isoOr(a.date2),
    n: int(a.n, null, 0, 99), ref: str(a.ref, 80), info: a.info ? 1 : 0, dismissed: a.dismissed ? 1 : 0,
  })).filter(keep));
  const evals = withIds(arr(raw.evals, LIMIT.evals).map(obj).map(e => {
    if (!pathOr(e.file)) return null;
    let from = isoOr(e.period_from), to = isoOr(e.period_to);
    if (from && to && to < from) from = to = null;
    return { id: e.id, date: isoOr(e.date, ''), label: str(e.label, 120), file: e.file, period_from: from, period_to: to, parsed: parsedEval(e.parsed) };
  }).filter(keep));
  return {
    version: DATA_VERSION, demo: !!raw.demo, profile, years, orders, duty, schedule, les, alerts, evals,
    adt_schools: arr(raw.adt_schools, LIMIT.adt).map(obj).map(s => ({ name: str(s.name, 80), days: int(s.days, 0, 0, 999) })),
    uc_rate: numOr(raw.uc_rate, null, 0, 1e4), show_uc: !!raw.show_uc,
  };
}

export const blank = () => sanitize({});

// Every file the tracker data points at (LES, orders, signed copies, evals, funeral documents). Only valid tracker paths, never anything else.
export const trackedPaths = d => [...new Set([
  ...(d?.les || []).map(l => l.file), ...(d?.orders || []).flatMap(o => [...(o.docs || []), o.sig]), ...(d?.evals || []).map(e => e.file),
  ...(d?.duty || []).flatMap(x => x.docs || []),
].filter(validPath))];

// After a restore: drop references to files that weren't in the backup, so the tracker never claims (or later deletes)
// a file it didn't write.
export function keepFiles(d, have) {
  const ok = p => (have.has(p) ? p : null);
  for (const l of d.les) l.file = ok(l.file);
  for (const o of d.orders) { o.docs = o.docs.filter(p => have.has(p)); o.sig = ok(o.sig); }
  d.evals = d.evals.filter(e => have.has(e.file));
  for (const x of d.duty) x.docs = x.docs.filter(p => have.has(p));
  return d;
}
