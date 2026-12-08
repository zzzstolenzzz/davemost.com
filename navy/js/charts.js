// Points charts (vendored Chart.js, window.Chart).
let charts = [];
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

export function drawCharts(C) {
  for (const c of charts) c.destroy();
  charts = [];
  const Chart = window.Chart;
  const cum = document.getElementById('cum'), per = document.getElementById('per');
  if (!Chart || !cum || !per || !C.years.length) return;
  const ink = css('--muted') || '#9fb0c8', grid = css('--line') || '#24354f', acc = css('--accent') || '#5aa9ff', good = css('--good') || '#3ecf8e', bad = css('--bad') || '#ff6b6b', proj = css('--proj') || '#c9a227';
  Chart.defaults.color = ink;
  Chart.defaults.borderColor = grid;
  Chart.defaults.font.family = css('--font') || 'system-ui';

  // cumulative: finalized years, then the projection (which starts with any in-progress year)
  const done = C.years.filter(y => !y.in_progress);
  let run = 0;
  const actual = done.map(y => (run += y.total));
  const labels = [...done.map(y => y.label), ...C.proj.rows.map(r => r.label)];
  const projData = [...done.map((_, i) => (i === done.length - 1 ? actual[i] : null)), ...C.proj.rows.map(r => r.cum)];
  charts.push(new Chart(cum, {
    type: 'line',
    data: { labels, datasets: [
      { label: 'Points', data: actual, borderColor: acc, backgroundColor: acc, tension: 0.2, pointRadius: 3 },
      { label: 'Projected', data: projData, borderColor: proj, backgroundColor: proj, borderDash: [6, 4], tension: 0.2, pointRadius: 2, spanGaps: false },
    ] },
    options: { maintainAspectRatio: false, animation: false, plugins: { legend: { display: true } }, scales: { y: { beginAtZero: true } } },
  }));

  charts.push(new Chart(per, {
    type: 'bar',
    data: { labels: C.years.map(y => y.label), datasets: [
      { label: 'Points', data: C.years.map(y => y.total), backgroundColor: C.years.map(y => (y.in_progress ? proj : y.good ? good : bad)) },
      { type: 'line', label: 'Good year (50)', data: C.years.map(() => 50), borderColor: ink, borderDash: [4, 4], pointRadius: 0 },
    ] },
    options: { maintainAspectRatio: false, animation: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } },
  }));
}
