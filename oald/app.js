"use strict";

const ASSET_BASE = "assets/";
const shardCache = new Map();      // letter -> {word: html}
let wordIndexData = null;          // { words: [...], index: { lower: [letters] } }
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
};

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

async function ensureShard(letter) {
  if (shardCache.has(letter)) return shardCache.get(letter);
  const data = await fetchGzipJSON(ASSET_BASE + "shards/" + encodeURIComponent(letter) + ".json.gz");
  shardCache.set(letter, data);
  return data;
}

// ---------- Lookup ----------

async function lookupExact(word) {
  const idx = await ensureWordIndex();
  const entries = idx.index[word.toLowerCase()];
  if (entries && entries.length) {
    for (const e of entries) {
      const shard = await ensureShard(e.l);
      if (Object.prototype.hasOwnProperty.call(shard, e.w)) {
        return { word: e.w, html: shard[e.w] };
      }
    }
  }
  // last-resort direct shard probe by first letter, exact key match only
  const letter = letterForWord(word);
  const shard = await ensureShard(letter);
  if (Object.prototype.hasOwnProperty.call(shard, word)) {
    return { word, html: shard[word] };
  }
  return null;
}

async function resolveBwordTarget(raw) {
  // raw like "code-name#code_name_topg_1" or "james-bond".
  // The dictionary's own key variants already include these exact slugs
  // (e.g. "James Bond|james-bond"), so look the slug up directly first.
  let target = raw.split("#")[0];
  try { target = decodeURIComponent(target); } catch (e) { /* ignore */ }

  const idx = await ensureWordIndex();
  const candidates = [target.toLowerCase(), target.replace(/-/g, " ").toLowerCase()];
  for (const cand of candidates) {
    const entries = idx.index[cand];
    if (entries && entries.length) {
      const shard = await ensureShard(entries[0].l);
      const w = entries[0].w;
      if (Object.prototype.hasOwnProperty.call(shard, w)) {
        return { word: w, html: shard[w] };
      }
    }
  }
  return null;
}

// ---------- Rendering ----------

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

function renderEntry(word, html) {
  els.status.classList.add("hidden");
  els.entry.innerHTML = stripStrayAssetTags(html);
  wireInternalLinks();
  renderSynonymsFor(word);
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

function wireInternalLinks() {
  const links = els.entry.querySelectorAll('a[href^="bword://"]');
  links.forEach((a) => {
    a.addEventListener("click", async (ev) => {
      ev.preventDefault();
      const href = a.getAttribute("href").replace(/^bword:\/\//, "");
      els.entry.classList.add("loading");
      const hit = await resolveBwordTarget(href);
      els.entry.classList.remove("loading");
      if (hit) {
        els.searchBox.value = hit.word;
        renderEntry(hit.word, hit.html);
      } else {
        setStatus('Could not find a linked entry for "' + href.split("#")[0].replace(/-/g, " ") + '".');
      }
    });
  });
  // disable audio links visually (no audio assets bundled)
  els.entry.querySelectorAll('a[href^="sound://"]').forEach((a) => {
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
    const hit = await lookupExact(word);
    if (hit) {
      renderEntry(hit.word, hit.html);
    } else {
      setStatus('No entry found for "' + word + '".');
    }
  } catch (e) {
    els.status.textContent = "Something went wrong looking that up. If you're offline, this word may not be cached yet.";
    els.status.classList.remove("hidden");
    console.error(e);
  }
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
  const startsWith = [];
  const contains = [];
  for (const w of idx.words) {
    const lw = w.toLowerCase();
    if (lw.startsWith(q)) startsWith.push(w);
    else if (lw.includes(q)) contains.push(w);
  }
  startsWith.sort((a, b) => a.localeCompare(b));
  contains.sort((a, b) => a.localeCompare(b));
  const matches = startsWith.concat(contains).slice(0, 40);
  if (!matches.length) { hideSuggestions(); return; }
  els.suggestions.innerHTML = "";
  matches.forEach((w, i) => {
    if (i === startsWith.length && startsWith.length > 0 && i < matches.length) {
      const divider = document.createElement("li");
      divider.textContent = "Also contains “" + q + "”";
      divider.className = "suggestions-divider";
      els.suggestions.appendChild(divider);
    }
    const li = document.createElement("li");
    li.textContent = w;
    li.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      els.searchBox.value = w;
      hideSuggestions();
      performSearch(w);
    });
    els.suggestions.appendChild(li);
  });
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

// ---------- Init ----------

(async function init() {
  try {
    await ensureWordIndex();
  } catch (e) {
    els.status.textContent = "Could not load the dictionary index. Check your connection and reload.";
    console.error(e);
  }
  // Kick off synonyms load in background (non-blocking)
  ensureSynonyms().catch(() => {});

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW registration failed", e));
  }
})();
