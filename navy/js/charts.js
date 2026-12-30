// The three charts (vendored Chart.js, window.Chart): cumulative points, points per year, GI Bill tier path.
import { fmtDay } from './ui.js';

const C = { cyan: '#3de1ff', violet: '#8b5cf6', amber: '#ffb02e', crimson: '#e0233e', silver: '#aab4c4', teal: '#22d3a6', pink: '#ff5fa2' };
const MONO = "'JetBrains Mono', monospace";
const GI_FLOOR = 40; // y-axis bottom band = 'Not eligible' (the benefit starts at 50%)
const GRID = 'rgba(139,92,246,.12)';
const live = {};
let themed = false;

function theme(Chart) {
  if (themed) return;
  themed = true;
  const D = Chart.defaults;
  D.color = '#8d99b3';
  D.font.family = MONO;
  D.font.size = 11;
  D.borderColor = 'rgba(139,92,246,.14)';
  D.maintainAspectRatio = false;
  D.animation = false;
  D.plugins.legend.labels.boxWidth = 10;
  Object.assign(D.plugins.tooltip, { backgroundColor: 'rgba(11,14,20,.95)', borderColor: 'rgba(61,225,255,.5)', borderWidth: 1 });
  D.plugins.tooltip.titleFont = { family: MONO };
  Object.assign(D.elements.line, { borderJoinStyle: 'round', borderCapStyle: 'round', tension: 0.4, cubicInterpolationMode: 'monotone', borderWidth: 2 });
  Object.assign(D.elements.point, { radius: 0, hoverRadius: 4 });
  Chart.register({ // neon glow behind line datasets
    id: 'glow',
    beforeDatasetDraw(chart, args) {
      const ds = chart.data.datasets[args.index];
      if (chart.config.type === 'line' || ds.type === 'line') { chart.ctx.save(); chart.ctx.shadowColor = ds.borderColor; chart.ctx.shadowBlur = 14; }
    },
    afterDatasetDraw(chart, args) {
      const ds = chart.data.datasets[args.index];
      if (chart.config.type === 'line' || ds.type === 'line') chart.ctx.restore();
    },
  });
}

// Legend clicks (hidden series) are remembered per chart in this browser.
function mk(id, cfg) {
  const el = document.getElementById(id);
  if (!el) return;
  const key = 'navy-hidden-' + id;
  let hid = [];
  try { hid = JSON.parse(localStorage.getItem(key)) || []; } catch { hid = []; }
  for (const d of cfg.data.datasets) if (hid.includes(d.label)) d.hidden = true;
  cfg.options.plugins.legend = {
    onClick(e, item, legend) {
      window.Chart.defaults.plugins.legend.onClick.call(this, e, item, legend);
      const ch = legend.chart;
      try { localStorage.setItem(key, JSON.stringify(ch.data.datasets.filter((d, i) => !ch.isDatasetVisible(i)).map(d => d.label))); } catch { /* private mode */ }
    },
  };
  live[id] = new window.Chart(el, cfg);
}

function vline(ch, px, color) {
  const c = ch.ctx, y = ch.scales.y;
  c.strokeStyle = c.fillStyle = color;
  c.lineWidth = 1;
  c.setLineDash([4, 3]);
  c.beginPath(); c.moveTo(px, y.top); c.lineTo(px, y.bottom); c.stroke();
  c.setLineDash([]);
}

// Dashed "Today" line placed proportionally within the current service year (options.plugins.todayLine = [{from,to}]).
const todayLine = {
  id: 'todayLine',
  afterDatasetsDraw(ch) {
    const rows = ch.options.plugins.todayLine;
    if (!rows?.length) return;
    const t = new Date(), s = ch.scales.x, at = d => new Date(d + 'T00:00:00');
    const i = rows.findIndex(r => t >= at(r.from) && t < at(r.to));
    if (i < 0) return;
    const f = (t - at(rows[i].from)) / (at(rows[i].to) - at(rows[i].from));
    const p0 = s.getPixelForValue(i), p1 = i + 1 < rows.length ? s.getPixelForValue(i + 1) : p0 + (p0 - s.getPixelForValue(i - 1));
    const px = Math.round(p0 + f * (p1 - p0)) + 0.5, c = ch.ctx;
    c.save();
    c.font = `11px ${MONO}`;
    vline(ch, px, C.amber);
    c.textAlign = px > s.right - 50 ? 'right' : 'left';
    c.fillText('Today', px + (c.textAlign === 'right' ? -4 : 4), ch.scales.y.top + 10);
    c.restore();
  },
};

