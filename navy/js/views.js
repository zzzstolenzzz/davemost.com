// The page, section by section, as HTML strings (laid out like the local tracker's Navy page). No events or storage here.
// Every value that comes from data goes through esc().
import {
  drillWeekends, orderCounts, orderDays, isUnverified, orderStatus,
  ORDER_TYPES, ELST, ELST_LABEL, AT_TYPES, TYPE_ALIASES, GI_ADDBACK, MIN_DRILLS, MIN_AT, MEMBERSHIP,
} from './navy.js';
import { mergeRanges } from './les-parse.js';
import { lesPaidText } from './les-match.js';
import { evalGaps } from './eval-parse.js';
import { maxIso, minIso, addDays } from './dates.js';
import { esc, money, money2, plural, MON, fmtMon, fmtDay, ni } from './ui.js';

const val = (v, f = x => x) => (v === null || v === undefined || v === '' ? ni() : esc(f(v)));
const pct = p => (p ? p + '%' : 'Not eligible yet');
const realType = t => TYPE_ALIASES[t] ?? t;
export const typeName = t => (t === ELST ? ELST_LABEL : t);
const CNT = { yes: 'Yes', no: 'No', training: 'Training', unverified: 'Not counted' };

// Service year number from a row's from-date (Year 1 starts on the service start date).
export const svcYearOf = data => {
  const join = data.profile.join_date || data.years.map(y => y.from_date).sort()[0];
  return r => Math.round((Date.parse(r.from_date) - Date.parse(join)) / 31557600000) + 1;
};

// ---------------- top cards ----------------
export function tiles(data, C, B) {
  const G = B.groups, row = Object.fromEntries(B.rows.map(r => [r.key, r]));
  const bn = x => (x === null || x === undefined ? '' : esc(x.toLocaleString('en-US')));
  const tr = (l, v) => `<tr><td class="nm">${l}</td><td>${bn(v)}</td></tr>`;
  const card = (label, big, sub, rows) => `<div class="panel stat"><div class="label">${label}</div><div class="tilebody"><div><div class="val">${bn(big)}</div><div class="sub">${sub}</div></div>
    <table class="alist"><tr><td class="nm"></td><td class="dim">pts</td></tr>${rows}</table></div></div>`;
  const noYears = !data.years.length; // drills and orders are only counted inside an anniversary year
  const pending = data.duty.filter(d => d.status === 'pending' && d.kind !== 'nonpaid').length;
  const g0 = C.gi.now, g1 = C.gi.sched;
  const after = g1.pct !== g0.pct && C.gi.upcoming.length ? ` &rarr; ${pct(g1.pct)} after ${esc(C.gi.upcoming.join(', '))}` : '';
  const sub = `verified ADT ${g0.base_days} &middot; IADT ${g0.training_days} (add-back at ${GI_ADDBACK} total)<br>${elstLine(g0, g1, C.gi.upcoming)}`
    + (g0.days_to_next !== null ? ` &middot; ${g0.days_to_next} days to ${g0.next_pct}%` : '')
    + (g0.unverified_days ? `<br><span class="amber">+${g0.unverified_days} unverified code-2 days not counted &rarr; ${pct(g0.if_adt.pct)} if ADT</span>` : '')
    + giBar(C.gi, data.orders, true);
  return `<section class="tiles tiles-flex">${
    card('Total points', B.total, `earned to date${noYears ? '<br><span class="amber">add your anniversary years below to count drills and orders</span>' : ''}${pending ? `<br><span class="amber">${plural(pending, 'duty item')} pending payment</span>` : ''}`,
      tr('Reserve', G.reserve) + tr('Funeral', G.funeral) + tr('Active', G.active) + (G.other && !noYears ? tr('Other / unattributed', G.other) : ''))
  }${card('Reserve points', G.reserve, 'drills, AT<br>and membership', tr('IDT drills', row.idt.points) + tr('AT / E-AT', row.at.points) + tr('Membership', row.member.points) + (row.nonpaid.points ? tr('Non-paid', row.nonpaid.points) : ''))
  }${card('Funeral related', G.funeral, '', tr('Funeral honors', row.funeral.points) + tr('FH training', row.training.points))
  }${card('Active points', G.active, '', tr('Boot camp / A-school (IADT)', row.iadt.points) + tr('Schools (ADT-school)', row.school.points) + tr('ADT / active orders', row.adt.points) + (row.corr.points ? tr('Correspondence courses', row.corr.points) : ''))
  }<div class="panel stat gicard"><div class="label">GI Bill tier</div><div class="val">${pct(g0.pct)}${after}</div><div class="sub">${sub}</div></div></section>`;
}

function elstLine(g0, g1, up) {
  if (g0.addback_active) return '<span class="pos">ELST counting &#10003; (add-back active)</span>';
  const aft = g1 && g1.addback_in !== g0.addback_in ? ` (${g1.addback_in} after ${esc((up || []).join(', ') || 'scheduled orders')})` : '';
  return `ELST counts in <b>${g0.addback_in}</b> days${aft} &rarr; jumps to ${pct(g0.addback_pct)}`;
}

// Progress bar toward the first GI Bill tier (90 base days = 50%): done orders, then scheduled (hatched), then unverified.
// Segment widths are in data-w and applied from script (the page's security policy forbids style attributes).
function giBar(gi, orders, compact) {
  const g0 = gi.now, g1 = gi.sched, goal = 90, cap = 120;
  const list = k => orders.filter(o => orderCounts(o) === k && orderDays(o)).sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  const q = list('yes'), done = q.filter(o => orderStatus(o) === 'completed'), up = q.filter(o => orderStatus(o) !== 'completed'), unv = list('unverified');
  const rng = o => (o.start && o.end ? ` ${fmtDay(o.start).slice(0, 5)}&ndash;${fmtDay(o.end)}` : '');
  const name = o => esc(o.command || typeName(o.type)) + (orderCounts(o) === 'unverified' ? ' (unverified)' : '');
  let at = 0;
  const seg = (o, cls) => {
    const w0 = at;
    at += orderDays(o);
    const w = Math.min(at, cap) - Math.min(w0, cap);
    return w <= 0 ? '' : `<span class="gib-seg ${cls}" data-w="${w / cap * 100}" title="${name(o)}${rng(o)} &middot; ${orderDays(o)}d">${at > cap && cls === 'up' ? '<i>&rarr;</i>' : ''}</span>`;
  };
  const segs = done.map(o => seg(o, 'done')).join('') + up.map(o => seg(o, 'up')).join('') + unv.map(o => seg(o, 'unv')).join('');
  const lbl = (o, cls) => `<span class="gib-l"><b class="${cls}"></b>${name(o)}${rng(o)} &middot; ${orderDays(o)}d</span>`;
  const last = done.at(-1), toGo = Math.max(0, goal - g0.base_days);
  let cum = g0.base_days, cross = null;
  for (const o of up) { cum += orderDays(o); if (cum >= goal) { cross = o; break; } }
  const txt = `${g0.base_days} of ${goal} days` + (toGo ? ` &mdash; ${toGo} to go.` : ` &mdash; reached (${pct(g0.pct)}).`)
    + (last ? ` ${name(last)} added ${orderDays(last)}.` : '')
    + (toGo && cross ? ` ${name(cross)} (${orderDays(cross)}d${cross.start ? ', starts ' + fmtDay(cross.start) : ''}) puts you over &rarr; ${pct(g1.pct)}.`
      : toGo && up.length ? ` Scheduled orders reach ${g1.base_days}, still short.` : '');
  return `<div class="gib${compact ? ' gib-c' : ''}"><div class="gib-track">${segs}<span class="gib-goal"><em>50%</em></span></div>`
    + (compact ? '' : `<div class="gib-legend">${done.map(o => lbl(o, 'done')).join('')}${up.map(o => lbl(o, 'up')).join('')}${unv.map(o => lbl(o, 'unv')).join('')}</div>`)
    + `<p class="gib-txt">${txt}${unv.length ? ` Grey dotted: ${g0.unverified_days} unverified days (not counted).` : ''}</p></div>`;
}

