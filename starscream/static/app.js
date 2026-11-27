'use strict';

var $ = function (id) { return document.getElementById(id); };

var course = null;         // course code currently open
var week = null;           // week number currently open
var finalText = '';        // committed transcript text
var interimText = '';      // in-flight words from recognition
var listening = false;
var recognition = null;
var saveTimer = null;
var wicketTimer = null;
var interview = [];       // [{q, a}] for the open week
var sources = [];         // [{id, url, name, notes, collapsed}]
var materials = [];       // [{id, file, name, pages}]
var isReply = false;      // the open assignment is a Reply slot
var citeStyle = '';        // the course's citation style, e.g. "APA 7th edition"
var mates = [];           // [{subject, body}] for a reply
var replyAnalysis = null;
var postedAt = null;       // when this assignment was handed in
// False from the moment an assignment is asked for until its text is in the
// editor. In that window the editor is empty but the server is not, so a save
// would write the blank over the real draft - which is what a beforeunload on
// a half-loaded page does.
var loaded = false;

// -- week loading ------------------------------------------------------------

var weeksByCourse = {};   // code -> /api/weeks payload
var assignmentId = null;

function withCourse(url) { return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'course=' + encodeURIComponent(course); }

// plain path; callers append a suffix, so each fetch wraps the whole URL in withCourse()
function base() { return '/api/week/' + week + '/assignment/' + assignmentId; }

function fetchWeeks(code) {
  return fetch('/api/weeks?course=' + encodeURIComponent(code))
    .then(function (r) { return r.json(); })
    .then(function (d) { weeksByCourse[code] = d; return d; });
}

// one dropdown: each course is an optgroup, its weeks are the options (value CODE:N)
function loadCourses() {
  return fetch('/api/courses')
    .then(function (r) { return r.json(); })
    .then(function (d) {
      return Promise.all(d.courses.map(function (c) { return fetchWeeks(c.code); })).then(function () {
        var sel = $('course-week-select');
        sel.innerHTML = '';
        d.courses.forEach(function (c) {
          var g = document.createElement('optgroup');
          g.label = c.code;
          weeksByCourse[c.code].weeks.forEach(function (w) {
            var o = document.createElement('option');
            o.value = c.code + ':' + w.week;
            // just the week number and dates - the full title made the select
            // wide enough to push the controls onto a second row. The current
            // week is flagged on the option and shown by the glow, not by text
            // that the width cap would truncate anyway.
            o.textContent = 'Week ' + w.week + '  ' + w.range;
            o.dataset.plain = o.textContent;      // text without the course prefix
            o.dataset.course = c.code;
            if (w.current) { o.dataset.current = '1'; }
            // behind you, on you, or still ahead
            o.className = w.current ? 'wk-now' : (w.past ? 'wk-past' : 'wk-future');
            g.appendChild(o);
          });
          sel.appendChild(g);
        });
        var known = d.courses.map(function (c) { return c.code; });
        var saved = null;
        try { saved = localStorage.getItem('bumblebee.course'); } catch (e) { /* private window */ }
        var aid = null;
        if (saved && known.indexOf(saved) >= 0) {
          course = saved;
          var last = lastPick();
          if (last.week && weekEntry(last.week)) { week = last.week; aid = last.aid; }
        }
        if (!week) {
          course = d.current;
          week = weeksByCourse[course].current;
        }
        sel.value = course + ':' + week;
        markCurrentWeek();
        fillAssignments(aid);
      });
    });
}

// re-read the current course's weeks (after an assignment is deleted) and reopen
function loadWeeks(selectWeek, selectAid) {
  return fetchWeeks(course).then(function (d) {
    week = (selectWeek && weekEntry(selectWeek)) ? selectWeek : d.current;
    $('course-week-select').value = course + ':' + week;
    markCurrentWeek();
    fillAssignments(selectAid);
  });
}

// a reply is named by who wrote the thread and its subject: Reply 1: (Smith) - "Subject"
function assignmentLabel(a) {
  var parts = [];
  if (a.author) { parts.push('(' + a.author + ')'); }
  if (a.subject) { parts.push('"' + a.subject + '"'); }
  return parts.length ? a.name + ': ' + parts.join(' - ') : a.name;
}

function weekEntry(n) {
  var d = weeksByCourse[course];
  var list = d ? d.weeks : [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].week === n) { return list[i]; }
  }
  return null;
}

// the tick has to survive a label rewrite, so both callers go through here. The
// open assignment trusts postedAt, which is newer than the cached week data.
function optionLabel(a) {
  var posted = a.id === assignmentId ? !!postedAt : !!a.posted;
  // replies sit under the discussion they answer; a select collapses
  // ordinary leading spaces, so the indent is non-breaking ones
  var pad = a.kind === 'reply' ? '\u00a0\u00a0\u00a0\u00a0' : '';
  return pad + (posted ? '\u2713 ' : '') + assignmentLabel(a);
}
function fillAssignments(selectAid) {
  var w = weekEntry(week);
  var sel = $('assignment-select');
  sel.innerHTML = '';
  // the old id would match this week's same-named slot and lend it the
  // previous assignment's posted mark, so label from the week data alone
  assignmentId = null;
  (w ? w.assignments : []).forEach(function (a) {
    var o = document.createElement('option');
    o.value = a.id;
    o.textContent = optionLabel(a);
    sel.appendChild(o);
  });
  var ids = (w ? w.assignments : []).map(function (a) { return a.id; });
  assignmentId = (selectAid && ids.indexOf(selectAid) >= 0) ? selectAid : ids[0];
  sel.value = assignmentId;
  openAssignment();
}

$('course-week-select').addEventListener('change', function () {
  flushSave();
  stopListening();
  var parts = this.value.split(':');
  course = parts[0];
  week = parseInt(parts[1], 10);
  try { localStorage.setItem('bumblebee.course', course); } catch (e) { /* private window */ }
  markCurrentWeek();
  fillAssignments(null);
});

$('assignment-select').addEventListener('change', function () {
  flushSave();
  stopListening();
  assignmentId = this.value;
  openAssignment();
});

// Keyed by course: the remembered week used to be global, so switching course
// carried the old course's week number across and landed on the wrong week.
function pickKey() { return 'bumblebee.last.' + (course || ''); }

// The select glows when it is sitting on the current week.
// The closed box names the course; the open list does not need to repeat it,
// since every option already sits under its course's optgroup. So the prefix
// lives only on whichever option is selected.
function markCurrentWeek() {
  var sel = document.getElementById('course-week-select');
  if (!sel) { return; }
  var opt = sel.options[sel.selectedIndex];

  for (var i = 0; i < sel.options.length; i++) {
    var o = sel.options[i];
    if (o.dataset.plain) { o.textContent = o.dataset.plain; }
  }
  if (opt && opt.dataset.plain) {
    opt.textContent = opt.dataset.course + '  ' + opt.dataset.plain;
  }

  sel.classList.remove('is-current', 'is-past', 'is-future');
  if (opt) {
    sel.classList.add(opt.dataset.current === '1' ? 'is-current'
                      : (opt.className === 'wk-past' ? 'is-past' : 'is-future'));
  }
}

function rememberPick() {
  try {
    localStorage.setItem(pickKey(), JSON.stringify({ week: week, aid: assignmentId }));
  } catch (e) { /* private window */ }
}

function lastPick() {
  try { return JSON.parse(localStorage.getItem(pickKey())) || {}; }
  catch (e) { return {}; }
}

function openAssignment() {
  var wantWeek = week, wantAid = assignmentId;
  loaded = false;
  rememberPick();
  fetch(withCourse(base()))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (wantWeek !== week || wantAid !== assignmentId) { return; }
      finalText = d.transcript || '';
      interimText = '';
      // emphasis (e.g. an italicized reference title) rides along in transcript_html;
      // fall back to plain text so old drafts without it still render correctly
      if (d.transcript_html) { $('transcript').innerHTML = d.transcript_html; }
      else { $('transcript').textContent = finalText; }
      caretRange = null;
      interimEl = null;
      $('reqs-editor').innerHTML = d.requirements_html || '';
      // the thread's rubric popup is this slot's own requirements, so each
      // course shows its own rather than one baked into the page
      $('rubric-box').innerHTML = d.requirements_html || '<p>No rubric set for this reply.</p>';
      $('target').value = d.target_words || 0;
      interview = d.interview || [];
      sources = d.sources || [];
      materials = d.materials || [];
      isReply = (d.kind === 'reply');
      citeStyle = d.citation_style || '';
      mates = d.classmate_posts || [];
      replyAnalysis = d.analysis || null;
      postedAt = d.posted_at || null;
      paintPosted();
      applyReplyMode();
      renderInterview();
      renderSources();
      renderMaterials();
      render(d);
      loaded = true;
      // paused: no Claude call just for opening an assignment
      // if (d.wickets_stale && !isReply) { pullWickets(); }
    })
    .catch(function () {
      // loaded stays false, so nothing is written over the stored draft
      $('saved').textContent = 'could not open - not saving';
    });
}

// -- week and assignment editing ---------------------------------------------

$('delete-assignment').addEventListener('click', function () {
  var sel = $('assignment-select');
  var label = sel.options[sel.selectedIndex].textContent;
  if (!window.confirm('Delete "' + label + '" and its draft, wickets and interview? This cannot be undone.')) {
    return;
  }
  fetch(withCourse(base()), { method: 'DELETE' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (d.error) { window.alert(d.error); return; }
      return loadWeeks(week, null);
    });
});

loadCourses();

// -- saving ------------------------------------------------------------------

function scheduleSave() {
  $('saved').textContent = 'unsaved';
  if (saveTimer) { clearTimeout(saveTimer); }
  saveTimer = setTimeout(flushSave, 700);
}

function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (week === null || !assignmentId) { return Promise.resolve(); }
  if (!loaded) { return Promise.resolve(); }
  var editor = $('reqs-editor');
  return fetch(withCourse(base()), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requirements_html: editor.innerHTML,
      requirements_text: editor.innerText,
      transcript: finalText,
      transcript_html: transcriptEl.innerHTML,
      // we only get here once loaded, so an empty draft means the user
      // really did clear it - the server refuses blanks without this
      allow_blank: true,
      interview: interview,
      sources: sources,
      materials: materials,
      classmate_posts: isReply ? collectMates() : mates,
      target_words: parseInt($('target').value, 10) || 0
    })
  })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      // show the time, as the discussion editor does, so a reply draft says
      // when it was last written rather than just that it was
      $('saved').textContent = 'Saved ' + new Date().toLocaleTimeString([],
        { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      render(d);                       // render() drops it if stale
      if (isReply) { refreshReplyLabel(); }
      return d;
    })
    .catch(function () { $('saved').textContent = 'save failed'; });
}

