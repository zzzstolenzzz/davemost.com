// PDF -> layout text, like `pdftotext -layout`: text pieces are grouped into lines by their y position and placed at a
// character column from their x position, so wide gaps between columns become runs of spaces (the parsers split on 5+).
// `pdfjs` is the pdf.js module (browser: vendor/pdfjs; tests: pdfjs-dist). Runs entirely locally.

// Hardening: no eval in pdf.js (isEvalSupported: false), fonts are never loaded into the page, and only the first
// MAX_PAGES pages are read (an LES or a set of orders is a few pages; a huge PDF can't stall the tab).
export const MAX_PAGES = 30;

export async function layoutText(pdfjs, bytes) {
  const task = pdfjs.getDocument({
    data: bytes, isEvalSupported: false, verbosity: 0, disableFontFace: true, useSystemFonts: false, enableXfa: false,
    disableAutoFetch: true, disableStream: true,
  });
  const pages = [];
  try {
    const doc = await task.promise;
    for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      pages.push(pageLayout(tc.items.filter(it => typeof it.str === 'string')));
    }
  } finally {
    await task.destroy();
  }
  return pages.join('\n\f');
}

export function pageLayout(items) {
  const pieces = items.filter(it => it.str.trim()).map(it => ({
    x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.transform[3]) || it.height || 10, s: it.str,
  }));
  if (!pieces.length) return '';
  // character width: median of width / length over the page's pieces
  const cws = pieces.filter(p => p.s.length && p.w > 0).map(p => p.w / p.s.length).sort((a, b) => a - b);
  const cw = cws.length ? cws[Math.floor(cws.length / 2)] : 5;
  // group into lines: same baseline within 40% of the text height
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const p of pieces) {
    const ln = lines.find(l => Math.abs(l.y - p.y) <= Math.max(2, 0.4 * Math.min(l.h, p.h)));
    if (ln) ln.items.push(p); else lines.push({ y: p.y, h: p.h, items: [p] });
  }
  lines.sort((a, b) => b.y - a.y);
  const minX = Math.min(...pieces.map(p => p.x));
  return lines.map(l => {
    let out = '', prevEnd = null;
    for (const p of l.items.sort((a, b) => a.x - b.x)) {
      const col = Math.round((p.x - minX) / cw);
      if (prevEnd !== null && p.x - prevEnd < 0.3 * cw) out += ''; // touching pieces: same word
      else if (out.length && col <= out.length) out += out.endsWith(' ') || p.s.startsWith(' ') ? '' : ' ';
      else out = out.padEnd(col, ' ');
      out += p.s;
      prevEnd = p.x + p.w;
    }
    return out.replace(/\s+$/, '');
  }).join('\n');
}
