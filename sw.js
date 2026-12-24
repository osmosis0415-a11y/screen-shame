const CACHE = "shame-v5";
const FILES = ["./", "style.css?v=5", "app.js?v=5", "manifest.webmanifest", "fonts/kalam-700.woff2", "fonts/mukta-400.woff2", "fonts/mukta-700.woff2", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, {cache: "reload"})))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("shame-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  // Android share sheet: keep the screenshot, then open the app, which reads it.
  if (e.request.method === "POST" && u.pathname.endsWith("/share")) {
    e.respondWith((async () => {
      const f = (await e.request.formData()).get("shot");
      if (f) await (await caches.open("shared")).put("shot", new Response(f));
      return Response.redirect("./?shared=1", 303);
    })());
    return;
  }
  if (e.request.method !== "GET") return;
  // Network first so updates arrive, cache when offline.
  e.respondWith(fetch(e.request, {cache: "no-cache"}).then(r => {
    if (r.ok && !(e.request.mode === "navigate" && u.search)) { const c = r.clone(); e.waitUntil(caches.open(CACHE).then(x => x.put(e.request, c))); }
    return r;
  }).catch(async () => (await caches.match(e.request, {ignoreSearch: true})) || (e.request.mode === "navigate" ? caches.match("./") : Response.error())));
});