// -- marking an assignment as handed in ---------------------------------------
function postedLabel(iso) {
  var d = new Date(iso);
  if (isNaN(d)) { return 'Posted'; }
  return 'Posted ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function paintPosted() {
  var b = $('postedBtn');
  if (!b) { return; }
  b.textContent = postedAt ? postedLabel(postedAt) : 'Mark posted';
  b.classList.toggle('is-posted', !!postedAt);
  b.title = postedAt
    ? 'Posted ' + new Date(postedAt).toLocaleString() + ' - click to clear'
    : 'Record when you posted this';
}
$('postedBtn').addEventListener('click', function () {
  if (postedAt && !window.confirm('Clear the posted mark for this assignment?')) { return; }
  postedAt = postedAt ? null : new Date().toISOString();
  paintPosted();
  // sent on its own, never with a routine save, so only an explicit click can
  // change it; then refresh the picker so its tick matches
  fetch(withCourse(base()), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ posted_at: postedAt })
  }).then(function () { return loadWeeks(week, assignmentId); });
});

// -- web copy at davemost.com/starscream ------------------------------------------
// The first push asks for the password the web page will ask for; the server keeps it (DPAPI) and
// encrypts with it before anything leaves this PC. 
function webCall(path, body) {
  return fetch(withCourse(base() + path), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {})
  }).then(function (r) { return r.json().then(function (d) { d._status = r.status; return d; }); });
}
// the result shows on the button itself for a few seconds (the saved-status text is easy to miss)
function webSay(msg, btn) {
  $('saved').textContent = msg;
  if (!btn) { return; }
  var label = btn.dataset.label || (btn.dataset.label = btn.textContent);
  btn.textContent = msg;
  clearTimeout(btn._t);
  btn._t = setTimeout(function () { btn.textContent = label; }, 6000);
}
function ensureWebPassword() {
  return fetch('/api/web/status').then(function (r) { return r.json(); }).then(function (s) {
    if (s.password_set) { return true; }
    var a = window.prompt('Choose a password for davemost.com/starscream (8+ characters). You will type it there to open your work.');
    if (!a) { return false; }
    if (window.prompt('Type the password again') !== a) { window.alert('The passwords did not match.'); return false; }
    return fetch('/api/web/password', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: a }) }).then(function (r) { return r.json(); })
      .then(function (d) { if (d.error) { window.alert(d.error); return false; } return true; });
  });
}
$('webPushBtn').addEventListener('click', function () {
  if (week === null || !assignmentId || !loaded) { return; }
  ensureWebPassword().then(function (ok) {
    if (!ok) { return; }
    var b = $('webPushBtn');
    webSay('Pushing…', b);
    return flushSave().then(function () { return webCall('/web/push'); }).then(function (d) {
      webSay(d.error ? d.error : '✓ Pushed ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), b);
    });
  }).catch(function () { webSay('Push failed', $('webPushBtn')); });
});
$('webPullBtn').addEventListener('click', function () {
  if (week === null || !assignmentId || !loaded) { return; }
  var b = $('webPullBtn');
  webSay('Pulling…', b);
  flushSave().then(function () { return webCall('/web/pull'); }).then(function (d) {
    if (d._status === 409 && window.confirm('This draft also changed here since you pushed it. Replace it with the web version? (The version here is backed up first.)')) {
      return webCall('/web/pull', { force: true });
    }
    return d;
  }).then(function (d) {
    if (d.error) { webSay(d.error, b); return; }
    if (!d.changed) { webSay('No web edits to pull', b); return; }
    webSay('✓ Pulled web edits', b);
    openAssignment();
  }).catch(function () { webSay('Pull failed', b); });
});

$('target').addEventListener('change', scheduleSave);
// only when an edit is still waiting to go: an unchanged page has nothing to
// say, and saving it anyway writes its stale copy over newer data on disk
window.addEventListener('beforeunload', function () { if (saveTimer) { flushSave(); } });

// Editing the requirements re-pulls the wickets, but only well after typing
// stops - one Claude call per change, never on a timer.
// Paused: the Claude app pulls the wickets now. "refresh" still pulls them.
var AUTO_WICKETS = false;
$('reqs-editor').addEventListener('input', function () {
  scheduleSave();
  $('rubric-box').innerHTML = $('reqs-editor').innerHTML;
  if (wicketTimer) { clearTimeout(wicketTimer); }
  wicketTimer = setTimeout(function () {
    flushSave().then(function (d) { if (AUTO_WICKETS && d && d.wickets_stale) { pullWickets(); } });
  }, 2500);
});

// Course pages paste in with their own fonts and colours, which land unreadable
// on a dark background. Keep the structure, drop the styling.
var ALLOWED = { P: 1, BR: 1, UL: 1, OL: 1, LI: 1, B: 1, STRONG: 1, I: 1, EM: 1, U: 1, A: 1, H1: 1, H2: 1, H3: 1, H4: 1, DIV: 1 };

$('reqs-editor').addEventListener('paste', function (e) {
  var html = e.clipboardData.getData('text/html');
  var text = e.clipboardData.getData('text/plain');
  e.preventDefault();
  if (!html) {
    document.execCommand('insertText', false, text);
  } else {
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    scrub(tmp);
    document.execCommand('insertHTML', false, tmp.innerHTML);
  }
  if (wicketTimer) { clearTimeout(wicketTimer); }
  wicketTimer = setTimeout(function () {
    flushSave().then(function (d) { if (AUTO_WICKETS && d && d.wickets_stale) { pullWickets(); } });
  }, 1200);
});

function scrub(node, allowed) {
  allowed = allowed || ALLOWED;
  Array.prototype.slice.call(node.children).forEach(function (el) {
    scrub(el, allowed);
    if (!allowed[el.tagName]) {
      while (el.firstChild) { el.parentNode.insertBefore(el.firstChild, el); }
      el.parentNode.removeChild(el);
      return;
    }
    Array.prototype.slice.call(el.attributes).forEach(function (a) {
      if (!(el.tagName === 'A' && a.name === 'href')) { el.removeAttribute(a.name); }
    });
  });
}

// Bullets: "- ", "* " or "1. " at the start of a line starts a list, and Tab /
// Shift+Tab inside one makes a sub-bullet or lifts it back out.
function caretLi(sel) {
  var n = sel.anchorNode;
  while (n && n !== $('reqs-editor')) {
    if (n.tagName === 'LI') { return n; }
    n = n.parentNode;
  }
  return null;
}

function caretLineStart(sel) {
  var r = sel.getRangeAt(0);
  var block = r.startContainer;
  if (block.nodeType === 3) { block = block.parentNode; }
  while (block && block !== $('reqs-editor') && !/^(P|DIV|LI|H[1-4])$/.test(block.tagName)) {
    block = block.parentNode;
  }
  if (!block || block === $('reqs-editor')) { block = $('reqs-editor'); }
  var probe = document.createRange();
  probe.selectNodeContents(block);
  probe.setEnd(r.startContainer, r.startOffset);
  return probe.toString();
}

$('reqs-editor').addEventListener('keydown', function (e) {
  var sel = window.getSelection();
  if (!sel.rangeCount) { return; }
  if (e.key === 'Tab') {
    if (caretLi(sel)) {
      e.preventDefault();
      document.execCommand(e.shiftKey ? 'outdent' : 'indent');
      scheduleSave();
    }
    return;
  }
  if (e.key !== ' ' || !sel.isCollapsed) { return; }
  var line = caretLineStart(sel);
  var cmd = /^[-*•]$/.test(line) ? 'insertUnorderedList'
          : /^\d+[.)]$/.test(line) ? 'insertOrderedList'
          : null;
  if (!cmd) { return; }
  e.preventDefault();
  for (var i = 0; i < line.length; i++) { document.execCommand('delete'); }
  document.execCommand(cmd);
  scheduleSave();
});

function showReqs(open) {
  $('reqsWrap').classList.toggle('open', open);
  $('reqsBtn').setAttribute('aria-expanded', String(open));
  if (open) { $('reqs-editor').focus(); }
}
$('reqsBtn').addEventListener('click', function () {
  showReqs(!$('reqsWrap').classList.contains('open'));
});
$('reqsClose').addEventListener('click', function () { showReqs(false); });
$('reqsPop').addEventListener('keydown', function (e) {
  if (e.key === 'Escape') { showReqs(false); $('reqsBtn').focus(); }
});
document.addEventListener('mousedown', function (e) {
  if (!$('reqsWrap').contains(e.target)) { showReqs(false); }
});
// a click inside the embedded discussion editor never reaches this document's
// mousedown listener (it is a separate iframe document) - catch it via focus instead
window.addEventListener('blur', function () {
  if (document.activeElement === $('discussFrame')) { showReqs(false); }
});

// -- discussion editor's header controls, relocated here from its iframe -----
// (its own header is hidden when embedded; these post commands into it and
// mirror its word-count/saved/status text back out)
$('discSaved').textContent = 'Not saved yet';
$('discAcBtn').addEventListener('click', function () {
  $('discussFrame').contentWindow.postMessage({ type: 'disc-open-ac' }, '*');
});
$('discFmtBtn').addEventListener('click', function () {
  $('discussFrame').contentWindow.postMessage({ type: 'disc-open-fmt' }, '*');
});
$('discRpBtn').addEventListener('click', function () {
  $('discussFrame').contentWindow.postMessage({ type: 'disc-open-rp' }, '*');
});
$('discItBtn').addEventListener('click', function () {
  $('discussFrame').contentWindow.postMessage({ type: 'disc-open-it' }, '*');
});
$('discPages').addEventListener('click', function () {
  $('discussFrame').contentWindow.postMessage({ type: 'disc-count-pages' }, '*');
});
$('discLaunchBtn').addEventListener('click', function () {
  $('discussFrame').contentWindow.postMessage({ type: 'disc-launch' }, '*');
});
window.addEventListener('message', function (e) {
  if (e.source !== $('discussFrame').contentWindow) { return; }
  var d = e.data || {};
  // the editor uploaded a PDF; take its list or our next save would drop it
  if (d.type === 'disc-materials' && Array.isArray(d.materials)) {
    materials = d.materials;
    renderMaterials();
    return;
  }
  if (d.type === 'disc-pages' && typeof d.text === 'string') {
    $('discPages').textContent = d.text ? '| ' + d.text : '';
    return;
  }
  if (d.type !== 'disc-status') { return; }
  if (typeof d.words === 'string') { $('discWords').textContent = d.words; }
  if (typeof d.saved === 'string') { $('discSaved').textContent = d.saved; }
});

// the writing playlist, if one is set in llm_config.json
fetch('/api/music').then(function (r) { return r.json(); }).then(function (d) {
  if (!d.url) { return; }
  var a = $('musicBtn');
  a.href = d.url;
  a.hidden = false;
}).catch(function () { });

$('wickets-toggle').addEventListener('click', function () {
  var body = $('wickets-body');
  body.hidden = !body.hidden;
  this.textContent = body.hidden ? 'expand' : 'collapse';
});

// -- transcript (editable, and written into by recognition) ------------------

var transcriptEl = $('transcript');
var interviewMode = false;

// Dictation writes into whichever box is showing.
function activeEl() { return interviewMode ? $('answer') : transcriptEl; }

var BLOCK_TAGS = /^(DIV|P|LI|UL|OL|H[1-6]|BLOCKQUOTE|PRE|SECTION|ARTICLE)$/;

