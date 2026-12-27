// 视频转铃声离线缓存：页面 network-first 回退 cache，lamejs cache-first。
// 更新页面后把 VERSION +1，旧缓存会被清掉。
const VERSION = "v2";
const CACHE = "ringtone-" + VERSION;
const LAME = "https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js";

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.allSettled([
        c.add(new URL("./index.html", self.registration.scope).href),
        c.add(new URL("./", self.registration.scope).href),
        c.add(LAME),
      ])
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;

  // lamejs：cache-first
  if (e.request.url === LAME) {
    e.respondWith(
      caches.match(e.request).then((hit) =>
        hit || fetch(e.request).then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
          return resp;
        })
      )
    );
    return;
  }

  // 本站页面：network-first，断网/被墙时回退缓存（主屏幕离线打开）
  if (url.origin === self.location.origin) {
    e.respondWith(
      fetch(e.request)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return resp;
        })
        .catch(() =>
          caches.match(e.request).then((hit) =>
            hit || caches.match(new URL("./index.html", self.registration.scope).href)
          )
        )
    );
  }
  // 其他跨域请求（抖音解析/媒体/代理）不拦截
});
