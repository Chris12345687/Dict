"use strict";

const ASSET_BASE = "assets/";
const SOURCES = { oald: "Oxford Advanced Learner's", cald: "Cambridge Advanced Learner's", coed: "Concise Oxford English Dictionary" };
const shardCache = new Map();      // "src:letter" -> {word: html}
let wordIndexData = null;          // { words: [...], index: { lower: [{src,l,w}] } }
let synonymsData = null;           // { lower: [synonyms] }
let synonymsLoadingPromise = null;

const els = {
  searchBox: document.getElementById("searchBox"),
  clearBtn: document.getElementById("clearBtn"),
  suggestions: document.getElementById("suggestions"),
  status: document.getElementById("status"),
  entry: document.getElementById("entry"),
  synonymsBox: document.getElementById("synonymsBox"),
  synonymsList: document.getElementById("synonymsList"),
  offlineBanner: document.getElementById("offlineBanner"),
  offlineBannerText: document.getElementById("offlineBannerText"),
  offlineDownloadBtn: document.getElementById("offlineDownloadBtn"),
  offlineCheckBtn: document.getElementById("offlineCheckBtn"),
  offlineProgressWrap: document.getElementById("offlineProgressWrap"),
  offlineProgressBar: document.getElementById("offlineProgressBar"),
  offlineProgressText: document.getElementById("offlineProgressText"),
};

// Every shard file that exists, so the "download for offline" button knows
// exactly what to fetch (rather than only caching words you happen to look up).
const PRECACHE_MANIFEST = {
  oald: ["_","a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q","r","s","t","u","v","w","x","y","z"],
  cald: ["_","a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q","r","s","t","u","v","w","x","y","z"],
  coed: ["_","a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q","r","s","t","u","v","w","x","y","z"],
};
const OFFLINE_DONE_KEY = "dict_fully_offline_v4";

// ---------- Decompression helpers ----------

async function fetchGzipJSON(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("Fetch failed: " + url);
  const buf = await resp.arrayBuffer();
  const bytes = await inflateGzip(new Uint8Array(buf));
  const text = new TextDecoder("utf-8").decode(bytes);
  return JSON.parse(text);
}

async function inflateGzip(uint8arr) {
  if (typeof DecompressionStream !== "undefined") {
    try {
      const ds = new DecompressionStream("gzip");
      const stream = new Blob([uint8arr]).stream().pipeThrough(ds);
      const out = await new Response(stream).arrayBuffer();
      return new Uint8Array(out);
    } catch (e) {
      // fall through to pako
    }
  }
  // fallback: pako (vendored)
  return window.pako.inflate(uint8arr);
}

async function fetchPlainJSON(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("Fetch failed: " + url);
  return resp.json();
}

// ---------- Data loading ----------

async function ensureWordIndex() {
  if (wordIndexData) return wordIndexData;
  wordIndexData = await fetchPlainJSON(ASSET_BASE + "word_index.json");
  // Precompute lowercase forms once (128k+ words) instead of re-running
  // toLowerCase() on every word on every keystroke — this alone accounts
  // for a big chunk of search latency on longer lists.
  wordIndexData.wordsLower = wordIndexData.words.map((w) => w.toLowerCase());
  return wordIndexData;
}

async function ensureSynonyms() {
  if (synonymsData) return synonymsData;
  if (synonymsLoadingPromise) return synonymsLoadingPromise;
  synonymsLoadingPromise = fetchGzipJSON(ASSET_BASE + "synonyms.json.gz").then((d) => {
    synonymsData = d;
    return d;
  });
  return synonymsLoadingPromise;
}

function letterForWord(word) {
  const first = (word || "")[0] ? word[0].toLowerCase() : "_";
  return /[a-z]/.test(first) ? first : "_";
}

async function ensureShard(src, letter) {
  const key = src + ":" + letter;
  if (shardCache.has(key)) return shardCache.get(key);
  const data = await fetchGzipJSON(ASSET_BASE + "shards/" + src + "/" + encodeURIComponent(letter) + ".json.gz");
  shardCache.set(key, data);
  return data;
}

