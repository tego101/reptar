const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__;
const SHELL = "reptar-shell-" + VERSION, RUNTIME = "reptar-runtime-v2";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(PRECACHE.map((u) => c.add(new Request(u, { cache: "reload" })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== RUNTIME).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms));
async function put(req, res, name = RUNTIME) { if (res.ok && res.status === 200) { const c = await caches.open(name); await c.put(req, res.clone()); } return res; }

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  if (req.mode === "navigate" && !url.pathname.startsWith("/api/")) {
    e.respondWith((async () => {
      const hit = await caches.match("/", { cacheName: SHELL });
      const net = fetch("/", { cache: "no-cache" }).then(async (r) => { if (r.ok) (await caches.open(SHELL)).put("/", r.clone()); return r; });
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    })());
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    e.respondWith(caches.match(req, { cacheName: SHELL }).then((hit) => hit || fetch(req).then((r) => put(req, r, SHELL))));
    return;
  }
  if (url.pathname.startsWith("/excalidraw-assets/") || /\.(png|ico|webmanifest)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => put(req, r))));
    return;
  }
  if (url.pathname === "/api/asset") {
    e.respondWith((async () => {
      const hit = await caches.match(req);
      const net = fetch(req).then((r) => { if (r.status >= 502 && r.status <= 504 && hit) throw new Error("server down"); return put(req, r); });
      if (!hit) return net;
      return Promise.race([net, timeout(4000)]).catch(() => hit);
    })());
  }
});
