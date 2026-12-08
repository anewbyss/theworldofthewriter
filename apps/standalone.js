/* Standalone runtime for Agenda Desk and Ink to Text, so they work as ordinary web apps:
   - notebooks, settings and imported photos are kept on this device (IndexedDB), shared by both apps on this site;
   - downloads are saved by the browser;
   - the apps keep working offline once opened (service worker);
   - reading handwriting is optional: it uses Claude through the person's own Anthropic API key, kept only on this device.
   It provides the small window.claude interface the apps were written against. */
(function () {
  if (window.claude) return;
  const KEY = 'inkdesk.apiKey';
  const DB_NAME = 'inkdesk', STORES = ['docs', 'blobs'];
  let dbp;
  const idb = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => STORES.forEach(s => r.result.objectStoreNames.contains(s) || r.result.createObjectStore(s));
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction(store, mode), p = Promise.resolve(fn(t.objectStore(store))); p.catch(() => { }); t.oncomplete = () => res(p); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error) }) };
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) });

  /* ---- documents: the same shape as the Claude data API the apps use ---- */
  const clone = v => JSON.parse(JSON.stringify(v));
  function docRef(path) {
    return {
      id: path.split('/').pop(), path,
      get: async () => { const v = await tx('docs', 'readonly', s => req(s.get(path))); return { id: path.split('/').pop(), exists: v !== undefined, data: () => clone(v) } },
      set: async d => { await tx('docs', 'readwrite', s => req(s.put(clone(d), path))) },
      delete: async () => { await tx('docs', 'readwrite', s => req(s.delete(path))) },
      collection: sub => colRef(path + '/' + sub)
    };
  }
  function colRef(path, filter) {
    return {
      path,
      doc: id => docRef(path + '/' + id),
      where: (f, op, v) => colRef(path, [f, v]),
      get: async () => {
        const pre = path + '/', range = IDBKeyRange.bound(pre, pre + '￿');
        const [keys, vals] = await tx('docs', 'readonly', s => Promise.all([req(s.getAllKeys(range)), req(s.getAll(range))]));
        const docs = keys.map((k, i) => [k, vals[i]]).filter(([k]) => !k.slice(pre.length).includes('/'))
          .filter(([, d]) => !filter || (d && d[filter[0]] === filter[1]))
          .map(([k, d]) => ({ id: k.split('/').pop(), exists: true, data: () => clone(d) }));
        return { docs, size: docs.length, empty: !docs.length };
      }
    };
  }
  const db = { doc: docRef, collection: colRef };
  const user = { id: async () => 'device' };

  /* ---- imported photos: kept as blobs, shown through object URLs ---- */
  const urls = new Map();
  window.__blobUrl = id => urls.get(id) || ('_blob/' + id);
  const ready = (async () => {
    try {
      const [keys, vals] = await tx('blobs', 'readonly', s => Promise.all([req(s.getAllKeys()), req(s.getAll())]));
      keys.forEach((k, i) => urls.set(k, URL.createObjectURL(vals[i])));
    } catch (e) { console.warn('Storage is not available here', e) }
  })();
  const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const assets = {
    upload: async (blob, o) => { const id = rid(), b = new Blob([blob], { type: (o && o.type) || blob.type || 'application/octet-stream' }); await tx('blobs', 'readwrite', s => req(s.put(b, id))); const url = URL.createObjectURL(b); urls.set(id, url); return { id, url, sizeBytes: b.size, contentType: b.type } },
    list: async () => [...urls.keys()].map(id => ({ id })),
    delete: async r => { const id = r && r.id || r; await tx('blobs', 'readwrite', s => req(s.delete(id))); const u = urls.get(id); if (u) URL.revokeObjectURL(u); urls.delete(id) }
  };

  /* ---- downloads ---- */
  const downloads = {
    save: async ({ filename, data }) => {
      const b = data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' });
      const u = URL.createObjectURL(b), a = document.createElement('a');
      a.href = u; a.download = filename || 'download'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 60000);
    }
  };

  /* ---- reading with Claude, through the person's own API key (optional) ---- */
  const MODEL = 'claude-opus-5-5', EFFORT = { quick: 'low', default: 'medium', complex: 'high' };
  const b64 = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1]); f.onerror = () => rej(f.error); f.readAsDataURL(blob) });
  async function toImage(blob) {
    let type = blob.type;
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) { // re-encode anything else as JPEG
      const bm = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; c.getContext('2d').drawImage(bm, 0, 0);
      blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .9)); type = 'image/jpeg';
    }
    return { type: 'image', source: { type: 'base64', media_type: type, data: await b64(blob) } };
  }
  async function sample(prompt, o = {}) {
    const key = localStorage.getItem(KEY);
    if (!key) throw { code: 'unavailable', message: 'No API key' };
    const content = [];
    for (const im of o.images || []) content.push(await toImage(im));
    content.push({ type: 'text', text: prompt });
    const body = {
      model: MODEL, max_tokens: 64000, stream: true,
      output_config: { effort: EFFORT[o.modelTier] || 'medium' },
      fallbacks: 'default',
      messages: [{ role: 'user', content }]
    };
    let r;
    try {
      r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: o.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify(body)
      });
    } catch (e) { if (e && e.name === 'AbortError') throw { code: 'cancelled' }; throw { code: 'unavailable', message: 'Could not reach Claude' } }
    if (!r.ok) {
      let m = ''; try { m = (await r.json()).error.message } catch (e) { }
      const code = r.status === 401 || r.status === 403 ? 'permission_denied' : r.status === 429 ? 'resource_exhausted' : r.status === 529 || r.status >= 500 ? 'unavailable' : 'invalid_argument';
      if (r.status === 401) notice('Your API key was not accepted. Check it in Reader settings.');
      throw { code, message: m || ('Error ' + r.status) };
    }
    const rd = r.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', stop = null;
    try {
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const ev = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = ev.split('\n').find(l => l.startsWith('data:')); if (!line) continue;
          let d; try { d = JSON.parse(line.slice(5)) } catch (e) { continue }
          if (d.type === 'content_block_delta' && d.delta && d.delta.type === 'text_delta') { text += d.delta.text; o.onText && o.onText({ text }) }
          else if (d.type === 'message_delta' && d.delta) stop = d.delta.stop_reason || stop;
          else if (d.type === 'error') throw { code: 'unavailable', message: d.error && d.error.message };
        }
      }
    } catch (e) { if (e && e.name === 'AbortError') throw { code: 'cancelled' }; throw e }
    if (stop === 'refusal') throw { code: 'invalid_argument', message: 'Claude declined to read this.' };
    return { text, truncated: stop === 'max_tokens' };
  }
  sample.limits = async () => ({ images: { maxCount: 20 } });
  sample.json = async (p, o) => { const r = await sample(p, o); return JSON.parse((r.text.match(/\{[\s\S]*\}/) || ['{}'])[0]) };

  window.claude = {
    standalone: true,
    use: async n => {
      if (n === 'db') { await ready; return db }
      if (n === 'user') return user;
      if (n === 'assets') { await ready; return assets }
      if (n === 'downloads') return downloads;
      if (n === 'sample') return localStorage.getItem(KEY) ? sample : null;
      return null;
    }
  };

  /* ---- Reader settings: a small button and panel ---- */
  function notice(t) { const n = document.getElementById('sa-note'); if (n) { n.textContent = t; n.hidden = false } }
  function ui() {
    if (window.top !== window) return; // inside Agenda Desk: the outer page has the button
    const css = document.createElement('style');
    css.textContent = `#sa-btn{position:fixed;right:14px;bottom:14px;z-index:9999;min-height:44px;padding:0 14px;border:2px solid #111;background:#fff;color:#111;font:700 14px system-ui,sans-serif;cursor:pointer;box-shadow:3px 3px 0 #111}
#sa-dlg{max-width:520px;width:calc(100% - 32px);border:2px solid #111;padding:20px;font:15px/1.5 system-ui,sans-serif;color:#111}
#sa-dlg::backdrop{background:rgba(0,0,0,.35)}#sa-dlg h2{margin:0 0 8px;font-size:20px}#sa-dlg p{margin:0 0 10px}
#sa-dlg input{width:100%;min-height:44px;padding:6px 10px;border:2px solid #111;font:15px ui-monospace,monospace;box-sizing:border-box}
#sa-dlg .r{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}#sa-dlg button{min-height:44px;padding:0 16px;border:2px solid #111;background:#fff;font:700 15px system-ui,sans-serif;cursor:pointer}
#sa-dlg button.p{background:#111;color:#fff}#sa-note{color:#b00020;font-weight:600}@media print{#sa-btn{display:none}}`;
    document.head.appendChild(css);
    const has = !!localStorage.getItem(KEY);
    const b = document.createElement('button'); b.id = 'sa-btn'; b.type = 'button'; b.textContent = has ? 'Reader: on' : 'Reader settings';
    const d = document.createElement('dialog'); d.id = 'sa-dlg';
    d.innerHTML = `<h2>Reading handwriting</h2>
<p>Everything else works on its own, on this device: notebooks, notes, agendas, imports and downloads. Nothing is sent anywhere.</p>
<p><b>Free, on iPad:</b> write with Apple Pencil straight into any text box (Scribble), including the typed-text box. iPad turns it into text on the device.</p>
<p><b>Typing up whole pages, photos and PDFs:</b> add your own Anthropic API key. Pages you convert are sent to Anthropic with your key and billed to your account. The key is kept only in this browser. Get a key at console.anthropic.com.</p>
<p id="sa-note" hidden></p>
<input id="sa-key" type="password" autocomplete="off" placeholder="sk-ant-…" aria-label="Anthropic API key">
<div class="r"><button class="p" type="button" id="sa-save">Save key</button><button type="button" id="sa-del">Remove key</button><button type="button" id="sa-close">Close</button></div>`;
    // A page can keep its own button for this (data-no-reader); the panel is still available.
    if (document.documentElement.hasAttribute('data-no-reader')) document.body.append(d); else document.body.append(b, d);
    const k = d.querySelector('#sa-key'); k.value = has ? '••••••••••••' : '';
    b.onclick = () => d.showModal ? d.showModal() : d.setAttribute('open', '');
    d.querySelector('#sa-close').onclick = () => d.close();
    d.querySelector('#sa-save').onclick = () => { const v = k.value.trim(); if (!v || /^•+$/.test(v)) { d.close(); return } if (!/^sk-ant-/.test(v)) { notice('That does not look like an Anthropic API key (it starts with sk-ant-).'); return } localStorage.setItem(KEY, v); location.reload() };
    d.querySelector('#sa-del').onclick = () => { localStorage.removeItem(KEY); location.reload() };
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ui); else ui();

  /* ---- offline ---- */
  if ('serviceWorker' in navigator && window.top === window) {
    const me = document.currentScript && document.currentScript.src;
    if (me) navigator.serviceWorker.register(new URL('sw.js', me).href, { scope: new URL('./', me).href }).catch(() => { });
  }
})();