// ---------- Lookup ----------

// Returns an array of hits, one per source dictionary that has this word:
// [{ src, word, html }, ...]
async function lookupAll(word) {
  const idx = await ensureWordIndex();
  const entries = idx.index[word.toLowerCase()] || [];
  const hits = [];
  const seenSrc = new Set();
  for (const e of entries) {
    if (seenSrc.has(e.src)) continue;
    const shard = await ensureShard(e.src, e.l);
    if (Object.prototype.hasOwnProperty.call(shard, e.w)) {
      hits.push({ src: e.src, word: e.w, html: shard[e.w] });
      seenSrc.add(e.src);
    }
  }
  return hits;
}

async function resolveBwordTarget(raw, preferredSrc) {
  // raw like "code-name#code_name_topg_1" or "james-bond".
  // A cross-reference link inside an entry almost always points to another
  // headword within the SAME dictionary, so try that source first.
  let target = raw.split("#")[0];
  try { target = decodeURIComponent(target); } catch (e) { /* ignore */ }

  const idx = await ensureWordIndex();
  const candidates = [target.toLowerCase(), target.replace(/-/g, " ").toLowerCase()];
  for (const cand of candidates) {
    const entries = idx.index[cand];
    if (!entries || !entries.length) continue;
    const ordered = preferredSrc
      ? entries.slice().sort((a, b) => (a.src === preferredSrc ? -1 : 1) - (b.src === preferredSrc ? -1 : 1))
      : entries;
    for (const e of ordered) {
      const shard = await ensureShard(e.src, e.l);
      if (Object.prototype.hasOwnProperty.call(shard, e.w)) {
        return { src: e.src, word: e.w, html: shard[e.w] };
      }
    }
  }
  return null;
}

// ---------- Rendering ----------

function showDidYouMean(word, suggestions) {
  els.entry.innerHTML = "";
  els.synonymsBox.classList.add("hidden");
  els.status.classList.add("hidden");
  const wrap = document.createElement("div");
  wrap.className = "did-you-mean";
  const title = document.createElement("div");
  title.className = "did-you-mean-title";
  title.textContent = 'No entry for "' + word + '". Did you mean:';
  wrap.appendChild(title);
  const list = document.createElement("div");
  list.className = "syn-list";
  suggestions.forEach((s) => {
    const chip = document.createElement("span");
    chip.className = "syn-chip";
    chip.textContent = s;
    chip.addEventListener("click", () => {
      els.searchBox.value = s;
      performSearch(s);
    });
    list.appendChild(chip);
  });
  wrap.appendChild(list);
  els.entry.appendChild(wrap);
}

function setStatus(msg) {
  els.status.textContent = msg;
  els.status.classList.remove("hidden");
  els.entry.innerHTML = "";
  els.synonymsBox.classList.add("hidden");
}

function stripStrayAssetTags(html) {
  // The source MDX entries carry their own <link>/<script> tags pointing at
  // oald10.css/oald10.js (the original app's own stylesheet/script, not
  // ours), which just 404 harmlessly since we style entries ourselves.
  return html.replace(/<link[^>]*>/gi, "").replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");
}