// ---------------- PA unemployment strip ----------------
const ordDay = s => { // '2026-12-26' -> 'Dec 26th' (year added when it isn't this year)
  const n = +s.slice(8, 10), y = s.slice(0, 4);
  return `${MON[+s.slice(5, 7) - 1]} ${n}${n > 10 && n < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}${+y === new Date().getFullYear() ? '' : ', ' + y}`;
};
export function ucStrip(u, back) {
  const md = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
  const dow = s => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(s + 'T12:00:00Z').getUTCDay()];
  const days = [...u.days.filter(d => !d.order).map(d => `${dow(d.date)} ${md(d.date)} ${d.kind} ×${d.periods}`),
    ...u.orders.map(o => `${dow(o.start)} ${md(o.start)}${o.days > 1 ? ` – ${dow(o.end)} ${md(o.end)}` : ''} ${o.name}`)].join(' · ');
  const strip = [0, 1, 2, 3, 4, 5, 6].map(i => {
    const w = u.days.filter(d => d.date === addDays(u.week_start, i));
    return `<span class="ucday${w.length ? ' on' : ''}" title="${esc(w.length ? w.map(d => d.kind + (d.order ? '' : ' ×' + d.periods)).join(', ') : 'no duty')}">${'SMTWTFS'[i]}</span>`;
  }).join('');
  const copy = (v, title) => `<button class="uc-copy" data-act="uc-copy" data-v="${Number(v).toFixed(2)}" title="${title}">${money2(v)}</button>`;
  const what = [u.periods || !u.order_days ? plural(u.periods, 'period') : '', u.order_days ? plural(u.order_days, 'order day') : ''].filter(Boolean).join(' + ');
  return `<section class="panel" id="uc-panel"><div class="row">
    <a href="https://benefits.uc.pa.gov/vosnet/loginintro.aspx?SigninOnly=1&amp;plang=E" target="_blank" rel="noopener">PA UC benefits &#8599;</a>
    <span class="nowrap"><button class="btn sm" data-act="uc-prev" title="Previous week" aria-label="Previous week">&#9664;</button> <b id="uc-end">Week ending ${esc(ordDay(u.week_end))}</b>
      <button class="btn sm" data-act="uc-next" title="Next week" aria-label="Next week" ${back ? '' : 'disabled'}>&#9654;</button></span>
    <span id="uc-week">${strip} ${what}${u.rate === null ? ' · <span class="amber">no rate (set one with ✎)</span>' : ` × ${money2(u.rate)} = <b>${copy(u.total, 'Click to copy')}</b>`}${
    u.days_worked ? ` · <span title="${u.hours} hours at 8 per day">${plural(u.days_worked, 'day')} worked</span>` : ''}${
    u.daily === null ? '' : ` · ${copy(u.daily, 'Week’s pay ÷ days worked. Click to copy')}/day`}${days ? ` <span class="dim">(${esc(days)})</span>` : ''}</span>
    <span class="note sm" id="uc-src">${u.rate_source === 'manual' ? 'manual rate' : u.rate_source === 'les' ? `rate from LES ${fmtDay(u.rate_les_date)}` : ''}</span>
    <button class="btn sm" data-act="uc-edit" title="Set the pay per period manually (blank = use the LES)" aria-label="Set rate">&#9998;</button></div></section>`;
}

// ---------------- duty & pay ----------------
export const DUTY_LBL = Object.assign(Object.create(null), { drill: 'Drill', funeral: 'Funeral honors', training: 'Funeral honors training', nonpaid: 'Non-paid point', at: 'AT', adt: 'ADT', other: 'Other' });
const fromLes = note => /^added from LES /.test(note || '');
const sub = r => String(r.id).padStart(8, '0') + String(r.idx).padStart(2, '0'); // keeps a funeral day's rows together, #1 first

// One display row per drill weekend, per funeral (or non-paid point), per other entry, and per AT/ADT order.
function dutyRows(data, today) {
  const les = id => data.les.find(l => l.id === id);
  const rows = drillWeekends(data.duty).map(g => {
    const a = g[0], z = g.at(-1), sum = f => g.reduce((t, d) => t + f(d), 0);
    const per = sum(d => d.periods || 1), pd = sum(d => (d.status === 'paid' ? d.periods || 1 : d.paid_periods || 0));
    const paidLes = les((g.find(d => les(d.les_id)?.chk_date) || a).les_id);
    const notes = [...new Set(g.map(d => d.note).filter(n => n && !fromLes(n)))];
    return { id: a.id, ids: g.map(d => d.id), date: a.date, end: z.date, kind: 'drill', periods: per, paid_periods: pd,
      status: g.every(d => d.status === 'paid') ? 'paid' : pd ? 'partial' : 'pending', chk_date: paidLes?.chk_date, note: notes.join(' · '), fromLes: g.some(d => fromLes(d.note)),
      range: g.length > 1 ? `${fmtDay(a.date).replace(/\/\d+$/, '')}–${fmtDay(z.date)}` : fmtDay(a.date), label: `Drill weekend · ${plural(per, 'period')}`,
      docs: g.flatMap(d => d.docs || []), idx: 0, first: true };
  });
  for (const d of data.duty.filter(x => x.kind !== 'drill')) {
    const base = { ...d, ids: [d.id], chk_date: les(d.les_id)?.chk_date, note: fromLes(d.note) ? '' : d.note, fromLes: fromLes(d.note), range: fmtDay(d.date), docs: d.docs || [] };
    if (d.kind === 'funeral' || d.kind === 'nonpaid') {
      const n = d.periods || 1;
      for (let i = 0; i < n; i++) rows.push({ ...base, label: (d.kind === 'funeral' ? 'Funeral' : 'Non-paid point') + (n > 1 ? ` #${i + 1}` : ''), na: d.kind === 'funeral' && i > 0, first: i === 0, one: true, idx: i });
    } else rows.push({ ...base, label: DUTY_LBL[d.kind], first: true, idx: 0 });
  }
  const checks = data.les.map(l => l.chk_date).filter(Boolean).sort();
  const since = checks.length ? addDays(checks[0], -31) : addDays(today, -400);
  for (const o of data.orders) {
    if (!o.start || !o.end || o.end < since || o.type === ELST || !(AT_TYPES.includes(realType(o.type)) || orderCounts(o) === 'yes')) continue;
    rows.push({ id: 'o' + o.id, ro: true, date: o.start, kind: 'orders', chk_date: les(o.paid_les_id)?.chk_date,
      status: o.paid_les_id && !o.paid_through ? 'paid' : 'pending',
      note: [o.command, o.order_no ? `Order ${o.order_no}` : '', o.note, o.paid_through ? `paid through ${fmtDay(o.paid_through)}` : ''].filter(Boolean).join(' · '),
      range: `${fmtDay(o.start).replace(/\/\d+$/, '')}–${fmtDay(o.end)}`, label: `${realType(o.type).replace(/\s*\W\s*school$/i, ' school')} orders`,
      odoc: o.docs[0], osig: o.sig, docs: [], first: true, idx: 0 });
  }
  return rows;
}

