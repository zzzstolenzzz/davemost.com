// APA 7 reference-list order. Kept free of the DOM so it can be tested on its
// own (tests/refsort.test.js); discuss.html loads it ahead of its own script.
//
//   1. first author's surname, then initials
//   2. a single-author work before multi-author works by the same first author
//   3. same first author, different coauthors: second author's surname, then
//      the third, and so on
//   4. identical author lists: year, oldest first, then title - and those that
//      share a year too get a, b suffixes on it
//
// "&" and punctuation are ignored when comparing, so "& Pindyck" does not sort
// ahead of "Kreps" just because "&" comes before letters.
(function (root) {
  const fold = s => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const isInitials = s => /^(\p{Lu}\.?\s*-?\s*)+$/u.test(s.trim());

  // "Horowitz, M. C., & Pindyck, S. (2023). Title. Journal" ->
  // {authors: ["horowitz m c", "pindyck s"], year: "2023", title: "title journal"}
  function parseRef(text) {
    const t = String(text || "").replace(/^[\s"'“‘]+/, "");
    const m = t.match(/\(\s*(?:(\d{4})[a-z]?|n\.\s*d\.)/i);
    const head = m ? t.slice(0, m.index) : t;
    const parts = head.replace(/&/g, ",").split(",").map(s => s.trim()).filter(Boolean);
    const authors = [];
    for (let i = 0; i < parts.length; i++) {
      // a surname followed by its initials is one person; anything else
      // (an organisation, "et al.") stands on its own
      if (i + 1 < parts.length && isInitials(parts[i + 1])) {
        authors.push(fold(parts[i] + " " + parts[i + 1])); i++;
      } else {
        authors.push(fold(parts[i]));
      }
    }
    const rest = m ? t.slice(m.index).replace(/^\([^)]*\)\.?\s*/, "") : "";
    return {
      authors: authors.filter(Boolean),
      year: m && m[1] ? m[1] : "",                     // n.d. sorts ahead of any year
      title: fold(rest).replace(/^(a|an|the) /, ""),
    };
  }

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function compareRefs(x, y) {
    const a = parseRef(x), b = parseRef(y);
    for (let i = 0; i < Math.min(a.authors.length, b.authors.length); i++) {
      const c = cmp(a.authors[i], b.authors[i]);
      if (c) return c;
    }
    return cmp(a.authors.length, b.authors.length)    // fewer authors first
      || cmp(a.year, b.year) || cmp(a.title, b.title);
  }

  // Sorts items by the reference text getText(item) returns. Gives back
  // [{item, suffix}] - suffix is "a", "b", ... where same authors share a year.
  function sortRefs(items, getText) {
    const rows = items.map(item => ({ item, text: getText(item) }))
      .sort((p, q) => compareRefs(p.text, q.text));
    const out = rows.map(r => ({ item: r.item, suffix: "" }));
    const sameWork = (p, q) => {
      const a = parseRef(p.text), b = parseRef(q.text);
      return a.year && a.year === b.year && a.authors.join("|") === b.authors.join("|");
    };
    for (let i = 0; i < rows.length;) {
      let j = i + 1;
      while (j < rows.length && sameWork(rows[i], rows[j])) j++;
      if (j - i > 1) for (let k = i; k < j; k++) out[k].suffix = String.fromCharCode(97 + k - i);
      i = j;
    }
    return out;
  }

  // "(2016)" -> "(2016a)" in the entry itself, unless it already carries one
  function withSuffix(html, suffix) {
    return suffix ? String(html).replace(/\((\s*\d{4})(?![a-z])/, "($1" + suffix) : html;
  }

  const api = { parseRef, compareRefs, sortRefs, withSuffix };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.apaSort = api;
})(this);
