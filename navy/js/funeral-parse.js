// Funeral honors documents: an assignment sheet (AS) or after-action report (AAR). Port of funeral.py parse_as.
// Only the date, time, decedent and location are read.
import { mk } from './dates.js';

const MONTHS = 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ');
const DT_RE = /(?:MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY),?\s+([A-Z]+)\s+(\d{1,2}),?\s+(\d{4})(?:\s*-\s*(\d{1,2}):?(\d{2}))?/i;

// First left-column value on a line after the one holding `header` (the form puts values under their labels).
function after(lines, header, ok) {
  const i = lines.findIndex(l => l.toUpperCase().includes(header));
  if (i < 0) return '';
  for (const next of lines.slice(i + 1, i + 6)) {
    const s = next[0] !== ' ' || next.length - next.trimStart().length < 12 ? next.trim().split(/\s{2,}/)[0].trim() : '';
    if (s.endsWith(':')) return ''; // next label reached: this field is blank
    if (s && ok(s)) return s;
  }
  return '';
}

const cap = w => w[0].toUpperCase() + w.slice(1).toLowerCase();
function name(raw) { // 'SAMPLECASE, AVERY Q' -> 'Avery Q Samplecase'
  const [last, first = ''] = raw.split(',');
  return `${first.trim()} ${last.trim()}`.split(/\s+/).filter(Boolean).map(w => (w.length > 1 ? cap(w) : w)).join(' ');
}

// The date in a file name ('ROSTER 23APR26', '2026-04-23 roster'), or ''. Only used to pre-fill a question.
export function nameDate(s) {
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return mk(+m[1], +m[2], +m[3]) || '';
  m = s.match(/(?<!\d)(\d{1,2}) ?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]* ?(\d{4}|\d{2})(?!\d)/i);
  const mon = m ? MONTHS.findIndex(x => x.startsWith(m[2].toUpperCase())) + 1 : 0;
  return mon ? mk(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon, +m[1]) || '' : '';
}

// -> {kind: 'AS'|'AAR'|null, date, time, decedent, location}; empty strings where not found.
export function parseFuneral(text) {
  const t = (text || '').replace(/\r/g, ''), up = t.toUpperCase();
  const lines = t.split('\n').filter(l => l.trim());
  const m = t.match(DT_RE);
  const date = m ? mk(+m[3], MONTHS.indexOf(m[1].toUpperCase()) + 1, +m[2]) : '';
  const kind = !date ? null : up.includes('LOCATION NAME:') ? 'AS' : up.includes('LAST NAME, FIRST') ? 'AAR' : null;
  const raw = after(lines, 'LAST NAME, FIRST', s => /^[A-Z][A-Z'.\- ]*,\s*[A-Z][A-Z'.\- ]*$/i.test(s));
  const loc = after(lines, 'LOCATION NAME:', s => !/^[\d()\- .]+$/.test(s));
  const addr = after(lines, 'ADDRESS:', s => /^\d/.test(s));
  const city = after(lines, 'CITY:', s => /^\p{L}+$/u.test(s) || s.includes(' '));
  return {
    kind, date, time: date && m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : '', decedent: raw ? name(raw) : '',
    location: [loc, addr, city.split(' ').filter(Boolean).map(cap).join(' ')].filter(Boolean).join(', '),
  };
}