const docName = p => /(AAR|AS)( \(\d+\))?\.pdf$/.exec(p)?.[1] || '';
const statusText = r => (r.kind === 'nonpaid' ? 'Non-paid' : r.na ? 'N/A' : r.status === 'paid' ? 'Paid' : 'Pending');

export function dutyTable(data, today) {
  const rows = dutyRows(data, today);
  const openBtn = (p, label, title) => `<button class="btn sm" data-act="open" data-path="${esc(p)}" title="${title}">${label}</button>`;
  const cols = [
    { h: 'Date', v: r => r.date + sub(r), t: r => r.range },
    { h: 'Kind', v: r => r.kind + r.date + sub(r), t: r => r.label, filter: 'select', fv: r => (r.kind === 'drill' ? 'Drill' : r.label.replace(/ #\d+$/, '')) },
    { h: 'Status', v: r => (r.status === 'pending' && !r.na && r.kind !== 'nonpaid' ? '0' : '1') + r.date.replace(/\d/g, d => 9 - d) + sub(r), t: statusText, filter: 'select', fv: statusText },
    { h: 'Note', v: r => r.note || '' },
    { h: 'Docs', v: r => [r.odoc ? 'orders' : '', r.osig ? 'signed' : '', ...r.docs.map(docName)].join(' ') },
    { h: '', v: () => '' },
  ];
  const payTip = r => (r.chk_date ? `Paid on LES ${fmtDay(r.chk_date)}` : 'Marked paid. Unverified: not matched to an LES') + (r.fromLes ? '. Added to the log from this LES' : '');
  const toggle = (r, label, title) => (r.ro || r.date > today ? '' : `<button class="link tog" data-act="toggle-paid" data-id="${esc(r.ids.join(','))}" title="${title}">${label}</button>`);
  const status = r => {
    if (r.kind === 'nonpaid') return '<span class="dim">Non-paid</span>';
    if (r.na) return '<span class="dim">N/A &mdash; 1 paid per day</span>';
    if (r.status === 'paid') return `<span class="${r.chk_date ? 'paidok' : 'amber'} help" title="${payTip(r)}">Paid</span>${toggle(r, 'unmark', 'Mark pending by hand')}`;
    const text = r.status === 'partial' ? `<span class="amber">Partly paid (${r.paid_periods}/${r.periods} periods)</span>` : '<span class="amber">Pending</span>';
    return `${text}${toggle(r, 'mark paid', 'Mark paid by hand')}`;
  };
  const note = r => {
    const tip = r.fromLes && r.chk_date ? `Added from LES ${fmtDay(r.chk_date)}` : '';
    if (r.ro) return `<td class="dim">${esc(r.note)}</td>`;
    if (!r.first) return '<td></td>';
    return `<td class="dim dnote" data-id="${esc(r.ids.join(','))}" title="${esc(r.note ? `${r.note} (click to edit)` : tip || 'Click to edit')}">${r.note ? esc(r.note) : '<span class="add">add</span>'}</td>`;
  };
  const row = r => `<tr><td>${esc(r.range)}</td><td>${esc(r.label)}</td><td>${status(r)}</td>${note(r)}
    <td class="ddocs">${r.odoc ? openBtn(r.odoc, '📄 orders', 'Open the orders PDF') : ''}${r.osig ? openBtn(r.osig, '✍️', 'Open the signature page') : ''}${r.first ? r.docs.map(p => openBtn(p, `📄 ${docName(p)}`, 'Open funeral document')).join(' ') : ''}</td>
    <td>${r.ro ? '' : `<button class="btn sm danger" data-act="del-duty" data-id="${esc(r.ids.join(','))}" ${r.one ? 'data-one="1" title="Remove one"' : 'title="Delete"'}>×</button>`}</td></tr>`;
  return { cols, rows, row };
}

const RANGE_KIND = { 'range-adt': 'ADT', 'range-at': 'AT', 'range-other': 'duty' };
function lesList(data, open) {
  const sorted = [...data.les].sort((a, b) => (a.chk_date < b.chk_date ? 1 : a.chk_date > b.chk_date ? -1 : b.id - a.id));
  const md = s => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : '?');
  return sorted.map(L => {
    const list = data.alerts.filter(a => a.les_id === L.id && !a.dismissed), rows = new Map();
    for (const a of list) {
      const k = [a.info, a.kind, a.kind === 'other' ? a.label : '', a.date, a.date2].join('|');
      if (rows.has(k)) rows.get(k).ids.push(a.id);
      else rows.set(k, { ...a, ids: [a.id] });
    }
    const R = [...rows.values()], info = R.filter(r => r.info), act = R.filter(r => !r.info);
    const isR = r => r.kind.startsWith('range');
    const rng = r => `${r.info && r.label ? esc(r.label) : RANGE_KIND[r.kind]} ${fmtDay(r.date).slice(0, 5)}&ndash;${fmtDay(r.date2)}`;
    const nf = info.filter(r => r.kind === 'funeral').length, nd = info.filter(r => r.kind === 'drill').length;
    const dates = (rs, kind) => rs.filter(r => r.kind === kind).map(r => md(r.date) + (r.ids.length > 1 ? ` (${r.ids.length})` : '')).join(', ');
    const has = (rs, f) => rs.some(f);
    const why = [nf ? `This LES paid funeral honors for ${dates(info, 'funeral')}. They weren't in your log, so they were added as paid.` : '',
      nd ? `It paid drill periods ${dates(info, 'drill')}. They weren't in your log, so they were added as paid.` : '',
      has(act, r => r.kind === 'drill') ? `It paid drill periods on ${dates(act, 'drill')} that aren't logged.` : '',
      has(act, r => r.kind === 'funeral') ? `It paid funeral honors for ${dates(act, 'funeral')} that aren't logged.` : '',
      has(act, r => r.kind === 'other') ? `It paid other duty on ${act.filter(r => r.kind === 'other').map(r => `${esc(r.label)} ${md(r.date)}`).join(', ')} that isn't logged.` : '',
      has(info, r => r.kind === 'bonus') ? `Bonus paid: ${info.filter(r => r.kind === 'bonus').map(r => esc(r.label)).join(', ')}.` : '',
      has(info, isR) ? `It paid ${info.filter(isR).map(r => `${rng(r)} (${esc(r.ref)})`).join(', ')}, so those orders are marked paid.` : '',
      has(act, isR) ? `It paid ${act.filter(isR).map(rng).join(', ')} but no matching orders were found.` : '',
      has(act, r => r.kind === 'none') ? 'It had no dated duty lines, so nothing could be matched.' : ''].filter(Boolean).join(' ');
    const rowHtml = r => `<tr data-ids="${r.ids.join(',')}"><td>${r.kind === 'none' ? 'No dated duty lines' : r.kind === 'bonus' ? `Bonus paid: ${esc(r.label)}` : isR(r) ? `${rng(r)}${r.info ? ` (${esc(r.ref)})` : ' &mdash; no matching orders'}` : `${esc(r.kind === 'other' ? r.label : DUTY_LBL[r.kind])} ${fmtDay(r.date)}${r.ids.length > 1 ? ` &times;${r.ids.length}` : ''}`}</td>
      <td class="n">${r.info ? `<span class="dim">${r.kind === 'bonus' ? 'info' : isR(r) ? 'order marked paid' : 'added as paid'}</span> ` : r.kind === 'none' ? '' : isR(r) ? `<button class="btn sm" data-act="alert-order" data-id="${r.ids[0]}">Add order</button> ` : `<button class="btn sm" data-act="alert-add" data-ids="${r.ids.join(',')}">Add as completed &amp; paid</button> `}<button class="btn sm" data-act="dismiss" data-ids="${r.ids.join(',')}">Dismiss</button></td></tr>`;
    const bonus = info.some(r => r.kind === 'bonus');
    const paid = lesPaidText(data, L);
    const noPay = !(L.parsed?.entitlements?.length || L.parsed?.duty?.length || L.parsed?.ranges?.length);
    const result = paid || bonus ? `${[paid, bonus ? 'bonus' : ''].filter(Boolean).join(', ')} paid` : noPay ? 'no pay this period' : L.parsed?.ranges?.length ? '' : 'no duty paid';
    const key = `les-${L.id}`;
    return `<details class="panel les" data-key="${key}" ${(open[key] ?? act.length > 0) ? 'open' : ''}><summary class="${act.length ? 'amber' : ''}">LES ${fmtDay(L.chk_date)} &mdash; net ${money2(L.net)}${result ? ` &middot; ${esc(result)}` : ''}${
      mergeRanges(L.parsed?.ranges || []).map(g => ` &middot; ${{ adt: 'ADT', at: 'AT' }[g.kind] || 'Orders'} ${fmtDay(g.start).slice(0, 5)}&ndash;${fmtDay(g.end)}`).join('')}${
      act.length ? ` &middot; ${act.length} need${act.length === 1 ? 's' : ''} action` : ''} ${L.file ? `<button class="btn sm" data-act="open" data-path="${esc(L.file)}" title="Open LES">📄</button>` : ''}</summary>
      ${list.length ? `<p class="note">${why}</p><div class="scroll"><table>${R.map(rowHtml).join('')}</table></div>` : '<p class="note">Nothing to act on.</p>'}
      <div class="row">${list.length ? `<button class="btn sm" data-act="dismiss" data-ids="${list.map(a => a.id).join(',')}">Dismiss all</button>` : ''}<button class="link tog" data-act="del-les" data-id="${L.id}" title="Delete this LES">delete LES</button></div></details>`;
  }).join('') || '<p class="note">No LES imported yet.</p>';
}

export const dutyPanel = (data, open, today) => `<section class="panel" id="duty-panel">
  <h2>Duty &amp; pay</h2>
  <div class="dutygrid">
    <div class="dcol">
      <div class="row quick"><label class="chk">Date: <input type="date" id="fh-date" min="1940-01-01" max="2100-12-31" value="${today}"></label>
        <button class="btn sm" data-act="fh-add">Add funeral honors</button> <button class="btn sm" data-act="np-add" title="A point that is not paid (never matched to an LES)">Non paid</button>
        <button class="btn sm" data-act="drill-edit">Drill schedule</button> <button class="btn sm" data-act="duty-other" title="Drill, FH training or other duty">Other duty</button></div>
      <div class="scroll"><table id="duty"></table></div>
    </div>
    <div class="dsplit" id="dsplit" title="Drag to resize; double-click to reset"></div>
    <div class="dcol"><div id="les-alerts">${lesList(data, open)}</div>
      <p class="note">LES PDFs are read in this browser and saved with your records.</p></div>
  </div></section>`;

// ---------------- evals ----------------
const mdy = d => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(2, 4)}`;
// The eval reader's warnings, in words. Fields it couldn't read already show as a dash.
const EVAL_WARN = Object.assign(Object.create(null), { period_missing: 'period', rate_missing: 'rate', rs_name_missing: 'reporting senior', rs_grade_missing: 'reporting senior',
  occasion_missing: 'occasion', summary_counts: 'promotion counts', promo_summary: 'promotion counts', no_geometry: 'check marks', trait_rows: 'trait grades', trait_marks: 'trait grades',
  promo_marks: 'promotion mark', trait_avg_missing: 'trait average', trait_avg_mismatch: "trait average (doesn't match the grades)" });
const grade = g => (typeof g === 'number' ? g.toFixed(1) : g === null || g === undefined ? '—' : esc(g));
export function evalsPanel(data, shown) {
  const dash = v => (v === null || v === undefined || v === '' ? '—' : esc(v));
  const row = e => {
    const p = e.parsed || {};
    const period = e.period_from && e.period_to ? `${mdy(e.period_from)}&ndash;${mdy(e.period_to)}` : '<span class="amber">needs dates</span>';
    const warn = p.warnings?.length ? `<div class="amber" title="These couldn't be read for sure: ${esc([...new Set(p.warnings.map(w => EVAL_WARN[w] || w))].join(', '))}">&#9888; not all read, check the PDF</div>` : '';
    const promo = !p.promo ? '—' : p.promo_n === null ? `<b>${esc(p.promo)}</b>` : `<b>${esc(p.promo)}</b> <span class="dim">${esc(p.promo_n)} of ${dash(p.promo_total)} ${esc(p.promo)}</span>`;
    return `<tr class="evrow" data-id="${e.id}" title="${esc(e.label)}"><td>${period}${warn}</td><td>${dash(p.rate)}</td><td>${dash(p.occasion)}</td><td>${promo}</td>
      <td class="n">${p.trait_avg === null || p.trait_avg === undefined ? '—' : p.trait_avg.toFixed(2)}</td><td>${dash(p.senior)}</td>
      <td class="n"><button class="btn sm" data-act="open" data-path="${esc(e.file)}">Open</button> <button class="btn sm" data-act="edit-eval" data-id="${e.id}">Edit</button> <button class="btn sm danger" data-act="del-eval" data-id="${e.id}" title="Delete">×</button></td></tr>`
      + (shown.has(e.id) ? `<tr class="evtr"><td colspan="7">${(p.traits || []).map(t => `<span class="trait">${esc(t.name)}: <b>${grade(t.grade)}</b></span>`).join('') || '<span class="dim">No trait grades read.</span>'}</td></tr>` : '');
  };
  const gaps = evalGaps(data.evals, data.profile.join_date);
  const items = [
    ...data.evals.map(e => [e.period_from || '9999', row(e)]),
    ...gaps.map(g => [g.from, `<tr class="evgap"><td colspan="7" class="amber">Gap &middot; ${mdy(g.from)}&ndash;${mdy(g.to)} &middot; ${plural(g.days, 'day')}</td></tr>`]),
  ].sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));
  const undated = data.evals.some(e => !e.period_from || !e.period_to);
  return `<section class="panel" id="evals-panel"><h2>Evals</h2>
    ${undated ? '<p class="warnbox">Gaps may be wrong until every eval has both dates (use Edit).</p>' : ''}
    <div class="scroll"><table id="evals"><tr><th>Period</th><th>Rate</th><th>Occasion</th><th>Promo rec</th><th class="n">Trait avg</th><th>Reporting senior</th><th></th></tr>${
    items.map(x => x[1]).join('') || '<tr><td colspan="7" class="note">No evals yet.</td></tr>'}</table></div>
    <p class="note">NAVPERS 1616/26 evaluations, read in this browser and saved with your records. Scans can't be read: type the dates with Edit. Click a row for the trait grades. Delete removes the row and its saved PDF.</p></section>`;
}

