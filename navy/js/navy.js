// Navy Reserve career calculations: retirement points / good years / BRS and Post-9/11 GI Bill tiers.
// A line-for-line port of the original Python (navy.py). Pure functions over plain objects with ISO date strings.
// Several rules are rules of thumb; verify with your NOSC/PSD.
import { parse, addDays, diffDays, minIso, maxIso, addYears, year, month, day, weekday, todayIso } from './dates.js';

export const TARGET = 20; // good years
// Projection = minimum participation: 1 drill weekend/month (4 periods x 12), 2 weeks AT, membership; real orders on top
export const MIN_DRILLS = 48, MIN_AT = 14, MEMBERSHIP = 15;
export const BASELINE_PTS = MIN_DRILLS + MIN_AT + MEMBERSHIP;
// 2026 DFAS basic pay (effective 1 Jan 2026), monthly, 20 years of service: today's-dollars high-36
export const PAY_2026 = { 'E-6': 5267.70, 'O-3': 9004.20, 'O-3E': 9609.00 }; // O-3E = commissioned with 4+ yrs enlisted
export const LIFETIME_YEARS = 25;
export const INACTIVE_CAP = 130;
export const EARLY_RETIRE_AFTER = '2008-01-28';
export const GI_TIERS = [[90, 50], [180, 60], [545, 70], [730, 80], [910, 90], [1095, 100]];
export const GI_ADDBACK = 730; // total days (qualifying + boot camp/A-School) at which training days are added back
export const GI_START = '2001-09-11';
export const ELST = 'ELST';
export const ELST_LABEL = 'IADT (boot camp / A school)';
export const CODE2 = 'Code 2 (AT/ADT) — untagged';
// Lookup tables have no prototype, so a stored type like "constructor" or "__proto__" is just an unknown type.
const table = o => Object.freeze(Object.assign(Object.create(null), o));
// name -> [legal reference, counts] where counts is yes / no / training / unverified
export const ORDER_TYPES = table({
  'Drill (IDT)': ['10 USC 10147', 'no'], 'IDT travel': ['10 USC 10147', 'no'],
  'AT': ['10 USC 12301(b)', 'no'], 'E-AT': ['10 USC 12301(b), extended annual training', 'no'], 'Funeral Honors': ['10 USC 12503', 'no'],
  'ADT – operational support': ['10 USC 12301(d)', 'yes'], 'ADT – school': ['10 USC 12301(d)', 'yes'],
  'ADT': ['10 USC 12301(d)', 'yes'], 'ADSW': ['10 USC 12301(d)', 'yes'], 'ADOS': ['10 USC 12301(d)', 'yes'],
  'Voluntary mobilization': ['10 USC 12301(d)', 'yes'], 'FTS recall': ['10 USC 12301(d)', 'yes'],
  'Involuntary mobilization': ['10 USC 12301(a), 12302, 12304', 'yes'],
  '12304a': ['10 USC 12304a', 'yes'], '12304b': ['10 USC 12304b', 'yes'], '12301(h)': ['10 USC 12301(h)', 'yes'],
  [ELST]: ['Entry Level & Skill Training — boot camp + A-School (IADT)', 'training'],
  [CODE2]: ['ASOSH code 2: AT or ADT not yet tagged; not counted until tagged', 'unverified'],
});
export const AT_TYPES = ['AT', 'E-AT'];
export const TYPE_ALIASES = table({ 'Mobilization': 'Involuntary mobilization', 'Boot camp / A-School (ELST)': ELST });
export const DEFAULT_PROFILE = {
  name: '', rate: 'E-6', birth_month: '', birth_year: '', plan: 'BRS', high36: '', gi_used: 0, gi_transferred: 0,
  join_date: '', planned_adt_days_per_year: '',
};

const n_ = v => (typeof v === 'number' && !Number.isNaN(v) ? v : 0);
const typ = o => TYPE_ALIASES[o.type] ?? o.type;