function renderEntry(word, hits) {
  els.status.classList.add("hidden");
  els.entry.innerHTML = "";
  hits.forEach((hit) => {
    const section = document.createElement("section");
    section.className = "dict-source";
    const label = document.createElement("div");
    label.className = "dict-source-label";
    label.textContent = SOURCES[hit.src] || hit.src;
    const body = document.createElement("div");
    body.className = "dict-source-body";
    body.innerHTML = stripStrayAssetTags(hit.html);
    section.appendChild(label);
    section.appendChild(body);
    els.entry.appendChild(section);
    wireInternalLinks(body, hit.src);
    hideBrokenImages(body);
  });
  renderSynonymsFor(word);
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

function hideBrokenImages(container) {
  // Pronunciation speaker icons (snd_uk.png / snd_us.png) and similar small
  // assets aren't bundled (no .mdd was provided), so hide them on failure
  // instead of showing broken-image placeholders.
  container.querySelectorAll("img").forEach((img) => {
    img.addEventListener("error", () => { img.style.display = "none"; }, { once: true });
  });
}

function wireInternalLinks(container, source) {
  container.querySelectorAll('a[href^="bword://"]').forEach((a) => {
    a.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const href = a.getAttribute("href").replace(/^bword:\/\//, "");
      els.entry.classList.add("loading");
      const hit = await resolveBwordTarget(href, source);
      if (hit) {
        const allHits = await lookupAll(hit.word);
        els.entry.classList.remove("loading");
        els.searchBox.value = hit.word;
        renderEntry(hit.word, allHits.length ? allHits : [hit]);
      } else {
        els.entry.classList.remove("loading");
        setStatus('Could not find a linked entry for "' + href.split("#")[0].replace(/-/g, " ") + '".');
      }
    });
  });
  // disable audio links visually (no audio assets bundled)
  container.querySelectorAll('a[href^="sound://"]').forEach((a) => {
    a.setAttribute("title", "Audio not available offline");
    a.addEventListener("click", (ev) => ev.preventDefault());
  });
}

async function renderSynonymsFor(word) {
  try {
    const syn = await ensureSynonyms();
    const list = syn[word.toLowerCase()];
    if (!list || !list.length) {
      els.synonymsBox.classList.add("hidden");
      return;
    }
    els.synonymsList.innerHTML = "";
    const idx = await ensureWordIndex();
    list.slice(0, 24).forEach((s) => {
      const chip = document.createElement("span");
      chip.className = "syn-chip";
      chip.textContent = s;
      const inDict = !!idx.index[s.toLowerCase()];
      if (!inDict) chip.classList.add("not-found");
      chip.addEventListener("click", () => {
        if (!inDict) return;
        els.searchBox.value = s;
        performSearch(s);
      });
      els.synonymsList.appendChild(chip);
    });
    els.synonymsBox.classList.remove("hidden");
  } catch (e) {
    els.synonymsBox.classList.add("hidden");
  }
}

// ---------- Search box / autocomplete ----------

async function performSearch(raw) {
  const word = raw.trim();
  if (!word) { setStatus("Type a word to look it up."); return; }
  setStatus("Looking up “" + word + "”…");
  try {
    const hits = await lookupAll(word);
    if (hits.length) {
      renderEntry(hits[0].word, hits);
    } else {
      const idx = await ensureWordIndex();
      const suggestions = fuzzyMatches(word, idx.words, 8);
      if (suggestions.length) {
        showDidYouMean(word, suggestions);
      } else {
        setStatus('No entry found for "' + word + '".');
      }
    }
  } catch (e) {
    els.status.textContent = "Something went wrong looking that up. If you're offline, this word may not be cached yet.";
    els.status.classList.remove("hidden");
    console.error(e);
  }
}

// ---------- Fuzzy ("did you mean") fallback ----------
// Used only when normal prefix/contains search finds nothing — e.g. a typo
// like "remidiation" should still surface "remediation", "remedy", "remedial".

function levenshtein(a, b, maxDist) {
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1; // early exit, can't improve
    [prev, curr] = [curr, prev];
  }
  return prev[lb];
}

