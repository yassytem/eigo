// オフライン用キャッシュ。ファイルを更新したら VERSION を上げる
const VERSION = 'eigo001-v25';
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'illust.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-512.png',
  'brand.css', 'brand.js', 'fonts/pop.woff2', 'img/yasushi.jpg',
  'data/words_verbs.js', 'data/words_nouns.js', 'data/words_adj.js', 'data/extra.js', 'data/basic.js', 'data/basic_extra.js','data/grammar.js', 'data/explain.js'];

self.addEventListener('install', e => {
  // cache:'reload' でブラウザ/CDNの古いキャッシュを使わず、必ず最新を取りに行く
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // 単語イラストの保存領域（eigo-illust-…）は版が変わっても消さない
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && !k.startsWith('eigo-illust')).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 自サイトのファイル：キャッシュを即返しつつ裏で最新に更新（オフラインならキャッシュだけ）
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // GitHub APIなどは素通し
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request, { cache: 'no-cache' })
      .then(res => { if (res.ok) cache.put(e.request, res.clone()); return res; })
      .catch(() => hit);
    return hit || net;
  }));
});
