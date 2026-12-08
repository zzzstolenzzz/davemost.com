// Parser for Navy orders text. Port of orders_parse.py. parseOrders(text) -> [candidate, warnings].
import { mk, addDays, diffDays } from './dates.js';
import { ORDER_TYPES } from './navy.js';

const MONS = Object.fromEntries('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').map((m, i) => [m, i + 1]));
const MON = '(JAN(?:UARY)?|FEB(?:RUARY)?|MAR(?:CH)?|APR(?:IL)?|MAY|JUNE?|JULY?|AUG(?:UST)?|SEP(?:T(?:EMBER)?)?|OCT(?:OBER)?|NOV(?:EMBER)?|DEC(?:EMBER)?)';
const YR = y => +y + (y.length === 2 ? 2000 : 0);
const DATE_RES = [
  [String.raw`\b(\d{1,2})[ \-]?${MON}\.?[ \-,]*(\d{4}|\d{2})\b`, m => [YR(m[3]), MONS[m[2].slice(0, 3)], +m[1]]],
  [String.raw`\b${MON}\.?\s+(\d{1,2})(?:ST|ND|RD|TH)?,?\s+(\d{4})\b`, m => [+m[3], MONS[m[1].slice(0, 3)], +m[2]]],
  [String.raw`\b(\d{4})-(\d{2})-(\d{2})\b`, m => [+m[1], +m[2], +m[3]]],
  [String.raw`\b(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})\b`, m => [YR(m[3]), +m[1], +m[2]]],
  [String.raw`\b(20\d{2})(\d{2})(\d{2})\b`, m => [+m[1], +m[2], +m[3]]],
];
const DATE_PAT = String.raw`\b\d{1,2}[ \-]?${MON}\.?[ \-,]*(?:\d{4}|\d{2})\b|\b${MON}\.?\s+\d{1,2}(?:ST|ND|RD|TH)?,?\s+\d{4}\b`
  + String.raw`|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}/\d{1,2}/(?:\d{4}|\d{2})\b`;
const POD_RE = new RegExp(String.raw`PERIOD\s+OF\s+DUTY:?\s*(?<a>${DATE_PAT})\s+(?:TO|THRU|THROUGH|-)\s+(?<b>${DATE_PAT})(?:\s+FOR\s+(?<n>\d+)\s+DAYS?)?`);
const START_KW = String.raw`REPORT\s+NO\s+LATER\s+THAN|RNLTD|REPORT\s+ON|EFFECTIVE|COMMENCE\w*|PERIOD\s+OF\s+DUTY\s+FROM|FROM`;
const END_KW = String.raw`THROUGH|THRU|UNTIL|RELEASE\w*|DETACH\w*|END\s+DATE|COMPLET\w*|\bTO`;
const NOISE = /SIGN\w*|ISSUE\w*|DATE\s+OF\s+BIRTH|DOB|PREPARED|APPROVED|DATED|ORDERS?\s+DATE|TRAVEL\s+DATE|MODIFIED/;
const SSN = /\b\d{3}-?\d{2}-?\d{4}\b/g;

export const mask = s => (s || '').replace(SSN, 'XXX-XX-XXXX');
const ws = s => s.replace(/\s+/g, ' ');

function dates(t) {
  const found = [];
  for (const [rx, build] of DATE_RES) {
    for (const m of t.matchAll(new RegExp(rx, 'g'))) {
      const [y, mo, d] = build(m);
      const v = mo ? mk(y, mo, d) : '';
      if (v) found.push([m.index, m.index + m[0].length, v]);
    }
  }
  found.sort((a, b) => a[0] - b[0] || (b[1] - b[0]) - (a[1] - a[0]));
  const out = [];
  let last = -1;
  for (const f of found) if (f[0] >= last) { out.push(f); last = f[1]; } // drop overlapping matches
  return out;
}

function role(ctx) { // ('start'|'end'|'noise'|null, keyword) from the text just before a date; nearest keyword wins
  ctx = ctx.slice(-45);
  if (NOISE.test(ctx.slice(-30))) return ['noise', ''];
  let best = [-1, null, ''];
  for (const [r, kw] of [['start', START_KW], ['end', END_KW]]) {
    for (const m of ctx.matchAll(new RegExp(`(?:${kw})\\W*$`, 'g'))) {
      const end = m.index + m[0].length;
      if (end > best[0] || (end === best[0] && m[0].length > best[2].length)) best = [end, r, m[0]];
    }
  }
  return [best[1], ws(best[2]).trim().replace(/^[ :]+|[ :]+$/g, '')];
}