export function yearTotal(y) {
  if (y.total_pts !== null && y.total_pts !== undefined && y.total_pts !== '') return +y.total_pts;
  return ['drills', 'corr_courses', 'membership', 'active_duty_pts', 'at_adt_pts'].reduce((s, k) => s + n_(y[k]), 0);
}
export const inactivePts = y => n_(y.drills) + n_(y.corr_courses) + n_(y.membership);
export const yearLabel = y => `${y.from_date.slice(0, 4)}–${y.to_date.slice(2, 4)}`;

export function orderDays(o) {
  if (o.start && o.end) return diffDays(o.start, o.end) + 1;
  return n_(o.days);
}
export const giPct = days => GI_TIERS.reduce((p, [m, pct]) => (days >= m ? Math.max(p, pct) : p), 0);
export const orderCounts = o => (ORDER_TYPES[typ(o)] || ['', 'no'])[1];
export const isUnverified = o => orderCounts(o) === 'unverified' || o.verified === 'unverified';

export function orderStatus(o, today = todayIso()) {
  if (o.start && o.start > today) return 'upcoming';
  if (o.end && o.end >= today) return 'in progress';
  return 'completed';
}

export function giDays(o, today = null) {
  if (!(o.start && o.end)) return !today || orderStatus(o, today) !== 'upcoming' ? Math.trunc(n_(o.days)) : 0;
  const s = maxIso(o.start, GI_START);
  const e = today ? minIso(o.end, today) : o.end;
  return Math.max(0, diffDays(s, e) + 1);
}

export function daysToDate(o, today) {
  const st = orderStatus(o, today);
  if (st === 'upcoming') return 0;
  if (st === 'in progress' && o.start) return diffDays(o.start, today) + 1;
  return orderDays(o);
}

export function annivLabel(x, join) {
  const onOrAfter = month(x) > month(join) || (month(x) === month(join) && day(x) >= day(join));
  const sy = onOrAfter ? year(x) : year(x) - 1;
  return `${sy}–${String(sy + 1).slice(2)}`;
}

const tierDays = (base, training) => (base + training >= GI_ADDBACK ? base + training : base);

export function giTier(base, training = 0) {
  const total = base + training;
  const pct = giPct(tierDays(base, training));
  let nxt = null;
  for (let x = 1; x < 2000; x++) if (giPct(tierDays(base + x, training)) > pct) { nxt = x; break; }
  return {
    base_days: base, training_days: training, total_with_training: total, addback_active: total >= GI_ADDBACK,
    addback_in: Math.max(0, GI_ADDBACK - total), tier_days: tierDays(base, training), pct,
    next_pct: nxt ? giPct(tierDays(base + nxt, training)) : null, days_to_next: nxt,
  };
}

export function giPath(training, maxX = 1100) {
  const without = [], with_ = [];
  for (let x = 0; x <= maxX; x++) { without.push(giPct(x)); with_.push(giPct(tierDays(x, training))); }
  return { training, without, with: with_, addback_x: training > 0 && training < GI_ADDBACK ? GI_ADDBACK - training : null };
}

export function orderPts(orders, f, t) { // dated counting (ADT-class) orders: 1 point per day inside f..t
  let n = 0;
  for (const o of orders) {
    if (o.start && o.end && orderCounts(o) === 'yes') {
      const a = maxIso(o.start, f), b = minIso(o.end, t);
      n += Math.max(0, diffDays(a, b) + 1);
    }
  }
  return n;
}

function project(done, pend, orders, target, good0, pts0, today) {
  const out = [];
  let good = good0, cum = pts0;
  let lastTo = [...done, ...pend].map(y => y.to_date).sort().at(-1) || null;
  const spans = [...pend].sort((a, b) => (a.from_date < b.from_date ? -1 : 1))
    .map(y => [y.from_date, y.to_date, y.total_pts ?? null, yearTotal(y)]);
  while (good < target && out.length < 50 && lastTo) {
    let f, t, actual, sofar;
    if (spans.length) [f, t, actual, sofar] = spans.shift();
    else { f = addDays(lastTo, 1); t = addDays(addYears(f, 1), -1); actual = null; sofar = 0; }
    let pts;
    if (actual !== null && actual !== '' && actual !== undefined) pts = +actual;
    else if (sofar && today) pts = Math.max(sofar, BASELINE_PTS) + orderPts(orders.filter(o => (o.start || today) > today), f, t);
    else pts = BASELINE_PTS + orderPts(orders, f, t);
    lastTo = t;
    cum += pts;
    if (pts >= 50) good += 1;
    out.push({ label: `${f.slice(0, 4)}–${t.slice(2, 4)}`, from_date: f, to_date: t, pts: Math.round(pts * 10) / 10, cum: Math.round(cum * 10) / 10, good });
  }
  return out;
}