function fuzzyMatches(query, words, limit) {
  const q = query.toLowerCase();
  const maxDist = q.length <= 4 ? 1 : q.length <= 7 ? 2 : 3;
  const scored = [];
  for (const w of words) {
    const lw = w.toLowerCase();
    if (Math.abs(lw.length - q.length) > maxDist) continue;
    const d = levenshtein(q, lw, maxDist);
    if (d <= maxDist) scored.push([d, w]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map((s) => s[1]);
}

function hideSuggestions() {
  els.suggestions.classList.add("hidden");
  els.suggestions.innerHTML = "";
}

async function updateSuggestions(query) {
  const q = query.trim().toLowerCase();
  if (!q) { hideSuggestions(); return; }
  const idx = await ensureWordIndex();
  // Two tiers: words starting with the term come first (the "main" matches),
  // then words that merely contain the term elsewhere (e.g. searching "morph"
  // surfaces "morph", "morpheme", "morphology" before "endomorph", "amorphous").
  // idx.words is already alphabetically sorted (built that way at index-build
  // time), so scanning it in order and bucketing — rather than pushing into
  // one array and sorting afterward — preserves alphabetical order for free
  // and avoids an expensive comparator-based sort over tens of thousands of
  // elements. containsRank0..3 bucket real compound words (meltdown) ahead
  // of idiom phrases (batten down the hatches) that merely include the term.
  const startsWith = [];
  const containsRank0 = [], containsRank1 = [], containsRank2 = [], containsRank3 = [];
  const words = idx.words, wordsLower = idx.wordsLower;
  const phraseRe = /[\s(){}/]/;
  for (let i = 0; i < words.length; i++) {
    const lw = wordsLower[i];
    if (lw.startsWith(q)) {
      startsWith.push(words[i]);
    } else if (lw.includes(q)) {
      const w = words[i];
      const isPhrase = phraseRe.test(w);
      const isSuffix = lw.endsWith(q);
      if (!isPhrase && isSuffix) containsRank0.push(w);
      else if (!isPhrase) containsRank1.push(w);
      else if (isSuffix) containsRank2.push(w);
      else containsRank3.push(w);
    }
  }
  const contains = containsRank0.concat(containsRank1, containsRank2, containsRank3);
  // Reserve room for both groups: if "starts with" alone is long (e.g.
  // "down" has 20+ matches like downfall, downhill...), don't let it crowd
  // out "contains" words like meltdown, breakdown, showdown.
  // Cap how many we actually render — with 128k words, a 1-2 letter query
  // can match tens of thousands of them, and building that many DOM nodes
  // (even via a fragment) is what causes typing to lag, not the search
  // itself. Keep "starts with" priority, fill the rest with "contains".
  // Balance the two groups within the cap: "starts with" gets up to 35 slots,
  // but never so many that "contains" (meltdown, breakdown, etc.) gets
  // crowded out entirely — it always keeps at least 15 of the 50 shown.
  const MAX_SHOWN = 100;
  const totalFound = startsWith.length + contains.length;
  const startsWithCap = Math.min(startsWith.length, 50);
  const startsWithShown = startsWith.slice(0, startsWithCap);
  const containsShown = contains.slice(0, MAX_SHOWN - startsWithShown.length);
  let matches = startsWithShown.concat(containsShown);
  let fuzzy = [];
  if (!matches.length) {
    fuzzy = fuzzyMatches(q, idx.words, 20);
    matches = fuzzy;
  }
  if (!matches.length) { hideSuggestions(); return; }

  const frag = document.createDocumentFragment();
  matches.forEach((w, i) => {
    if (i === startsWithShown.length && startsWithShown.length > 0 && i < matches.length) {
      const divider = document.createElement("li");
      divider.textContent = "Also contains “" + q + "” (" + contains.length + ")";
      divider.className = "suggestions-divider";
      frag.appendChild(divider);
    }
    if (fuzzy.length && i === 0) {
      const divider = document.createElement("li");
      divider.textContent = "Did you mean…";
      divider.className = "suggestions-divider";
      frag.appendChild(divider);
    }
    const li = document.createElement("li");
    li.textContent = w;
    li.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      els.searchBox.value = w;
      hideSuggestions();
      performSearch(w);
    });
    frag.appendChild(li);
  });
  if (!fuzzy.length && totalFound > matches.length) {
    const more = document.createElement("li");
    more.className = "suggestions-more";
    more.textContent = `+${totalFound - matches.length} more — keep typing to narrow it down`;
    frag.appendChild(more);
  }
  els.suggestions.innerHTML = "";
  els.suggestions.appendChild(frag);
  els.suggestions.classList.remove("hidden");
}