function datesAndDays(t, warnings) {
  let start = null, end = null;
  const loose = [];
  let prevEnd = 0;
  for (const [s, e, dt] of dates(t)) {
    const [r, kw] = role(t.slice(Math.max(prevEnd, s - 45), s));
    prevEnd = e;
    if (r === 'noise') continue;
    if (r === 'start' && !start) start = [dt, /^(REPORT NO LATER|RNLTD|PERIOD OF DUTY)/.test(kw) ? 'high' : 'medium'];
    else if (r === 'end' && !end) end = [dt, 'medium'];
    else if (r === null) loose.push(dt);
  }
  const pod = t.match(POD_RE); // NROWS "PERIOD OF DUTY: <date> TO <date> FOR n DAYS"
  let podDays = null;
  if (pod) {
    const a = dates(pod.groups.a), b = dates(pod.groups.b);
    if (a.length && b.length) {
      start = [a[0][2], 'high']; end = [b[0][2], 'high'];
      podDays = pod.groups.n ? +pod.groups.n : null;
    }
  }
  const m = t.match(/(?:PERIOD\s+OF|NUMBER\s+OF\s+DAYS|DAYS\s+OF\s+DUTY)\W{0,4}(\d{1,3})\b/)
    || t.match(/\bFOR\s+(?:A\s+PERIOD\s+OF\s+)?(\d{1,3})\s+(?:CALENDAR\s+)?DAYS\b/);
  let days = m && +m[1] > 0 && +m[1] <= 366 ? +m[1] : null;
  if (podDays && podDays > 0 && podDays <= 366) days = podDays;
  if (!start && !end) { // no keywords: earliest dates, low confidence
    loose.sort();
    if (loose.length) start = [loose[0], 'low'];
    if (loose.length > 1) end = [loose[1], 'low'];
  }
  if (days) {
    if (start && !end) end = [addDays(start[0], days - 1), 'medium'];
    else if (end && !start) start = [addDays(end[0], -(days - 1)), 'medium'];
    else if (start && end) {
      if (diffDays(start[0], end[0]) + 1 === days) { start = [start[0], 'high']; end = [end[0], 'high']; }
      else warnings.push(`Stated ${days} days does not match the dates (${diffDays(start[0], end[0]) + 1} days).`);
    }
  }
  if (start && end && end[0] < start[0]) {
    warnings.push('End date is before start date; check both.');
    start = [start[0], 'low']; end = [end[0], 'low'];
  }
  return [start, end];
}

function type(t) {
  const f = rx => { const m = t.match(rx); return m ? ws(m[0]) : null; };
  let k;
  for (const [rx, ty] of [[/12304\s*\(?A\)?/, '12304a'], [/12304\s*\(?B\)?/, '12304b'], [/12301\s*\(\s*H\s*\)/, '12301(h)']]) {
    if ((k = f(rx))) return [ty, 'high', k];
  }
  if ((k = f(/(?<![A-Z0-9-])E-AT\b/))) return ['E-AT', 'high', k];
  if ((k = f(/12301\s*\(\s*B\s*\)/))) return ['AT', 'high', k];
  if ((k = f(/\bANNUAL\s+TRAINING\b/))) return ['AT', 'medium', k];
  if ((k = f(/\bADOS\b|ACTIVE\s+DUTY\s+FOR\s+OPERATIONAL\s+SUPPORT/))) return ['ADOS', 'high', k];
  if ((k = f(/\bADSW\b|ACTIVE\s+DUTY\s+FOR\s+SPECIAL\s+WORK/))) return ['ADSW', 'high', k];
  if ((k = f(/(?<!IN)VOLUNTARY/)) && /MOBILI[SZ]/.test(t)) return ['Voluntary mobilization', 'medium', k];
  if ((k = f(/12302|12304|12301\s*\(\s*A\s*\)/))) return ['Involuntary mobilization', 'high', k];
  if ((k = f(/RECRUIT\s+TRAINING|\bIADT\b|\bA[- ]SCHOOL\b/))) return ['ELST', 'medium', k];
  const cite = f(/12301\s*\(\s*D\s*\)/), adt = f(/\bADT\b|ACTIVE\s+DUTY\s+FOR\s+TRAINING/);
  if (cite || adt) {
    if ((k = f(/OPERATIONAL\s+SUPPORT|\bADT[- ]?OS\b/))) return ['ADT – operational support', 'medium', k];
    if ((k = f(/\bCOURSE\b|\bCLASS\b|\bSCHOOL\b|\bCIN\b/))) return ['ADT – school', 'medium', k];
    return ['ADT', cite && adt ? 'high' : 'medium', cite || adt];
  }
  if ((k = f(/MOBILI[SZ]ATION|INVOLUNTARY/))) return ['Involuntary mobilization', 'medium', k];
  if ((k = f(/\bIDT\b|INACTIVE\s+DUTY/))) return ['Drill (IDT)', 'medium', k];
  if ((k = f(/FUNERAL\s+HONORS|12503/))) return ['Funeral Honors', 'medium', k];
  return [null, null, null];
}