// Orders are fact: per anniversary year, AT/ADT order days (clipped to the year and today) beyond the statement's at_adt_pts
export function asoshShortfalls(years, orders, today) {
  const pool = t => AT_TYPES.includes(t) || (ORDER_TYPES[t] || ['', ''])[1] === 'yes';
  const out = [], diffs = [];
  for (let y of [...years].sort((a, b) => (a.from_date < b.from_date ? -1 : 1))) {
    let od = 0;
    for (const o of orders) {
      if (pool(typ(o)) && o.start && o.end) {
        const a = maxIso(o.start, y.from_date), b = minIso(minIso(o.end, y.to_date), today);
        od += Math.max(0, diffDays(a, b) + 1);
      }
    }
    const extra = od - n_(y.at_adt_pts);
    if (extra > 0) {
      y = { ...y, at_adt_pts: od, ...(y.total_pts !== null && y.total_pts !== undefined && y.total_pts !== '' ? { total_pts: +y.total_pts + extra } : {}) };
      diffs.push([yearLabel(y), extra]);
    }
    out.push(y);
  }
  return [out, diffs];
}

// Earlier reserve retired-pay age (10 USC 12731(f)): 60 minus 3 months per aggregate 90 days of qualifying active duty after
// 2008-01-28, floor 50. The 90 days must fall in one fiscal year, or two consecutive fiscal years for service after 2014-09-30.
function reduction(os, today) {
  const fy = {};
  let days = 0, loose = 0;
  for (const o of os) {
    if (o.start && o.end) {
      const last = minIso(o.end, today);
      for (let i = 0; i <= diffDays(o.start, last); i++) {
        const x = addDays(o.start, i);
        if (x > EARLY_RETIRE_AFTER) {
          const k = year(x) + (month(x) >= 10 ? 1 : 0);
          fy[k] = (fy[k] || 0) + 1;
          days += 1;
        }
      }
    } else { // undated: fiscal year unknown, so each order is its own aggregate pool
      const n = daysToDate(o, today);
      days += n;
      loose += Math.floor(n / 90);
    }
  }
  let months = loose, carry = 0;
  for (const k of Object.keys(fy).map(Number).sort((a, b) => a - b)) {
    const pool = fy[k] + carry;
    months += Math.floor(pool / 90);
    carry = k >= 2015 ? Math.min(pool % 90, fy[k]) : 0;
    if (!(k + 1 in fy)) carry = 0;
  }
  return [days, Math.min(120, 3 * months)];
}

