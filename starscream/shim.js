/* Starscream web copy: runs before Starscream's own page scripts (same UI as at home) and answers its /api/ calls
   from the assignments pushed from home. Storage is the davemost Worker; it sees only a password fingerprint and
   AES-GCM ciphertext. The discussion editor iframe uses its parent's store. */
(function () {
  if (window.parent !== window && window.parent.SS) { window.SS = window.parent.SS; install(); return; }

  const WORKER = 'https://davemost.davemost.workers.dev/starscream';
  const ITER = 250000, IDLE_LOCK_MS = 20 * 60 * 1000, REM_KEY = 'starscream-remember', REM_MS = 30 * 864e5;
  const EDIT_FIELDS = ['requirements_html', 'requirements_text', 'transcript', 'transcript_html', 'discuss',
    'classmate_posts', 'sources', 'interview', 'target_words'];
  const b64d = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64e = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  let readyResolve;
  const SS = window.SS = {items: new Map(), password: null, auth: null, ready: new Promise(r => readyResolve = r)};

  /* ---- crypto: PBKDF2-SHA256 -> AES-256-GCM (same as Starscream webcopy.py) ---- */
  async function keyFor(salt, iter) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(SS.password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter}, base, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  }
  async function decrypt(box) {
    const pt = await crypto.subtle.decrypt({name: 'AES-GCM', iv: b64d(box.iv)}, await keyFor(b64d(box.salt), box.iter || ITER), b64d(box.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  let sessionKey = null, sessionSalt = null;  // one key per session: saves stay fast
  async function encrypt(obj) {
    if (!sessionKey) { sessionSalt = crypto.getRandomValues(new Uint8Array(16)); sessionKey = await keyFor(sessionSalt, ITER); }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, sessionKey, new TextEncoder().encode(JSON.stringify(obj))));
    return {v: 1, iter: ITER, salt: b64e(sessionSalt), iv: b64e(iv), ct: b64e(ct)};
  }
  async function authFor(pw) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('starscream-auth:' + pw)));
    return [...h].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  const realFetch = window.fetch.bind(window);
  async function call(op, extra) {
    const r = await realFetch(WORKER, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({auth: SS.auth, op, ...extra})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.triesLeft = j.triesLeft; throw e; }
    return j;
  }
  SS.save = async item => { item.edited_at = new Date().toISOString(); await call('put', {key: item.key, box: await encrypt(item)}); };

  /* ---- password screen, remember me, idle lock ---- */
  const remembered = () => { try { const r = JSON.parse(localStorage.getItem(REM_KEY)); return r && r.exp > Date.now() ? r.pw : null; } catch (e) { return null; } };
  const remember = pw => { try { localStorage.setItem(REM_KEY, JSON.stringify({pw, exp: Date.now() + REM_MS})); } catch (e) {} };
  const forget = () => { try { localStorage.removeItem(REM_KEY); } catch (e) {} };
  SS.lock = () => { forget(); location.reload(); };

  async function unlock(pw, keep, say) {
    SS.password = pw; SS.auth = await authFor(pw); say('Opening…');
    try {
      const j = await call('list', {});
      SS.items.clear();
      for (const it of j.items || []) {
        const d = await decrypt(it.box);
        if (d.view) SS.items.set(d.key, d);   // older text-only pushes are skipped: push again
      }
      if (keep) remember(pw);
      document.getElementById('ss-lock').remove();
      readyResolve();
      if (!keep && !remembered()) startIdle();
    } catch (err) {
      SS.password = null; forget();
      say(err.status === 401 ? 'Wrong password.' + (err.triesLeft ? ` ${err.triesLeft} tries left before a 15-minute lock.` : '')
        : err.name === 'OperationError' ? 'Wrong password.' : err.message, true);
    }
  }
  function startIdle() {
    let t; const bump = () => { clearTimeout(t); t = setTimeout(SS.lock, IDLE_LOCK_MS); };
    ['keydown', 'mousedown', 'touchstart'].forEach(e => document.addEventListener(e, bump, true)); bump();
  }
  function lockScreen() {
    const d = document.createElement('div'); d.id = 'ss-lock';
    d.innerHTML = `<form><div class="ss-brand">starscream</div>
      <input type="password" placeholder="Password" autocomplete="current-password" required>
      <label><input type="checkbox"> Remember me on this device (30 days)</label>
      <button>Open</button><p class="ss-msg">Your work is encrypted. Hint: dog11</p></form>`;
    const msg = d.querySelector('.ss-msg');
    const say = (t, bad) => { msg.textContent = t; msg.style.color = bad ? '#ff6b6b' : ''; };
    d.querySelector('form').onsubmit = e => { e.preventDefault(); unlock(d.querySelector('[type=password]').value, d.querySelector('[type=checkbox]').checked, say); };
    document.body.append(d);
    const pw = remembered();
    if (pw) unlock(pw, true, say); else d.querySelector('[type=password]').focus();
  }
  const css = document.createElement('style');
  css.textContent = `#ss-lock{position:fixed;inset:0;z-index:99999;background:#05070d;display:grid;place-items:center;font-family:Lato,system-ui,sans-serif;color:#cfe8ff}
    #ss-lock form{display:grid;gap:12px;width:min(340px,90vw)}
    #ss-lock .ss-brand{font-family:TransformersMovie,Lato,sans-serif;font-size:34px;color:#21d4fd;text-align:center;letter-spacing:.04em}
    #ss-lock input[type=password]{padding:10px 12px;background:#0b1220;color:#e6f3ff;border:1px solid rgba(33,212,253,.6);font:inherit}
    #ss-lock label{font-size:13px;color:#8fb3d1;display:flex;gap:6px;align-items:center}
    #ss-lock button{padding:9px;background:transparent;color:#21d4fd;border:1px solid rgba(33,212,253,.75);font:inherit;cursor:pointer;letter-spacing:.08em;text-transform:uppercase}
    #ss-lock .ss-msg{font-size:13px;color:#8fb3d1;margin:0;text-align:center}
    #webPushBtn,#webPullBtn,#delete-assignment,a.nav[href="/plan"]{display:none!important}
    #ss-lockbtn{position:fixed;right:12px;bottom:12px;z-index:9999;padding:5px 12px;background:transparent;color:#21d4fd;border:1px solid rgba(33,212,253,.6);font:12px Lato,sans-serif;cursor:pointer}`;
  document.head.append(css);
  document.addEventListener('DOMContentLoaded', () => {
    lockScreen();
    const b = document.createElement('button'); b.id = 'ss-lockbtn'; b.textContent = 'Lock'; b.title = 'Lock and forget this device';
    b.onclick = SS.lock; document.body.append(b);
  });

  /* ---- the /api/ the page calls, answered from SS.items ---- */
  const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json'}});
  const words = s => ((s || '').match(/\S+/g) || []).length;
  SS.handle = async (method, url, body) => {
    const p = url.pathname, course = url.searchParams.get('course'), items = [...SS.items.values()];
    const forCourse = c => items.filter(i => i.course === (c || (items[0] || {}).course));
    if (p === '/api/courses') {
      const cs = []; for (const i of items) if (!cs.some(c => c.code === i.course)) cs.push(i.course_entry || {code: i.course, name: i.course});
      return json({courses: cs, current: cs[0] ? cs[0].code : null});
    }
    if (p === '/api/weeks' && method === 'GET') {
      const byWeek = new Map();
      for (const i of forCourse(course).sort((a, b) => a.week - b.week)) {
        const w = byWeek.get(i.week) || {...i.week_entry, assignments: []};
        const ids = new Set([...w.assignments.map(a => a.id), i.aid]);
        w.assignments = i.week_entry.assignments.filter(a => ids.has(a.id))
          .map(a => a.id === i.aid ? {...a, posted: !!i.view.posted_at} : (w.assignments.find(x => x.id === a.id) || a));
        byWeek.set(i.week, w);
      }
      const weeks = [...byWeek.values()];
      return json({weeks, current: (weeks.find(w => w.current) || weeks[weeks.length - 1] || {}).week ?? null});
    }
    const m = p.match(/^\/api\/week\/(\d+)\/assignment\/([^/]+)$/);
    if (m) {
      const i = forCourse(course).find(x => x.week === +m[1] && x.aid === decodeURIComponent(m[2]));
      if (!i) return json({error: 'not on the web copy: push it from home'}, 404);
      if (method === 'GET') return json(i.view);
      if (method === 'PUT') {
        const b = body || {}, keys = Object.keys(b), v = i.view;
        if (keys.length === 1 && 'posted_at' in b) v.posted_at = b.posted_at || null;
        const blanks = !String(b.transcript ?? 'x').trim() && String(v.transcript || '').trim() && !b.allow_blank;
        for (const k of EDIT_FIELDS) if (k in b && !(blanks && (k === 'transcript' || k === 'transcript_html'))) v[k] = b[k];
        if ('transcript' in b) v.word_count = words(v.transcript);
        try { await SS.save(i); } catch (e) { return json({error: 'not saved: ' + e.message}, 502); }
        return json(v);
      }
    }
    if (p === '/api/autocorrect') return json(method === 'GET' ? ((items[0] || {}).autocorrect || {}) : {ok: true});
    if (p === '/api/music') return json({url: ''});
    if (p === '/api/thesaurus') return json({meanings: []});
    if (p === '/api/course/italic_terms') {
      const i = forCourse(course)[0]; return json({terms: (body && body.terms) || (i ? i.view.italic_terms : []) || []});
    }
    if (p === '/api/web/status') return json({password_set: true});
    return json({error: 'Not available on the web copy (needs Starscream at home).'}, 503);
  };
  install();

  function install() {
    const orig = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return orig(input, init);
      await window.SS.ready;
      const method = (init.method || (typeof input === 'string' ? 'GET' : input.method) || 'GET').toUpperCase();
      let body = null;
      try { body = init.body ? JSON.parse(init.body) : null; } catch (e) { body = null; }
      return window.SS.handle(method, url, body);
    };
  }
})();