// ---------------- GI Bill path and orders ----------------
export function pathPanel(C) {
  const gi = C.gi, tl = gi.timeline;
  let note = 'Add your service start date in Profile to see the path.';
  if (tl) {
    const ms = Object.fromEntries(tl.milestones.map(m => [m.key, m]));
    const parts = tl.milestones.filter(m => m.date && !m.projected && !(m.date === ms.elst.date && (m.key === 70 || m.key === 80)))
      .map(m => `${m.key === 'elst' ? `ELST counts (&rarr;${m.pct || '?'}%)` : m.key + '%'} ${fmtDay(m.date)}`);
    note = parts.length ? `Reached: ${parts.join(' &middot; ')}.` : 'No tier milestones reached yet.';
    const col = gi.college;
    if (col) {
      let at = 0;
      for (const p of tl.points) if (p[0] <= tl.actual_end && p[0] <= col.start) at = p[3];
      const mon = s => fmtMon(s.slice(0, 7));
      note += `<br>${esc(col.label)} starts college ${mon(col.start)} (HS grad ${mon(col.hs_grad)}, college ends ${mon(col.end)}). Based on orders to date: ${at}%. `
        + '<span class="hint">Transfer (TEB) must be requested while you\'re serving and adds a 4-year service obligation.</span>';
    }
  }
  return `<section class="panel stat pathpanel"><div class="label">GI Bill tier path</div><div class="chart pathchart"><canvas id="path"></canvas></div><p class="callout" id="path-note">${note}</p></section>`;
}