export function compute(years, orders, profile, today = todayIso(), extra = 0) {
  const prof = { ...DEFAULT_PROFILE, ...Object.fromEntries(Object.entries(profile || {}).filter(([, v]) => v !== null && v !== undefined)) };
  const ys = asoshShortfalls(years, orders, today)[0];
  const orig = Object.fromEntries(years.map(y => [y.from_date, y]));
  const done = ys.filter(y => !y.in_progress), pend = ys.filter(y => y.in_progress);
  const rows = ys.map(y => {
    const t = yearTotal(y), ia = inactivePts(y);
    return {
      id: y.id, label: yearLabel(y), from_date: y.from_date, to_date: y.to_date, total: t, good: t >= 50 && !y.in_progress,
      in_progress: !!y.in_progress, inactive: ia, over_cap: ia > INACTIVE_CAP,
      drills: n_(y.drills) + n_(y.corr_courses), membership: n_(y.membership), at_adt: n_(y.at_adt_pts), active: n_(y.active_duty_pts),
      asosh_at_adt: n_(orig[y.from_date].at_adt_pts), asosh_total: yearTotal(orig[y.from_date]),
    };
  });
  const good = rows.filter(r => r.good).length;
  const pts = done.reduce((s, y) => s + yearTotal(y), 0);
  const ptsTd = pts + pend.reduce((s, y) => s + yearTotal(y), 0) + extra;
  const high36 = prof.high36 !== '' && prof.high36 !== null ? +prof.high36 : null;
  const multRate = prof.plan === 'High-3' ? 0.025 : 0.02;

  const pr = project(done, pend, orders, TARGET, good, pts, today);
  const reached = pr.length && pr.at(-1).good >= TARGET;
  const total = good >= TARGET ? pts : (reached ? pr.at(-1).cum : null);
  const eq = total !== null ? total / 360 : null;
  const mult = eq !== null ? eq * multRate * 100 : null;
  const pay = Object.entries(PAY_2026).map(([g, b]) => ({
    grade: g, base: b, monthly: mult !== null ? Math.round(mult / 100 * b) : null, yearly: mult !== null ? Math.round(mult / 100 * b * 12) : null,
  }));
  const proj = {
    rows: pr, date: reached ? pr.at(-1).to_date : null, points: total, equiv_years: eq !== null ? Math.round(eq * 100) / 100 : null,
    multiplier_pct: mult !== null ? Math.round(mult * 100) / 100 : null, pay,
    monthly: mult !== null && high36 ? Math.round(mult / 100 * high36) : null,
  };

  const after = orders.filter(o => !(o.end && o.end < EARLY_RETIRE_AFTER));
  const at = os => {
    const [days, r] = reduction(os, today);
    const out = { days, reduction_months: r, age_months: 720 - r, date: null };
    if (prof.birth_year !== '' && prof.birth_month !== '') {
      const tm = +prof.birth_year * 12 + +prof.birth_month - 1 + 720 - r;
      out.date = `${Math.floor(tm / 12)}-${String(tm % 12 + 1).padStart(2, '0')}`;
    }
    return out;
  };
  const yesOs = after.filter(o => o.early_retire_counts === 'yes');
  const retire = { yes: at(yesOs), if_unknown_counts: at([...yesOs, ...after.filter(o => (o.early_retire_counts || 'unknown') === 'unknown')]) };

  const view = td => {
    const sum = k => orders.filter(o => orderCounts(o) === k).reduce((s, o) => s + giDays(o, td), 0);
    const base = sum('yes'), train = sum('training'), unv = sum('unverified');
    return { ...giTier(base, train), unverified_days: unv, if_adt: giTier(base + unv, train) };
  };
  const gi = { now: view(today), sched: view(null) };
  const left = Math.max(0, 36 - +(prof.gi_used || 0) - +(prof.gi_transferred || 0));
  const teb = prof.join_date ? addYears(prof.join_date, 6) : null;
  return {
    years: rows, target: TARGET, good_years: good, total_points: ptsTd, final_points: pts, baseline_pts: BASELINE_PTS,
    plan: prof.plan, mult_rate_pct: multRate * 100, high36, proj, retire,
    gi: { ...gi, path: giPath(gi.now.training_days), entitlement_months: Math.round(left * 100) / 100 },
    teb: { date: teb, eligible_now: !!(teb && today >= teb) },
  };
}

// Logged duty points on top of the anniversary-year statements. Funeral honors / FH training / non-paid are always counted;
// drill periods count only when dated after the in-progress year's statement as-of date (else they could double-count).
export function pendingExtras(years, funerals, drills, training = [], nonpaid = []) {
  const cur = years.filter(y => y.in_progress).sort((a, b) => (a.from_date < b.from_date ? 1 : -1))[0];
  const inside = x => cur && cur.from_date <= x && x <= cur.to_date;
  const asOf = cur ? cur.asosh_as_of || null : null;
  const dr = drills.filter(([x]) => inside(x)).reduce((s, [, p]) => s + p, 0);
  const sum = a => a.reduce((s, [, p]) => s + p, 0);
  return {
    funeral_pts: sum(funerals), training_pts: sum(training), nonpaid_pts: sum(nonpaid),
    drill_pts: asOf ? drills.filter(([x]) => inside(x) && x > asOf).reduce((s, [, p]) => s + p, 0) : 0,
    as_of: asOf, blocked_drill: asOf ? 0 : dr,
  };
}

