/*
 * Word search for Civitai images, videos and models, running entirely in the browser.
 *
 * Civitai's public API ignores typed words for images, and its model search drops words from the end of a query.
 * This collects candidates from matching tags and models, then matches every typed word itself, with AND, OR, NOT
 * and brackets when the query uses them.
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

  /**
   * Reads a query. Plain words rank by how many match. Using OR, AND, brackets, | or & makes it exact: only results
   * that fit the whole expression count. A leading - or NOT leaves something out in either kind.
   * Gives { terms, want, tree, strict, conj, pairs, not }.
   */
  function parse(text) {
    const q = String(text || "").slice(0, 600).replace(/[“”„«»]/g, '"').replace(/(^|[\s(,|&])[–—−](?=\S)/g, "$1-");
    const strict = /[()|&]/.test(q.replace(/"[^"]*"/g, "")) || /(^|\s)(AND|OR)(?=\s|$)/.test(q.replace(/"[^"]*"/g, " "));
    const terms = [], add = (t) => { let n = terms.indexOf(t); if (n < 0) n = terms.push(t) - 1; return n; };
    if (!strict) {
      const not = [];
      const rest = q.replace(/(^|[\s,])(?:-|NOT\s+)(?:"([^"]+)"|([^\s,"-][^\s,"]*))/g, (_, gap, a, b) => { not.push(tokens(a || b).join(" ")); return gap; });
      splitTerms(rest).forEach(add);
      return { terms, want: terms.map((_, n) => n), tree: null, strict, conj: [terms.map((_, n) => n)],
        pairs: terms.slice(1).map((_, n) => [n, n + 1]), not: not.filter(Boolean) };
    }
    const loose = /[()]/.test(q), list = []; // inside brackets, lower case and/or/not work too
    for (const m of q.matchAll(/"([^"]*)"?|([()|&])|([^\s()|&",]+)/g)) {
      if (m[1] !== undefined) { const t = tokens(m[1]).join(" "); if (t) list.push({ t }); continue; }
      if (m[2]) { list.push({ op: { "|": "OR", "&": "AND" }[m[2]] || m[2] }); continue; }
      let w = m[3];
      const name = loose ? w.toUpperCase() : w;
      if (["AND", "OR", "NOT"].includes(name)) { list.push({ op: name }); continue; }
      if (w[0] === "-") { w = w.slice(1); if (w || /["(]/.test(q[m.index + 1] || "")) list.push({ op: "NOT" }); }
      const t = tokens(w).join(" ");
      if (t && !SMALL.has(t)) list.push({ t });
    }
    let at = 0;
    const peek = () => list[at]?.op, pack = (kind, l) => (l.length > 1 ? { [kind]: l } : l[0] || null);
    function either() { const l = []; for (;;) { const x = both(); if (x) l.push(x); if (peek() !== "OR") break; at++; } return pack("or", l); }
    function both() {
      const l = [];
      while (at < list.length && peek() !== "OR" && peek() !== ")") { if (peek() === "AND") { at++; continue; } const x = one(); if (x) l.push(x); }
      return pack("and", l);
    }
    function one() {
      const x = list[at++];
      if (!x) return null;
      if (x.op === "NOT") { while (peek() === "AND" || peek() === "NOT") at++; if (at >= list.length || peek() === ")" || peek() === "OR") return null; const y = one(); return y && { not: y }; }
      if (x.op === "(") { const y = either(); if (peek() === ")") at++; return y; }
      return x.op ? null : { n: add(x.t) };
    }
    const parts = [];
    while (at < list.length) { const x = either(); if (x) parts.push(x); if (peek() === ")") at++; }
    const tree = pack("and", parts);

    const want = new Set();
    const leaves = (x) => (!x || x.not ? [] : x.n !== undefined ? [x.n] : (x.and || x.or).flatMap(leaves));
    leaves(tree).forEach((n) => want.add(n));
    // Each way to satisfy the expression, as the words it needs: used to pick what to look for.
    const ways = (x) => {
      if (!x || x.not) return [[]];
      if (x.n !== undefined) return [[x.n]];
      if (x.or) return x.or.flatMap(ways).slice(0, 40);
      return x.and.map(ways).reduce((a, b) => a.flatMap((i) => b.map((j) => [...new Set([...i, ...j])])).slice(0, 40), [[]]);
    };
    const pairs = [];
    (function walk(x) {
      if (!x || x.not) return;
      if (x.and) x.and.forEach((c, i) => { if (i) for (const a of leaves(x.and[i - 1])) for (const b of leaves(c)) if (a !== b && pairs.length < 80) pairs.push([a, b]); });
      (x.and || x.or || []).forEach(walk);
    })(tree);
    return { terms, want: [...want], tree, strict, conj: ways(tree).filter((c) => c.length).slice(0, 16), pairs, not: [] };
  }
  /** Does a set of matched terms satisfy the query? Plain queries are satisfied by every word. */
  const fits = (q, hit) => {
    if (!q.strict) return hit.size === q.terms.length;
    const test = (x) => (x.n !== undefined ? hit.has(x.n) : x.not ? !test(x.not) : x.and ? x.and.every(test) : x.or.some(test));
    return !!q.tree && test(q.tree);
  };

  /** What counts as a match for each term. Neighbours written as one word (cowtaur) count for both. */
  function needles(q) {
    const f = q.terms.map(termForms);
    for (const [a, b] of q.pairs) { const j = forms((q.terms[a] + q.terms[b]).replaceAll(" ", "")); f[a].push(...j); f[b].push(...j); }
    return f.map((l) => [...new Set(l)].map((x) => ` ${x} `));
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

  const imageText = (r) => [norm(r.d.prompt), ` ${r.d.tags.map(norm).join("|")} `, ` ${[...r.models, ...r.d.resources.map((x) => x.name || "")].map(norm).join("|")} `];
  function keepImage(r) {
    images.set(r.id, { r, text: imageText(r) });
    for (const [name, id] of Object.entries(r.tagIds)) if (!tagIds.has(name.toLowerCase())) tagIds.set(name.toLowerCase(), id);
  }
  function keepModel(r) {
    const d = r.d;
    models.set(r.id, { r, text: [
      ` ${[d.name, ...d.versions.map((v) => v.name)].map(norm).join("|")} `,
      ` ${d.versions.flatMap((v) => v.triggers).map(norm).join("|")} `,
      ` ${d.tags.map(norm).join("|")} `, norm(r.about)] });
  }

  function addImages(list, model, only) {
    const out = [], now = Date.now();
    for (const i of list) {
      if (only) for (const t of i.tags || []) if (t?.name && !tagIds.has(t.name.toLowerCase())) tagIds.set(t.name.toLowerCase(), t.id);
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
      if (only && !only(imageText(r))) continue;
      keepImage(r); out.push(r);
    }
    save("images", out);
    return out;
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
  let running = 0;
  const line = [];
  async function slot(fn) {
    if (running >= 4) await new Promise((ok) => line.push(ok));
    running++;
    try { return await fn(); } finally { running--; line.shift()?.(); }
  }
  // Without a key Civitai answers 30 image requests a minute. Model lookups are counted apart from those.
  const PACE = { images: { most: 29, gap: 120, sent: [], next: 0 }, models: { most: 90, gap: 120, sent: [], next: 0 } };
  const MINUTE = 61e3;
  function reserve(lane) {
    const now = Date.now();
    lane.sent = lane.sent.filter((t) => t > now - MINUTE);
    const full = lane.sent.length >= lane.most ? lane.sent[lane.sent.length - lane.most] + MINUTE : 0;
    const at = Math.max(now, lane.next, full);
    lane.next = at + lane.gap; lane.sent.push(at);
    return at;
  }
  /** Seconds until the next image request may go out, when the minute's allowance is used up. */
  function waiting() {
    const { sent, most, next } = PACE.images, now = Date.now(), recent = sent.filter((t) => t <= now && t > now - MINUTE);
    const until = Math.max(next - PACE.images.gap, recent.length >= most ? recent[recent.length - most] + MINUTE : 0);
    return until - now > 1500 ? Math.ceil((until - now) / 1000) : 0;
  }
  async function ask(path, params, stopped) {
    return slot(async () => {
      const lane = PACE[path];
      for (let n = 0; n < 4; n++) {
        const at = reserve(lane);
        while (Date.now() < at || Date.now() < lane.hold) {
          if (stopped?.()) { lane.sent = lane.sent.filter((t) => t !== at); lane.next = Math.min(lane.next, Math.max(Date.now(), ...lane.sent) + lane.gap); return null; }
          await sleep(Math.min(300, Math.max(at, lane.hold || 0) - Date.now()));
        }
        try {
          const r = await fetch(`${API}${path}?${new URLSearchParams(params)}`, { referrerPolicy: "no-referrer", credentials: "omit" });
          if (r.ok) return await r.json();
          if (r.status !== 429 && r.status < 500) throw Object.assign(new Error(`HTTP ${r.status}`), { final: true });
          const after = Number(r.headers.get("retry-after"));
          lane.hold = Date.now() + (r.status === 429 ? (after > 0 ? Math.min(after, 60) + 1 : 20) : 3) * 1000;
        } catch (e) {
          if (e.final) throw e;
          lane.hold = Date.now() + 2500 * (n + 1); // a blocked answer can look like a network error from here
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
      const p = [["limit", "200"], ["withMeta", "true"], ["withTags", "true"], ...common, ...params];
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
  const tagOf = (t) => termForms(t).map((x) => tagIds.get(x)).find(Boolean);

  async function gather(job, kind, q, f) {
    const good = q.want.map((n) => q.terms[n]);
    const words = good.filter((t) => t.includes(" ")).flatMap((t) => t.split(" ")).filter((w) => w.length > 2);
    const looks = [...new Set([...q.conj.slice(0, 8).map((c) => c.map((n) => q.terms[n]).join(" ")), ...good, ...words])];
    if (kind === "models") {
      const extra = [...f.types.map((t) => ["types", t]), ...f.bases.map((b) => ["baseModels", b])];
      job.more = looks.map((t) => ({ path: "models", params: [["query", t], ["nsfw", "true"], ["limit", "100"], ...extra] }));
      return run(job, looks.map((t) => () => fetchModels(t, 2, extra)));
    }
    const common = [["browsingLevel", String(f.mask)], ["sort", f.sort === "Relevance" ? "Most Reactions" : f.sort], ["period", f.period]];
    if (f.kind) common.push(["type", f.kind]);
    if (f.bases.length) common.push(["baseModels", f.bases.join(",")]);
    const used = new Set();
    let budget = 24; // image requests the first look may use, so it finishes within one minute's allowance
    const spend = (list, most) => { const l = list.slice(0, Math.max(0, Math.min(budget, most))); budget -= l.length; return l; };
    const byTags = (sets, most) => spend(sets.map((t) => t.join(",")).filter((k, n, l) => !used.has(k) && l.indexOf(k) === n), most).map((k) => (used.add(k), k)).map((k) => () => fetchImages([["tags", k]], null, 1, common));
    // Images carrying a tag for several of the words at once are the best source.
    const together = () => {
      const out = new Map();
      for (const c of q.conj) {
        const ids = [...new Set(c.map((n) => tagOf(q.terms[n])).filter(Boolean))].sort((a, b) => a - b);
        if (ids.length > 1) out.set(ids.join(), ids);
        if (ids.length > 2) ids.forEach((a, n) => ids.slice(n + 1).forEach((b) => out.set(`${a},${b}`, [a, b])));
      }
      return [...out.values()].slice(0, 16);
    };
    await run(job, [...byTags(together(), 6), ...byTags([...tagsFor(looks)].map((t) => [t]), 6), ...looks.map((t) => () => fetchModels(t, 1, []))]);
    const ranked = rank(models, [3, 2, 2, 0.5], q);
    const order = [...ranked.keys()].sort((a, b) => ranked.get(b).fit - ranked.get(a).fit || ranked.get(b).hit.size - ranked.get(a).hit.size
      || ranked.get(b).score - ranked.get(a).score || models.get(b).r.d.downloads - models.get(a).r.d.downloads);
    const picks = new Set(good.length > 1 ? order.filter((i) => ranked.get(i).hit.size > 1).slice(0, 8) : order.slice(0, 12));
    for (const n of q.want) order.filter((i) => ranked.get(i).hit.has(n) && !picks.has(i)).slice(0, good.length > 6 ? 2 : 4).forEach((i) => picks.add(i));
    await run(job, spend([...picks], budget - 4).map((i) => () => fetchImages([["modelId", String(i)]], models.get(i).r.d.name, 1, common)));
    // Tags that only turned up on the images found so far.
    await run(job, byTags([...together(), ...[...tagsFor(looks)].map((t) => [t])], budget));

    // Where a longer run carries on. Models go by version, because Civitai stops a whole model at 1,000 images.
    const deep = (params, model) => ({ path: "images", model, params: [["limit", "200"], ["withMeta", "true"], ["withTags", "true"], ...common, ...params] });
    job.more = [
      ...[...new Set([...used, ...together().map((t) => t.join(",")), ...[...tagsFor(looks)].map(String)])].sort((a, b) => b.split(",").length - a.split(",").length).map((k) => deep([["tags", k]], null)),
      ...[...picks].flatMap((i) => models.get(i).r.d.versions.map((v) => deep([["modelVersionId", String(v.id)]], models.get(i).r.d.name))),
    ];
  }

  // ------------------------------------------------------------------ keep going until it runs out
  const MOST = 10000; // new matches one run may add, so a phone does not run out of memory
  let current = null;
  function stop() { const d = current?.deep; if (d) { d.running = false; if (d.turn) d.turn.over = true; } current = null; }
  async function carryOn(job, q) {
    if (job.deep?.running) return;
    const d = job.deep = job.deep || { checked: 0, added: 0, failed: 0, left: 0, end: false };
    const turn = d.turn = { over: false };
    d.running = true; d.added = 0;
    if (current && current !== job) stop();
    current = job;
    await job.promise;
    const need = needles(q), ok = (text) => fits(q, hits(text, need));
    const open = () => job.more.filter((x) => !x.end);
    d.left = open().length;
    async function worker() {
      while (!turn.over && d.added < MOST) {
        // Whichever source has been giving the most matches per page goes next; every source gets a turn.
        let best = null;
        for (const x of open()) if (!x.busy) { x.worth = ((x.gain || 0) + 1) / ((x.pages || 0) + 1); if (!best || x.worth > best.worth) best = x; }
        if (!best) { if (!open().length) return; await sleep(200); continue; }
        best.busy = true;
        try {
          const got = await ask(best.path, best.cursor ? [...best.params, ["cursor", best.cursor]] : best.params, () => turn.over);
          if (!got) { best.busy = false; return; }
          const list = got.items || [];
          let gain = 0;
          if (best.path === "models") { const before = models.size; addModels(list); gain = models.size - before; }
          else { const fresh = list.filter((i) => !images.has(i.id)); gain = addImages(fresh, best.model, ok).length; }
          d.checked += list.length; d.added += gain;
          best.gain = (best.gain || 0) + gain; best.pages = (best.pages || 0) + 1; best.bad = 0;
          const next = got.metadata?.nextCursor;
          if (!next || next === best.cursor || !list.length) best.end = true; else best.cursor = next;
        } catch { best.bad = (best.bad || 0) + 1; if (best.bad > 2) { best.end = true; d.failed++; } }
        best.busy = false; d.left = open().length;
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    if (turn.over) return;
    d.running = false; d.end = !open().length; d.full = d.added >= MOST;
    if (current === job) current = null;
  }

  function start(kind, q, f) {
    const key = JSON.stringify([kind, q.terms, q.tree, kind === "models" ? [f.types, f.bases] : [f.mask, f.sort, f.period, f.kind, f.bases]]);
    const old = jobs.get(key);
    if (old && (!old.over || Date.now() - old.at < (old.failed && !old.deep ? 30e3 : FRESH))) return old;
    const job = { done: 0, total: 0, failed: 0, at: Date.now(), over: false, more: [], memo: new Map() };
    job.promise = gather(job, kind, q, f).catch(() => { job.failed++; }).finally(() => { job.over = true; });
    jobs.set(key, job);
    return job;
  }

  // ------------------------------------------------------------------ matching
  function hits(text, need) {
    const hit = new Set();
    for (let n = 0; n < need.length; n++) if (text.some((t) => has(t, need[n]))) hit.add(n);
    return hit;
  }
  /** Scores everything that has at least one wanted word. memo keeps answers for entries that have not changed. */
  function rank(pool, weights, q, memo) {
    const need = needles(q), want = new Set(q.want), out = new Map();
    const phrases = q.conj.filter((c) => c.length > 1).flatMap((c) => termForms(c.map((n) => q.terms[n]).join(" "))).map((x) => ` ${x} `);
    for (const [id, entry] of pool) {
      let row = memo?.get(id);
      if (!row || row.entry !== entry) {
        const { text } = entry, hit = new Set();
        let score = 0;
        for (let n = 0; n < need.length; n++) {
          let s = 0;
          for (let c = 0; c < text.length; c++) if (has(text[c], need[n])) s += weights[c];
          if (s) { hit.add(n); if (want.has(n)) score += s; }
        }
        if (score && phrases.length && text.some((t) => has(t, phrases))) score += 2;
        row = { entry, hit, score, fit: score > 0 && fits(q, hit) };
        memo?.set(id, row);
      }
      if (row.score) out.set(id, row);
    }
    return out;
  }

  const LIMIT = 24;
  function read(p) {
    const q = parse(p.get("q"));
    if (!q.want.length) throw new Error(q.terms.length || q.not.length ? "Add at least one word to look for, not only words to leave out." : "Type at least one word to search for.");
    if (q.terms.length > LIMIT) throw new Error(`That's ${q.terms.length} words. Use up to ${LIMIT}.`);
    const tab = p.get("tab"), kind = tab === "models" ? "models" : "images";
    const picked = (p.get("levels") || "").split(",").filter((x) => LEVEL[x]);
    const f = {
      sort: p.get("sort") || "Relevance", period: p.get("period") || "AllTime", all: p.get("all") === "1", prompt: p.get("prompt") === "1",
      mask: (picked.length ? picked : Object.keys(LEVEL)).reduce((n, x) => n | LEVEL[x], 0), kind: { image: "image", video: "video" }[tab],
      types: p.getAll("type").sort(), bases: p.getAll("base").sort(), mature: { 1: true, 0: false }[p.get("mature")],
      not: [...(p.get("x") || "").split(",").map((x) => tokens(x).join(" ")), ...q.not].filter(Boolean).flatMap(termForms).map((x) => ` ${x} `),
    };
    const good = q.want.map((n) => q.terms[n]), all = ` ${good.join(" ")} `;
    if (YOUNG.test(all) || (/ (?:little|young) /.test(all) && / (?:girl|girls|boy|boys) /.test(all))) { f.mask &= 3; f.mature = false; }
    return { q, kind, f };
  }

  /** p: URLSearchParams with q, tab, page, sort, period, x, all, prompt, levels, mature, type*, base* */
  async function find(p) {
    const { q, kind, f } = read(p), page = Math.max(1, Number(p.get("page")) || 1), limit = 40;
    const shown = q.want.map((n) => q.terms[n]);
    if (!f.mask) return { terms: shown, strict: q.strict, matches: 0, fullMatches: 0, items: [], nextPage: null, gathering: false, done: 0, total: 0, failed: 0 };
    const job = start(kind, q, f);
    await Promise.race([job.promise, sleep(600)]);

    const pool = kind === "models" ? models : images, ranked = rank(pool, kind === "models" ? [3, 2, 2, 0.5] : [1.5, 1.25, 0.75], q, job.memo);
    const since = DAYS[f.period] ? new Date(Date.now() - DAYS[f.period] * 864e5).toISOString() : "";
    const rows = [];
    let full = 0;
    for (const [id, m] of ranked) {
      if (!m.fit && (q.strict || f.all)) continue;
      const { r, text } = m.entry;
      if (r.created < since || (f.not.length && text.some((t) => has(t, f.not)))) continue;
      if (kind === "models") {
        if ((f.types.length && !f.types.includes(r.d.type)) || (f.bases.length && !f.bases.some((b) => r.d.bases.includes(b)))
          || (f.mature !== undefined && r.d.mature !== f.mature)) continue;
      } else if ((f.kind && r.kind !== f.kind) || !(r.level & f.mask) || (f.bases.length && !f.bases.includes(r.base)) || (f.prompt && !r.d.prompt)) continue;
      full += m.fit;
      rows.push({ id, r, m, size: q.strict ? 0 : m.hit.size });
    }
    const by = {
      Newest: (a, b) => (a.r.created < b.r.created ? 1 : a.r.created > b.r.created ? -1 : 0), "Most Reactions": (a, b) => b.r.likes - a.r.likes,
      "Most Comments": (a, b) => b.r.comments - a.r.comments, "Most Downloaded": (a, b) => b.r.d.downloads - a.r.d.downloads,
      "Most Liked": (a, b) => b.r.d.likes - a.r.d.likes,
    }[f.sort] || ((a, b) => b.m.score - a.m.score || (kind === "models" ? b.r.d.downloads - a.r.d.downloads : b.r.likes - a.r.likes));
    // In a plain search, results with every word always come before partial ones.
    rows.sort((a, b) => b.size - a.size || by(a, b));
    const d = job.deep;
    return {
      terms: shown, strict: q.strict, matches: rows.length, fullMatches: full, wait: waiting(), gathering: !job.over, done: job.done, total: job.total, failed: job.failed,
      deep: d && { running: !!d.running, checked: d.checked, end: !!d.end, full: !!d.full, failed: d.failed, left: d.left },
      nextPage: page * limit < rows.length ? page + 1 : null,
      items: rows.slice((page - 1) * limit, page * limit).map(({ r, m }) => ({
        ...r.d, reactions: r.likes, full: m.fit, matched: q.want.filter((n) => m.hit.has(n)).map((n) => q.terms[n]) })),
    };
  }
  /** Keeps collecting for this search until nothing is left or stop() is called. */
  function keepGoing(p) { const { q, kind, f } = read(p); if (f.mask) carryOn(start(kind, q, f), q); }

  const api = { load, find, keepGoing, stop, forget, parse, fits, size: () => ({ images: images.size, models: models.size, tags: tagIds.size }) };
  if (typeof module !== "undefined") module.exports = api; else root.CivitaiSearch = api;
})(typeof window === "undefined" ? globalThis : window);
