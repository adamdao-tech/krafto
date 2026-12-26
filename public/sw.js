// Krafto service worker: aplikace jde nainstalovat na plochu a otevře se i bez signálu.
// Vždy se nejdřív zkouší síť (žádná zastaralá verze), cache je jen záloha pro chvíle offline.
// Data (/api/) a stránky nabídek pro zákazníky (/n/) se nikdy neukládají.
const CACHE = 'krafto-shell-v2';
const SHELL = ['/app', '/app.js', '/style.css', '/fonts/archivo-latin.woff2', '/fonts/archivo-latin-ext.woff2', '/theme.js', '/vendor/qrcode.js', '/icon.svg', '/img/logo.svg', '/img/logo-light.svg', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/n/')) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && res.type === 'basic' && SHELL.includes(url.pathname)) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(url.pathname, copy)).catch(() => {});
      }
      return res;
    }).catch(async () => (await caches.match(url.pathname)) || (req.mode === 'navigate' ? caches.match('/app') : Response.error())),
  );
});
