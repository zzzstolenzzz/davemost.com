// Reads a discussion thread copied from Brightspace (myclassroom.apus.edu):
//
//   Week 5                                    <- subject
//   Contains unread posts                     <- board noise, dropped
//   Celeste Matta posted Nov 5, 2026 11:42 PM <- author
//   Discussion Prompt 1 ...                   <- the post
//
// Kept free of the DOM so it can be tested on its own (tests/threadparse.test.js).
(function (root) {
  const POSTED = /^\s*(.+?)\s+posted\s+[A-Z][a-z]{2,8}\.?\s+\d{1,2},\s+\d{4}\b/;
  const NOISE = /^\s*contains unread posts\s*$/i;

  // -> {author, subject, body}, or null when the text is not a copied thread
  function parseThread(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const at = lines.findIndex(l => POSTED.test(l));
    if (at < 0) return null;
    const subject = lines.slice(0, at).map(l => l.trim()).filter(l => l && !NOISE.test(l))
      .join(" ").replace(/\s*Contains unread posts\s*$/i, "").trim();
    const body = lines.slice(at + 1).map(l => l.replace(/\s+$/, "")).join("\n")
      .replace(/\n{3,}/g, "\n\n").trim();
    return { author: lines[at].match(POSTED)[1].trim(), subject, body };
  }

  const api = { parseThread };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.threadParse = api;
})(this);