// Read the draft out of the DOM, keeping line breaks.
//
// This used to clone the element and take innerText, but innerText is defined
// in terms of rendered layout - on a detached clone it quietly degrades to
// textContent, and every block boundary disappears. Walking the live tree keeps
// the breaks without mutating anything the caret might be pointing at.
function domText(root) {
  var out = '';

  function nl() {
    if (out && !/\n$/.test(out)) { out += '\n'; }
  }

  function walk(node) {
    for (var c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        out += c.nodeValue;
      } else if (c.nodeType === 1) {
        if (c.classList && c.classList.contains('interim')) { continue; }
        if (c.tagName === 'BR') { out += '\n'; continue; }
        if (BLOCK_TAGS.test(c.tagName)) { nl(); }
        walk(c);
      }
    }
  }

  walk(root);
  return out.replace(/\u00a0/g, ' ');
}

function committedText() {
  return domText(activeEl());
}

// Where dictation writes. Follows the caret, so speaking drops words wherever
// you last clicked rather than always at the end.
var caretRange = null;
var interimEl = null;

function rememberCaret() {
  var sel = window.getSelection();
  if (!sel || !sel.rangeCount) { return; }
  var r = sel.getRangeAt(0);
  var el = activeEl();
  if (!el || !el.contains(r.commonAncestorContainer)) { return; }
  if (interimEl && interimEl.contains(r.commonAncestorContainer)) { return; }
  caretRange = r.cloneRange();
}

document.addEventListener('selectionchange', rememberCaret);

function caretAtEnd(el) {
  var r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  return r;
}

function ensureCaret() {
  var el = activeEl();
  if (!caretRange || !el.contains(caretRange.commonAncestorContainer)) {
    caretRange = caretAtEnd(el);
  }
  return caretRange;
}

// Text immediately before the insertion point, so we can decide about a space.
function charBeforeCaret() {
  var r = ensureCaret().cloneRange();
  var el = activeEl();
  try {
    r.setStart(el, 0);
    var s = r.toString();
    return s.length ? s[s.length - 1] : '';
  } catch (e) {
    return '';
  }
}

function charAfterCaret() {
  var r = ensureCaret().cloneRange();
  var el = activeEl();
  try {
    r.setEnd(el, el.childNodes.length);
    var s = r.toString();
    return s.length ? s[0] : '';
  } catch (e) {
    return '';
  }
}

function removeInterim() {
  if (interimEl && interimEl.parentNode) {
    interimEl.parentNode.removeChild(interimEl);
  }
  interimEl = null;
}

function setInterim(text) {
  removeInterim();
  if (!text || discussMode()) { return; }
  var before = charBeforeCaret();
  var span = document.createElement('span');
  span.className = 'interim';
  span.contentEditable = 'false';
  span.textContent = (before && !/\s/.test(before) ? ' ' : '') + text;

  var r = ensureCaret().cloneRange();
  r.collapse(true);
  r.insertNode(span);
  interimEl = span;

  // keep writing just before the preview, so the next final lands in place
  caretRange = document.createRange();
  caretRange.setStartBefore(span);
  caretRange.collapse(true);
}

// A discussion's draft lives in the embedded editor, so its words go there.
function discussMode() { return document.body.classList.contains('discuss-mode'); }

function appendFinal(chunk) {
  if (!chunk) { return; }
  if (discussMode()) {
    $('discussFrame').contentWindow.postMessage({ type: 'disc-dictate', text: chunk }, '*');
    return;
  }
  removeInterim();

  var before = charBeforeCaret();
  var after = charAfterCaret();
  var text = chunk;
  if (before && !/\s/.test(before)) { text = ' ' + text; }
  if (after && !/[\s.,;:!?)\]]/.test(after)) { text = text + ' '; }

  var r = ensureCaret();
  r.collapse(true);
  var node = document.createTextNode(text);
  r.insertNode(node);

  caretRange = document.createRange();
  caretRange.setStartAfter(node);
  caretRange.collapse(true);

  // move the visible caret along with it
  var sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(caretRange.cloneRange());
  }
}

// Typing or pasting into the transcript is just another way to write the draft.
function readBack() {
  if (interviewMode) {
    if (interview.length) { interview[interview.length - 1].a = committedText(); }
  } else {
    finalText = committedText();
    updateCount();
  }
  scheduleSave();
}

transcriptEl.addEventListener('input', readBack);

// Anything in parentheses is tinted yellow. A highlight leaves the draft's DOM
// alone, so it cannot disturb the caret or what gets saved. An observer rather
// than an input listener, so dictation and loading a draft repaint it too.
function paintParens() {
  if (!window.CSS || !CSS.highlights) { return; }
  var ranges = [];
  var walk = document.createTreeWalker(transcriptEl, NodeFilter.SHOW_TEXT);
  var node, m, re = /\([^()\n]*\)/g;
  while ((node = walk.nextNode())) {
    re.lastIndex = 0;
    while ((m = re.exec(node.data))) {
      var r = new Range();
      r.setStart(node, m.index);
      r.setEnd(node, m.index + m[0].length);
      ranges.push(r);
    }
  }
  CSS.highlights.set('paren', new Highlight(...ranges));
}
new MutationObserver(paintParens).observe(transcriptEl,
  { childList: true, characterData: true, subtree: true });
$('answer').addEventListener('input', readBack);

$('answer').addEventListener('paste', function (e) {
  e.preventDefault();
  document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
});

// Only emphasis survives a paste here - enough for a Chicago-style reference's
// italicized title, not a whole formatted document like the requirements box gets.
var EMPHASIS = { B: 1, STRONG: 1, I: 1, EM: 1, BR: 1 };