// Vertical markers and the college band on the GI tier path.
const markers = {
  id: 'markers',
  beforeDatasetsDraw(ch) {
    const cb = ch.options.plugins.collegeBand;
    if (!cb) return;
    const s = ch.scales.x, y = ch.scales.y;
    const a = Math.max(s.left, s.getPixelForValue(cb[0])), b = Math.min(s.right, s.getPixelForValue(cb[1]));
    ch.ctx.save();
    ch.ctx.fillStyle = 'rgba(255,95,162,.14)';
    ch.ctx.fillRect(a, y.top, b - a, y.bottom - y.top);
    ch.ctx.restore();
  },
  afterDatasetsDraw(ch) {
    const s = ch.scales.x, y = ch.scales.y, c = ch.ctx;
    c.save();
    c.font = `11px ${MONO}`;
    let nb = 0; // 'bottom' markers stack up from the axis so they don't collide with the labels along the top
    (ch.options.plugins.markers || []).forEach(({ x, label, color, bottom }, i) => {
      const px = Math.round(s.getPixelForValue(x)) + 0.5;
      vline(ch, px, color);
      c.textAlign = px > s.right - 190 ? 'right' : 'left';
      c.fillText(label, px + (c.textAlign === 'right' ? -5 : 5), bottom ? y.bottom - 6 - nb++ * 17 : y.top + 12 + i * 14);
    });
    c.restore();
  },
};

const yrTicks = (nums, star, rows) => ({
  maxRotation: 0, autoSkip: false,
  callback(v) {
    const n = nums[v], thin = this.chart.width / nums.length < 50;
    if (n === undefined || (thin && ![1, 3, 5, 7, 10, 13, 15, 18, 20].includes(n))) return '';
    const lbl = `Yr ${n}${star?.[v] ? '*' : ''}`;
    return rows?.[v] ? [lbl, `'${rows[v].from_date.slice(2, 4)}–'${rows[v].to_date.slice(2, 4)}`] : lbl;
  },
});
const yrTitle = (rows, svcYear) => items => {
  const r = rows[items[0].dataIndex];
  return r ? `Year ${svcYear(r)} · ${fmtDay(r.from_date)} – ${fmtDay(r.to_date)}` : '';
};

function drawPoints(calc, svcYear) {
  const all = calc.years, yrs = all.filter(y => !y.in_progress), pr = calc.proj.rows;
  const crow = [...yrs, ...pr], labels = crow.map(r => r.label);
  let run = 0;
  const actual = yrs.map(y => (run += y.total)), pend = all.find(y => y.in_progress), pad = new Array(Math.max(0, yrs.length - 1)).fill(null);
  mk('cum', {
    type: 'bar',
    data: { labels, datasets: [
      { type: 'bar', label: 'Actual (cumulative)', data: pend ? [...actual, run + pend.total] : actual, backgroundColor: C.cyan + '99', borderColor: C.cyan, borderWidth: 1 },
      { type: 'line', label: 'Projected (minimum participation + orders)', data: [...pad, run, ...pr.map(r => r.cum)], borderColor: C.amber, borderDash: [6, 4], tension: 0.1 },
      { type: 'line', label: 'Minimum (50/yr)', data: labels.map((_, i) => 50 * (i + 1)), borderColor: C.crimson, borderWidth: 1, borderDash: [2, 3] },
    ] },
    options: {
      scales: { x: { grid: { display: false }, title: { display: true, text: 'Service year' }, ticks: yrTicks(crow.map(svcYear)) }, y: { beginAtZero: true, grid: { color: GRID } } },
      plugins: { todayLine: crow.map(r => ({ from: r.from_date, to: r.to_date })), tooltip: { callbacks: { title: yrTitle(crow, svcYear) } } },
      interaction: { mode: 'index', intersect: false },
    },
    plugins: [todayLine],
  });
  const ds = (label, k, col) => ({ label, data: all.map(y => y[k]), backgroundColor: col + 'bb', borderColor: col, borderWidth: 1 });
  mk('per', {
    type: 'bar',
    data: { labels: all.map(y => y.label + (y.in_progress ? '*' : '')), datasets: [
      ds('Drills / courses', 'drills', C.cyan), ds('Membership', 'membership', C.violet), ds('AT/ADT', 'at_adt', C.amber), ds('Active duty', 'active', C.crimson),
    ] },
    options: {
      scales: {
        x: { stacked: true, grid: { display: false }, title: { display: true, text: 'Service year' }, ticks: yrTicks(all.map(svcYear), all.map(y => y.in_progress), all) },
        y: { stacked: true, grid: { color: GRID } },
      },
      plugins: { tooltip: { callbacks: { title: yrTitle(all, svcYear) } } },
      interaction: { mode: 'index', intersect: false },
    },
  });
}

