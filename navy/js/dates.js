// Date helpers over ISO 'YYYY-MM-DD' strings. All math is done in UTC so time zones never shift a day.
export const parse = s => (s ? new Date(s + 'T00:00:00Z') : null);
export const iso = d => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 86400000); // b - a
export const minIso = (a, b) => (a < b ? a : b);
export const maxIso = (a, b) => (a > b ? a : b);
export const year = s => +s.slice(0, 4);
export const month = s => +s.slice(5, 7);
export const day = s => +s.slice(8, 10);
export const weekday = s => (parse(s).getUTCDay() + 6) % 7; // Mon=0 .. Sun=6 (Python's weekday())

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function mk(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? iso(dt) : '';
}

export function addYears(s, n) { // Feb 29 -> Feb 28
  const y = year(s) + n, m = month(s), d = day(s);
  return mk(y, m, d) || mk(y, m, 28);
}

export const fmt = s => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(2, 4)}` : ''); // output is digits and slashes only