// -- typing rules, same as the discussion editor ------------------------------
// Those live in discuss.html and are written against a <textarea>; the reply
// draft is a contenteditable, so the caret work is done with a Range instead.
var SENT_END = /[.!?]["\u201d\u2019)\]]?\s*$/;

// the text of the current block up to the caret, which is what the rules read
function caretContext(el) {
  el = el || transcriptEl;
  var sel = window.getSelection();
  if (!sel.rangeCount) { return null; }
  var r = sel.getRangeAt(0);
  if (!r.collapsed || !el.contains(r.startContainer)) { return null; }
  var before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(r.startContainer, r.startOffset);
  return { sel: sel, range: r, before: before.toString() };
}

// one space after a full stop, never two
transcriptEl.addEventListener('keydown', function (e) {
  if (e.key !== ' ' || e.ctrlKey || e.altKey || e.metaKey) { return; }
  var c = caretContext();
  if (!c) { return; }
  var txt = c.before;
  // already a space sitting after the sentence end
  if (txt.slice(-1) === ' ' && SENT_END.test(txt.slice(0, -1))) { e.preventDefault(); }
});

// straight quotes become curly, opening after a space/bracket/dash
var SMART = { '"': ['\u201c', '\u201d'], "'": ['\u2018', '\u2019'] };
function smartQuoteOn(el) {
  el.addEventListener('beforeinput', function (e) {
    if (e.inputType !== 'insertText') { return; }
    var pair = SMART[e.data];
    if (!pair) { return; }
    var c = caretContext(el);
    if (!c) { return; }
    var prev = c.before.slice(-1);
    var open = !prev || /[\s(\[{\u2014\u2013-]/.test(prev);
    e.preventDefault();
    document.execCommand('insertText', false, pair[open ? 0 : 1]);
  });
}
smartQuoteOn(transcriptEl);
smartQuoteOn($('answer'));      // the interview answer box types prose too


// -- synonyms ----------------------------------------------------------------
// Right-click a word in the draft. Word's own thesaurus answers through
// /api/thesaurus; the bundled list is the fallback when Word is not there.
var thesTarget = null, thesData = null, thesLoading = null;

function thesHide() {
  var b = $('thes');
  if (b) { b.classList.remove('open'); }
  thesTarget = null;
}
function sameCase(src, rep) {
  if (src && src === src.toUpperCase() && src.length > 1) { return rep.toUpperCase(); }
  if (src && /^[A-Z]/.test(src)) { return rep.charAt(0).toUpperCase() + rep.slice(1); }
  return rep;
}
function loadThes() {
  if (thesData) { return Promise.resolve(thesData); }
  if (!thesLoading) {
    thesLoading = fetch('/starscream/static/thesaurus.json').then(function (r) { return r.json(); })
      .then(function (j) { thesData = j; return j; })
      .catch(function () { thesData = {}; return thesData; });
  }
  return thesLoading;
}

// the word under the pointer, as a range inside one text node
function wordRangeAt(x, y) {
  var r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  if (!r || r.startContainer.nodeType !== 3) { return null; }
  var node = r.startContainer, v = node.nodeValue, s = r.startOffset, e = r.startOffset;
  var ok = function (c) { return c && /[A-Za-z'\u2019-]/.test(c); };
  while (s > 0 && ok(v[s - 1])) { s--; }
  while (e < v.length && ok(v[e])) { e++; }
  if (e <= s) { return null; }
  return { node: node, start: s, end: e, word: v.slice(s, e) };
}

function thesShow(x, y) {
  var box = $('thes');
  var hit = wordRangeAt(x, y);
  box.style.left = Math.min(x, window.innerWidth - 330) + 'px';
  box.style.top = Math.min(y, window.innerHeight - 60) + 'px';
  box.classList.add('open');
  if (!hit || !hit.word.trim()) {
    box.innerHTML = '<div class="th-none">No word here</div>';
    return;
  }
  var word = hit.word, key = word.toLowerCase().replace(/\u2019/g, "'");
  box.innerHTML = '<div class="th-h">' + word + '</div><div class="th-none">Looking...</div>';

  var paint = function (groups) {
    if (!box.classList.contains('open')) { return; }
    if (!groups.length) {
      box.innerHTML = '<div class="th-h">' + word + '</div>'
        + '<div class="th-none">No synonyms</div>';
      return;
    }
    var html = '<div class="th-h">' + word + '</div>';
    groups.forEach(function (g) {
      if (g.sense) { html += '<div class="th-h">' + g.sense + '</div>'; }
      g.syns.forEach(function (s) {
        html += '<div class="th-w" data-s="' + s.replace(/"/g, '&quot;') + '">' + s + '</div>';
      });
    });
    box.innerHTML = html;
    thesTarget = hit;
  };

  fetch('/api/thesaurus?word=' + encodeURIComponent(key))
    .then(function (r) { return r.ok ? r.json() : Promise.reject(); })
    .then(function (j) {
      // Word repeats the sense as its first synonym, and the word itself is no
      // use as a suggestion - drop both
      var groups = (j.meanings || []).map(function (m) {
        return { sense: m.sense, syns: (m.syns || []).filter(function (s) {
          var l = s.toLowerCase();
          return l !== key && l !== String(m.sense || '').toLowerCase();
        }) };
      }).filter(function (g) { return g.syns.length; });
      if (!groups.length) { throw 0; }
      paint(groups);
    })
    .catch(function () {
      return loadThes().then(function (d) {
        var LABEL = { n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb' };
        var e = d[key];
        paint(e ? Object.keys(e).map(function (pos) {
          return { sense: LABEL[pos] || '', syns: String(e[pos]).split('|') };
        }) : []);
      });
    });
}

$('thes').addEventListener('mousedown', function (e) {
  var hit = e.target.closest('.th-w');
  if (!hit || !thesTarget) { return; }
  e.preventDefault();
  var tgt = thesTarget;
  transcriptEl.focus();
  var r = document.createRange();
  r.setStart(tgt.node, tgt.start);
  r.setEnd(tgt.node, tgt.end);
  var sel = window.getSelection();
  sel.removeAllRanges(); sel.addRange(r);
  // insertText so Ctrl+Z takes the swap back out
  document.execCommand('insertText', false, sameCase(tgt.word, hit.dataset.s));
  thesHide();
  readBack();
});

transcriptEl.addEventListener('contextmenu', function (e) {
  if (e.shiftKey) { thesHide(); return; }    // Shift+right-click = Chrome's own menu
  e.preventDefault();
  var x = e.clientX, y = e.clientY;
  setTimeout(function () { thesShow(x, y); }, 0);
});
document.addEventListener('mousedown', function (e) {
  if (!e.target.closest('#thes')) { thesHide(); }
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') { thesHide(); }
});

// -- autocorrect, the same list the discussion editor uses --------------------
var WORD_AC = {};          // Word's list, from static/word_ac.json
var acCustom = { added: {}, removed: [] };
var acIndex = null;

function acKey(s) { return (s || '').toLowerCase(); }
function acBuild() {
  var ix = {}, k;
  var gone = {};
  (acCustom.removed || []).forEach(function (x) { gone[acKey(x)] = 1; });
  for (k in WORD_AC) { if (!gone[acKey(k)]) { ix[k] = WORD_AC[k]; } }
  for (k in (acCustom.added || {})) { ix[k] = acCustom.added[k]; }
  return ix;
}
// matches the editor's behaviour: exact first, then case-insensitive with the
// replacement re-cased to however the word was typed
function acLookup(tok) {
  if (!acIndex) { acIndex = acBuild(); }
  if (tok in acIndex) { return acIndex[tok]; }
  if (!/^[A-Za-z' ]+$/.test(tok)) { return null; }
  var rep = acIndex[tok.toLowerCase()];
  if (rep == null) { return null; }
  if (tok.length > 1 && tok === tok.toUpperCase()) { return rep.toUpperCase(); }
  if (/^[A-Z]/.test(tok)) { return rep.charAt(0).toUpperCase() + rep.slice(1); }
  return rep;
}
(function loadAc() {
  fetch('/starscream/static/word_ac.json').then(function (r) { return r.json(); })
    .then(function (j) { WORD_AC = j || {}; acIndex = null; })
    .catch(function () { });
  fetch('/api/autocorrect').then(function (r) { return r.json(); })
    .then(function (j) {
      acCustom = { added: j.added || {}, removed: j.removed || [] };
      acIndex = null;
    })
    .catch(function () { });
})();

// replace the word just finished. Multi-word entries ("alot" -> "a lot", but
// also "andthe" -> "and the") mean up to four preceding words are considered.
transcriptEl.addEventListener('input', function (e) {
  if (e.inputType !== 'insertText') { return; }
  if (!/^[\s.,;:!?)\]"\u201d\u2019]$/.test(e.data || '')) { return; }
  var c = caretContext();
  if (!c) { return; }
  var r = c.range, node = r.startContainer, off = r.startOffset;
  if (node.nodeType !== 3) { return; }
  var v = node.nodeValue, end = off - 1;          // before the separator typed
  if (end <= 0) { return; }
  var s = end;
  while (s > 0 && !/\s/.test(v[s - 1])) { s--; }
  var starts = [], p = s, n;
  for (n = 1; n < 5 && p > 1 && v[p - 1] === ' '; n++) {
    p--;
    while (p > 0 && !/\s/.test(v[p - 1])) { p--; }
    starts.unshift(p);
  }
  starts.push(s);
  var lead = v.slice(s, end).match(/^[("\u201c\u2018\[]+/);
  if (lead) { starts.push(s + lead[0].length); }
  for (var i = 0; i < starts.length; i++) {
    var tok = v.slice(starts[i], end);
    if (!tok) { continue; }
    var rep = acLookup(tok);
    if (rep != null && rep !== tok) {
      // the separator goes in with the replacement: on its own it would be
      // trailing whitespace for an instant and the browser collapses it away
      var pick = document.createRange();
      pick.setStart(node, starts[i]); pick.setEnd(node, off);
      c.sel.removeAllRanges(); c.sel.addRange(pick);
      document.execCommand('insertText', false, rep + v[end]);
      return;
    }
  }
});

// capitalise the first letter of a sentence once it is clearly started
transcriptEl.addEventListener('input', function (e) {
  if (e.inputType !== 'insertText' || !/^[a-z]$/.test(e.data || '')) { return; }
  var c = caretContext();
  if (!c) { return; }
  var txt = c.before;
  var head = txt.slice(0, -1);
  if (head && !SENT_END.test(head)) { return; }     // mid-sentence, leave it
  var sel = c.sel, r = c.range;
  var node = r.startContainer, off = r.startOffset;
  if (node.nodeType !== 3 || off < 1) { return; }
  var ch = node.nodeValue[off - 1];
  if (ch !== e.data) { return; }
  var pick = document.createRange();
  pick.setStart(node, off - 1); pick.setEnd(node, off);
  sel.removeAllRanges(); sel.addRange(pick);
  document.execCommand('insertText', false, ch.toUpperCase());
});

transcriptEl.addEventListener('paste', function (e) {
  var html = e.clipboardData.getData('text/html');
  var text = e.clipboardData.getData('text/plain');
  // collapse doubled spaces after a sentence, as the discussion editor does
  text = text.replace(/([.!?]["\u201d\u2019)\]]?) {2,}/g, '$1 ');
  e.preventDefault();
  if (!html) {
    document.execCommand('insertText', false, text);
  } else {
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    scrub(tmp, EMPHASIS);
    document.execCommand('insertHTML', false, tmp.innerHTML);
  }
});

function updateCount() {
  var t = finalText.trim();
  var wc = t ? t.split(/\s+/).length : 0;
  var target = parseInt($('target').value, 10) || 0;
  $('wc').textContent = wc;
  $('draft-words').textContent = wc + (wc === 1 ? ' word' : ' words');
  $('target-out').textContent = target;
  $('pct').textContent = target ? Math.round(wc / target * 1000) / 10 : 0;
  $('bar').style.width = (target ? Math.min(100, wc / target * 100) : 0) + '%';
}


// -- spoken punctuation -------------------------------------------------------

// Chrome punctuates on its own and treats a thinking pause as the end of a
// sentence. There is no flag to turn that off, so the recogniser's punctuation
// is thrown away and only spoken punctuation is honoured.
// "a period of time" is the one common phrase that collides with the command,
// so "period" followed by "of" is left as a word.
var SPOKEN_PUNCT = [
  [/\b(?:period|full stop)\b(?!\s+of\b)/gi, '.'],
  [/\bcomma\b/gi, ',']
];

function cleanDictation(text) {
  // 1. drop whatever the recogniser inserted by itself
  var s = text.replace(/[.,!?;:]+/g, ' ');

  // 2. the words the user actually said become real punctuation
  SPOKEN_PUNCT.forEach(function (rule) {
    s = s.replace(rule[0], rule[1]);
  });

  // 3. tidy up: no space before a mark, no doubled spaces
  s = s.replace(/\s+([.,])/g, '$1');
  s = s.replace(/([.,])(?=[^\s.,])/g, '$1 ');
  s = s.replace(/\s{2,}/g, ' ');

  return s.trim();
}

// -- speech recognition ------------------------------------------------------

var SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function buildRecognition() {
  var r = new SR();
  r.continuous = true;
  r.interimResults = true;
  r.lang = 'en-US';

  r.onresult = function (event) {
    var interim = '';
    for (var i = event.resultIndex; i < event.results.length; i++) {
      var chunk = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        appendFinal(cleanDictation(chunk));
      } else {
        interim += chunk;
      }
    }
    interimText = cleanDictation(interim);
    setInterim(interimText);
    readBack();
    var el = activeEl();
    el.scrollTop = el.scrollHeight;
  };

  r.onerror = function (event) {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      stopListening();
      setStatus('microphone permission denied');
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      setStatus('recognition error: ' + event.error);
    }
  };

  // Chrome stops on its own after a pause; restart so dictation feels continuous.
  r.onend = function () {
    if (!listening) { setStatus('idle'); return; }
    try { r.start(); } catch (e) { /* already starting */ }
  };

  return r;
}

function startListening() {
  if (!SR) { setStatus('this browser has no Web Speech API - use Chrome or Edge'); return; }
  if (!recognition) { recognition = buildRecognition(); }
  listening = true;
  try { recognition.start(); } catch (e) { /* already started */ }
  $('mic').textContent = 'Stop dictation';
  $('mic').classList.add('on');
  ensureCaret();
  setStatus('listening - say "period" or "comma" for punctuation');
}

function stopListening() {
  if (!listening) { return; }
  listening = false;
  if (recognition) { try { recognition.stop(); } catch (e) { /* not started */ } }
  if (interimText) {
    var pending = interimText.trim();
    removeInterim();
    interimText = '';
    appendFinal(pending);
    readBack();
  }
  $('mic').textContent = 'Start dictation';
  $('mic').classList.remove('on');
  setStatus('idle');
}

$('mic').addEventListener('click', function () {
  if (listening) { stopListening(); } else { startListening(); }
});

function setStatus(s) { $('mic-status').textContent = s; }

// -- wickets and evaluation --------------------------------------------------

function pullWickets() {
  var link = $('refresh-wickets');
  link.disabled = true;
  link.textContent = 'pulling...';
  $('checklist-empty').textContent = 'Pulling wickets from the requirements...';
  return fetch(withCourse(base() + '/wickets'), { method: 'POST' })
    .then(function (r) { return r.json(); })
    .then(render)
    .catch(function () { })
    .then(function () {
      link.disabled = false;
      link.textContent = 'refresh';
      $('checklist-empty').textContent =
        'Paste the requirements above and the wickets appear here.';
    });
}

$('refresh-wickets').addEventListener('click', function () {
  flushSave().then(pullWickets);
});

$('evaluate').addEventListener('click', function () {
  if (isReply) { analyzeReply(); return; }
  var btn = $('evaluate');
  btn.disabled = true;
  btn.textContent = 'Evaluating...';
  $('eval-meta').textContent = 'asking Claude...';

  flushSave()
    .then(function () {
      return fetch(withCourse(base() + '/evaluate'), { method: 'POST' });
    })
    .then(function (r) { return r.json(); })
    .then(render)
    .catch(function (e) {
      $('eval-error').textContent = String(e);
      $('eval-error').hidden = false;
    })
    .then(function () {
      btn.disabled = false;
      btn.textContent = 'Evaluate';
    });
});


// -- inline (a)/(b)/(c) lists become real indented bullets -------------------

// Claude returns enumerated prompts inline: "Answer ONE: (a) foo (b) bar".
// Split those onto their own indented lines. Only fires on a genuine run
// starting at (a) or (1), so a stray "(a)" mid-sentence is left alone.
function splitEnumerated(text) {
  var re = /\(([a-z]|\d{1,2})\)\s*/gi;
  var marks = [], m;
  while ((m = re.exec(text)) !== null) {
    marks.push({ at: m.index, end: re.lastIndex, tag: m[1].toLowerCase() });
  }
  if (marks.length < 2) { return null; }

  var alpha = 'abcdefghijklmnopqrstuvwxyz';
  var first = marks[0].tag;
  var isAlpha = alpha.indexOf(first) === 0;
  var isNum = first === '1';
  if (!isAlpha && !isNum) { return null; }
  for (var i = 0; i < marks.length; i++) {
    var want = isAlpha ? alpha[i] : String(i + 1);
    if (marks[i].tag !== want) { return null; }   // not a clean run
  }

  var items = [];
  for (var j = 0; j < marks.length; j++) {
    var stop = (j + 1 < marks.length) ? marks[j + 1].at : text.length;
    items.push({ tag: marks[j].tag, body: text.slice(marks[j].end, stop).trim() });
  }
  return { lead: text.slice(0, marks[0].at).trim(), items: items };
}

// Renders into el: plain text, or a lead line plus an indented list.
function writeEnumerated(el, text) {
  var parts = splitEnumerated(text);
  if (!parts) { el.textContent = text; return; }
  if (parts.lead) {
    var lead = document.createElement('div');
    lead.textContent = parts.lead;
    el.appendChild(lead);
  }
  var ul = document.createElement('ul');
  ul.className = 'enum';
  parts.items.forEach(function (it) {
    var li = document.createElement('li');
    var tag = document.createElement('span');
    tag.className = 'enum-tag';
    tag.textContent = '(' + it.tag + ')';
    li.appendChild(tag);
    li.appendChild(document.createTextNode(' ' + it.body));
    ul.appendChild(li);
  });
  el.appendChild(ul);
}

// -- rendering ---------------------------------------------------------------

function render(s) {
  if (!s) { return; }
  // A save fired on switch answers for the assignment we just left; its reply can
  // land after the new one has drawn. Only render what matches the current pick.
  if (s.week !== week || s.id !== assignmentId) { return; }

  $('wc').textContent = s.word_count;
  $('draft-words').textContent = s.word_count + (s.word_count === 1 ? ' word' : ' words');
  $('target-out').textContent = s.target_words;
  $('pct').textContent = s.percent;
  $('bar').style.width = Math.min(100, s.percent) + '%';

  $('eval-meta').textContent = s.last_eval
    ? 'evaluated ' + new Date(s.last_eval).toLocaleTimeString()
    : 'not evaluated yet';

  var errEl = $('eval-error');
  errEl.textContent = s.eval_error || '';
  errEl.hidden = !s.eval_error;

  var list = s.checklist || [];
  var done = list.filter(function (r) { return r.satisfied; }).length;
  $('wicket-count').textContent = list.length ? done + '/' + list.length + ' met' : '';
  $('checklist-empty').hidden = list.length > 0;

  var ul = $('checklist');
  ul.innerHTML = '';
  list.forEach(function (r) {
    var li = document.createElement('li');
    if (r.satisfied) { li.className = 'done'; }

    var box = document.createElement('span');
    box.className = 'box';
    box.textContent = '✓';

    var wrap = document.createElement('div');
    var text = document.createElement('span');
    text.className = 'text';
    writeEnumerated(text, r.text);
    wrap.appendChild(text);

    if (r.evidence) {
      var ev = document.createElement('span');
      ev.className = 'evidence';
      ev.textContent = r.evidence;
      wrap.appendChild(ev);
    }

    li.appendChild(box);
    li.appendChild(wrap);
    ul.appendChild(li);
  });
}


// -- interview ---------------------------------------------------------------

function setTab(which) {
  if (which === true) { which = 'interview'; }
  if (which === false) { which = 'draft'; }
  stopListening();
  interviewMode = (which === 'interview');
  ['materials', 'draft', 'interview', 'notes'].forEach(function (name) {
    $('tab-' + name).classList.toggle('on', name === which);
    $('pane-' + name).hidden = (name !== which);
  });
}

$('tab-materials').addEventListener('click', function () { setTab('materials'); });
$('tab-draft').addEventListener('click', function () { setTab('draft'); });
$('tab-interview').addEventListener('click', function () { setTab('interview'); });
$('tab-notes').addEventListener('click', function () { setTab('notes'); });

function renderInterview() {
  var log = $('interview-log');
  log.innerHTML = '';
  // everything except the open question is history
  interview.slice(0, -1).forEach(function (t) {
    var d = document.createElement('div');
    d.className = 'qa';
    var q = document.createElement('div');
    q.className = 'qa-q';
    q.textContent = t.q;
    var a = document.createElement('div');
    a.className = 'qa-a';
    a.textContent = t.a;
    d.appendChild(q);
    d.appendChild(a);
    log.appendChild(d);
  });

  var open = interview[interview.length - 1];
  $('current-q').textContent = '';
  if (open) { writeEnumerated($('current-q'), open.q); }
  $('answer').textContent = open ? (open.a || '') : '';
  $('next-q').textContent = interview.length
    ? 'Save answer & next question'
    : 'Start interview';
}

$('next-q').addEventListener('click', function () {
  var btn = $('next-q');
  btn.disabled = true;
  btn.textContent = 'Thinking...';
  stopListening();
  readBack();

  flushSave()
    .then(function () {
      return fetch(withCourse(base() + '/interview/next'), { method: 'POST' });
    })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      interview = d.interview || [];
      sources = d.sources || [];
      materials = d.materials || [];
      isReply = (d.kind === 'reply');
      citeStyle = d.citation_style || '';
      mates = d.classmate_posts || [];
      replyAnalysis = d.analysis || null;
      applyReplyMode();
      renderInterview();
      renderSources();
      renderMaterials();
      render(d);
      if (d.interview_done) {
        $('current-q').textContent =
          'That covers every wicket. Switch to the Draft tab and write it up.';
      }
    })
    .catch(function () { })
    .then(function () {
      btn.disabled = false;
      if (!$('next-q').textContent.indexOf) { return; }
      btn.textContent = interview.length ? 'Save answer & next question' : 'Start interview';
    });
});


$('build-draft').addEventListener('click', function () {
  var btn = $('build-draft');
  btn.disabled = true;
  btn.textContent = 'Assembling...';
  stopListening();
  readBack();

  flushSave()
    .then(function () {
      return fetch(withCourse(base() + '/assemble'), { method: 'POST' });
    })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      render(d);
      if (!d.assembled) { return; }

      // Never clobber existing draft text without being asked.
      if (finalText.trim() && !window.confirm(
          'Replace the ' + finalText.trim().split(/\s+/).length +
          ' words already in your draft with the assembled version?')) {
        return;
      }
      finalText = d.assembled;
      transcriptEl.textContent = finalText;
      updateCount();
      scheduleSave();

      var g = $('gaps');
      if (d.gaps && d.gaps.length) {
        g.innerHTML = '<h3>Not covered by your answers</h3>';
        var ul = document.createElement('ul');
        d.gaps.forEach(function (x) {
          var li = document.createElement('li');
          li.textContent = x;
          ul.appendChild(li);
        });
        g.appendChild(ul);
        g.hidden = false;
      } else {
        g.hidden = true;
      }
      setTab(false);
    })
    .catch(function () { })
    .then(function () {
      btn.disabled = false;
      btn.textContent = 'Build draft from interview';
    });
});


// -- resizable wickets / draft divider ---------------------------------------

(function () {
  var MIN = 220, GAP = 320;   // leave room for the draft on the other side
  var panels = document.querySelector('.panels');
  var bar = $('splitter');

  try {
    var saved = localStorage.getItem('bumblebee.wickets-w');
    if (saved) { panels.style.setProperty('--wickets-w', saved); }
  } catch (e) { /* private window */ }

  function onMove(ev) {
    var w = ev.clientX - panels.getBoundingClientRect().left;
    w = Math.max(MIN, Math.min(w, panels.clientWidth - GAP));
    panels.style.setProperty('--wickets-w', w + 'px');
  }

  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('resizing');
    bar.classList.remove('dragging');
    try {
      localStorage.setItem('bumblebee.wickets-w',
                           panels.style.getPropertyValue('--wickets-w'));
    } catch (e) { /* private window */ }
  }

  bar.addEventListener('mousedown', function (e) {
    e.preventDefault();
    document.body.classList.add('resizing');
    bar.classList.add('dragging');
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  // double-click snaps back to the default
  bar.addEventListener('dblclick', function () {
    panels.style.removeProperty('--wickets-w');
    try { localStorage.removeItem('bumblebee.wickets-w'); } catch (e) { }
  });
})();


// -- notes: sources and snippets ---------------------------------------------

function renderSources() {
  var box = $('sources');
  box.innerHTML = '';
  $('sources-empty').hidden = sources.length > 0;

  sources.forEach(function (s) {
    var el = document.createElement('div');
    el.className = 'source';

    var head = document.createElement('div');
    head.className = 'source-head';

    var caret = document.createElement('span');
    caret.className = 'source-caret';
    caret.textContent = s.collapsed ? '▶' : '▼';

    var kind = document.createElement('span');
    var isFile = (s.kind === 'pdf' || s.kind === 'material');
    kind.className = 'source-kind' + (isFile ? ' pdf' : '');
    kind.textContent = s.kind === 'material' ? 'READING' : (s.kind === 'pdf' ? 'PDF' : 'LINK');
    head.appendChild(kind);

    var name = document.createElement('span');
    name.className = 'source-name';
    name.textContent = s.name || s.url;
    name.title = 'Double-click to rename';
    name.addEventListener('dblclick', function (e) {
      e.stopPropagation();
      var v = window.prompt('Source name', s.name || '');
      if (v) { s.name = v; renderSources(); scheduleSave(); }
    });

    var count = document.createElement('span');
    count.className = 'source-count';
    var words = (s.notes || '').trim() ? s.notes.trim().split(/\s+/).length : 0;
    count.textContent = words ? words + ' words' : '';

    head.appendChild(caret);
    head.appendChild(name);
    head.appendChild(count);

    var href = (s.kind === 'pdf') ? fileUrl(s)
             : (s.kind === 'material') ? withCourse(base() + '/materials/' + encodeURIComponent(s.file))
             : s.url;
    if (href) {
      var open = document.createElement('a');
      open.className = 'source-open';
      open.href = href;
      open.target = '_blank';
      open.rel = 'noreferrer';
      open.textContent = 'open';
      open.addEventListener('click', function (e) { e.stopPropagation(); });
      head.appendChild(open);
    }

    var del = document.createElement('button');
    del.className = 'source-del';
    del.textContent = 'remove';
    del.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!window.confirm('Remove "' + (s.name || s.url) + '" and its notes?')) { return; }
      if (s.kind === 'pdf' && s.file) {   // materials are removed from their own tab
        fetch(fileUrl(s), { method: 'DELETE' }).catch(function () { });
      }
      sources = sources.filter(function (x) { return x.id !== s.id; });
      renderSources();
      scheduleSave();
    });
    head.appendChild(del);

    head.addEventListener('click', function () {
      s.collapsed = !s.collapsed;
      renderSources();
      scheduleSave();
    });

    var body = document.createElement('div');
    body.className = 'source-body';
    body.hidden = !!s.collapsed;

    if (s.kind === 'pdf' || s.kind === 'material' || /^https?:/i.test(s.url)) {
      var u = document.createElement('span');
      u.className = 'source-url';
      u.textContent = s.kind === 'pdf' ? ('sources/week' + pad(week) + '/' + assignmentId + '/' + s.file)
                    : s.kind === 'material' ? ('materials/week' + pad(week) + '/' + assignmentId + '/' + s.file)
                    : s.url;
      body.appendChild(u);
    }

    var notes = document.createElement('div');
    notes.className = 'snippets';
    notes.contentEditable = 'true';
    notes.spellcheck = true;
    notes.setAttribute('data-placeholder', 'Paste snippets from this source here.');
    notes.textContent = s.notes || '';
    notes.addEventListener('input', function () {
      s.notes = notes.innerText;
      // update just the chip; a full re-render here would drop the caret
      var w = s.notes.trim() ? s.notes.trim().split(/\s+/).length : 0;
      count.textContent = w ? w + ' words' : '';
      scheduleSave();
    });
    notes.addEventListener('paste', function (e) {
      e.preventDefault();
      document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    body.appendChild(notes);

    el.appendChild(head);
    el.appendChild(body);
    box.appendChild(el);
  });
}

function addSource() {
  var input = $('source-url');
  var raw = input.value.trim();
  if (!raw) { return; }
  var btn = $('add-source');
  btn.disabled = true;
  btn.textContent = 'Looking up...';

  fetch('/api/source-title', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: raw })
  })
    .then(function (r) { return r.json(); })
    .catch(function () { return { name: raw, url: raw }; })
    .then(function (d) {
      sources.push({
        id: 's' + Date.now(),
        kind: 'link',
        file: '',
        url: raw,
        name: (d && d.name) || raw,
        notes: '',
        collapsed: false
      });
      input.value = '';
      renderSources();
      scheduleSave();
      btn.disabled = false;
      btn.textContent = 'Add source';
    });
}

$('add-source').addEventListener('click', addSource);
$('source-url').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') { e.preventDefault(); addSource(); }
});


// -- dropping PDFs in ---------------------------------------------------------

function pad(n) { return (n < 10 ? '0' : '') + n; }
function fileUrl(s) { return withCourse(base() + '/file/' + encodeURIComponent(s.file)); }

(function () {
  var pane = $('pane-notes');
  var veil = $('drop-veil');
  var depth = 0;   // dragenter/leave fire per child; count them

  function show(on) { veil.hidden = !on; }

  ['dragenter', 'dragover'].forEach(function (ev) {
    pane.addEventListener(ev, function (e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) {
        return;   // let text drags alone
      }
      e.preventDefault();
      if (ev === 'dragenter') { depth++; }
      show(true);
    });
  });

  pane.addEventListener('dragleave', function () {
    depth = Math.max(0, depth - 1);
    if (!depth) { show(false); }
  });

  pane.addEventListener('drop', function (e) {
    e.preventDefault();
    depth = 0;
    show(false);
    var files = Array.prototype.slice.call(e.dataTransfer.files || []);
    var pdfs = files.filter(function (f) { return /\.pdf$/i.test(f.name); });
    if (!pdfs.length) {
      if (files.length) { window.alert('Only PDFs can be dropped in.'); }
      return;
    }
    uploadNext(pdfs, 0);
  });

  function uploadNext(list, i) {
    if (i >= list.length) { renderSources(); flushSave(); return; }
    var f = list[i];
    var body = new FormData();
    body.append('file', f, f.name);
    $('sources-empty').textContent = 'Saving ' + f.name + '...';
    $('sources-empty').hidden = false;

    fetch(withCourse(base() + '/upload'), { method: 'POST', body: body })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.error) { window.alert(d.error); return; }
        sources.push({
          id: 's' + Date.now() + i,
          kind: 'pdf',
          file: d.file,
          url: '',
          name: d.name,
          notes: '',
          collapsed: false
        });
      })
      .catch(function () { window.alert('Could not save ' + f.name); })
      .then(function () {
        $('sources-empty').textContent =
          'No sources yet. Paste a link above, or drag a PDF anywhere onto this panel.';
        uploadNext(list, i + 1);
      });
  }
})();

// a stray drop outside the pane should not navigate away from the app
['dragover', 'drop'].forEach(function (ev) {
  window.addEventListener(ev, function (e) {
    if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) {
      e.preventDefault();
    }
  });
});


