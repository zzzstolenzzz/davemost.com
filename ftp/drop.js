// davemost.com/drop: send files to Dave's laptop, end-to-end encrypted.
// Each file gets a fresh AES-256-GCM key, sealed with the laptop's RSA public key below, so only the laptop
// (which holds the private key) can open anything. The Worker and its storage only ever see ciphertext.
// The laptop side is drop-receiver/drop_receiver.py in the davemost-agent repo.
'use strict';
const WORKER = 'https://davemost.davemost.workers.dev/drop/';
const PUBLIC_KEY = 'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAldJAIKXkTIBOcgr0SEKEK46h7UN/cmN42AG1cJu/qcegmqAinBHkJzySPFHIKwVs490FpU7bIA+iu7aEKNTkgcW4h3sx4j/leiUT73zsVsRjx7HC2l+PAc8qy7NMJkKVGCe1zLIWcDSuZsUVVFSyE8og66eWHAtAFsbFBfxgsqty68v+O+MvYt+1R5WaJI11BfanILRzdGoPtKo9fjpdKLvmmv5oQ+fuUScZ5z6u8dqZSEPCG5VVJ65j3FcTHGWt0y8YL6DcOeuUelTgYuphEnukJvYleoHOEbn+5x97yn40qbt8CkUKZLmzMh4GP/6v/mF0M/9C2yyOySvA67DmccsusHvH+A8elFQ4Y7VQccx/mbreyStC3R1Os4JP/cIdy6w/oo2vEApRhFEXSVC1nwPws3xpfTTkvzy+gsaC6JTEpvhFAWkFGyFZ9XjUXUNy7//8Br6uLy5AWcsxwDMgYjeEOyqeDM7ULI0vcSv5j/0ND8ru0DtKHgg16Hho9DcdAgMBAAE=';
const PART = 8 * 1024 * 1024, MAX_PARTS = 13, MAX_BYTES = PART * MAX_PARTS;
const REM_KEY = 'drop-remember', REM_MS = 30 * 864e5;
const te = new TextEncoder();
const $ = s => document.querySelector(s);
let auth = null, busy = 0, queue = Promise.resolve();

const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
const nonce = i => { const v = new Uint8Array(12); new DataView(v.buffer).setUint32(8, i); return v; };
const aad = (id, label, n) => te.encode(`davemost-drop:${id}:${label}:${n}`);

async function post(route, body, query = '') {
  const bin = body instanceof Uint8Array;
  const r = await fetch(WORKER + route + query, {
    method: 'POST',
    headers: {'X-Drop-Auth': auth, 'Content-Type': bin ? 'application/octet-stream' : 'application/json'},
    body: bin ? body : JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; e.triesLeft = j.triesLeft; throw e; }
  return j;
}

async function send(file, say) {
  if (file.size > MAX_BYTES) throw new Error('too big (100 MB max)');
  const pub = await crypto.subtle.importKey('spki', unb64(PUBLIC_KEY), {name: 'RSA-OAEP', hash: 'SHA-256'}, false, ['encrypt']);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({name: 'RSA-OAEP'}, pub, raw));
  raw.fill(0);
  const id = hex(crypto.getRandomValues(new Uint8Array(16)));
  const n = Math.max(1, Math.ceil(file.size / PART));
  const enc = async (i, label, data) =>
    new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv: nonce(i), additionalData: aad(id, label, n)}, key, data));
  for (let i = 0; i < n; i++) {
    say(n > 1 ? `Encrypting and sending… ${Math.round(i / n * 100)}%` : 'Encrypting and sending…');
    const chunk = await file.slice(i * PART, (i + 1) * PART).arrayBuffer();
    await post('part', await enc(i, i, chunk), `?id=${id}&i=${i}`);
  }
  const meta = te.encode(JSON.stringify({name: file.name, type: file.type, size: file.size, sent: new Date().toISOString()}));
  await post('done', {id, n, key: b64(sealed), meta: b64(await enc(0xFFFFFFFF, 'meta', meta))});
}

function add(files) {
  for (const f of files) {
    const li = document.createElement('li'), name = document.createElement('span'), st = document.createElement('em');
    name.textContent = f.name;
    li.append(name, st);
    $('#list').prepend(li);
    const say = (t, cls = '') => { st.textContent = t; li.className = cls; };
    say('Waiting…');
    busy++;
    queue = queue.then(() => send(f, say))
      .then(() => say('Sent ✓ Your laptop picks it up when it’s on.', 'ok'),
            e => say(e.status === 401 || e.status === 429 ? 'Not sent: ' + e.message + '. Lock and unlock again.' : 'Not sent: ' + e.message, 'bad'))
      .finally(() => busy--);
  }
}

/* ---- password screen ---- */
const remembered = () => { try { const r = JSON.parse(localStorage.getItem(REM_KEY)); return r && r.exp > Date.now() ? r.auth : null; } catch (e) { return null; } };
const forget = () => { try { localStorage.removeItem(REM_KEY); } catch (e) {} };

async function unlock(a, keep) {
  const msg = $('#lock-msg');
  auth = a; msg.textContent = 'Checking…'; msg.classList.remove('bad');
  try {
    await post('check');
    if (keep) localStorage.setItem(REM_KEY, JSON.stringify({auth: a, exp: Date.now() + REM_MS}));
    $('#lock').hidden = true; $('#drop').hidden = false;
  } catch (e) {
    auth = null; forget();
    msg.textContent = e.status === 401 ? 'Wrong password.' + (e.triesLeft ? ` ${e.triesLeft} tries left before a 15-minute lock.` : '') : e.message;
    msg.classList.add('bad');
  }
}

$('#lock').onsubmit = async e => {
  e.preventDefault();
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('drop-auth:' + $('#pw').value)));
  $('#pw').value = '';
  unlock(hex(h), $('#keep').checked);
};
$('#forget').onclick = () => { forget(); location.reload(); };
$('#files').onchange = e => { add(e.target.files); e.target.value = ''; };

// Dropping anywhere on the page works once unlocked; never let the browser open a dropped file itself.
for (const t of ['dragover', 'drop']) document.addEventListener(t, e => e.preventDefault());
document.addEventListener('dragover', () => { if (auth) $('#zone').classList.add('over'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('#zone').classList.remove('over'); });
document.addEventListener('drop', e => { $('#zone').classList.remove('over'); if (auth && e.dataTransfer.files.length) add(e.dataTransfer.files); });
window.addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

const saved = remembered();
if (saved) unlock(saved, false); else $('#pw').focus();
