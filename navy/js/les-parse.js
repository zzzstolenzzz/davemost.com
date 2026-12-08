// Parser for a DFAS myPay Leave and Earnings Statement, from layout text (see pdftext.js). Port of les_parse.py.
// parseLes(text) -> {chk_date, net, deposit_date, entitlements:[{type,amount}], duty:[{kind,label,date,n}], ranges:[{kind,label,start,end}]}
import { mk } from './dates.js';

const MONS = Object.fromEntries('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').map((m, i) => [m, i + 1]));
const SSN = /\b\d{3}-?\d{2}-?\d{4}\b/g;
const AMT = String.raw`-?\d[\d,]*\.\d\d`;
const GROUP = /(\d{2}) ([A-Z]{3}) (\d{2}) (\d+)/g;
const DUTY_LINE = /^([A-Z][A-Z0-9 \-/&.]*?[A-Z0-9.])\s+((?:\d{2} [A-Z]{3} \d{2} \d+\s*)+)$/;
const DATES_ONLY = /^(?:\d{2} [A-Z]{3} \d{2} \d+\s*)+$/;
const RG = String.raw`\d{2} [A-Z]{3} \d{2} TO \d{2} [A-Z]{3} \d{2}`;
const RANGE_LINE = new RegExp(String.raw`^([A-Z][A-Z0-9 \-/&.()]*?[A-Z0-9.)])\s*:?\s+((?:${RG}\s*)+)$`);
const RANGE_ONLY = new RegExp(String.raw`^((?:${RG}\s*)+)$`);
const RGROUP = /(\d{2}) ([A-Z]{3}) (\d{2}) TO (\d{2}) ([A-Z]{3}) (\d{2})/g;
const ENT = new RegExp(String.raw`^\s*[A-O] {1,3}([A-Z][A-Z0-9 &/\-.]*?[A-Z0-9.])\s+(${AMT})(?!\d)`);
const ENT_SKIP = /^(NET|TOTAL|BAH|CHK)\b/;

export const isLes = text => (text || '').toUpperCase().includes('LEAVE AND EARNINGS STATEMENT');
export const mask = s => (s || '').replace(SSN, 'XXX-XX-XXXX');
const amt = s => parseFloat(s.replace(/,/g, ''));
const iso = (y, m, d) => (m ? mk(y, m, d) : '');
const same = (a, b) => Object.keys(a).every(k => a[k] === b[k]);

function kind(label) {
  if (label.includes('FUNERAL')) return 'funeral';
  if (/INACTIVE DUTY|\bIDT\b|DRILL/.test(label)) return 'drill';
  return 'other';
}
function rangeKind(label) {
  if (/ANNUAL TRAINING|\bE-?AT\b/.test(label)) return 'at';
  if (/ACTIVE DUTY|\bADT\b|\bADOS\b|\bADSW\b/.test(label)) return 'adt';
  return 'other';
}

export function parseLes(text) {
  const t = (text || '').toUpperCase().replace(/\r/g, '');
  let m = t.match(/CHK\s+DT\s+(\d{2})(\d{2})(\d{2})/);
  const chk = m ? iso(2000 + +m[1], +m[2], +m[3]) : '';
  m = t.match(new RegExp(String.raw`=\s*NET\s+AMT\s+(${AMT})`)) || t.match(new RegExp(String.raw`AMOUNT:\s*\$?(${AMT})`));
  const net = m ? amt(m[1]) : null;
  m = t.match(/DIRECT\s+DEPOSIT\s+DATE:\s*(\d{2})\/(\d{2})\/(\d{2})/);
  const dep = m ? iso(2000 + +m[3], +m[1], +m[2]) : '';
  const ents = [], duty = [], ranges = [], last = {};
  for (const line of t.split('\n')) {
    let got = false;
    // Remarks can sit in either column: parse every 5+-space segment.
    let prev = null; // previous segment if nothing matched it (a label split from its dates by a wide gap)
    line.trim().split(/\s{5,}/).forEach((seg, ci) => {
      const r = seg.match(RANGE_LINE);
      const ro = r ? null : seg.match(RANGE_ONLY); // wrapped line holding only more ranges for this column's label
      if (r || (ro && last[ci])) {
        if (r) last[ci] = mask(r[1].replace(/\s+/g, ' ').trim());
        for (const g of (r ? r[2] : ro[1]).matchAll(RGROUP)) {
          const a = iso(2000 + +g[3], MONS[g[2]] || 0, +g[1]), b = iso(2000 + +g[6], MONS[g[5]] || 0, +g[4]);
          const item = { kind: rangeKind(last[ci]), label: last[ci], start: a, end: b };
          if (a && b && b >= a && !ranges.some(x => same(x, item))) ranges.push(item);
        }
        got = true;
        return;
      }
      let d = seg.match(DUTY_LINE);
      if (!d && prev && DATES_ONLY.test(seg)) d = (prev + ' ' + seg).match(DUTY_LINE);
      if (d) {
        const label = mask(d[1].replace(/\s+/g, ' ').trim());
        for (const g of d[2].matchAll(GROUP)) {
          const date = iso(2000 + +g[3], MONS[g[2]] || 0, +g[1]);
          const item = { kind: kind(label), label, date, n: +g[4] };
          if (date && !duty.some(x => same(x, item))) duty.push(item);
        }
        got = true;
      }
      prev = d ? null : seg;
    });
    if (got) continue;
    const e = line.match(ENT); // left column only: the first amount after the type
    if (e && !ENT_SKIP.test(e[1])) ents.push({ type: mask(e[1].replace(/\s+/g, ' ')), amount: amt(e[2]) });
  }
  return { chk_date: chk, net, deposit_date: dep, entitlements: ents, duty, ranges };
}

// Back-to-back ranges (gap of 1 day or less, same kind) merged for display.
export function mergeRanges(rs) {
  const out = [];
  for (const r of [...rs].sort((a, b) => (a.start < b.start ? -1 : 1))) {
    const p = out.at(-1);
    const gap = p ? (new Date(r.start) - new Date(p.end)) / 86400000 : 99;
    if (p && p.kind === r.kind && gap <= 1) { if (r.end > p.end) p.end = r.end; } else out.push({ ...r });
  }
  return out;
}