// -- materials: dropped PDFs rendered as a reading window --------------------

function materialUrl(m) { return withCourse(base() + '/materials/' + encodeURIComponent(m.file)); }

function renderMaterials() {
  var sel = $('material-select');
  var keep = sel.value;
  sel.innerHTML = '';
  materials.forEach(function (m) {
    var o = document.createElement('option');
    o.value = m.file;
    o.textContent = m.name + (m.pages ? '  (' + m.pages + ' pp)' : '');
    sel.appendChild(o);
  });

  var has = materials.length > 0;
  $('materials-empty').hidden = has;
  sel.hidden = !has;
  $('material-open').hidden = !has;
  $('material-remove').hidden = !has;

  if (!has) { $('reader').innerHTML = ''; $('material-meta').textContent = ''; return; }
  sel.value = (keep && materials.some(function (m) { return m.file === keep; })) ? keep
                                                                                 : materials[0].file;
  showMaterial(sel.value);
}

function showMaterial(file) {
  var m = materials.filter(function (x) { return x.file === file; })[0];
  if (!m) { return; }
  var reader = $('reader');
  reader.textContent = '';
  $('material-meta').textContent = 'reading...';

  fetch(withCourse(base() + '/materials/' + encodeURIComponent(file) + '/text'))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (d.error) {
        $('material-meta').textContent = d.message || d.error;
        reader.innerHTML = '';
        var warn = document.createElement('div');
        warn.className = 'pg';
        warn.textContent = (d.message || d.error) + '  — use "remove" to clear it.';
        reader.appendChild(warn);
        return;
      }
      reader.innerHTML = '';
      var lines = 0, sentSeq = 0;
      (d.pages || []).forEach(function (page, i) {
        var head = document.createElement('div');
        head.className = 'pg';
        head.textContent = 'Page ' + (i + 1);
        reader.appendChild(head);

        // Map every character of the page to a sentence number, so a sentence
        // that runs across several lines still highlights as one thing.
        var joined = page.join('\n');
        var owner = new Array(joined.length);
        var start = 0, si = sentSeq;
        for (var c = 0; c < joined.length; c++) {
          owner[c] = si;
          if (END_PUNCT.test(joined[c]) && !isAbbrev(joined, c)) {
            // consume any closing quote/bracket and trailing space
            var k = c + 1;
            while (k < joined.length && /["'\)\]\s]/.test(joined[k])) { owner[k] = si; k++; }
            if (k < joined.length) { si++; }
            c = k - 1;
          }
        }
        sentSeq = si + 1;

        var pos = 0;
        page.forEach(function (ln) {
          var el = document.createElement('span');
          el.className = 'line';
          el.setAttribute('data-page', i + 1);

          var runStart = 0;
          for (var x = 1; x <= ln.length; x++) {
            var here = owner[pos + x] , prev = owner[pos + x - 1];
            if (x === ln.length || here !== prev) {
              var seg = document.createElement('span');
              seg.className = 'seg';
              seg.setAttribute('data-sent', prev);
              seg.textContent = ln.slice(runStart, x);
              el.appendChild(seg);
              runStart = x;
            }
          }
          if (!ln.length) { el.appendChild(document.createTextNode('')); }

          reader.appendChild(el);
          pos += ln.length + 1;   // +1 for the newline used when joining
          lines++;
        });
      });

      $('material-meta').textContent = lines
        ? lines + ' lines across ' + (d.pages || []).length + ' pages'
          + (d.removed ? '  (' + d.removed + ' running-head lines stripped)' : '')
        : 'no text found - looks like a scanned PDF';
      applyHlMode();
    })
    .catch(function () { $('material-meta').textContent = 'could not read that file'; });
}