// Signature page: a check that opens it when on file, amber 'missing' (click to attach) for completed orders without one.
function sigCell(o, today) {
  if (o.sig) return `<button class="sigok" data-act="open" data-path="${esc(o.sig)}" title="Open the signature page">&#10003;</button>`;
  return orderStatus(o, today) === 'completed' ? `<button class="sigmiss" data-act="attach-sig" data-id="${o.id}" title="No signed signature page on file. Click to attach one.">missing</button>` : '';
}
const docButtons = o => o.docs.map((p, i) => `<button class="btn sm" data-act="open" data-path="${esc(p)}" title="Open orders PDF${o.docs.length > 1 ? ' ' + (i + 1) : ''}">📄</button>`).join(' ');

export function ordersPanel(data, C, open, showAt, today) {
  const shown = o => showAt || !AT_TYPES.includes(realType(o.type)) || isUnverified(o);
  const all = [...data.orders].sort((a, b) => (a.start || '').localeCompare(b.start || '') || a.id - b.id);
  const hid = all.filter(o => !shown(o)).length;
  const warn = new Map(C.gi.conflicts.map(x => [x.order_id, x.msg]));
  const les = id => data.les.find(l => l.id === id);
  const paid = o => {
    const l = o.paid_les_id && les(o.paid_les_id);
    return l ? `<span class="pos" title="Paid on the LES${o.paid_through ? ' through ' + fmtDay(o.paid_through) : ''}">Paid &middot; LES ${fmtDay(l.chk_date)}${o.paid_through ? ' thru ' + fmtDay(o.paid_through).slice(0, 5) : ''}</span> ` : '';
  };
  const row = o => {
    const counts = orderCounts(o), note = [o.order_no ? `Order ${o.order_no}` : '', o.note].filter(Boolean).join(' · ');
    return `<tr><td class="cmd" data-id="${o.id}" title="Click to edit">${o.command ? esc(o.command) : '<span class="add">add</span>'}</td><td>${o.start ? fmtDay(o.start) : ni()}</td><td>${o.end ? fmtDay(o.end) : ni()}</td><td class="n">${orderDays(o) || ni()}</td>
      <td title="${esc(ORDER_TYPES[realType(o.type)]?.[0] || '')}">${val(o.type, typeName)}</td><td class="${counts === 'yes' ? 'pos' : ''}">${CNT[counts]}</td>
      <td>${paid(o)}${isUnverified(o) ? `<span class="amber">UNVERIFIED</span>${counts === 'unverified' ? '' : ` <button class="btn sm" data-act="verify-order" data-id="${o.id}">Verify</button>`}` : '<span class="pos">&#10003;</span>'}</td>
      <td class="dim onote" data-id="${o.id}" title="Click to edit">${note ? esc(note) : warn.has(o.id) ? '' : '<span class="add">add</span>'}${warn.has(o.id) ? ` <span class="amber">&#9888; ${esc(warn.get(o.id))}</span>` : ''}</td>
      <td class="docs">${o.docs.map((p, i) => `<span class="doc"><button class="btn sm" data-act="open" data-path="${esc(p)}" title="Open orders PDF">📄</button><button class="btn sm danger" data-act="del-doc" data-id="${o.id}" data-i="${i}" title="Delete this document">×</button></span>`).join('')}<button class="btn sm" data-act="attach-doc" data-id="${o.id}" title="Attach a PDF">📎</button></td>
      <td class="sig">${sigCell(o, today)}</td>
      <td class="n"><button class="btn sm" data-act="edit-order" data-id="${o.id}">Edit</button> <button class="btn sm danger" data-act="del-order" data-id="${o.id}" title="Delete">×</button></td></tr>`;
  };
  return `<details class="panel" id="orders-panel" data-key="orders" ${(open.orders ?? true) ? 'open' : ''}>
    <summary><span>Orders / periods of duty</span> <button class="btn sm" data-act="add-order">Add order</button> <label class="chk"><input type="checkbox" id="show-at" ${showAt ? 'checked' : ''}>Show AT</label><span class="note">${hid ? `${hid} AT hidden` : ''}</span></summary>
    <div class="scroll"><table id="orders"><thead><tr><th>Command</th><th>Start</th><th>End</th><th class="n">Days</th><th>Type</th><th>Counts?</th><th>Verified?</th><th>Note</th><th>Docs</th><th>Signed</th><th></th></tr></thead><tbody>${
    all.filter(shown).map(row).join('') || '<tr><td colspan="11" class="note">No orders yet.</td></tr>'}</tbody></table></div>
    <p class="note">Only certain orders count for earlier retired-pay age (e.g. contingency or 12301(d) orders); confirm with your Navy career counselor / NPC.</p></details>`;
}

// ---------------- charts and anniversary years ----------------
export const chartsGrid = () => `<section class="grid g2">
  <div class="panel"><h2>Cumulative points by anniversary year</h2><div class="chart tall"><canvas id="cum"></canvas></div></div>
  <div class="panel"><h2>Points per year</h2><div class="chart tall"><canvas id="per"></canvas></div></div></section>`;

export function yearsPanel(data, C, B, openYears, today) {
  const src = new Map(data.years.map(y => [y.id, y])), svc = svcYearOf(data);
  const dayN = d => Date.parse(d + 'T00:00:00Z') / 864e5;
  const yrOrders = y => data.orders.filter(o => o.start && o.end && o.start <= y.to_date && o.end >= y.from_date).sort((a, b) => a.start.localeCompare(b.start));
  const signed = y => {
    const c = yrOrders(y).filter(o => orderStatus(o, today) === 'completed');
    if (!c.length) return '';
    const s = c.filter(o => o.sig).length;
    return `<span class="${s === c.length ? 'pos' : 'amber'}">${s}/${c.length}</span>`;
  };
  const detail = y => {
    const os = yrOrders(y);
    if (!os.length) return '<span class="dim">No orders this year</span>';
    return '<table class="yrorders"><tr><th>Start</th><th>End</th><th class="n">Days</th><th>Type</th><th>Command</th><th>Authority</th><th>Orders</th><th>Signed</th></tr>' +
      os.map(o => {
        const full = orderDays(o), inYear = dayN(minIso(o.end, y.to_date)) - dayN(maxIso(o.start, y.from_date)) + 1;
        return `<tr><td>${fmtDay(o.start)}</td><td>${fmtDay(o.end)}</td><td class="n">${full}${inYear < full ? ` <span class="dim">(${inYear} in yr)</span>` : ''}</td><td>${val(o.type, typeName)}</td><td>${esc(o.command)}</td><td>${esc(o.authority)}</td><td>${
          o.docs.length ? docButtons(o) : '<span class="dim">no PDF</span>'}</td><td>${sigCell(o, today)}</td></tr>`;
      }).join('') + '</table>';
  };
  const cell = v => `<td class="n">${v === null || v === undefined ? ni() : esc(v)}</td>`;
  const rows = C.years.map(c => {
    const y = src.get(c.id), op = openYears.has(c.id), range = `${fmtDay(y.from_date)} – ${fmtDay(y.to_date)}`;
    const atAdt = c.at_adt > c.asosh_at_adt ? `<td class="n amber" title="ASOSH ${c.asosh_at_adt} · orders ${c.at_adt} (+${c.at_adt - c.asosh_at_adt})">${c.at_adt} ⚠</td>` : cell(y.at_adt_pts);
    return `<tr class="yrow" data-yr="${c.id}"><td title="${range}">${op ? '▾' : '▸'} Year ${svc(y)}</td><td>${fmtDay(y.from_date)}</td><td>${fmtDay(y.to_date)}</td>${cell(y.drills)}${cell(y.corr_courses)}${cell(y.membership)}${cell(y.active_duty_pts)}${atAdt}
      <td class="n${c.total > c.asosh_total ? ' amber' : ''}"${c.total > c.asosh_total ? ` title="ASOSH total ${c.asosh_total} · with orders ${c.total}"` : ''}>${esc(c.total)}${y.total_pts === null ? ' <span class="hint">calc</span>' : ''}</td>
      <td>${c.in_progress ? ni('in progress / needs final') : c.good ? '<span class="pos">good year</span>' : '<span class="neg">&lt;50</span>'}${c.over_cap ? ' <span class="ni">inactive &gt;130</span>' : ''}</td>
      <td class="dim ynote">${esc(y.note)}</td><td>${signed(y)}</td><td class="n"><button class="btn sm" data-act="edit-year" data-id="${c.id}">Edit</button> <button class="btn sm danger" data-act="del-year" data-id="${c.id}" title="Delete">×</button></td></tr>${op ? `<tr class="yrdetail"><td colspan="13">${detail(y)}</td></tr>` : ''}`;
  }).join('');
  const sh = B.asosh_short;
  return `<section class="panel" id="years-panel"><h2>Anniversary years <button class="btn sm" data-act="add-year">Add year</button></h2>
    <div id="asosh-warn">${sh.length ? `<p class="warnbox">&#9888; ASOSH is short ${sh.reduce((a, y) => a + y.pts, 0)} AT/ADT points vs your orders: ${sh.map(y => `${esc(y.year)} ${y.pts}`).join(', ')}. Ask your NOSC/PSD to correct it.</p>` : ''}</div>
    <div class="scroll"><table id="years" class="years"><thead><tr><th>Year</th><th>From</th><th>To</th><th class="n">Drills</th><th class="n">Corr</th><th class="n">Member</th><th class="n">Active</th><th class="n">AT/ADT</th><th class="n">Total</th><th>Status</th><th>Note</th><th>Signed</th><th></th></tr></thead><tbody>${
    rows || '<tr><td colspan="13" class="note">No years yet.</td></tr>'}</tbody></table></div>
    <p class="note">* Current year counted as of its latest ASOSH entry. It is not a good year until final; the projection assumes at least the minimum (${MIN_DRILLS + MIN_AT + MEMBERSHIP}) plus your orders.</p></section>`;
}

// ---------------- retired pay, GI Bill, rules, profile ----------------
function giLine(x, lbl) {
  const ab = x.addback_active ? '<span class="pos">add-back active</span>' : `add-back not active (ELST counts in ${x.addback_in} days)`;
  let next = '';
  const left = x.addback_base - x.base_days;
  if (!x.addback_active && x.training_days && x.days_to_next !== null && left > 0 && left <= x.days_to_next && x.addback_pct > x.pct) next = ` (add-back activates at ${x.addback_base} base days &rarr; ${x.addback_pct}%)`;
  return `${lbl}: base <b>${x.base_days}</b> &middot; training ${x.training_days} &middot; total ${x.total_with_training} &middot; ${ab} &rarr; <span class="${x.pct ? 'pos' : 'amber'}">${pct(x.pct)}</span>`
    + (x.days_to_next !== null ? ` &middot; ${x.days_to_next} more base days to ${x.next_pct}%` : ' &middot; top tier') + next;
}

export function benefits(data, C, editAdt) {
  const gi = C.gi, g0 = gi.now, g1 = gi.sched, R = C.retire, p = C.proj, pv = C.point_value.rows, pf = data.profile;
  const age = r => (r.age_months / 12).toFixed(2).replace(/\.?0+$/, '');
  const ret = (l, r) => `${l}: ${r.days} days, -${r.reduction_months} mo &rarr; age ${age(r)}${r.date ? ', ' + fmtMon(r.date) : ''}`;
  const retire = `<h2>Retired-pay age</h2><p>${ret('Orders marked yes', R.yes)}<br>${ret('If unknown orders count', R.if_unknown_counts)}</p>
    ${pf.birth_year === '' || pf.birth_month === '' ? `<p>${ni('enter birth month/year for a date')}</p>` : ''}
    <h2>Estimated retired pay at 60 (${C.target} good years, ${p.points !== null ? Math.round(p.points) : '—'} pts)</h2>
    <div class="scroll"><table><tr><th>Grade</th><th class="n">High-36 (2026)</th><th class="n">Monthly</th><th class="n">Yearly</th></tr>${p.pay.map(x => `<tr><td>${x.grade}</td><td class="n">${money2(x.base)}</td><td class="n">${money(x.monthly)}</td><td class="n">${money(x.yearly)}</td></tr>`).join('')}</table></div>
    <p class="note">${C.mult_rate_pct}% x (points / 360) x high-36, in 2026 dollars (2026 DFAS basic pay at 20 years). O-3E: commissioned with 4+ years enlisted service.</p>
    <h2>What a point is worth</h2>
    <div class="scroll"><table><tr><th></th><th class="n">E-6 /yr</th><th class="n">E-6 lifetime</th><th class="n">O-3 /yr</th><th class="n">O-3 lifetime</th></tr>${pv.map(r => `<tr><td>${esc(r.label)}${r.points > 1 ? ` (${r.points})` : ''}</td><td class="n">${money2(r['E-6'].year)}</td><td class="n">${money2(r['E-6'].life)}</td><td class="n">${money2(r['O-3'].year)}</td><td class="n">${money2(r['O-3'].life)}</td></tr>`).join('')}</table></div>
    <p class="note">BRS 2% &times; points/360 &times; high-36, 2026 pay, today's dollars; lifetime assumes ${C.point_value.years} years of payments from 60, no COLA.</p>
    <p class="note">Age 60, minus 3 months per aggregate 90 days of qualifying active duty after 2008-01-28 (not below 50). Only certain orders count (e.g. contingency or 12301(d) orders); confirm with your Navy career counselor / NPC.</p>`;
  const sp = Object.entries(gi.sched_points).map(([k, v]) => `${k}: ${v.done} served + ${v.upcoming} scheduled = ${v.done + v.upcoming} pts from orders`).join('; ');
  const post = `<h2>Post-9/11 GI Bill</h2>${giBar(gi, data.orders)}<p>${giLine(g0, 'To date')}</p>${
    g0.unverified_days || g0.iadt_unverified ? `<p><span class="amber">Unverified code-2 (AT/ADT untagged): <b>${g0.unverified_days}</b> days, not counted</span>${g0.iadt_unverified ? ` &middot; IADT <b>${g0.iadt_unverified}</b> days (unverified; add-back rule still applied)` : ''}<br>Verified only: <span class="${g0.pct ? 'pos' : 'amber'}">${pct(g0.pct)}</span> &middot; If unverified code-2 days are ADT (base ${g0.if_adt.base_days}): <span class="${g0.if_adt.pct ? 'pos' : 'amber'}">${pct(g0.if_adt.pct)}</span></p>` : ''}${
    gi.conflicts.map(x => `<p class="warnbox">&#9888; ${esc(x.msg)}</p>`).join('')}${
    g1.base_days !== g0.base_days ? `<p>${giLine(g1, 'Incl. scheduled' + (gi.upcoming.length ? ' (' + esc(gi.upcoming.join(', ')) + ')' : ''))}</p>` : ''}
    <p class="note">Tier days = base days, plus training days once base + training reaches ${GI_ADDBACK}. Day counts are inclusive; verify against VA.</p>
    <p class="note">Points: AT/ADT days add 1 point per day to the anniversary year they fall in. ${esc(sp)}${sp ? '.' : ''}</p>
    ${C.teb.date ? `<p class="note">Transfer to dependents (TEB): ${C.teb.eligible_now ? 'eligible since' : 'eligible on'} ${fmtDay(C.teb.date)} &mdash; request while serving; requires agreeing to 4 more years.</p>` : ''}
    <p>Entitlement left: ${gi.entitlement_months} of 36 months</p>`;
  const schools = data.adt_schools;
  const total = schools.reduce((t, s) => t + (+s.days || 0), 0);
  const adt = `<h2>Potential ADT schools <button class="btn sm" data-act="adt-edit">${editAdt ? 'Done' : 'Edit'}</button></h2>
    <table id="adt-list"><tr><th>School</th><th class="n">Days</th>${editAdt ? '<th></th>' : ''}</tr>${schools.map((s, i) => (editAdt
    ? `<tr><td><input data-adt="${i}" data-k="name" value="${esc(s.name)}" maxlength="80" aria-label="School name"></td><td><input data-adt="${i}" data-k="days" type="number" min="0" max="999" value="${esc(s.days)}" aria-label="Days"></td><td><button class="btn sm danger" data-act="adt-del" data-i="${i}" aria-label="Remove">×</button></td></tr>`
    : `<tr><td>${esc(s.name)}</td><td class="n">${esc(s.days)}</td></tr>`)).join('')}
    ${editAdt ? '<tr><td colspan="3"><button class="btn sm" data-act="adt-add">Add school</button></td></tr>' : ''}<tr><td><b>Total</b></td><td class="n"><b>${total}</b></td>${editAdt ? '<td></td>' : ''}</tr></table>`;
  return `<section class="grid g2"><div class="panel" id="retire">${retire}</div><div class="panel"><div id="gi">${post}</div>${adt}</div></section>`;
}

export const rules = open => `<details class="panel" data-key="rules" ${open.rules ? 'open' : ''}>
  <summary>How the rules work</summary>
  <h3>Post-9/11 GI Bill (reservists)</h3>
  <ul class="note">
    <li>Only service after 9/10/2001 counts. Day counts are inclusive (start and end day); verify against VA.</li>
    <li><b>Does not count:</b> drills (IDT) and IDT travel &mdash; 10 USC 10147; Annual Training (AT) &mdash; 10 USC 12301(b); Funeral Honors &mdash; 10 USC 12503.</li>
    <li><b>Counts:</b> ADT (operational support or schools), ADSW, ADOS, voluntary mobilization, FTS recall &mdash; 10 USC 12301(d); involuntary mobilization &mdash; 12301(a), 12302, 12304; also 12304a, 12304b, 12301(h). ADT orders that list no legal reference still count.</li>
    <li><b>Training (boot camp + A-School, IADT):</b> kept separately. Base days = qualifying days excluding training. If base + training is 730 or more, tier days = base + training (add-back); otherwise tier days = base.</li>
    <li>Tiers on tier days: 1095+ 100% &middot; 910&ndash;1094 90% &middot; 730&ndash;909 80% &middot; 545&ndash;729 70% &middot; 180&ndash;544 60% &middot; 90&ndash;179 50% &middot; under 90 not eligible.</li>
    <li>Sources: <a href="https://www.va.gov/education/about-gi-bill-benefits/post-9-11/" target="_blank" rel="noopener">VA</a> &middot;
      <a href="https://www.congress.gov/crs-product/IF11849" target="_blank" rel="noopener">CRS IF11849</a> &middot;
      <a href="https://www.congress.gov/crs-product/R42755" target="_blank" rel="noopener">CRS R42755</a></li>
  </ul>
  <h3>Reserve retired-pay age (10 USC 12731(f))</h3>
  <ul class="note">
    <li>Age 60, reduced 3 months for each aggregate of 90 days of active duty under 12301(d), 12304b, or a contingency operation (10 USC 101(a)(13)(B)) performed after 1/28/2008. The 90 days must fall in one fiscal year, or two consecutive fiscal years for service after 9/30/2014. A day counts in only one aggregate. Not below age 50.</li>
    <li>Inactive duty (drills) doesn't count. Whether ADT/AT counts depends on the authority on the orders (12301(d) ADT can count).</li>
    <li>Source: <a href="https://uscode.house.gov/view.xhtml?req=granuleid%3AUSC-prelim-title10-section12731&amp;num=0&amp;edition=prelim" target="_blank" rel="noopener">10 USC 12731</a></li>
  </ul>
  <h3>Retirement pay (BRS)</h3>
  <ul class="note">
    <li>2% &times; points/360 &times; high-36 monthly base pay. 20 good years (50+ points each) required; pay starts at 60 (or the reduced age).</li>
    <li>Pay table: <a href="https://www.navycs.com/charts/2026-military-pay-chart.html" target="_blank" rel="noopener">2026 DFAS rates</a></li>
  </ul></details>`;

export function profilePanel(data) {
  const p = data.profile;
  const f = (k, label, type = 'text', extra = '') => `<label>${label}<input name="${k}" type="${type}" value="${esc(p[k] ?? '')}" ${extra}></label>`;
  return `<section class="panel" id="profile-panel"><h2>Profile</h2><form class="form" data-form="profile">
    ${f('rate', 'Rate / paygrade', 'text', 'maxlength="10" pattern="[A-Za-z0-9\\-]+"')}
    <label>Retirement plan<select name="plan">${['BRS', 'High-3'].map(g => `<option ${g === p.plan ? 'selected' : ''}>${g}</option>`).join('')}</select></label>
    ${f('birth_month', 'Birth month (1-12)', 'number', 'min="1" max="12"')}${f('birth_year', 'Birth year', 'number', 'min="1940" max="2020"')}
    ${f('high36', 'Custom high-36 monthly base pay ($, optional)', 'number', 'min="0" step="0.01"')}
    ${f('gi_used', 'GI Bill months used', 'number', 'min="0" max="36" step="0.1"')}${f('gi_transferred', 'GI Bill months transferred', 'number', 'min="0" max="36" step="0.1"')}
    ${f('dependent_label', 'Dependent label', 'text', 'maxlength="30"')}
    ${f('dependent_grade', 'Dependent grade now (1-12, blank = hide college timeline)', 'number', 'min="1" max="12"')}
    ${f('join_date', 'Service start date', 'date', 'min="1940-01-01" max="2100-12-31"')}
    ${f('name', 'Name (optional, stays on this device)', 'text', 'maxlength="80"')}
    <label class="chk"><input type="checkbox" name="show_uc" ${data.show_uc ? 'checked' : ''}>Show the PA unemployment (UC) strip</label>
    <button class="btn" type="submit">Save profile</button></form></section>`;
}

export function footer(C) {
  const p = C.proj, pay = Object.fromEntries(p.pay.map(x => [x.grade, x])), pv = C.point_value.rows;
  const est = g => (pay[g].monthly === null ? '—' : money(pay[g].monthly));
  return `<p class="note">Rules of thumb: BRS pay = 2.0% x (points / 360) x high-36 base pay (High-3 would be 2.5%). Projection assumes only your minimums (1 drill weekend a month, 2 weeks AT, membership = ${C.baseline_pts} points a year) plus the points from your real ADT-type orders. Inactive points are capped at 130 per year. VA determines qualifying service and your GI Bill percentage.</p>
  <section class="tiles-flex bottom">
    <div class="panel stat"><div class="label">Retired pay at 60</div><div class="val">E-6 &asymp; ${est('E-6')}/mo &middot; O-3 &asymp; ${est('O-3')}/mo</div>
      <div class="sub">${p.multiplier_pct ?? '—'}% multiplier${p.monthly !== null ? ` &middot; custom high-36: ${money(p.monthly)}/mo` : ''}<br>in 2026 dollars; actual uses the pay table in effect when pay starts<br>O-3E &asymp; ${est('O-3E')}/mo: commissioned with 4+ years enlisted service</div></div>
    <div class="panel stat"><div class="label">1 retirement point</div><div class="val">${money2(pv[0]['E-6'].year)}/yr (E-6) &middot; ${money2(pv[0]['O-3'].year)}/yr (O-3)</div>
      <div class="sub">at 60 &middot; ${money2(pv[0]['E-6'].month)}/mo E-6 &middot; ${money2(pv[0]['O-3'].month)}/mo O-3<br>2026 pay, no COLA</div></div></section>`;
}

