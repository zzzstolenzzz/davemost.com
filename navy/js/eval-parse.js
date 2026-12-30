// Eval / FITREP reading: the reporting period and the gaps between periods, plus (readEval) the fields and check marks of a
// text NAVPERS 1616/26, ported from the local tracker's eval_parse.py. The member's name and SSN are never read or returned.
import { mk, addDays, diffDays } from './dates.js';
import { pageLayout, MAX_PAGES } from './pdftext.js';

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

// ---------------- full read of a text NAVPERS 1616/26 (no OCR) ----------------
const TRAITS = ['Professional Knowledge', 'Quality of Work', 'Command/Organizational Climate/EO', 'Military Bearing/Character',
  'Personal Job Accomplishment/Initiative', 'Teamwork', 'Leadership'];
const PROMO = ['NOB', 'SP', 'PR', 'P', 'MP', 'EP'];
const OCCASIONS = [['Periodic', 'Periodic'], ['Detachment of Individual', String.raw`Detachment of\s+(?:Individual)?`],
  ['Detachment of RS', String.raw`Reporting\s+Senior`], ['Promotion/Frocking', String.raw`Promotion/\s*(?:Frocking)?`], ['Special', 'Special']];
const MARK_FONT = /zapf|dingbat|wingding/i;

const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

// The check boxes drawn on a page: every closed subpath that is a square 8 to 20 points wide.
function pageBoxes(OPS, ops) {
  const found = [], stack = [];
  let ctm = [1, 0, 0, 1, 0, 0], xs = [], ys = [];
  const flush = () => {
    if (xs.length >= 4) {
      const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
      if (w >= 8 && w <= 20 && Math.abs(w - h) < 1.5) found.push({ x, y, w, h });
    }
    xs = []; ys = [];
  };
  ops.fnArray.forEach((fn, i) => {
    const a = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(a, ctm);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a?.[0]) ctm = mul(a[0], ctm); }
    else if (fn === OPS.constructPath) {
      const d = a?.[1]?.[0] || [];
      for (let k = 0; k < d.length;) { // pdf.js DrawOPS: 0 move, 1 line, 2 curve (3 points), 3 quadratic (2), 4 close
        const op = d[k++], n = [1, 1, 3, 2, 0][op];
        if (n === undefined) break;
        if (op === 0) flush();
        if (op === 2 || op === 3) { xs = []; ys = []; k += 2 * n; continue; } // curves are not boxes
        for (let j = 0; j < n; j++, k += 2) {
          xs.push(d[k] * ctm[0] + d[k + 1] * ctm[2] + ctm[4]);
          ys.push(d[k] * ctm[1] + d[k + 1] * ctm[3] + ctm[5]);
        }
      }
      flush();
    }
  });
  const out = []; // drop the inner duplicate of a box
  for (const b of found.sort((p, q) => q.w - p.w)) {
    if (!out.some(o => Math.abs(o.x + o.w / 2 - b.x - b.w / 2) < 2.5 && Math.abs(o.y + o.h / 2 - b.y - b.h / 2) < 2.5)) out.push(b);
  }
  return out;
}

// -> {text, geom}: layout text (each check mark written as '"', like pdftotext) and label/mark/box positions.
async function scanPdf(pdfjs, bytes) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0, disableFontFace: true, useSystemFonts: false, enableXfa: false,
    disableAutoFetch: true, disableStream: true, fontExtraProperties: true, // for the font names
  });
  const pages = [], geom = { labels: [], marks: [], boxes: [] };
  try {
    const doc = await task.promise;
    for (let p = 0; p < Math.min(doc.numPages, MAX_PAGES); p++) {
      const page = await doc.getPage(p + 1);
      const ops = await page.getOperatorList({ annotationMode: 0 }); // also loads the fonts, so their names can be read
      const items = (await page.getTextContent()).items.filter(it => typeof it.str === 'string' && it.str.trim()).map(it => {
        const mark = page.commonObjs.has(it.fontName) && MARK_FONT.test(page.commonObjs.get(it.fontName)?.name || '');
        (mark ? geom.marks : geom.labels).push({ p, t: it.str.trim(), x: it.transform[4], y: it.transform[5] });
        return mark ? { str: '"', transform: it.transform, width: it.width, height: it.height } : it;
      });
      for (const b of pageBoxes(pdfjs.OPS, ops)) geom.boxes.push({ p, ...b });
      pages.push(pageLayout(items));
    }
  } finally {
    await task.destroy();
  }
  return { text: pages.join('\n\f'), geom };
}

const lbl = (geom, text) => geom.labels.filter(l => l.t.replace(/^\*+|\*+$/g, '') === text);

// The check boxes on the mark's row (left to right) and the index of the one holding the mark.
function rowOf(geom, mark, tol = 4) {
  const bx = geom.boxes.filter(b => b.p === mark.p);
  const dist = b => Math.abs(b.x + b.w / 2 - mark.x) + Math.abs(b.y + b.h / 2 - mark.y);
  const h = bx.filter(b => b.x - tol <= mark.x && mark.x <= b.x + b.w + tol && b.y - tol <= mark.y && mark.y <= b.y + b.h + tol)
    .sort((a, b) => dist(a) - dist(b))[0];
  if (!h) return [[], -1];
  const row = bx.filter(b => Math.abs(b.y + b.h / 2 - h.y - h.h / 2) <= 3).sort((a, b) => a.x - b.x);
  return [row, row.indexOf(h)];
}

