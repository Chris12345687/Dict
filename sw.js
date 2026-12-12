// ---------------------------------------------------------------------
// Two separate caches, on purpose:
//
//  - SHELL_CACHE: the app's own code (html/css/js). Bumped every time you
//    ship a new version, and old shell caches are deleted on activate so
//    users always get the latest code.
//
//  - DATA_CACHE: the dictionary content (word_index.json, synonyms, and
//    every shard). This name does NOT change on normal app updates, and
//    activate() never deletes it. Only bump DATA_VERSION below if the
//    shard/index *format* itself changes in a way old clients can't read.
//
// Previously both lived in one "dict-vN" cache, so every time the app
// shipped a code fix, activate() wiped the whole ~70MB downloaded
// dictionary along with it - the "download complete" flag in
// localStorage was untouched, so the app kept claiming to be fully
// offline while the actual cache was empty. That's the #1 cause of
// "some words aren't there after I already downloaded it offline".
// ---------------------------------------------------------------------
const SHELL_VERSION = "v7";
const DATA_VERSION = "v1";
const SHELL_CACHE = "dict-shell-" + SHELL_VERSION;
const DATA_CACHE = "dict-data-" + DATA_VERSION;

const APP_SHELL = [
  "./",
  "index.html",
  "styles.css",
  "oald10.css",
  "app.js",
  "manifest.json",
  "vendor/pako_inflate.min.js",
];

function isDataUrl(pathname) {
  return pathname.includes("/assets/shards/") ||
    pathname.endsWith("/assets/word_index.json") ||
    pathname.endsWith("/assets/synonyms.json.gz");
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          // Only ever clean up old SHELL caches. Never touch dict-data-*,
          // whatever version it is - that's the downloaded dictionary and
          // must survive app updates.
          .filter((k) => k.startsWith("dict-shell-") && k !== SHELL_CACHE)
          .map((k) => caches.delete(k))
      )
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

  const cacheName = isDataUrl(url.pathname) ? DATA_CACHE : SHELL_CACHE;

  event.respondWith(
    caches.match(event.request).then(async (cached) => {
      if (cached) return cached;
      try {
        const resp = await fetch(event.request);
        if (resp && resp.ok) {
          // Awaited deliberately: a caller that checks "is this cached yet?"
          // right after its fetch() resolves must see it actually there -
          // if this were fire-and-forget, the page could race ahead of the
          // write finishing and wrongly report the file as missing.
          const cache = await caches.open(cacheName);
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