// ---------- drills ----------
export const OVERDUE_DAYS = 30;
export const fyEnd = today => `${year(today) + (month(today) >= 10 ? 1 : 0)}-09-30`;

// Drill rows on consecutive days, grouped (display only: the data stays one row per day). -> [[row, ...], ...] oldest first
export function drillWeekends(duty) {
  const out = [];
  for (const d of duty.filter(x => x.kind === 'drill').sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const g = out.at(-1);
    if (g && diffDays(g.at(-1).date, d.date) <= 1) g.push(d); else out.push([d]);
  }
  return out;
}

// Scheduled dates up to today with no drill duty row get a pending row. Mutates data.duty; returns the count added.
export function materializeDrills(data, today = todayIso()) {
  let n = 0;
  for (const s of data.schedule || []) {
    if (s.date <= today && !data.duty.some(d => d.kind === 'drill' && d.date === s.date)) {
      data.duty.push({ id: nextId(data.duty), date: s.date, kind: 'drill', periods: s.periods || 2, paid_periods: 0, note: 'scheduled', status: 'pending', les_id: null });
      n++;
    }
  }
  return n;
}

export function plannedDrillPts(data, today = todayIso()) {
  const end = fyEnd(today);
  return (data.schedule || []).filter(s => s.date > today && s.date <= end).reduce((t, s) => t + (s.periods || 0), 0);
}

export const nextId = arr => arr.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1;

// ---------- PA unemployment (UC) week ----------
// Last completed Sun-Sat week before today: paid-kind duty days, periods, and the per-period rate
// (manual wins, else the latest LES's BASIC PAY / drill periods it paid).
export function ucWeek(data, today, manualRate = null) {
  const end = addDays(today, -(((weekday(today) - 5 + 7) % 7) || 7)); // most recent Saturday strictly before today
  const start = addDays(end, -6);
  const days = [], seen = new Set();
  for (const r of [...data.duty].sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1))) {
    if (r.date < start || r.date > end || !['drill', 'funeral', 'training'].includes(r.kind)) continue;
    const n = r.kind === 'drill' ? (r.periods || 2) : 1;
    if (r.kind === 'drill') seen.add(r.date);
    days.push({ date: r.date, kind: r.kind, periods: n });
  }
  for (const s of data.schedule || []) if (s.date >= start && s.date <= end && !seen.has(s.date)) days.push({ date: s.date, kind: 'drill', periods: s.periods || 2 });
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  const periods = days.reduce((t, d) => t + d.periods, 0);
  let rate = null, src = null, lesDate = null;
  if (manualRate) { rate = +manualRate; src = 'manual'; } else {
    for (const l of [...data.les].sort((a, b) => (a.chk_date === b.chk_date ? b.id - a.id : a.chk_date < b.chk_date ? 1 : -1))) {
      const bp = (l.parsed?.entitlements || []).find(x => String(x.type).toUpperCase().includes('BASIC PAY'))?.amount;
      if (bp === undefined) continue;
      const pp = data.duty.filter(d => d.les_id === l.id && d.kind === 'drill').reduce((t, d) => t + (d.paid_periods || 0), 0);
      if (pp > 0) { rate = Math.round(bp / pp * 100) / 100; src = 'les'; lesDate = l.chk_date; }
      break; // most recent LES with BASIC PAY decides
    }
  }
  return {
    week_start: start, week_end: end, days, periods, rate, rate_source: src, rate_les_date: lesDate, hours: periods * 4,
    hourly: rate !== null ? Math.round(rate / 4 * 100) / 100 : null, total: rate !== null ? Math.round(periods * rate * 100) / 100 : null,
  };
}

export { parse };
