/*
 * Word search for Civitai images, videos and models, running entirely in the browser.
 *
 * Civitai's public API ignores typed words for images, and its model search drops words from the end of a query.
 * This collects candidates from matching tags and models, then matches every typed word itself.
 * Only public endpoints are used. No key, no account, no server of our own.
 */
(function (root) {
  "use strict";
  const API = "https://civitai.red/api/v1/";
  const SMALL = new Set(["a", "an", "the", "of", "and", "with", "in", "on", "or", "to", "for"]);
  const LEVEL = { PG: 1, PG13: 2, R: 4, X: 8, XXX: 16 };
  const DAYS = { Day: 1, Week: 7, Month: 30, Year: 365 };
  const FRESH = 6 * 3600e3;
  const KEEP = 12000; // images remembered between visits
  // Searches about children only ever return safe-rated results.
  const YOUNG = /(?:^| )(?:child|children|kid|kids|toddler|baby|babies|infant|preteen|underage|minor|minors|schoolchild|little (?:girl|boy)|young (?:girl|boy)|loli|lolis|lolicon|shota|shotas|shotacon|cub|cubs)(?: |$)/;

  // ------------------------------------------------------------------ words
  const tokens = (s) => String(s || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const norm = (s) => ` ${tokens(s).join(" ")} `;

  /** Quoted text and comma separated parts stay together as phrases; everything else becomes single words. */
  function splitTerms(query) {
    const quoted = [...query.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const rest = query.replace(/"[^"]*"/g, " ");
    const parts = rest.includes(",") ? rest.split(",") : rest.split(/\s+/);
    const out = [...quoted, ...parts].map((p) => tokens(p).join(" ")).filter((t) => t && !SMALL.has(t));
    return [...new Set(out)].slice(0, 8);
  }
  function forms(word) {
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return [word, word.slice(0, -1)];
    if (word.length < 2) return [word];
    return /(x|ch|sh|ss)$/.test(word) ? [word, word + "s", word + "es"] : [word, word + "s"];
  }
  function termForms(term) {
    const cut = term.lastIndexOf(" ");
    const head = cut < 0 ? "" : term.slice(0, cut + 1);
    const out = forms(term.slice(cut + 1)).map((f) => head + f);
    return head ? [...out, ...out.map((f) => f.replaceAll(" ", ""))] : out;
  }
  /** What counts as a match for each term. Neighbours written as one word (cowtaur) count for both. */
  function needles(terms) {
    return terms.map((t, n) => {
      const f = termForms(t);
      for (const [a, b] of [[n - 1, n], [n, n + 1]])
        if (a >= 0 && b < terms.length) f.push(...forms((terms[a] + terms[b]).replaceAll(" ", "")));
      return [...new Set(f)].map((x) => ` ${x} `);
    });
  }
  const has = (text, list) => list.some((x) => text.includes(x));

  function plain(html) {
    return String(html || "").replace(/<[^>]+>/g, " ")
      .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[e])
      .replace(/\s+/g, " ").trim();
  }

  // ------------------------------------------------------------------ memory, kept between visits when allowed
  const images = new Map(), models = new Map(), fetched = new Map(), tagIds = new Map();
  let db = null;
  const done = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

  async function load(tags) {
    for (const [name, id] of Object.entries(tags || {})) tagIds.set(name, id);
    if (!root.indexedDB) return;
    try {
      const r = indexedDB.open("civitai-word-search", 1);
      r.onupgradeneeded = () => { for (const s of ["images", "models"]) r.result.createObjectStore(s, { keyPath: "id" }); r.result.createObjectStore("fetched", { keyPath: "key" }); };
      db = await done(r);
      const all = (s) => done(db.transaction(s).objectStore(s).getAll());
      const [im, mo, fe] = await Promise.all([all("images"), all("models"), all("fetched")]);
      im.sort((a, b) => b.seen - a.seen);
      for (const x of im.slice(0, KEEP)) keepImage(x);
      for (const x of mo) keepModel(x);
      const now = Date.now();
      for (const x of fe) if (now - x.at < FRESH) fetched.set(x.key, x);
      if (im.length > KEEP || fe.length > fetched.size) {
        const tx = db.transaction(["images", "fetched"], "readwrite");
        for (const x of im.slice(KEEP)) tx.objectStore("images").delete(x.id);
        for (const x of fe) if (!fetched.has(x.key)) tx.objectStore("fetched").delete(x.key);
      }
    } catch { db = null; }
  }
  function save(store, list) {
    if (!db || !list.length) return;
    try { const s = db.transaction(store, "readwrite").objectStore(store); for (const x of list) s.put(x); } catch { /* storage full or blocked: carry on without it */ }
  }
  async function forget() {
    images.clear(); models.clear(); fetched.clear();
    if (db) { const tx = db.transaction(["images", "models", "fetched"], "readwrite"); for (const s of ["images", "models", "fetched"]) tx.objectStore(s).clear(); }
  }

  function keepImage(r) {
    images.set(r.id, { r, text: [norm(r.d.prompt), ` ${r.d.tags.map(norm).join("|")} `, ` ${[...r.models, ...r.d.resources.map((x) => x.name || "")].map(norm).join("|")} `] });
    for (const [name, id] of Object.entries(r.tagIds)) if (!tagIds.has(name.toLowerCase())) tagIds.set(name.toLowerCase(), id);
  }
  function keepModel(r) {
    const d = r.d;
    models.set(r.id, { r, text: [
      ` ${[d.name, ...d.versions.map((v) => v.name)].map(norm).join("|")} `,
      ` ${d.versions.flatMap((v) => v.triggers).map(norm).join("|")} `,
      ` ${d.tags.map(norm).join("|")} `, norm(r.about)] });
  }

  function addImages(list, model) {
    const out = [], now = Date.now();
    for (const i of list) {
      let meta = i.meta && typeof i.meta === "object" ? i.meta : {};
      if (meta.meta && typeof meta.meta === "object") meta = meta.meta;
      const str = (x, n) => (typeof x === "string" ? x.slice(0, n) : "");
      const st = i.stats || {}, tags = (i.tags || []).filter((t) => t && t.name);
      const used = [...(Array.isArray(meta.civitaiResources) ? meta.civitaiResources : []), ...(Array.isArray(meta.resources) ? meta.resources : [])]
        .filter((x) => x && typeof x === "object").slice(0, 15)
        .map((x) => Object.fromEntries(["type", "name", "modelVersionId", "weight"].filter((k) => x[k]).map((k) => [k, x[k]])));
      const names = new Set(images.get(i.id)?.r.models || []);
      if (model) names.add(model);
      const r = {
        id: i.id, seen: now, kind: i.type, level: i.browsingLevel || 0, base: i.baseModel || null, created: i.createdAt || "",
        likes: ["likeCount", "heartCount", "laughCount", "cryCount"].reduce((n, k) => n + (st[k] || 0), 0),
        comments: st.commentCount || 0, models: [...names], tagIds: Object.fromEntries(tags.map((t) => [t.name, t.id])),
        d: {
          id: i.id, url: i.url, type: i.type, level: i.nsfwLevel, username: i.username, base: i.baseModel, created: i.createdAt,
          prompt: str(meta.prompt, 8000), negative: str(meta.negativePrompt, 4000), tags: tags.map((t) => t.name), resources: used,
          versions: (i.modelVersionIds || []).slice(0, 15),
          settings: Object.fromEntries(["Model", "sampler", "steps", "cfgScale", "seed", "clipSkip", "Size"]
            .filter((k) => ["string", "number"].includes(typeof meta[k])).map((k) => [k, meta[k]])),
        },
      };
      keepImage(r); out.push(r);
    }
    save("images", out);
    return out.length;
  }
  function addModels(list) {
    const out = [];
    for (const m of list) {
      const vs = m.modelVersions || [], st = m.stats || {}, about = plain(m.description);
      const r = {
        id: m.id, about: about.slice(0, 6000), created: vs[0]?.publishedAt || "",
        d: {
          id: m.id, name: m.name || "", type: m.type, mature: !!m.nsfw, creator: m.creator?.username, tags: m.tags || [],
          bases: [...new Set(vs.map((v) => v.baseModel).filter(Boolean))], downloads: st.downloadCount || 0,
          likes: st.thumbsUpCount || 0, about: about.slice(0, 1500),
          covers: (vs[0]?.images || []).filter((p) => p.url).slice(0, 6).map((p) => ({ url: p.url, type: p.type })),
          versions: vs.slice(0, 20).map((v) => ({
            id: v.id, name: v.name, base: v.baseModel, triggers: v.trainedWords || [],
            sizeMB: Math.round((v.files || []).filter((f) => f.primary).reduce((n, f) => n + (f.sizeKB || 0), 0) / 102.4) / 10,
          })),
        },
      };
      keepModel(r); out.push(r);
    }
    save("models", out);
    return out.map((r) => r.id);
  }

  // ------------------------------------------------------------------ asking Civitai, gently
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  let running = 0, nextAt = 0;
  const line = [];
  async function slot(fn) {
    if (running >= 4) await new Promise((ok) => line.push(ok));
    running++;
    try { return await fn(); } finally { running--; line.shift()?.(); }
  }
  async function ask(path, params) {
    return slot(async () => {
      for (let n = 0; n < 4; n++) {
        const at = Math.max(Date.now(), nextAt);
        nextAt = at + 200;
        await sleep(at - Date.now());
        try {
          const r = await fetch(`${API}${path}?${new URLSearchParams(params)}`, { referrerPolicy: "no-referrer", credentials: "omit" });
          if (r.ok) return await r.json();
          if (r.status !== 429 && r.status < 500) throw Object.assign(new Error(`HTTP ${r.status}`), { final: true });
          const after = Number(r.headers.get("retry-after"));
          nextAt = Math.max(nextAt, Date.now() + (after > 0 ? Math.min(after, 60) * 1000 : 8000));
        } catch (e) {
          if (e.final) throw e;
          // A blocked or rate limited answer can look like a network error from another website.
          nextAt = Math.max(nextAt, Date.now() + 2000 * (n + 1));
        }
      }
      throw new Error("no answer");
    });
  }
  async function cached(path, params, extra, read) {
    const key = path + extra + JSON.stringify(params), old = fetched.get(key);
    if (old && Date.now() - old.at < FRESH && old.found.every((i) => models.has(i))) return old;
    const d = await ask(path, params);
    const row = { key, at: Date.now(), next: d.metadata?.nextCursor || null, found: read(d.items || []) };
    fetched.set(key, row); save("fetched", [row]);
    return row;
  }

  async function fetchModels(term, pages, extra) {
    let cursor = null;
    for (let n = 0; n < pages; n++) {
      const row = await cached("models", [["query", term], ["nsfw", "true"], ["limit", "100"], ...extra, ...(cursor ? [["cursor", cursor]] : [])], "", addModels);
      cursor = row.next;
      if (!cursor || !row.found.length) return;
    }
  }
  async function fetchImages(params, model, pages, common) {
    let cursor = null;
    for (let n = 0; n < pages; n++) {
      const p = [["limit", "100"], ["withMeta", "true"], ["withTags", "true"], ...common, ...params];
      if (model) p.push(["page", String(n + 1)]); else if (cursor) p.push(["cursor", cursor]);
      const row = await cached("images", p, model || "", (l) => { addImages(l, model); return []; });
      cursor = row.next;
      if (!cursor) return;
    }
  }

  const jobs = new Map();
  async function run(job, work) {
    job.total += work.length;
    await Promise.all(work.map((w) => w().catch(() => { job.failed++; }).finally(() => { job.done++; })));
  }
  const tagsFor = (list) => new Set(list.flatMap(termForms).map((f) => tagIds.get(f)).filter(Boolean));

  async function gather(job, kind, terms, f, depth) {
    const phrase = terms.join(" ");
    const words = terms.filter((t) => t.includes(" ")).flatMap((t) => t.split(" ")).filter((w) => w.length > 2);
    const looks = [...new Set([phrase, ...terms, ...words])];
    if (kind === "models") {
      const extra = [...f.types.map((t) => ["types", t]), ...f.bases.map((b) => ["baseModels", b])];
      return run(job, looks.map((t) => () => fetchModels(t, depth + 1, extra)));
    }
    const common = [["browsingLevel", String(f.mask)], ["sort", f.sort === "Relevance" ? "Most Reactions" : f.sort], ["period", f.period]];
    if (f.kind) common.push(["type", f.kind]);
    if (f.bases.length) common.push(["baseModels", f.bases.join(",")]);
    const byTag = (t, pages) => () => fetchImages([["tags", [].concat(t).join(",")]], null, pages, common);
    // Images carrying a tag for each word at once are the best source, so they go first.
    const tags = tagsFor(looks);
    const combo = [...new Set(terms.map((t) => termForms(t).map((x) => tagIds.get(x)).find(Boolean)).filter(Boolean))];
    await run(job, [
      ...(combo.length > 1 ? [byTag(combo, depth + 1)] : []), ...[...tags].map((t) => byTag(t, depth)),
      ...looks.map((t) => () => fetchModels(t, 1, [])),
    ]);
    const ranked = rank(models, [3, 2, 2, 0.5], terms);
    const order = [...ranked.keys()].sort((a, b) => ranked.get(b).hit.size - ranked.get(a).hit.size
      || ranked.get(b).score - ranked.get(a).score || models.get(b).r.d.downloads - models.get(a).r.d.downloads);
    const picks = new Set(terms.length > 1 ? order.filter((i) => ranked.get(i).hit.size > 1).slice(0, 8) : order.slice(0, 12));
    terms.forEach((_, n) => order.filter((i) => ranked.get(i).hit.has(n) && !picks.has(i)).slice(0, 4).forEach((i) => picks.add(i)));
    await run(job, [...picks].map((i) => () => fetchImages([["modelId", String(i)]], models.get(i).r.d.name, depth, common)));
    // Tags that only turned up on the images found so far.
    const fresh = [...tagsFor(looks)].filter((t) => !tags.has(t)).slice(0, 5);
    const pairs = fresh.flatMap((a, n) => [...combo, ...fresh.slice(n + 1)].map((b) => [a, b])).slice(0, 4);
    await run(job, [...fresh, ...pairs].map((t) => byTag(t, depth)));
  }

  function start(kind, terms, f, depth) {
    const key = JSON.stringify([kind, terms, depth, kind === "models" ? [f.types, f.bases] : [f.mask, f.sort, f.period, f.kind, f.bases]]);
    const old = jobs.get(key);
    if (old && (!old.over || Date.now() - old.at < (old.failed ? 30e3 : FRESH))) return old;
    const job = { done: 0, total: 0, failed: 0, at: Date.now(), over: false };
    job.promise = gather(job, kind, terms, f, depth).catch(() => { job.failed++; }).finally(() => { job.over = true; });
    jobs.set(key, job);
    return job;
  }

  // ------------------------------------------------------------------ matching
  function rank(pool, weights, terms) {
    const need = needles(terms), joined = terms.length > 1 ? termForms(terms.join(" ")).map((x) => ` ${x} `) : null, out = new Map();
    for (const [id, { text }] of pool) {
      let hit = null, score = 0;
      for (let n = 0; n < need.length; n++) {
        let s = 0;
        for (let c = 0; c < text.length; c++) if (has(text[c], need[n])) s += weights[c];
        if (s) { (hit ??= new Set()).add(n); score += s; }
      }
      if (!hit) continue;
      if (joined && text.some((t) => has(t, joined))) score += 2;
      out.set(id, { hit, score });
    }
    return out;
  }

  /** p: URLSearchParams with q, tab, page, depth, sort, period, x, all, prompt, levels, mature, type*, base* */
  async function find(p) {
    const terms = splitTerms((p.get("q") || "").slice(0, 300));
    if (!terms.length) throw new Error("Type at least one word to search for.");
    const tab = p.get("tab"), kind = tab === "models" ? "models" : "images", page = Math.max(1, Number(p.get("page")) || 1), limit = 40;
    const picked = (p.get("levels") || "").split(",").filter((x) => LEVEL[x]), young = YOUNG.test(` ${terms.join(" ")} `);
    const f = {
      sort: p.get("sort") || "Relevance", period: p.get("period") || "AllTime", all: p.get("all") === "1", prompt: p.get("prompt") === "1",
      mask: (picked.length ? picked : Object.keys(LEVEL)).reduce((n, x) => n | LEVEL[x], 0), kind: { image: "image", video: "video" }[tab],
      types: p.getAll("type").sort(), bases: p.getAll("base").sort(), mature: { 1: true, 0: false }[p.get("mature")],
      not: (p.get("x") || "").split(",").map((x) => tokens(x).join(" ")).filter(Boolean).flatMap(termForms).map((x) => ` ${x} `),
    };
    if (young) { f.mask &= 3; f.mature = false; }
    const none = { terms, matches: 0, fullMatches: 0, items: [], nextPage: null, gathering: false, done: 0, total: 0, failed: 0 };
    if (!f.mask) return none;
    const job = start(kind, terms, f, Math.max(1, Math.min(6, Number(p.get("depth")) || 1)));
    await Promise.race([job.promise, sleep(600)]);

    const pool = kind === "models" ? models : images, ranked = rank(pool, kind === "models" ? [3, 2, 2, 0.5] : [1.5, 1.25, 0.75], terms);
    const since = DAYS[f.period] ? new Date(Date.now() - DAYS[f.period] * 864e5).toISOString() : "";
    let rows = [], full = 0;
    for (const [id, m] of ranked) {
      const { r, text } = pool.get(id);
      if (r.created < since || (f.not.length && text.some((t) => has(t, f.not)))) continue;
      if (kind === "models") {
        if ((f.types.length && !f.types.includes(r.d.type)) || (f.bases.length && !f.bases.some((b) => r.d.bases.includes(b)))
          || (f.mature !== undefined && r.d.mature !== f.mature)) continue;
      } else if ((f.kind && r.kind !== f.kind) || !(r.level & f.mask) || (f.bases.length && !f.bases.includes(r.base)) || (f.prompt && !r.d.prompt)) continue;
      const every = m.hit.size === terms.length;
      full += every;
      if (every || !f.all) rows.push({ id, r, ...m });
    }
    const by = {
      Newest: (a, b) => (a.r.created < b.r.created ? 1 : a.r.created > b.r.created ? -1 : 0), "Most Reactions": (a, b) => b.r.likes - a.r.likes,
      "Most Comments": (a, b) => b.r.comments - a.r.comments, "Most Downloaded": (a, b) => b.r.d.downloads - a.r.d.downloads,
      "Most Liked": (a, b) => b.r.d.likes - a.r.d.likes,
    }[f.sort] || ((a, b) => b.score - a.score || (kind === "models" ? b.r.d.downloads - a.r.d.downloads : b.r.likes - a.r.likes));
    // Results with every word always come before partial ones.
    rows.sort((a, b) => b.hit.size - a.hit.size || by(a, b));
    return {
      terms, matches: rows.length, fullMatches: full, gathering: !job.over, done: job.done, total: job.total, failed: job.failed,
      nextPage: page * limit < rows.length ? page + 1 : null,
      items: rows.slice((page - 1) * limit, page * limit).map(({ r, hit }) => ({ ...r.d, reactions: r.likes, matched: [...hit].map((n) => terms[n]) })),
    };
  }

  const api = { load, find, forget, splitTerms, termForms, size: () => ({ images: images.size, models: models.size, tags: tagIds.size }) };
  if (typeof module !== "undefined") module.exports = api; else root.CivitaiSearch = api;
})(typeof window === "undefined" ? globalThis : window);