const isoMs = s => Date.parse(s + 'T00:00:00Z'), msIso = t => new Date(t).toISOString().slice(0, 10);
const pct = p => (p ? p + '%' : 'Not eligible yet');

// Actual and scheduled GI Bill tier over time, with milestones and the college band.
function drawPath(gi, firstYear) {
  const tl = gi.timeline;
  if (!tl) return;
  const ms = Object.fromEntries(tl.milestones.map(m => [m.key, m])), pj = isoMs(tl.actual_end), todayMs = isoMs(tl.today);
  const act = tl.points.filter(p => p[0] <= tl.actual_end); // actual + scheduled orders only; no projection
  const col = gi.college, xmin = Date.UTC(firstYear || +tl.start.slice(0, 4), 0, 1), xmax = col ? isoMs(col.end) + 30 * 864e5 : isoMs(tl.end);
  if (act.length) act.push([msIso(xmax), ...act.at(-1).slice(1)]); // flat at the last value to the axis end
  const pts = k => act.map(p => ({ x: isoMs(p[0]), y: p[k] || GI_FLOOR, r: p[k], b: p[1], t: p[2] }));
  const marks = [{ x: todayMs, label: 'Today', color: C.cyan }];
  if (pj > todayMs) marks.push({ x: pj, label: `After ${gi.upcoming.join(', ') || 'scheduled orders'}`, color: C.amber });
  for (const m of tl.milestones.filter(m => !m.projected).sort((a, b) => (a.date || '9').localeCompare(b.date || '9'))) {
    if (!m.date || (ms.elst.date && m.date === ms.elst.date && (m.key === 70 || m.key === 80))) continue;
    marks.push({ x: isoMs(m.date), color: m.key === 'elst' ? C.violet : C.teal, label: m.key === 'elst' ? `ELST counts → ${m.pct}% · ${fmtDay(m.date)}` : `${m.key}% · ${fmtDay(m.date)}` });
  }
  if (col) {
    marks.push({ x: isoMs(col.hs_grad), label: 'HS grad', color: C.pink, bottom: true }, { x: isoMs(col.start), label: 'College', color: C.pink, bottom: true },
      { x: isoMs(col.end), label: 'Grad', color: C.pink, bottom: true });
  }
  mk('path', {
    type: 'line',
    data: { datasets: [
      { label: 'Without ELST add-back', data: pts(4), borderColor: C.silver, stepped: true, borderDash: [5, 4], pointRadius: 0 },
      { label: `With your ${gi.now.training_days} ELST days`, data: pts(3), borderColor: C.violet, stepped: true, pointRadius: 0, fill: { target: 0, above: C.violet + '33', below: 'transparent' } },
    ] },
    options: {
      parsing: false,
      scales: {
        x: {
          type: 'linear', min: xmin, max: xmax, grid: { display: false },
          afterBuildTicks(sc) {
            const t = [];
            for (let y = new Date(xmin).getUTCFullYear(); Date.UTC(y, 0, 1) <= xmax; y++) t.push({ value: Date.UTC(y, 0, 1) });
            sc.ticks = t;
          },
          ticks: { maxRotation: 0, autoSkip: true, padding: 8, callback: v => String(new Date(v).getUTCFullYear()) },
        },
        y: { min: GI_FLOOR, max: 105, ticks: { stepSize: 10, callback: v => (v === GI_FLOOR ? 'Not eligible' : v > 100 ? '' : v + '%') }, grid: { color: GRID } },
      },
      plugins: {
        markers: marks.filter(m => m.x <= xmax && m.x >= xmin), collegeBand: col ? [isoMs(col.start), isoMs(col.end)] : null,
        tooltip: { callbacks: { title: i => fmtDay(msIso(i[0].raw.x)), label: c => ` ${c.dataset.label}: ${pct(c.raw.r)}`, afterBody: i => `Base ${i[0].raw.b} days · training ${i[0].raw.t}` } },
      },
      interaction: { mode: 'index', intersect: false },
    },
    plugins: [markers],
  });
}

export function drawCharts(calc, firstYear, svcYear) {
  for (const k of Object.keys(live)) { live[k].destroy(); delete live[k]; }
  if (!window.Chart) return;
  theme(window.Chart);
  if (calc.years.length) drawPoints(calc, svcYear);
  drawPath(calc.gi, firstYear);
}
