import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

/** Local test apparatus, NOT a browser host, production endpoint or real OAuth server. */
export async function startBrowserFixtures() {
  const prefix = '/' + randomBytes(24).toString('hex');
  let origin = '';
  let documents = 0;
  let commits = 0;
  const pending = new Map();
  const timers = new Set();
  const maxBytes = 64 * 1024;
  const send = (res, status, type, body, extra = {}) => {
    if (res.destroyed) return;
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    });
    res.end(body);
  };
  const json = (res, status, value) => send(res, status, 'application/json', JSON.stringify(value));
  const page = (res, content, script = '') => {
    const nonce = randomBytes(16).toString('hex');
    send(res, 200, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>Cadrega browser fixtures</title>
      <style nonce="${nonce}">body{font:16px system-ui;max-width:760px;margin:32px auto;padding:16px}button,input{font:inherit;margin:8px;padding:8px}output{display:block;white-space:pre-wrap}section{margin:24px 0}.spacer{height:900px}</style>
      <body><header><strong>TEST FIXTURE — not Cadrega UI</strong></header>${content}
      <script nonce="${nonce}">${script}</script></body></html>`, {
      'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; object-src 'none'; base-uri 'none'; form-action 'self'`,
    });
  };
  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      if (!res.headersSent) json(res, error.status ?? 500, { error: error.status ? error.message : 'Fixture error' });
      else res.destroy();
    });
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.maxHeadersCount = 32;

  async function body(req) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > maxBytes) {
        req.resume();
        throw Object.assign(new Error('Body exceeds 64 KiB'), { status: 413 });
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function handle(req, res) {
    if (req.headers.host !== new URL(origin).host) return json(res, 403, { error: 'Unexpected Host' });
    const url = new URL(req.url, origin);
    if (!url.pathname.startsWith(prefix + '/')) return json(res, 404, { error: 'Unknown fixture' });
    const route = url.pathname.slice(prefix.length);
    if (req.method === 'POST' && req.headers.origin !== origin) return json(res, 403, { error: 'Unexpected Origin' });
    if (!['GET', 'POST'].includes(req.method)) return json(res, 405, { error: 'Method not allowed' });
    if (req.method === 'POST') {
      if (route === '/commit') {
        const delay = Number(url.searchParams.get('delay') ?? 0);
        if (!Number.isInteger(delay) || delay < 0 || delay > 2000) return json(res, 400, { error: 'Invalid delay' });
        const id = url.searchParams.get('id') ?? '';
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return json(res, 400, { error: 'Invalid request id' });
        await body(req);
        // Intentionally NOT idempotent: a blind retry causes another committed mutation.
        commits += 1;
        pending.set(id, (pending.get(id) ?? 0) + 1);
        if (pending.size > 100) pending.delete(pending.keys().next().value);
        const result = { committed: true, ordinal: commits, requestId: id };
        const timer = setTimeout(() => {
          timers.delete(timer);
          json(res, 200, result);
        }, delay);
        timers.add(timer);
        return;
      }
      if (route === '/upload') {
        const bytes = await body(req);
        return json(res, 200, { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
      }
      return json(res, 404, { error: 'Unknown mutation' });
    }
    if (route === '/state') return json(res, 200, { documents, commits, requests: Object.fromEntries(pending) });
    if (route === '/redirect') {
      const remaining = Number(url.searchParams.get('remaining') ?? 2);
      if (!Number.isInteger(remaining) || remaining < 0 || remaining > 5) return json(res, 400, { error: 'Invalid redirect count' });
      return send(res, 302, 'text/plain', 'Local redirect', { Location: prefix + (remaining ? '/redirect?remaining=' + (remaining - 1) : '/?arrived=redirect') });
    }
    if (route === '/login') return page(res, '<h1>Synthetic login</h1><form><label>Username <input autocomplete="username" type="text"></label><label>Password <input autocomplete="current-password" type="password"></label></form>');
    if (route === '/popup') {
      const state = url.searchParams.get('state') ?? '';
      if (!/^[a-f0-9-]{36}$/.test(state)) return json(res, 400, { error: 'Invalid popup state' });
      return page(res, '<h1>Local popup handoff</h1><button id="finish">Return to opener</button>', `
        document.querySelector('#finish').onclick = () => {
          if (!window.opener) { document.body.dataset.error = 'missing-opener'; return; }
          window.opener.postMessage({ kind: 'fixture-auth', state: ${JSON.stringify(state)} }, ${JSON.stringify(origin)});
          window.close();
        };`);
    }
    if (route === '/video') {
      // A silent synthetic video: a canvas animation recorded to WebM with no audio track, played
      // muted and looping (docs/browser.md, «Picture-in-Picture»). `stub=1` stands in for
      // Chromium's Picture-in-Picture: requestPictureInPicture records whether it had a user
      // activation and which video asked, and opens no window.
      const nonce = randomBytes(16).toString('hex');
      const stub = url.searchParams.get('stub') === '1';
      return send(res, 200, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><meta charset="utf-8"><title>Video di prova (muto)</title>
        <style nonce="${nonce}">body{margin:0;background:#101418;color:#e8eef5;font:600 20px system-ui;display:grid;place-items:center;height:100vh}main{display:grid;gap:14px;justify-items:center}canvas{display:none}video{width:640px;height:360px;border-radius:12px;background:#000}</style>
        <body><main><strong>TEST FIXTURE — video muto</strong><canvas id="c" width="640" height="360"></canvas><video id="v" muted playsinline loop></video><small id="s">avvio…</small></main>
        <script nonce="${nonce}">
        const c=document.getElementById('c'),g=c.getContext('2d');let t=0;
        setInterval(()=>{t++;const h=(t*4)%360;g.fillStyle='hsl('+h+' 70% 45%)';g.fillRect(0,0,640,360);g.fillStyle='hsl('+((h+180)%360)+' 80% 70%)';g.beginPath();g.arc(320+220*Math.sin(t/12),180+110*Math.cos(t/9),46,0,7);g.fill();g.fillStyle='#fff';g.font='700 64px system-ui';g.fillText(String(t),24,80)},33);
        ${stub ? `window.__pip=[];HTMLVideoElement.prototype.requestPictureInPicture=function(){window.__pip.push({active:navigator.userActivation.isActive,id:this.id,paused:this.paused});document.getElementById('s').textContent='PiP chiesto';return Promise.resolve({width:356,height:200})};` : ''}
        (async()=>{const rec=new MediaRecorder(c.captureStream(30),{mimeType:'video/webm'});const parts=[];rec.ondataavailable=(e)=>parts.push(e.data);rec.start();await new Promise((r)=>setTimeout(r,2000));rec.stop();await new Promise((r)=>rec.onstop=r);
        const v=document.getElementById('v');v.src=URL.createObjectURL(new Blob(parts,{type:'video/webm'}));v.muted=true;await v.play().catch((e)=>document.getElementById('s').textContent=String(e));document.getElementById('s').textContent='in riproduzione, senza audio';})();
        </script></body></html>`, {
        'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; media-src blob:; object-src 'none'; base-uri 'none'`,
      });
    }
    if (route !== '/') return json(res, 404, { error: 'Unknown fixture' });
    documents += 1;
    page(res, `
      <h1>Shared-page continuity</h1><p>Document load: <b id="document-load">${documents}</b></p>
      <output id="nonce"></output><label>Unsaved draft <input id="draft" autocomplete="off"></label>
      <button id="count">Local click</button><output id="count-value">0</output>
      <button id="spa">Same-document navigation</button><a id="redirect" href="${prefix}/redirect">Redirect chain</a>
      <section><h2>Popup protocol fixtures</h2><button id="popup">Open URL popup</button>
      <button id="blank-popup">Open blank then navigate</button><output id="popup-result">idle</output></section>
      <section><h2>Dialogs</h2><button id="alert">Alert</button><button id="confirm">Confirm</button>
      <button id="prompt">Prompt</button><output id="dialog-result">idle</output></section>
      <section><h2>Upload (memory only, max 64 KiB)</h2><input type="file" id="file" aria-label="Fixture upload">
      <output id="upload-result">idle</output></section>
      <section><h2>Uncertain outcome</h2><button id="mutate">Commit, then wait 1 second for ACK</button>
      <button id="abort">Stop waiting (does NOT roll back)</button><button id="verify">Observe committed state</button>
      <output id="mutation-result">idle</output><output id="verification">idle</output></section>
      <section class="spacer"><p>Scroll continuity area</p></section><p id="bottom">Bottom</p>`, `
      const base = ${JSON.stringify(prefix)};
      const nonce = crypto.randomUUID();
      document.querySelector('#nonce').textContent = nonce;
      window.fixtureState = { nonce, clicks: 0, navigations: 0 };
      const show = (id, value) => { document.querySelector('#' + id).textContent = typeof value === 'string' ? value : JSON.stringify(value); };
      document.querySelector('#count').onclick = () => show('count-value', ++window.fixtureState.clicks);
      document.querySelector('#spa').onclick = () => history.pushState({}, '', base + '/?spa=' + (++window.fixtureState.navigations));
      let child = null, expectedState = null;
      function openPopup(blank) {
        child?.close(); expectedState = crypto.randomUUID();
        const target = base + '/popup?state=' + expectedState;
        child = window.open(blank ? 'about:blank' : target, 'fixture-' + expectedState, 'popup,width=420,height=380');
        show('popup-result', child ? 'waiting' : 'blocked');
        if (blank && child) child.location.href = target;
      }
      document.querySelector('#popup').onclick = () => openPopup(false);
      document.querySelector('#blank-popup').onclick = () => openPopup(true);
      addEventListener('message', (event) => {
        if (event.origin !== location.origin || event.source !== child || event.data?.kind !== 'fixture-auth' || event.data?.state !== expectedState) return;
        show('popup-result', 'returned'); expectedState = null; child = null;
      });
      document.querySelector('#alert').onclick = () => { alert('Fixture alert'); show('dialog-result', 'alert returned'); };
      document.querySelector('#confirm').onclick = () => show('dialog-result', { confirm: confirm('Allow this fixture action?') });
      document.querySelector('#prompt').onclick = () => show('dialog-result', { prompt: prompt('Fixture input', 'draft') });
      document.querySelector('#file').onchange = async (event) => {
        const file = event.target.files[0]; if (!file) return;
        if (file.size > 65536) { show('upload-result', 'too large'); return; }
        try { const response = await fetch(base + '/upload', { method: 'POST', body: file }); show('upload-result', await response.json()); }
        catch { show('upload-result', 'failed'); }
      };
      let controller = null;
      document.querySelector('#mutate').onclick = async () => {
        if (controller) return;
        controller = new AbortController(); const requestId = crypto.randomUUID();
        show('mutation-result', { status: 'waiting', requestId });
        try { const response = await fetch(base + '/commit?delay=1000&id=' + requestId, { method: 'POST', body: '', signal: controller.signal }); show('mutation-result', await response.json()); }
        catch { show('mutation-result', { status: 'outcome-unknown', requestId }); }
        finally { controller = null; }
      };
      document.querySelector('#abort').onclick = () => controller?.abort();
      document.querySelector('#verify').onclick = async () => {
        try { show('verification', await (await fetch(base + '/state')).json()); }
        catch { show('verification', 'failed'); }
      };
      addEventListener('pagehide', () => { child?.close(); controller?.abort(); });
    `);
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin,
    url: origin + prefix + '/',
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      const closed = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}

if (import.meta.main) {
  const fixture = await startBrowserFixtures();
  console.log(JSON.stringify({ url: fixture.url, warning: 'Local test fixture only; no real credentials or files.' }));
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await fixture.close();
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}