export const isDd214 = text => { const t = (text || '').toUpperCase(); return t.includes('DD FORM 214') || t.includes('CERTIFICATE OF RELEASE OR DISCHARGE'); };

function authorityHits(t) {
  const c = [];
  for (const rx of [String.raw`\b10\s*U\.?\s*S\.?\s*C\.?\s*(?:SECTION|SEC\.?|§)?\s*`, String.raw`\bTITLE\s*10\b[^.\n]{0,40}?\bSECTION\s*`]) {
    for (const m of t.matchAll(new RegExp(rx + String.raw`(\d{3,5}[A-Z]?(?:\s*\([A-Za-z0-9]{1,3}\))*)`, 'g'))) {
      c.push([m.index, '10 USC ' + m[1].replace(/\s+/g, '').replace(/\([A-Z0-9]+\)/g, x => x.toLowerCase())]);
    }
  }
  return c;
}
function authority(t) {
  const c = authorityHits(t).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
  return c.length ? c[0][1] : '';
}

function command(t) {
  t = t.replace(/MEMBER\s+OF\b[^.]{0,80}?\bUIC\b[ \t:]*\w*/g, ' '); // member's parent unit, not the duty command
  const m = t.match(/(?:REPORT\s+TO(?:\s+THE)?|ATTACH\s+TO|COMMANDING\s+OFFICER,|\bUIC)[ \t:]*([^\n]*)/);
  if (!m) return ['', null];
  const s = m[1].replace(/^[ :]+|[ :]+$/g, '').split(/\s{2,}|[,;(]|\s+(?:ON|NO\s+LATER|FOR|NLT)\b/)[0].trim().slice(0, 40);
  if (!s || (/^\d/.test(s) && s.length > 8)) return ['', null];
  return [s, /^[A-Z0-9][A-Z0-9\-/]{1,14}( [A-Z0-9\-/]{1,10}){0,2}$/.test(s) ? 'medium' : 'low'];
}

export function parseOrders(text) {
  const t = (text || '').toUpperCase().replace(/\r/g, '');
  const warnings = [];
  const [start, end] = datesAndDays(t, warnings);
  const [ty, tconf, kw] = type(t);
  const [cmd, cconf] = command(t);
  const auth = authority(t);
  const on = t.match(/\bNROWS\s*\/\s*(\d+)\s*\//) || t.match(/\b(?:ORDER\s*(?:NO\.?|NUMBER|#)|MOD(?:IFICATION)?\s*(?:NO\.?|#)?)\s*:?\s*([A-Z0-9\-]*\d[A-Z0-9\-]*)/);
  const conf = { command: cconf || 'none', start: start ? start[1] : 'none', end: end ? end[1] : 'none', type: tconf || 'none', authority: auth ? 'high' : 'none' };
  const cand = {
    command: mask(cmd), start: start ? start[0] : '', end: end ? end[0] : '', type: ty || '', authority: mask(auth),
    order_no: on ? mask(on[1].replace(/^0+/, '') || on[1]) : '', confidence: conf, evidence: kw ? { type: mask(kw) } : {},
  };
  if (cand.type && !(cand.type in ORDER_TYPES)) { cand.type = ''; conf.type = 'none'; }
  if (!t.trim()) warnings.push('No text found in the document (a scanned image?).');
  else if (!(start || end || ty)) warnings.push('Nothing recognizable found; enter the order by hand.');
  return [cand, warnings];
}
