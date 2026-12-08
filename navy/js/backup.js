// Backup / restore as one .zip: data.json + the tracker's PDFs at the same paths. Uses the vendored JSZip (window.JSZip).
import { sanitize, trackedPaths, keepFiles } from './schema.js';

const MAX_ZIP = 1e9, MAX_ENTRIES = 5000, MAX_PDF = 50e6, MAX_JSON = 50e6;

export async function exportZip(store, data) {
  const zip = new window.JSZip();
  zip.file('data.json', JSON.stringify(data, null, 1));
  for (const p of trackedPaths(data)) {
    const b = await store.getFile(p);
    if (b) zip.file(p, b);
  }
  zip.file('README.txt', 'Navy Reserve tracker backup. Restore it with the "Restore" button. Contains personal records: keep it private.\n');
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

const size = f => f?._data?.uncompressedSize ?? 0; // JSZip's declared size; checked again after unpacking

// -> {data, files: [[path, blob]], skipped}. Throws if this isn't a tracker backup. Only real PDFs at tracker paths are
// taken, and data references to files that aren't in the backup are dropped.
export async function readZip(file) {
  if (file.size > MAX_ZIP) throw new Error('That file is too large to be a tracker backup.');
  const zip = await window.JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter(f => !f.dir);
  if (entries.length > MAX_ENTRIES) throw new Error('Too many files in that zip to be a tracker backup.');
  const dj = zip.file('data.json');
  if (!dj || size(dj) > MAX_JSON) throw new Error('Not a tracker backup (no usable data.json).');
  const text = await dj.async('string');
  if (text.length > MAX_JSON) throw new Error('Not a tracker backup (data.json is too large).');
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('Not a tracker backup (data.json is damaged).'); }
  if (!Array.isArray(raw?.duty) || !Array.isArray(raw?.orders)) throw new Error('data.json is not tracker data.');
  const data = sanitize(raw);
  const want = new Set(trackedPaths(data)); // only files the data refers to (all at valid tracker paths)
  const files = [];
  let skipped = 0;
  for (const f of entries) {
    if (f.name === 'data.json' || f.name === 'README.txt') continue;
    if (!want.has(f.name) || size(f) > MAX_PDF) { skipped++; continue; }
    const b = await f.async('blob');
    if (b.size > MAX_PDF || (await b.slice(0, 5).text()) !== '%PDF-') { skipped++; continue; }
    files.push([f.name, new Blob([b], { type: 'application/pdf' })]);
  }
  keepFiles(data, new Set(files.map(([p]) => p)));
  return { data, files, skipped };
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