let debounceTimer = null;
els.searchBox.addEventListener("input", () => {
  clearTimeout(debounceTimer);
  const val = els.searchBox.value;
  debounceTimer = setTimeout(() => updateSuggestions(val), 80);
});

els.searchBox.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    hideSuggestions();
    performSearch(els.searchBox.value);
  } else if (ev.key === "Escape") {
    hideSuggestions();
  }
});

els.clearBtn.addEventListener("click", () => {
  els.searchBox.value = "";
  hideSuggestions();
  setStatus("Type a word to look it up. Works offline once cached.");
  els.searchBox.focus();
});

document.addEventListener("click", (ev) => {
  if (!els.suggestions.contains(ev.target) && ev.target !== els.searchBox) {
    hideSuggestions();
  }
});

// ---------- Full offline download ----------

// Must match sw.js's CACHE_NAME — this lets the page itself inspect what the
// service worker has actually stored, instead of just trusting a remembered
// flag (which could be wrong if files failed silently, storage was cleared,
// or the app was updated since).
const SW_CACHE_NAME = "dict-v6";

// word_index.json and synonyms.json.gz are fetched eagerly at startup — on a
// first-ever visit that can happen before the service worker has finished
// registering, so that particular request is never seen by its cache logic.
// ensureWordIndex()/ensureSynonyms() would then short-circuit via their
// in-memory copy and silently skip re-fetching. For precaching specifically,
// force a real network fetch so the service worker gets a chance to cache it.
async function forceFetchForCache(url) {
  const resp = await fetch(url, { cache: "reload" });
  if (!resp.ok) throw new Error("Fetch failed: " + url);
}

function buildAssetManifest() {
  const items = [];
  for (const src of Object.keys(PRECACHE_MANIFEST)) {
    for (const letter of PRECACHE_MANIFEST[src]) {
      const url = ASSET_BASE + "shards/" + src + "/" + encodeURIComponent(letter) + ".json.gz";
      items.push({ url, task: () => ensureShard(src, letter) });
    }
  }
  const synUrl = ASSET_BASE + "synonyms.json.gz";
  const idxUrl = ASSET_BASE + "word_index.json";
  items.push({ url: synUrl, task: () => forceFetchForCache(synUrl) });
  items.push({ url: idxUrl, task: () => forceFetchForCache(idxUrl) });
  return items;
}

function totalShardCount() {
  return buildAssetManifest().length;
}

// Ground-truth check: actually looks inside the service worker's cache
// storage rather than trusting a saved flag.
async function checkCacheStatus() {
  const manifest = buildAssetManifest();
  if (!("caches" in window)) return { supported: false };
  const cache = await caches.open(SW_CACHE_NAME);
  const missing = [];
  for (const item of manifest) {
    const match = await cache.match(new Request(item.url, { method: "GET" }), { ignoreSearch: true });
    // cache.match needs a full URL to compare reliably across origins/paths
    const absoluteMatch = match || (await cache.match(new URL(item.url, location.href).toString()));
    if (!absoluteMatch) missing.push(item);
  }
  return { supported: true, total: manifest.length, missing };
}

async function runWithConcurrency(tasks, limit, onProgress) {
  let next = 0;
  let done = 0;
  let failed = 0;
  async function worker() {
    while (next < tasks.length) {
      const i = next++;
      try {
        await tasks[i]();
      } catch (e) {
        failed++;
        console.warn("Precache task failed:", e);
      }
      done++;
      onProgress(done, tasks.length);
    }
  }
  const workers = [];
  for (let w = 0; w < limit; w++) workers.push(worker());
  await Promise.all(workers);
  return { failed };
}

