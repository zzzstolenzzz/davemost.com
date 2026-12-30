// Eval / FITREP text: only the reporting period is read (no names, grades or marks), plus the gaps between periods.
import { mk, addDays, diffDays } from './dates.js';

const MONS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const DATE = String.raw`\b\d{2}(?:${MONS.join('|')})\d{2}\b`;
const iso = s => (s ? mk(2000 + +s.slice(0, 2), MONS.indexOf(s.slice(2, 5).toUpperCase()) + 1, +s.slice(5)) : '');

// -> {is, from, to}. from/to are ISO dates, both null unless both were read and are in order.
export function parseEval(text) {
  const t = (text || '').replace(/\r/g, '');
  const is = /COUNSELING|FITNESS\s+REPORT/i.test(t) && /\b(?:1616\s*\/\s*2[67]|1610\s*\/\s*2)\b/.test(t);
  let from = t.match(new RegExp(String.raw`From:\s*(${DATE})`, 'i'))?.[1];
  let to = t.match(new RegExp(String.raw`\bTo:\s*(${DATE})`, 'i'))?.[1];
  if (!from || !to) { // the dates aren't right after their labels: take the first two near the period label
    const lines = t.split('\n'), i = lines.findIndex(l => /Period\s+of\s+Report|From:/i.test(l));
    [from, to] = i < 0 ? [] : lines.slice(i, i + 4).join('\n').match(new RegExp(DATE, 'gi')) || [];
  }
  const a = iso(from), b = iso(to);
  return a && b && a <= b ? { is, from: a, to: b } : { is, from: null, to: null };
}

// Days no eval covers, from the join date (if set) or the first eval on. Evals without both dates are left out.
export function evalGaps(evals, joinDate) {
  const out = [];
  let covered = joinDate ? addDays(joinDate, -1) : null; // the last day covered so far
  for (const e of evals.filter(x => x.period_from && x.period_to).sort((a, b) => (a.period_from < b.period_from ? -1 : a.period_from > b.period_from ? 1 : 0))) {
    if (covered && diffDays(covered, e.period_from) > 1) {
      const from = addDays(covered, 1), to = addDays(e.period_from, -1);
      out.push({ from, to, days: diffDays(from, to) + 1 });
    }
    if (!covered || e.period_to > covered) covered = e.period_to;
  }
  return out;
}