$('material-select').addEventListener('change', function () { showMaterial(this.value); });

$('material-open').addEventListener('click', function () {
  var f = $('material-select').value;
  if (f) { window.open(withCourse(base() + '/materials/' + encodeURIComponent(f)), '_blank'); }
});

$('material-remove').addEventListener('click', function () {
  var f = $('material-select').value;
  var m = materials.filter(function (x) { return x.file === f; })[0];
  if (!m || !window.confirm('Remove "' + m.name + '" and its extracted text?')) { return; }
  fetch(materialUrl(m), { method: 'DELETE' }).catch(function () { });
  materials = materials.filter(function (x) { return x.file !== f; });
  renderMaterials();
  flushSave();
});

(function () {
  var pane = $('pane-materials');
  var veil = $('mat-veil');
  var depth = 0;

  ['dragenter', 'dragover'].forEach(function (ev) {
    pane.addEventListener(ev, function (e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) { return; }
      e.preventDefault();
      if (ev === 'dragenter') { depth++; }
      veil.hidden = false;
    });
  });

  pane.addEventListener('dragleave', function () {
    depth = Math.max(0, depth - 1);
    if (!depth) { veil.hidden = true; }
  });

  pane.addEventListener('drop', function (e) {
    e.preventDefault();
    depth = 0;
    veil.hidden = true;
    var files = Array.prototype.slice.call(e.dataTransfer.files || []);
    var pdfs = files.filter(function (f) { return /\.pdf$/i.test(f.name); });
    if (!pdfs.length) {
      if (files.length) { window.alert('Only PDFs can be dropped in.'); }
      return;
    }
    next(pdfs, 0);
  });

  function next(list, i) {
    if (i >= list.length) { renderMaterials(); flushSave(); return; }
    var f = list[i];
    var body = new FormData();
    body.append('file', f, f.name);
    $('material-meta').textContent = 'reading ' + f.name + '...';

    fetch(withCourse(base() + '/materials'), { method: 'POST', body: body })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.error) { window.alert(d.error); return; }
        if (d.warning) { window.alert(f.name + ': ' + d.warning); }
        materials.push({ id: 'm' + Date.now() + i, file: d.file, name: d.name, pages: d.pages });
        $('material-select').value = d.file;
      })
      .catch(function () { window.alert('Could not read ' + f.name); })
      .then(function () { next(list, i + 1); });
  }
})();


// -- highlighting in the reader captures a snippet into Notes ----------------

var MIN_SNIPPET = 15;      // shorter than this is almost always a stray click-drag
var lastCaptured = '';
var toastTimer = null;

function pageRangeOf(sel) {
  // walk the selected range and collect the data-page of every line it touches
  var pages = {};
  try {
    var range = sel.getRangeAt(0);
    var lines = $('reader').querySelectorAll('.line');
    Array.prototype.forEach.call(lines, function (el) {
      if (range.intersectsNode(el)) { pages[el.getAttribute('data-page')] = 1; }
    });
  } catch (e) { /* fall through */ }
  var nums = Object.keys(pages).map(Number).sort(function (a, b) { return a - b; });
  if (!nums.length) { return ''; }
  return nums.length === 1 ? 'p. ' + nums[0]
                           : 'pp. ' + nums[0] + '-' + nums[nums.length - 1];
}

function sourceForMaterial(m) {
  var found = sources.filter(function (s) {
    return s.kind === 'material' && s.file === m.file;
  })[0];
  if (found) { return found; }
  var s = {
    id: 's' + Date.now(),
    kind: 'material',
    file: m.file,
    url: '',
    name: m.name,
    notes: '',
    collapsed: false
  };
  sources.push(s);
  return s;
}

