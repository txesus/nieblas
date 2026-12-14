/* Service worker de «Niebla en Toledo»: la web y los últimos datos quedan disponibles sin conexión.
   - Ficheros propios (página, modelo, miradores): red primero, y si no hay red, la copia guardada.
   - Datos (Open-Meteo y la rama `data` de GitHub): igual; la última respuesta buena sirve sin conexión.
   - Leaflet (unpkg): copia guardada y actualización en segundo plano.
   Todo lo demás (teselas del mapa, cámara, fuentes) va directo a la red.
   Al cambiar los ficheros precacheados, sube VERSION para que los clientes limpien la caché antigua. */
const VERSION = "v1";
const SHELL = "niebla-shell-" + VERSION, DATA = "niebla-data-" + VERSION;
const PRECACHE = ["./", "index.html", "js/model.js", "data/miradores.json", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"];
const DATA_HOSTS = ["api.open-meteo.com", "raw.githubusercontent.com"];
const TIMEOUT_MS = 6000;

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => Promise.all(PRECACHE.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(req, { signal: ctl.signal });
    clearTimeout(timer);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    clearTimeout(timer);
    const hit = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
    if (hit) return hit;
    throw err;
  }
}
async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName), hit = await cache.match(req);
  const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
  return hit || (await net) || Response.error();
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin) e.respondWith(networkFirst(req, SHELL));
  else if (DATA_HOSTS.includes(url.hostname)) e.respondWith(networkFirst(req, DATA));
  else if (url.hostname === "unpkg.com") e.respondWith(staleWhileRevalidate(req, SHELL));
});
