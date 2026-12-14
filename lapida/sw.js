// Service worker: app funciona offline depois da primeira visita.
const V = 'lapida-v2';
const SHELL = [
  './', './index.html', './css/app.css', './manifest.webmanifest',
  './js/app.js', './js/gl.js', './js/warp.js', './js/detect.js', './js/face.js', './js/heal.js', './js/store.js', './js/icons.js', './js/people.js',
  './js/tools-base.js', './js/tools-body.js', './js/tools-face.js', './js/tools-skin.js', './js/tools-edit.js',
  './icons/icon-192.png', './icons/apple-touch-icon.png',
];
const BIG = /\/(vendor|models)\//;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('lapida-') && k !== V && k !== 'lapida-ai').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (BIG.test(u.pathname)) {
    // modelos e runtime: cache primeiro (arquivos grandes que não mudam)
    e.respondWith(caches.open('lapida-ai').then(async c => {
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok && r.status === 200) c.put(e.request, r.clone());
      return r;
    }));
    return;
  }
  // app: rede primeiro (pega atualizações), cache se estiver offline
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
});
