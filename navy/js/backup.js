// Backup / restore as one .zip: data.json + every stored PDF at the same paths. Uses the vendored JSZip (window.JSZip).
export async function exportZip(store, data) {
  const zip = new window.JSZip();
  zip.file('data.json', JSON.stringify(data, null, 1));
  for (const p of await store.listFiles()) {
    const b = await store.getFile(p);
    if (b) zip.file(p, b);
  }
  zip.file('README.txt', 'Navy Reserve tracker backup. Restore it with the "Restore" button. Contains personal records: keep it private.\n');
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

// -> {data, files: [[path, blob]]}; throws if this isn't a tracker backup
export async function readZip(file) {
  const zip = await window.JSZip.loadAsync(file);
  const dj = zip.file('data.json');
  if (!dj) throw new Error('Not a tracker backup (no data.json).');
  const data = JSON.parse(await dj.async('string'));
  if (!data || typeof data !== 'object' || !Array.isArray(data.duty) || !Array.isArray(data.orders)) throw new Error('data.json is not tracker data.');
  const files = [];
  for (const [p, f] of Object.entries(zip.files)) {
    if (f.dir || !/^(LES|Orders|Evals)\//.test(p) || p.includes('..')) continue;
    files.push([p, await f.async('blob')]);
  }
  return { data, files };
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