// One grade (1..5, 'NOB' or null) per trait row, top to bottom. A row is a 'NOB' label that isn't the promotion header's.
function mapTraits(geom) {
  const head = lbl(geom, 'Progressing');
  return lbl(geom, 'NOB').filter(l => !head.some(h => h.p === l.p && Math.abs(h.y - l.y) <= 4))
    .sort((a, b) => a.p - b.p || b.y - a.y)
    .map(r => {
      const marks = geom.marks.filter(m => m.p === r.p && Math.abs(m.y - r.y) <= 8);
      const [row, i] = marks.length === 1 ? rowOf(geom, marks[0]) : [[], -1];
      return row.length === 6 && i >= 0 ? (i === 0 ? 'NOB' : i) : null;
    });
}

function mapPromo(geom) {
  for (const h of lbl(geom, 'Progressing')) {
    const marks = geom.marks.filter(m => m.p === h.p && m.y > h.y - 50 && m.y < h.y - 3);
    if (marks.length === 1) {
      const [row, i] = rowOf(geom, marks[0]);
      return row.length === 6 && i >= 0 ? PROMO[i] : null;
    }
    if (marks.length) return null;
  }
  return null;
}

// The values under the first header line matching `head`, by block number: each value goes to the last header starting
// at most 5 columns to its right.
function headerRow(lines, head) {
  const j = lines.findIndex(l => head.test(l)), out = {};
  if (j < 0) return out;
  const cols = [...lines[j].matchAll(/(?<![\w/.])(\d{1,2})\.\s*(?=[A-Za-z(])/g)].map(m => [+m[1], m.index]);
  const next = lines.slice(j + 1).find(l => l.trim()) || '';
  for (const m of next.matchAll(/\S+(?: \S+)*/g)) {
    const owner = cols.filter(c => c[1] - 5 <= m.index).pop();
    if (owner) (out[owner[0]] ||= []).push(m[0]);
  }
  return out;
}

function fields(text, geom, period) {
  const t = text.replace(/\r/g, ''), lines = t.split('\n'), warn = new Set();
  if (!period.from) warn.add('period_missing');
  const rate = (headerRow(lines, /\bRate\b/)[2] || []).find(x => /^[A-Z]{1,4}\d?[A-Z]?$/.test(x)) || null;
  const rs = headerRow(lines, /Reporting Senior.*Grade/);
  const rsName = (rs[22] || []).join(' ').slice(0, 60), rsGrade = (rs[23] || []).join(' ').slice(0, 12);
  const occasion = OCCASIONS.find(([, rx]) => new RegExp(rx + String.raw`\s*"`).test(t))?.[0] || null;
  if (!rate) warn.add('rate_missing');
  if (!rsName) warn.add('rs_name_missing');
  if (!rsGrade) warn.add('rs_grade_missing');
  if (!occasion) warn.add('occasion_missing');

  let avg = null;
  const at = lines.findIndex(l => l.includes('Individual Trait Average'));
  for (const l of at < 0 ? [] : lines.slice(at + 1, at + 6)) {
    if (l.includes('COMMENTS ON PERFORMANCE')) break;
    const d = l.match(/^\s*(\d\.\d\d)\b/);
    if (d) { avg = +d[1]; break; }
  }
  let summary = null; // counts in PROMO order without NOB
  const sum = lines.find(l => /\d\d?\.\s*SUMMARY\b/.test(l));
  const nums = sum?.slice(sum.indexOf('SUMMARY') + 7).match(/(?<![\w.])\d+(?![\w.])/g);
  if (nums?.length === 5 && nums.every(n => n.length <= 4)) summary = nums.map(Number);
  else warn.add('summary_counts');

  let grades = [], promo = null;
  if (!geom.marks.length) warn.add('no_geometry');
  else {
    grades = mapTraits(geom);
    if (grades.length !== TRAITS.length) { warn.add('trait_rows'); grades = []; } // rows can't be matched to names
    else if (grades.includes(null)) warn.add('trait_marks');
    promo = mapPromo(geom);
    if (!promo) warn.add('promo_marks');
  }
  const n = promo && promo !== 'NOB' && summary ? summary[PROMO.indexOf(promo) - 1] : null;
  if (n === 0) warn.add('promo_summary');
  const total = n === null ? 0 : summary.reduce((a, b) => a + b, 0);

  if (avg === null) warn.add('trait_avg_missing');
  else if (grades.length && !grades.includes(null)) {
    const g = grades.filter(x => x !== 'NOB');
    // mean to 2 decimals, half up, in integers
    if (g.length && Math.floor((g.reduce((a, b) => a + b, 0) * 200 + g.length) / (2 * g.length)) !== Math.round(avg * 100)) warn.add('trait_avg_mismatch');
  }
  return {
    rate, occasion, promo, promo_n: total ? n : null, promo_total: total || null, trait_avg: avg,
    senior: [rsGrade, rsName].filter(Boolean).join(' ') || null,
    traits: TRAITS.map((name, i) => ({ name, grade: grades[i] ?? null })),
    warnings: [...warn],
  };
}

// -> {is, from, to, parsed}. parsed is null unless the text is a NAVPERS 1616/26 (a scan has no text). Never throws.
export async function readEval(pdfjs, bytes) {
  try {
    const { text, geom } = await scanPdf(pdfjs, bytes);
    const period = parseEval(text);
    const form = /EVALUATION\s+(?:REPORT\s+)?&\s*COUNSELING/i.test(text) && /1616\s*\/\s*26/.test(text);
    return { ...period, parsed: form ? fields(text, geom, period) : null };
  } catch {
    return { is: false, from: null, to: null, parsed: null };
  }
}
