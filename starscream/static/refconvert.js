// An APA 7 reference rewritten as Chicago author-date, for a paper whose style
// is switched in the launcher. Works on the stored reference HTML (<i> marks
// the italics) and handles journal articles, books and book chapters; for
// anything else only the author and date are rearranged. Text that does not
// look like APA comes back unchanged.
//
//   Piazza, J. A. (2017). Repression and terrorism. <i>Terrorism and Political
//   Violence</i>, <i>29</i>(1), 102–118. https://doi.org/...
//   ->
//   Piazza, J. A. 2017. “Repression and Terrorism.” <i>Terrorism and Political
//   Violence</i> 29 (1): 102–118. https://doi.org/...
//
// Kept free of the DOM so it can be tested on its own (tests/refconvert.test.js).
(function (root) {
  const HEAD = /^\s*(.+?)\s+\((\d{4}[a-z]?|n\.d\.)(?:,[^)]*)?\)\.\s+(.*)$/s;
  const INITIALS = /^(?:[A-Z][a-z]?\.[\s-]?)+$/;
  const MINOR = /^(a|an|the|and|but|or|for|nor|on|at|to|by|of|in|up|as|via|vs\.?|per)$/i;

  function authors(s) {
    const t = s.replace(/&amp;/g, "&").replace(/,?\s*&\s*/g, ", ").replace(/\.\.\.\s*/g, "")
      .split(/,\s*/).map(x => x.trim()).filter(Boolean);
    const people = [];
    for (let i = 0; i < t.length; i++) {
      if (t[i + 1] && INITIALS.test(t[i + 1])) { people.push({ last: t[i], init: t[i + 1] }); i++; }
      else people.push({ last: t[i], init: "" });       // a group author
    }
    const name = (p, first) => !p.init ? p.last : first ? p.last + ", " + p.init : p.init + " " + p.last;
    const n = people.map((p, i) => name(p, i === 0));
    const out = n.length < 2 ? n[0] || "" : n.length === 2 ? n[0] + ", and " + n[1]
      : n.slice(0, -1).join(", ") + ", and " + n[n.length - 1];
    return out.replace(/\.$/, "");
  }

  // sentence case to headline case; words already capitalised (names,
  // acronyms) are left as they are
  function titleCase(s) {
    const words = s.split(/(\s+)/);
    const real = words.map((w, i) => i % 2 === 0 && w);
    const idx = real.map((w, i) => w ? i : -1).filter(i => i >= 0);
    const firstI = idx[0], lastI = idx[idx.length - 1];
    let afterColon = false;
    return words.map((w, i) => {
      if (i % 2) return w;
      const lead = i === firstI || i === lastI || afterColon;
      afterColon = /[:?!]$/.test(w) || /^[—]$/.test(w);
      return w.split("-").map((part, j) => {
        const m = part.match(/^([^\p{L}]*)(\p{L})(.*)$/u);
        if (!m) return part;
        if (!(lead && j === 0) && MINOR.test(part.replace(/[^\p{L}.]/gu, ""))) return part;
        return m[1] + m[2].toUpperCase() + m[3];
      }).join("-");
    }).join("");
  }
  const endsMark = s => /[?!]$/.test(s);
  const quoted = t => "“" + titleCase(t) + (endsMark(t) ? "" : ".") + "”";

  function apaToChicago(html) {
    const m = String(html || "").match(HEAD);
    if (!m) return html;
    const who = authors(m[1]), year = m[2], rest = m[3].trim();
    const lead = who + ". " + year.replace(/\.$/, "") + ". ";
    let r;
    // journal article: Title. <i>Journal</i>, <i>vol</i>(issue), pages. doi
    if ((r = rest.match(/^(.+?[.?!])\s+<i>([^<]+)<\/i>,\s*<i>(\d+)<\/i>(?:\(([^)]+)\))?(?:,\s*([^.]+?))?\.\s*(.*)$/s))) {
      const title = r[1].replace(/\.$/, "");
      return lead + quoted(title) + " <i>" + r[2] + "</i> " + r[3] + (r[4] ? " (" + r[4] + ")" : "") +
        (r[5] ? ": " + r[5] : "") + "." + (r[6] ? " " + r[6].trim() : "");
    }
    // chapter: Title. In E. Editor (Ed.), <i>Book</i> (pp. 1–20). Publisher.
    if ((r = rest.match(/^(.+?[.?!])\s+In\s+(.+?)\s+\(Eds?\.\),\s*<i>([^<]+)<\/i>(?:\s*\(([^)]*)\))?\.\s*(.*)$/s))) {
      const title = r[1].replace(/\.$/, ""), pp = (r[4] || "").replace(/^.*?pp?\.\s*/, "");
      return lead + quoted(title) + " In <i>" + titleCase(r[3]) + "</i>, edited by " +
        r[2].replace(/&amp;|&/g, "and") + (pp ? ", " + pp : "") + "." + (r[5] ? " " + r[5].trim() : "");
    }
    // book: <i>Title</i> (8th ed.). Publisher.
    if ((r = rest.match(/^<i>([^<]+)<\/i>\s*(?:\(([^)]+)\))?\.\s*(.*)$/s))) {
      return lead + "<i>" + titleCase(r[1].replace(/\.$/, "")) + "</i>." + (r[2] ? " " + r[2].replace(/\.?$/, ".") : "") +
        (r[3] ? " " + r[3].trim() : "");
    }
    return lead + rest;
  }

  const api = { apaToChicago, titleCase };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.refConvert = api;
})(this);
