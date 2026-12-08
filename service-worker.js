/* WEEKY ノート — オフライン用キャッシュ
   版を上げるときは 3か所そろえる：app.js の APP_VERSION / index.html の ?v= / ここの CACHE_NAME */
const CACHE_NAME = 'weeky-note-0.1.0';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=0.1.0',
  './ink.js?v=0.1.0',
  './app.js?v=0.1.0',
  './manifest.webmanifest',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('weeky-note-') && k !== CACHE_NAME).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
/* HTMLはネット優先（更新がすぐ届く）、それ以外はキャッシュ優先 */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(r => { const cp = r.clone(); caches.open(CACHE_NAME).then(c => c.put('./index.html', cp)); return r; })
      .catch(() => caches.match('./index.html')));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req)));
});
