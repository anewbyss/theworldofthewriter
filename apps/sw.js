// Keeps Agenda Desk and Ink to Text working offline. App files: network first, cache as fallback
// (so updates arrive when online). Fonts and the PDF reader from their CDNs: cache first.
// Imported photos ("_blob/<id>") are served from this device's IndexedDB.
const CACHE = "inkdesk-v1";
const CORE = ["./", "index.html", "standalone.js", "agenda-desk/", "agenda-desk/index.html", "agenda-desk/ink.html", "ink-to-text/", "ink-to-text/index.html"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith("inkdesk-") && x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));

function blob(id) {
  return new Promise((res) => {
    const r = indexedDB.open("inkdesk", 1);
    r.onupgradeneeded = () => { ["docs", "blobs"].forEach((s) => r.result.objectStoreNames.contains(s) || r.result.createObjectStore(s)); };
    r.onerror = () => res(null);
    r.onsuccess = () => {
      try { const g = r.result.transaction("blobs").objectStore("blobs").get(id); g.onsuccess = () => res(g.result || null); g.onerror = () => res(null); }
      catch (e) { res(null); }
    };
  });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const m = url.pathname.match(/\/_blob\/([\w-]+)$/);
  if (m && url.origin === location.origin) {
    e.respondWith(blob(m[1]).then((b) => (b ? new Response(b, { headers: { "content-type": b.type || "image/jpeg" } }) : new Response("", { status: 404 }))));
    return;
  }
  const cdn = /(^|\.)fonts\.(googleapis|gstatic)\.com$|^cdnjs\.cloudflare\.com$/.test(url.hostname);
  if (cdn) {
    e.respondWith(caches.open(CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok || r.type === "opaque") c.put(req, r.clone()); return r; }))));
    return;
  }
  if (url.origin !== location.origin) return;
  e.respondWith(fetch(req).then((r) => { if (r.ok) caches.open(CACHE).then((c) => c.put(req, r.clone())); return r; })
    .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === "navigate" ? caches.match(url.pathname.endsWith("/") ? url.pathname + "index.html" : "index.html") : undefined)).then((r) => r || Response.error())));
});
