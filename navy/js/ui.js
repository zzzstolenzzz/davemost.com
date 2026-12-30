// Small page helpers: escaping, formatting, themed dialogs and the sortable/filterable table.
import { fmt } from './dates.js';

export const $ = s => document.querySelector(s);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n, d = 0) => (n === null || n === undefined || n === '' ? '—'
  : (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const money2 = n => money(n, 2);
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtMon = s => (s ? MON[+s.slice(5, 7) - 1] + ' ' + s.slice(0, 4) : '—');
export const fmtDay = s => fmt(s) || '—';
export const ni = (txt = 'needs info') => `<span class="ni">${txt}</span>`;

// A themed modal dialog, removed again when it closes. A backdrop click closes it only if the press started there too.
export function modal(html, { dismiss = true, id = '' } = {}) {
  const d = document.createElement('dialog');
  d.className = 'dlg';
  if (id) d.id = id;
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  let down = null;
  d.addEventListener('mousedown', e => { down = e.target; });
  d.addEventListener('click', e => { if (dismiss && e.target === d && down === d) d.close(); });
  d.showModal();
  popToast();
  return d;
}

// The toast is a popover so that it shows above an open dialog: re-showing it puts it on top.
export function popToast() {
  const t = $('#toast');
  if (!t.showPopover || !t.textContent) return;
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover();
}

// Form fields: [name, label, type, options?, attributes?]. Options: values, [value, label] pairs or {g: group, items: pairs}.
export function fieldsHtml(fields, v, hints = {}) {
  const opt = (x, cur) => { const [val, lbl] = Array.isArray(x) ? x : [x, x]; return `<option value="${esc(val)}" ${String(val) === String(cur) ? 'selected' : ''}>${esc(lbl)}</option>`; };
  return fields.map(([n, l, t, o, attrs = '']) => {
    const lbl = l + (hints[n] ? ' ' + hints[n] : '');
    if (t === 'select') return `<label>${lbl}<select name="${n}">${o.map(x => (x.g ? `<optgroup label="${esc(x.g)}">${x.items.map(i => opt(i, v[n] ?? '')).join('')}</optgroup>` : opt(x, v[n] ?? ''))).join('')}</select></label>`;
    if (t === 'check') return `<label class="chk"><input type="checkbox" name="${n}" ${v[n] ? 'checked' : ''}>${lbl}</label>`;
    const extra = t === 'date' ? 'min="1940-01-01" max="2100-12-31"' : t === 'number' && !attrs.includes('step=') ? 'step="any"' : '';
    return `<label>${lbl}<input name="${n}" type="${t}" ${extra} ${attrs} value="${esc(v[n] ?? '')}"></label>`;
  }).join('');
}

// Sortable + filterable table. cols: [{h, v: row -> sort value, t?: row -> filter text, filter?: 'select', fv?: row -> option}].
// `state` {sort, dir, f} is owned by the caller so filters survive a re-render.
export function dataTable(tbl, cols, rows, row, state) {
  tbl.innerHTML = '<thead><tr>' + cols.map((c, j) => `<th class="srt" data-j="${j}">${c.h}<span class="ar"></span></th>`).join('') +
    '</tr><tr class="frow">' + cols.map((c, j) => `<th>${c.filter === 'select' ? `<select data-j="${j}" aria-label="Filter ${c.h}"><option value="">All</option></select>` : `<input data-j="${j}" size="1" aria-label="Filter ${c.h || 'actions'}">`}</th>`).join('') +
    '</tr></thead><tbody></tbody>';
  const body = tbl.querySelector('tbody'), ars = tbl.querySelectorAll('.ar');
  const cmp = (a, b) => String(a ?? '').toLowerCase().localeCompare(String(b ?? '').toLowerCase());
  const fval = (c, r) => String(c.fv ? c.fv(r) : c.t ? c.t(r) : c.v(r) ?? '');
  const match = (c, r, q) => (c.filter === 'select' ? fval(c, r).toLowerCase() === q : String(c.t ? c.t(r) : c.v(r) ?? '').toLowerCase().includes(q));
  const draw = () => {
    const fs = state.f.map(s => (s || '').trim().toLowerCase());
    const view = rows.filter(r => cols.every((c, j) => !fs[j] || match(c, r, fs[j])));
    const c = cols[state.sort];
    view.sort((a, b) => state.dir * cmp(c.v(a), c.v(b)));
    ars.forEach((a, j) => { a.textContent = j === state.sort ? (state.dir > 0 ? '▲' : '▼') : ''; });
    body.innerHTML = view.map(row).join('') || `<tr><td colspan="${cols.length}" class="note">${rows.length ? 'Nothing matches.' : 'Nothing logged yet.'}</td></tr>`;
  };
  for (const el of tbl.querySelectorAll('.frow select, .frow input')) {
    const j = +el.dataset.j;
    if (el.tagName === 'SELECT') {
      const vals = [...new Set(rows.map(r => fval(cols[j], r)))].filter(Boolean).sort();
      el.innerHTML = '<option value="">All</option>' + vals.map(v => `<option>${esc(v)}</option>`).join('');
      if (!vals.includes(state.f[j])) state.f[j] = '';
    }
    el.value = state.f[j] || '';
    el.addEventListener('input', () => { state.f[j] = el.value; draw(); });
  }
  tbl.onclick = e => {
    const th = e.target.closest('th.srt');
    if (!th) return;
    const j = +th.dataset.j;
    state.dir = j === state.sort ? -state.dir : j === 0 ? -1 : 1;
    state.sort = j;
    draw();
  };
  draw();
}
