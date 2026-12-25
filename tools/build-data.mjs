// Rebuilds data.json: common Civitai tag ids, model types and base models. Public API only, no key.
// Run: node tools/build-data.mjs
import { writeFileSync } from "node:fs";

const API = "https://civitai.red/api/v1/";
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function get(path, params = {}) {
  for (let n = 0; n < 5; n++) {
    await sleep(350);
    try {
      const r = await fetch(`${API}${path}?${new URLSearchParams(params)}`);
      if (r.ok) return await r.json();
      await sleep(r.status === 429 ? 10000 : 2000);
    } catch { await sleep(2000); }
  }
  return null;
}

const count = new Map(), id = new Map();
async function read(params, pages) {
  let cursor;
  for (let n = 0; n < pages; n++) {
    const d = await get("images", { limit: 200, withTags: true, ...params, ...(cursor ? { cursor } : {}) });
    if (!d) return;
    for (const i of d.items) for (const t of i.tags || []) {
      const name = t.name.toLowerCase();
      id.set(name, t.id); count.set(name, (count.get(name) || 0) + 1);
    }
    cursor = d.metadata?.nextCursor;
    if (!cursor) return;
  }
}

const enums = await get("enums");
const jobs = [];
for (const browsingLevel of [1, 2, 4, 8, 16, 31])
  for (const sort of ["Most Reactions", "Newest", "Most Comments"])
    for (const type of ["image", "video"]) jobs.push([{ browsingLevel, sort, type }, 4]);
for (const baseModels of ["Pony", "Illustrious", "NoobAI", "SDXL 1.0", "SD 1.5", "Flux.1 D", "Anima", "Krea 2"])
  jobs.push([{ browsingLevel: 31, sort: "Most Reactions", baseModels }, 6]);
// Popular model tags widen the net past what is on the front page.
const models = [];
for (const sort of ["Most Downloaded", "Highest Rated", "Newest"]) models.push(...((await get("models", { limit: 100, nsfw: true, sort }))?.items || []));
const popular = new Map();
for (const m of models) for (const t of m.tags || []) popular.set(t, (popular.get(t) || 0) + 1);
for (const t of [...popular].sort((a, b) => b[1] - a[1]).slice(0, 60)) {
  const m = (await get("models", { limit: 3, nsfw: true, tag: t[0], sort: "Most Downloaded" }))?.items || [];
  for (const x of m) jobs.push([{ browsingLevel: 31, modelId: x.id }, 1]);
}
let n = 0;
for (const [p, pages] of jobs) { await read(p, pages); if (++n % 20 === 0) console.log(n, "/", jobs.length, "tags", id.size); }

const tags = Object.fromEntries([...id].filter(([t]) => count.get(t) > 1).sort((a, b) => count.get(b[0]) - count.get(a[0])));
writeFileSync(new URL("../data.json", import.meta.url), JSON.stringify({ types: enums.ModelType, bases: enums.ActiveBaseModel, tags }));
console.log("saved", Object.keys(tags).length, "tags");
