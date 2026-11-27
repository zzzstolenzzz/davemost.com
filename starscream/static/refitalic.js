// Puts the italics into a reference pasted as plain text. Kept free of the DOM
// so it can be tested on its own (tests/refitalic.test.js).
//
// APA 7:   journal article -> journal name and volume  ("Survival, 64")
//          book or report  -> its title
//          chapter          -> the book title after "In ... (Ed.),"
// Chicago: journal article -> journal name, after the quoted article title
//          book             -> its title
// Anything it cannot place comes back unchanged (escaped), never guessed at.
(function (root) {
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const wrap = (t, a, b) => esc(t.slice(0, a)) + "<i>" + esc(t.slice(a, b)) + "</i>" + esc(t.slice(b));

  function apa(t) {
    const y = t.match(/\(\s*(?:\d{4}[a-z]?|n\.\s*d\.)[^)]*\)\.\s+/i);
    if (!y) return null;
    const from = y.index + y[0].length;
    const rest = t.slice(from);
    // chapter: In A. Editor (Ed.), Book title (pp. 1-20). Publisher.
    const ch = rest.match(/[.?!]\s+In\s.*?\(Eds?\.\),\s+/);
    if (ch) {
      const s = from + ch.index + ch[0].length;
      // the title ends at its "(pp. 1-20)" or "(2nd ed., pp. 1-20)", else its full stop
      const e = t.slice(s).search(/\s+\((?:[^()]*?,\s*)?pp?\.|\s+\([^()]*\bed\.|\.\s|\.$/);
      return e > 0 ? wrap(t, s, s + e) : null;
    }
    // journal: the first "Name, 12" that follows the end of the article title
    const j = rest.match(/[.?!]\s+([^.?!]+?,\s*\d+)(?=\s*[(,.]|\s*$)/);
    if (j) {
      const s = from + j.index + j[0].length - j[1].length;
      return wrap(t, s, s + j[1].length);
    }
    // book or report: the title, up to its closing full stop - but not an
    // "(8th ed.)" or "(Vol. 2)" after it, which APA sets in roman
    const e = rest.search(/\.(\s|$)/);
    if (e <= 0) return null;
    const after = rest.slice(0, e).match(/\s*\([^()]*\)$/);
    return wrap(t, from, from + e - (after ? after[0].length : 0));
  }

  function chicago(t) {
    // journal: "Article Title." Journal Name 12 (3): 45-67.
    const q = t.match(/[”"]\s+/);
    if (q) {
      const s = q.index + q[0].length;
      const j = t.slice(s).match(/^(.+?),?\s+\d+(?=\s*[(,:]|\s*$)/);
      if (j) return wrap(t, s, s + j[1].replace(/,$/, "").length);
      return null;
    }
    // book: Author. 1991. Book Title. Place: Publisher.
    const y = t.match(/\b(?:1[6-9]|20)\d\d[a-z]?\.\s+/);
    if (!y) return null;
    const s = y.index + y[0].length;
    const e = t.slice(s).search(/\.(\s|$)/);
    return e > 0 ? wrap(t, s, s + e) : null;
  }

  function autoItalic(text, isApa) {
    const t = String(text || "").replace(/\s+/g, " ").trim();
    return (isApa ? apa(t) : chicago(t)) || esc(t);
  }

  const api = { autoItalic };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.refItalic = api;
})(this);
