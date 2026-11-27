// Reads a paragraph outline copied from the Claude app (its Copy button gives
// Markdown):
//
//   ## Introduction                 <- a paragraph and its label
//   - First point                   <- a bullet
//     - Supporting detail           <- a sub-bullet (2 spaces, 4 spaces or a tab per level)
//
// "**Introduction**" or "Paragraph 1: Introduction" on a line of its own also
// start a paragraph. A heading with no name gets one: Introduction, Body n,
// Conclusion. A "#" heading also gives the section's heading level in the
// paper: "#" or "##" is level 1, "###" level 2 ... up to 5; anything else is 0.
// Notes come back the way the editor stores them: one line per bullet, a
// leading tab per level of nesting.
//
// Kept free of the DOM so it can be tested on its own (tests/paraimport.test.js).
(function (root) {
  const HEAD = /^\s*(?:#{1,6}\s+(.*?)\s*#*\s*|\*\*([^*]+?)\*\*:?|__([^_]+?)__:?)\s*$/;
  const BULLET = /^([ \t]*)(?:[-*+•◦▪–]|\d{1,2}[.)])\s+(.*)$/;
  const PARA_N = /^(?:paragraph|para|¶)\s*\d+\s*[:.\-–—]?\s*/i;

  function clean(s) {
    return s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1")
      .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1$2").replace(/`([^`]*)`/g, "$1").trim();
  }
  const width = ws => ws.replace(/\t/g, "    ").length;
  function heading(line) {
    const m = line.match(HEAD);
    if (m) return clean(m[1] || m[2] || m[3] || "").replace(/[:.]$/, "").trim();
    // a plain "Paragraph 2: Body" line, as Claude often writes it
    if (/^\s*(?:paragraph|para)\s*\d+\b/i.test(line) && !BULLET.test(line)) return clean(line);
    return null;
  }

  // -> [{label, notes}], or null when the text holds no outline
  function parseParagraphs(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    // once an outline uses "#" headings, a line that is all bold is a point
    // under one of them, not a paragraph of its own
    const hashed = lines.some(l => /^\s*#{1,6}\s+\S/.test(l));
    const out = [];
    let cur = null;
    for (const line of lines) {
      if (!line.trim() || /^\s*(?:---+|\*\*\*+)\s*$/.test(line)) continue;
      const h = hashed && !/^\s*#/.test(line) && !/^\s*(?:paragraph|para)\s*\d+\b/i.test(line) ? null : heading(line);
      if (h !== null) { cur = { label: h, notes: [], lvl: (line.match(/^\s*(#+)/) || ["", ""])[1].length }; out.push(cur); continue; }
      if (!cur) continue;                                  // chatter before the first heading
      const b = line.match(BULLET);
      if (b) {
        cur.notes.push({ w: width(b[1]), text: clean(b[2]) });
      } else {
        cur.notes.push({ w: null, text: clean(line) });    // a plain line is a top-level bullet
      }
    }
    if (!out.length) return null;
    // each paragraph's shallowest bullet is level 0; one level of nesting is the
    // smallest step in from there anywhere in the outline
    const ws = p => p.notes.map(n => n.w).filter(w => w !== null);
    out.forEach(p => { p.lo = ws(p).length ? Math.min(...ws(p)) : 0; });
    const steps = out.flatMap(p => ws(p).map(w => w - p.lo)).filter(w => w > 0);
    const unit = steps.length ? Math.min(...steps) : 1;
    return out.map((p, i) => {
      const lvl = w => w === null ? 0 : Math.min(3, Math.round((w - p.lo) / unit));
      let label = p.label.replace(PARA_N, "").trim();
      if (!label) label = i === 0 ? "Introduction" : (i === out.length - 1 && out.length > 2 ? "Conclusion" : "Body " + i);
      return { label, notes: p.notes.map(n => "\t".repeat(lvl(n.w)) + n.text).join("\n"), level: p.lvl ? Math.min(5, Math.max(1, p.lvl - 1)) : 0 };
    });
  }

  const api = { parseParagraphs };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.paraImport = api;
})(this);