function showToast(text, undo) {
  $('toast-text').textContent = text;
  $('toast').hidden = false;
  if (toastTimer) { clearTimeout(toastTimer); }
  toastTimer = setTimeout(function () { $('toast').hidden = true; }, 4500);
  $('toast-undo').onclick = function () {
    undo();
    $('toast').hidden = true;
  };
}

$('reader').addEventListener('mouseup', function () {
  setTimeout(function () {          // let the selection settle
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed) { return; }
    var text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < MIN_SNIPPET || text === lastCaptured) { return; }

    var m = materials.filter(function (x) { return x.file === $('material-select').value; })[0];
    if (!m) { return; }

    lastCaptured = text;
    var s = sourceForMaterial(m);
    var cite = pageRangeOf(sel);
    var entry = '"' + text + '"' + (cite ? ' (' + cite + ')' : '');
    var before = s.notes;
    s.notes = (s.notes ? s.notes.replace(/\s*$/, '') + '\n\n' : '') + entry;

    renderSources();
    scheduleSave();
    sel.removeAllRanges();

    showToast('Snippet added to ' + s.name + (cite ? ' (' + cite + ')' : ''), function () {
      s.notes = before;
      if (!s.notes) {
        sources = sources.filter(function (x) { return x.id !== s.id; });
      }
      lastCaptured = '';
      renderSources();
      scheduleSave();
    });
  }, 0);
});


// -- reader font size ---------------------------------------------------------

(function () {
  var MIN = 12, MAX = 34, size = 16;

  try {
    var saved = parseInt(localStorage.getItem('bumblebee.reader-size'), 10);
    if (saved >= MIN && saved <= MAX) { size = saved; }
  } catch (e) { /* private window */ }

  function apply() {
    $('reader').style.setProperty('--reader-size', size + 'px');
    $('font-size').textContent = size + 'px';
    $('font-down').disabled = size <= MIN;
    $('font-up').disabled = size >= MAX;
    try { localStorage.setItem('bumblebee.reader-size', size); } catch (e) { }
  }

  function bump(by) { size = Math.max(MIN, Math.min(MAX, size + by)); apply(); }

  $('font-down').addEventListener('click', function () { bump(-2); });
  $('font-up').addEventListener('click', function () { bump(2); });

  // ctrl +/- while reading, without zooming the whole page
  $('reader').addEventListener('wheel', function (e) {
    if (!e.ctrlKey) { return; }
    e.preventDefault();
    bump(e.deltaY < 0 ? 2 : -2);
  }, { passive: false });

  apply();
})();


// -- highlight mode: line or sentence ----------------------------------------

var END_PUNCT = /[.!?]/;

// crude but effective: do not break after common abbreviations or initials
var ABBREV = /(?:^|\s)(?:[A-Z]|[Ee]\.g|[Ii]\.e|etc|vs|cf|Dr|Mr|Mrs|Ms|Prof|St|No|Vol|pp|ed|eds|Jr|Sr|U\.S|Fig)$/;

function isAbbrev(text, i) {
  if (text[i] !== '.') { return false; }
  return ABBREV.test(text.slice(Math.max(0, i - 8), i));
}

var hlMode = 'line';
try {
  var savedMode = localStorage.getItem('bumblebee.hl-mode');
  if (savedMode === 'sent' || savedMode === 'line') { hlMode = savedMode; }
} catch (e) { /* private window */ }

function applyHlMode() {
  var reader = $('reader');
  reader.classList.toggle('mode-line', hlMode === 'line');
  reader.classList.toggle('mode-sent', hlMode === 'sent');
  $('hl-mode').textContent = 'Highlight: ' + (hlMode === 'line' ? 'line' : 'sentence');
}

$('hl-mode').addEventListener('click', function () {
  hlMode = (hlMode === 'line') ? 'sent' : 'line';
  try { localStorage.setItem('bumblebee.hl-mode', hlMode); } catch (e) { }
  clearLit();
  applyHlMode();
});

function clearLit() {
  var on = $('reader').querySelectorAll('.seg.lit');
  Array.prototype.forEach.call(on, function (el) { el.classList.remove('lit'); });
}

$('reader').addEventListener('mouseover', function (e) {
  if (hlMode !== 'sent') { return; }
  var seg = e.target.closest ? e.target.closest('.seg') : null;
  if (!seg) { return; }
  var id = seg.getAttribute('data-sent');
  clearLit();
  var all = $('reader').querySelectorAll('.seg[data-sent="' + id + '"]');
  Array.prototype.forEach.call(all, function (el) { el.classList.add('lit'); });
});

$('reader').addEventListener('mouseleave', clearLit);

applyHlMode();


// -- reply worksheet ----------------------------------------------------------

// A Reply slot is not a draft-with-tabs; it is a worksheet about someone else's
// post. Swap the whole right panel rather than adding a fifth tab.
function applyReplyMode() {
  document.body.classList.toggle('reply-mode', isReply);
  // discussion-kind assignments now live entirely in the embedded editor below;
  // the wickets sidebar and the materials/interview/notes tabs are its old,
  // now-unused workflow - "Your checks" and drag-dropping a source's PDF replace them
  document.body.classList.toggle('discuss-mode', !isReply);
  $('pane-reply').hidden = !isReply;
  $('pane-reply-out').hidden = !isReply;
  $('reply-splitter').hidden = !isReply;
  $('evaluate').hidden = !isReply;
  // a discussion-kind assignment gets the richer paragraph/sources/checks editor,
  // shown right here instead of the plain dictation box
  var frame = $('discussFrame'), wantSrc = '/starscream/static/discuss.html?week=' + week + '&aid=' + assignmentId + '&course=' + encodeURIComponent(course);
  if (!isReply) {
    $('transcript').hidden = true;
    frame.hidden = false;
    if (frame.dataset.src !== wantSrc) { frame.src = wantSrc; frame.dataset.src = wantSrc; }
  } else {
    frame.hidden = true;
    $('transcript').hidden = false;
  }
  moveDraftControls(isReply);
  if (isReply) {
    ['materials', 'interview', 'notes'].forEach(function (n) { $('pane-' + n).hidden = true; });
    $('pane-draft').hidden = false;
    interviewMode = false;
    $('evaluate').textContent = 'Analyze reply';
    renderMates();
    renderReplyAnalysis();
  } else {
    $('evaluate').textContent = 'Evaluate';
    setTab('draft');
  }
}

// In reply mode the mic, the analyse button and the word count belong beside
// "Your draft", not in the top bar. The nodes are moved rather than duplicated
// so every listener already attached keeps working.
var controlHome = null;
function moveDraftControls(toDraft) {
  var slot = $('draft-controls');
  var mic = $('mic'), go = $('evaluate');
  if (!controlHome) { controlHome = mic.parentNode; }
  if (toDraft) {
    slot.appendChild(mic);
    slot.appendChild(go);
  } else if (mic.parentNode === slot) {
    controlHome.insertBefore(mic, $('mic-status'));
    controlHome.insertBefore(go, $('mic-status'));
  }
}

function collectMates() {
  return Array.prototype.map.call($('mates').children, function (el) {
    return { author: el.querySelector('.mate-author').value,
             subject: el.querySelector('.mate-name').value,
             body: el.querySelector('.mate-text').innerText };
  });
}

function renderMates() {
  var box = $('mates');
  box.innerHTML = '';
  box.appendChild(mateRow(mates[0] || {}));
}

function mateRow(m) {
  var el = document.createElement('div');
  el.className = 'mate';

  var top = document.createElement('div');
  top.className = 'mate-top';

  var author = document.createElement('input');
  author.className = 'mate-author';
  author.placeholder = 'Name';                    // short so field-sizing starts at 1in, not the label width
  author.setAttribute('aria-label', "Classmate's name");
  author.value = m.author || '';
  author.addEventListener('input', markMates);

  var name = document.createElement('input');
  name.className = 'mate-name';
  name.placeholder = 'Thread subject';
  name.value = m.subject || '';
  name.addEventListener('input', markMates);

  top.appendChild(author);
  top.appendChild(name);

  var body = document.createElement('div');
  body.className = 'mate-text';
  body.contentEditable = 'true';
  body.spellcheck = true;
  body.setAttribute('data-placeholder', 'Paste their post here.');
  body.textContent = m.body || '';
  body.addEventListener('input', markMates);
  body.addEventListener('paste', function (e) {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });

  el.appendChild(top);
  el.appendChild(body);

  var files = document.createElement('div');
  files.className = 'mate-files';
  materials.forEach(function (mat) {
    var row = document.createElement('div');
    row.className = 'mate-file';
    var a = document.createElement('a');
    a.href = withCourse(base() + '/materials/' + encodeURIComponent(mat.file));
    a.target = '_blank';
    a.rel = 'noreferrer';
    a.textContent = mat.name + (mat.pages ? '  (' + mat.pages + ' pp)' : '');
    var rm = document.createElement('button');
    rm.className = 'link';
    rm.textContent = 'remove';
    rm.addEventListener('click', function () {
      if (!window.confirm('Remove ' + mat.name + '?')) { return; }
      fetch(withCourse(base() + '/materials/' + encodeURIComponent(mat.file)), { method: 'DELETE' })
        .catch(function () { });
      materials = materials.filter(function (x) { return x.file !== mat.file; });
      renderMates();
      flushSave();
    });
    row.appendChild(a);
    row.appendChild(rm);
    files.appendChild(row);
  });
  el.appendChild(files);
  return el;
}

// dropping their article anywhere on the block attaches it to this reply
(function () {
  var pane = $('pane-reply');
  var veil = $('reply-veil');
  var depth = 0;

  ['dragenter', 'dragover'].forEach(function (ev) {
    pane.addEventListener(ev, function (e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) { return; }
      e.preventDefault();
      if (ev === 'dragenter') { depth++; }
      veil.hidden = false;
    });
  });

  pane.addEventListener('dragleave', function () {
    depth = Math.max(0, depth - 1);
    if (!depth) { veil.hidden = true; }
  });

  pane.addEventListener('drop', function (e) {
    e.preventDefault();
    depth = 0;
    veil.hidden = true;
    var pdfs = Array.prototype.slice.call(e.dataTransfer.files || [])
      .filter(function (f) { return /\.pdf$/i.test(f.name); });
    if (!pdfs.length) { window.alert('Only PDFs can be dropped in.'); return; }
    (function next(i) {
      if (i >= pdfs.length) { renderMates(); flushSave(); return; }
      var body = new FormData();
      body.append('file', pdfs[i], pdfs[i].name);
      $('mates-status').textContent = 'reading ' + pdfs[i].name + '...';
      fetch(withCourse(base() + '/materials'), { method: 'POST', body: body })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d.error) { window.alert(d.error); return; }
          if (d.warning) { window.alert(pdfs[i].name + ': ' + d.warning); }
          materials.push({ id: 'm' + Date.now() + i, file: d.file, name: d.name, pages: d.pages });
        })
        .catch(function () { window.alert('Could not read ' + pdfs[i].name); })
        .then(function () { $('mates-status').textContent = 'saved'; next(i + 1); });
    })(0);
  });
})();