async function runDownload(items, labelPrefix) {
  els.offlineDownloadBtn.disabled = true;
  els.offlineCheckBtn.disabled = true;
  els.offlineDownloadBtn.textContent = "Downloading…";
  els.offlineProgressWrap.classList.remove("hidden");
  els.offlineProgressText.classList.remove("hidden");

  const tasks = items.map((item) => item.task);
  const { failed } = await runWithConcurrency(tasks, 4, (done, total) => {
    const pct = Math.round((done / total) * 100);
    els.offlineProgressBar.style.width = pct + "%";
    els.offlineProgressText.textContent = `${labelPrefix} ${done} of ${total} files… (${pct}%)`;
  });

  els.offlineCheckBtn.disabled = false;
  if (failed === 0) {
    localStorage.setItem(OFFLINE_DONE_KEY, "1");
    els.offlineBannerText.textContent = "✓ Full dictionary is cached — it now works with no internet connection.";
    els.offlineDownloadBtn.classList.add("hidden");
    els.offlineCheckBtn.classList.remove("hidden");
    els.offlineProgressText.textContent = "Done.";
  } else {
    els.offlineDownloadBtn.disabled = false;
    els.offlineDownloadBtn.textContent = "Retry";
    els.offlineBannerText.textContent = `${failed} file(s) failed to download (check your connection). You can retry — already-downloaded parts won't be re-fetched.`;
  }
}

async function handleCheckOfflineStatus() {
  els.offlineCheckBtn.disabled = true;
  els.offlineCheckBtn.textContent = "Checking…";
  const result = await checkCacheStatus();
  els.offlineCheckBtn.disabled = false;
  els.offlineCheckBtn.textContent = "Check offline status";

  if (!result.supported) {
    els.offlineBannerText.textContent = "This browser doesn't support checking offline storage directly.";
    return;
  }
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (result.missing.length === 0) {
    localStorage.setItem(OFFLINE_DONE_KEY, "1");
    els.offlineBannerText.textContent = `✓ Verified — all ${result.total} files are cached for offline use (checked ${timeStr}).`;
    els.offlineDownloadBtn.classList.add("hidden");
  } else {
    els.offlineBannerText.textContent = `⚠ ${result.missing.length} of ${result.total} files are missing from offline storage (checked ${timeStr}).`;
    els.offlineDownloadBtn.classList.remove("hidden");
    els.offlineDownloadBtn.disabled = false;
    els.offlineDownloadBtn.textContent = `Download ${result.missing.length} missing file(s)`;
    els.offlineDownloadBtn.onclick = () => runDownload(result.missing, "Caching");
  }
}

function initOfflineBanner() {
  els.offlineBanner.classList.remove("hidden");
  els.offlineCheckBtn.classList.remove("hidden");
  els.offlineCheckBtn.onclick = handleCheckOfflineStatus;

  if (isFullyCached()) {
    els.offlineBannerText.textContent = "✓ Full dictionary was cached for offline use. Tap \u201cCheck offline status\u201d anytime to verify it's still intact.";
    els.offlineDownloadBtn.classList.add("hidden");
    return;
  }
  const count = totalShardCount();
  els.offlineBannerText.textContent = `Download the full dictionary (${count} files, ~70 MB) so every word works with no internet connection.`;
  els.offlineDownloadBtn.classList.remove("hidden");
  els.offlineDownloadBtn.onclick = () => runDownload(buildAssetManifest(), "Caching");
}

function isFullyCached() {
  return localStorage.getItem(OFFLINE_DONE_KEY) === "1";
}

// ---------- Init ----------

(async function init() {
  // Register the service worker before any other fetches where possible, so
  // fewer of the app's own startup requests slip by uncontrolled on a
  // first-ever visit (buildAssetManifest's forceFetchForCache above is the
  // real safety net for this, but starting registration early reduces how
  // often it's even needed).
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW registration failed", e));
  }

  try {
    await ensureWordIndex();
  } catch (e) {
    els.status.textContent = "Could not load the dictionary index. Check your connection and reload.";
    console.error(e);
  }
  // Kick off synonyms load in background (non-blocking)
  ensureSynonyms().catch(() => {});

  initOfflineBanner();
})();
