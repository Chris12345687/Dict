const CACHE_NAME = "dict-v6";

const APP_SHELL = [
  "./",
  "index.html",
  "styles.css",
  "oald10.css",
  "app.js",
  "manifest.json",
  "vendor/pako_inflate.min.js",
  "assets/word_index.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Cache-first for everything in this app's own origin (shards, assets, shell).
// Falls back to network, and caches successful responses as they come in,
// so each word/shard you look up becomes available offline afterward.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== "GET") return;

  event.respondWith(
    caches.match(event.request).then(async (cached) => {
      if (cached) return cached;
      try {
        const resp = await fetch(event.request);
        if (resp && resp.ok) {
          // Awaited deliberately: a caller that checks "is this cached yet?"
          // right after its fetch() resolves must see it actually there —
          // if this were fire-and-forget, the page could race ahead of the
          // write finishing and wrongly report the file as missing.
          const cache = await caches.open(CACHE_NAME);
          await cache.put(event.request, resp.clone());
        }
        return resp;
      } catch (e) {
        if (cached) return cached;
        throw e;
      }
    })
  );
});
