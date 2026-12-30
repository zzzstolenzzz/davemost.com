// Signed-orders signature page (the endorsed NROWS page that proves orders were completed), and which order it belongs to.
// Port of sigpage_parse.py and sigpages.match_order. The member's name and ID numbers are never read.
import { mk, addDays, diffDays } from './dates.js';

const SDN = /\bSDN\s*:\s*([A-Z0-9]{8,})/;
const NROWS = /NROWS\s*\/\s*(\d+(?:\s*\/\s*\d+)?)/;
const DT = String.raw`(\d{1,2})\/(\d{1,2})\/(\d{4})`;
const dateAfter = (t, label) => {
  const m = t.match(new RegExp(label + DT));
  return m ? mk(+m[3], +m[1], +m[2]) : '';
};

// Comparison key: a signature page's 17-char SDN has 2 extra digits after the 'R' vs the orders' 15-char SDN; drop them.
export function sdnKey(s) {
  const m = (s || '').match(/^(N\d{4}R)(\d{2})?(\d{2}[A-Z]{2}\d{5})$/);
  return m ? m[1] + m[3] : s;
}

// -> {sdn, nrows_no, order_type, reported, departed, certified, command, warnings}. Dates ISO ('' if missing).
export function parseSig(text) {
  const t = (text || '').toUpperCase().replace(/\r/g, '');
  const ot = t.match(/ORDERED\s+TO\s+([A-Z0-9][A-Z0-9 \-/]*?)\s*[;,\n]/);
  const cmd = t.match(/GAINING\s+COMMAND\s*:?[ \t]+(.+?)(?:[ \t]{2,}|[ \t]+DATE\/TIME|$)/m);
  const out = {
    sdn: t.match(SDN)?.[1] || '', nrows_no: (t.match(NROWS)?.[1] || '').replace(/\s+/g, ''), order_type: (ot?.[1].trim() || '').slice(0, 20),
    reported: dateAfter(t, String.raw`DATE\/TIME\s+REPORTED\s*:?\s*`), departed: dateAfter(t, String.raw`DATE\/TIME\s+DEPARTED\s*:?\s*`),
    certified: dateAfter(t, String.raw`ON\s+THIS\s+DATE\s*:?\s*`), command: (cmd?.[1] || '').replace(/\d{9,}/g, '').trim().slice(0, 60),
  };
  out.warnings = ['sdn', 'order_type', 'reported', 'departed', 'certified'].filter(k => !out[k]).map(k => 'no_' + k);
  return out;
}

// The endorsement wording, an SDN or NROWS number and at least one filled-in date. Orders carry the same block blank
// (and an order number), so they are excluded.
export function isSigPage(text) {
  const t = (text || '').toUpperCase();
  if (/ORDER\s+(?:NO|NUMBER)/.test(t)) return false;
  const p = parseSig(t);
  if (!(p.reported || p.departed || p.certified)) return false;
  const marks = t.includes('ENDORSEMENT STAMP') || /PROCESSED\s+THIS\s+SET\s+OF\s+ORDERS/.test(t)
    || (/DATE\/TIME\s+REPORTED/.test(t) && /DATE\/TIME\s+DEPARTED/.test(t));
  return marks && (SDN.test(t) || NROWS.test(t));
}

// SDN of an orders PDF's text ('' if none).
export function ordersSdn(text) {
  const t = (text || '').toUpperCase();
  if (t.includes('DD FORM 214') || t.includes('CERTIFICATE OF RELEASE OR DISCHARGE')) return '';
  return t.match(SDN)?.[1] || '';
}

// 'ADT-SPEC' / 'ADT – school' -> 'ADT'; 'E-AT' -> 'AT'; '' if none.
function family(type) {
  const t = (type || '').toUpperCase().trim();
  return t.startsWith('E-AT') ? 'AT' : t.match(/^[A-Z0-9]+/)?.[0] || '';
}

// Order id for a signature page: SDN equality first, else an order whose start..end holds the reported date (+/- 1 day)
// (same type first, then closest start; NROWS prints "ADT-SPEC" even on AT pages, so the type can't rule an order out).
// null if no match.
export function matchOrder(orders, { sdn, reported, order_type }) {
  const list = [...orders].sort((a, b) => a.id - b.id);
  if (sdn) {
    const hit = list.find(o => o.sdn && sdnKey(o.sdn) === sdnKey(sdn));
    if (hit) return hit.id;
  }
  if (!reported) return null;
  let best = null;
  const a = family(order_type);
  for (const o of list) {
    const b = family(o.type);
    if (!o.start || !o.end || reported < addDays(o.start, -1) || reported > addDays(o.end, 1)) continue;
    const gap = Math.abs(diffDays(o.start, reported)) + (a && b && a !== b ? 1e4 : 0);
    if (!best || gap < best[0]) best = [gap, o.id];
  }
  return best ? best[1] : null;
}