// Fills name, subject and post from a thread copied in Brightspace
// (static/threadparse.js reads it)
$('importThread').addEventListener('click', function () {
  navigator.clipboard.readText().then(function (text) {
    var t = threadParse.parseThread(text);
    if (!t) {
      $('mates-status').textContent = 'clipboard has no thread - copy it from the post page, from the subject down';
      return;
    }
    mates[0] = Object.assign({}, mates[0] || {}, t);
    renderMates();
    markMates();
  }, function () {
    $('mates-status').textContent = 'could not read the clipboard - allow it when the browser asks';
  });
});

function markMates() {
  $('mates-status').textContent = 'unsaved';
  mates = collectMates();
  scheduleSave();
}

function analyzeReply() {
  var btn = $('evaluate');
  btn.disabled = true;
  btn.textContent = 'Analyzing...';
  flushSave()
    .then(function () { return fetch(withCourse(base() + '/analyze-reply'), { method: 'POST' }); })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (d.eval_error) {
        $('eval-error').textContent = d.eval_error;
        $('eval-error').hidden = false;
      } else {
        $('eval-error').hidden = true;
      }
      replyAnalysis = d.analysis || replyAnalysis;
      renderReplyAnalysis();
      render(d);
    })
    .catch(function (e) {
      $('eval-error').textContent = String(e);
      $('eval-error').hidden = false;
    })
    .then(function () {
      btn.disabled = false;
      btn.textContent = 'Analyze reply';
    });
}

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) { e.className = cls; }
  if (text !== undefined) { e.textContent = text; }
  return e;
}

function section(out, title) {
  out.appendChild(el('h3', null, title));
}

function renderReplyAnalysis() {
  var out = $('reply-out');
  out.innerHTML = '';
  var a = replyAnalysis;
  if (!a) {
    out.appendChild(el('p', 'placeholder',
      'No analysis yet. Paste the post, write the reply, then press Analyze reply.'));
    return;
  }

  // what the classmate already said
  (a.classmates || []).forEach(function (c) {
    var d = document.createElement('details');
    var s = document.createElement('summary');
    s.textContent = (c.subject || 'Thread') + ' - what that post covers';
    var b = el('div', 'dbody');
    b.appendChild(el('h4', null, "Already covered - don't repeat it"));
    var u1 = document.createElement('ul');
    (c.already_covered || []).forEach(function (x) { u1.appendChild(el('li', null, x)); });
    b.appendChild(u1);
    b.appendChild(el('h4', null, 'Left open - your room to work'));
    var u2 = document.createElement('ul');
    (c.left_open || []).forEach(function (x) { u2.appendChild(el('li', null, x)); });
    b.appendChild(u2);
    d.appendChild(s);
    d.appendChild(b);
    out.appendChild(d);
  });

  // the rubric now ticks in the wickets panel on the left, so it is not
  // repeated here - only what the wickets cannot show
  if (false) {
    section(out, 'Rubric check');
    var tb = document.createElement('table');
    var hr = document.createElement('tr');
    hr.appendChild(el('th', null, 'Requirement'));
    hr.appendChild(el('th', null, 'Status'));
    tb.appendChild(hr);
    a.criteria.forEach(function (c) {
      var r = document.createElement('tr');
      r.appendChild(el('td', null, c.name));
      var td = document.createElement('td');
      td.appendChild(el('span', c.met ? 'met' : 'unmet', c.met ? 'met' : 'not met'));
      if (c.finding) { td.appendChild(el('span', 'why', c.finding)); }
      r.appendChild(td);
      tb.appendChild(r);
      (c.options || []).forEach(function (o) {
        var sr = document.createElement('tr');
        sr.className = 'sub';
        sr.appendChild(el('td', null, o.name));
        var std = document.createElement('td');
        std.appendChild(el('span', o.met ? 'met' : null, o.met ? 'met' : 'not used'));
        if (o.finding) { std.appendChild(el('span', 'why', o.finding)); }
        sr.appendChild(std);
        tb.appendChild(sr);
      });
    });
    out.appendChild(tb);
  }

  if ((a.gaps || []).length || (a.duplicates || []).length) {
    section(out, 'Open items');
    var ul = document.createElement('ul');
    (a.gaps || []).forEach(function (g) { ul.appendChild(el('li', null, g)); });
    (a.duplicates || []).forEach(function (d) {
      ul.appendChild(el('li', null,
        'Already said in ' + (d.thread || 'that thread') + ': ' + d.point +
        (d.overlap ? ' - ' + d.overlap : '')));
    });
    out.appendChild(ul);
  }

  if ((a.mechanical || []).length) {
    section(out, 'Mechanical corrections');
    var mt = document.createElement('table');
    var mh = document.createElement('tr');
    ['Where', 'As written', 'Fix'].forEach(function (h) { mh.appendChild(el('th', null, h)); });
    mt.appendChild(mh);
    a.mechanical.forEach(function (m) {
      var r = document.createElement('tr');
      r.appendChild(el('td', 'why', m.location || ''));
      r.appendChild(el('td', 'unmet', m.issue || ''));
      r.appendChild(el('td', 'met', m.fix || ''));
      mt.appendChild(r);
    });
    out.appendChild(mt);
  }

  if ((a.accuracy_flags || []).length) {
    section(out, "Claims the readings don't support");
    a.accuracy_flags.forEach(function (x) {
      var c = el('div', 'card acc');
      c.appendChild(el('div', null, x.claim || ''));
      c.appendChild(el('span', 'why', x.concern || ''));
      out.appendChild(c);
    });
  }

  var adv = a.advance || {};
  var groups = [['evidence', 'Outside evidence'],
                ['alternative_view', 'Alternative point of view'],
                ['assessment_insight', 'How the topic might be assessed'],
                ['question', 'Thoughtful question to close on'],
                ['citation', 'Citation']];
  if (groups.some(function (g) { return (adv[g[0]] || []).length; })) {
    section(out, 'Ways to advance learning');
    groups.forEach(function (g) {
      if (!(adv[g[0]] || []).length) { return; }
      var c = el('div', 'crit');
      c.appendChild(el('h3', null, g[1]));
      var ul = document.createElement('ul');
      adv[g[0]].forEach(function (x) { ul.appendChild(el('li', null, x)); });
      c.appendChild(ul);
      out.appendChild(c);
    });
  }

  var u = a.usage;
  if (u) {
    var bar = el('p', 'placeholder');
    bar.style.marginTop = '22px';
    bar.textContent =
      'Token burn: ' + (u.input || 0).toLocaleString() + ' in, ' +
      (u.output || 0).toLocaleString() + ' out, ' +
      (u.cache_write || 0).toLocaleString() + ' written to cache, ' +
      (u.cache_read || 0).toLocaleString() + ' read back  ·  ' +
      u.calls + (u.calls === 1 ? ' call' : ' calls') +
      (u.digest_built ? ' (incl. building the evidence sheet)' : '') +
      '  ·  plan tokens, would be $' + (u.cost_usd || 0) + ' on the API';
    out.appendChild(bar);
  }

  section(out, 'Reference list - always include');
  if ((a.reference_list || []).length) {
    a.reference_list.forEach(function (r) {
      out.appendChild(el('div', 'card ref', r));
    });
  } else {
    out.appendChild(el('p', 'placeholder', 'No reference entries returned.'));
  }
}


// The dropdown shows "Reply 1: <thread subject>", so it has to follow the
// subject field rather than waiting for a reload.
function refreshReplyLabel() {
  var mate = collectMates()[0] || {};
  var subject = mate.subject || '', author = mate.author || '';
  var sel = $('assignment-select');
  var opt = sel.options[sel.selectedIndex];
  if (!opt) { return; }
  var w = weekEntry(week);
  var entry = (w ? w.assignments : []).filter(function (a) { return a.id === assignmentId; })[0];
  if (entry) { entry.subject = subject; entry.author = author; }
  var base_name = entry ? entry.name
                        : opt.textContent.replace(/^[\u00a0\u2713 ]+/, '').split(':')[0];
  // rebuilt through optionLabel, or the tick and the indent are dropped
  opt.textContent = optionLabel(entry
    || { id: assignmentId, name: base_name, subject: subject, author: author, kind: 'reply' });
}


// -- thread / draft divider ---------------------------------------------------

(function () {
  var MIN = 260, GAP = 300;
  var grid = document.querySelector('.panel-tabs');
  var bar = $('reply-splitter');

  try {
    var saved = localStorage.getItem('bumblebee.thread-w');
    if (saved) { grid.style.setProperty('--thread-w', saved); }
  } catch (e) { /* private window */ }

  function onMove(ev) {
    var w = ev.clientX - grid.getBoundingClientRect().left;
    w = Math.max(MIN, Math.min(w, grid.clientWidth - GAP));
    grid.style.setProperty('--thread-w', w + 'px');
  }

  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('resizing');
    bar.classList.remove('dragging');
    try {
      localStorage.setItem('bumblebee.thread-w', grid.style.getPropertyValue('--thread-w'));
    } catch (e) { /* private window */ }
  }

  bar.addEventListener('mousedown', function (e) {
    e.preventDefault();
    document.body.classList.add('resizing');
    bar.classList.add('dragging');
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  bar.addEventListener('dblclick', function () {
    grid.style.removeProperty('--thread-w');
    try { localStorage.removeItem('bumblebee.thread-w'); } catch (e) { }
  });
})();


// -- copy the draft itself ----------------------------------------------------

// A copy of the draft with the reference list italicised: every line under a
// "References" line that reads like a reference and has no italics of its own
// goes through static/refitalic.js. The draft on screen is left as typed.
function italicRefs(el) {
  var out = el.cloneNode(true), inRefs = false;
  Array.prototype.forEach.call(out.children, function (d) {
    var t = d.textContent.trim();
    if (/^references:?$/i.test(t)) { inRefs = true; return; }
    if (!inRefs || d.querySelector('i, em')) { return; }
    if (/\((?:1[6-9]|20)\d\d[a-z]?|n\.\s*d\.\)|\b(?:1[6-9]|20)\d\d[a-z]?\.\s/.test(t)) {
      d.innerHTML = refItalic.autoItalic(t, /\bAPA\b/i.test(citeStyle));
    }
  });
  return out;
}

$('copy-draft').addEventListener('click', function () {
  var btn = $('copy-draft');
  var html = italicRefs($('transcript')).innerHTML;
  var text = $('transcript').innerText;
  var done = function () {
    btn.textContent = 'Copied';
    setTimeout(function () { btn.textContent = 'Copy draft'; }, 1600);
  };
  var fail = function () { window.alert('Could not copy - check clipboard permission.'); };
  if (window.ClipboardItem) {
    navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([text], { type: 'text/plain' })
    })]).then(done, function () { navigator.clipboard.writeText(text).then(done, fail); });
  } else {
    navigator.clipboard.writeText(text).then(done, fail);
  }
});


// -- copy the check out for a Claude project chat -----------------------------

$('copy-prompt').addEventListener('click', function () {
  var btn = $('copy-prompt');
  btn.disabled = true;
  flushSave()
    .then(function () { return fetch(withCourse(base() + '/reply-prompt')); })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (d.error) { window.alert(d.error); return; }
      return navigator.clipboard.writeText(d.text).then(function () {
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = 'Copy prompt'; }, 1600);
      });
    })
    .catch(function (e) { window.alert(String(e)); })
    .then(function () { btn.disabled = false; });
});
