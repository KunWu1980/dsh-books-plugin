// # gugong.js — 故宫博物院·古籍频道（武英殿刻本等）只读适配器 (builtin:gg)
// 平台: https://www.dpm.org.cn/explore/ancients.html（故宫博物院，免登录）
// 形态: 8 个古籍栏目，列表由 GET /searchs/halls.html?category_id=<id>&names=... 返回 HTML 片段；
//       详情 /ancient/hall/<id>.html 为著录 + 单张内容图；每件 1 图，无逐页书影/OCR。
//   栏目: 122 武英殿刻本 / 126 元明清佳刻 / 127 明清抄本 / 128 地方志 /
//         129 宫中特藏 / 130 宫中档案 / 131 内府戏本 / 132 民族文字古籍
// 版权边界: 仅在线阅读，不下载、不落盘；版权归故宫博物院/原权利方所有。
const BASE = "https://www.dpm.org.cn";
const IMG_HOST = "https://img.dpm.org.cn";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-Books/1.0";
const TIMEOUT = 25000;
const CACHE_TTL = 30 * 60 * 1000;
const CATEGORIES = {
  "122": { name: "武英殿刻本", search: "halls", detail: "hall" },
  "126": { name: "元明清佳刻", search: "yuanmingqings", detail: "yuanmingqing" },
  "127": { name: "明清抄本", search: "mingqings", detail: "mingqing" },
  "128": { name: "地方志", search: "locals", detail: "local" },
  "129": { name: "宫中特藏", search: "specials", detail: "special" },
  "130": { name: "宫中档案", search: "archives", detail: "archive" },
  "131": { name: "内府戏本", search: "texts", detail: "text" },
  "132": { name: "民族文字古籍", search: "nations", detail: "nation" },
};
const catalogCache = new Map();
const metaCache = new Map();
const detailByItem = new Map();

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
function strip(s) {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES["&" + e]).replace(/\s+/g, " ").trim();
}

function assertId(id) {
  const v = String(id || "").trim();
  if (!/^\d{4,12}$/.test(v)) throw new Error("invalid palace museum item id");
  return v;
}

function refImg(src) {
  const raw = String(src || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return IMG_HOST + (raw.startsWith("/") ? raw : "/" + raw);
}

async function fetchSearch(catId, q) {
  const cat = CATEGORIES[catId];
  const endpoint = BASE + "/searchs/" + cat.search + ".html";
  const params = new URLSearchParams({ category_id: catId, names: String(q || "").trim(), times: "", versions: "", r: String(Math.random()) });
  const r = await fetch(endpoint + "?" + params.toString(), {
    headers: { "User-Agent": UA, Accept: "text/html", Referer: BASE + "/ancient/" + cat.search + ".html", "X-Requested-With": "XMLHttpRequest" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + endpoint);
  return parseList(await r.text(), catId);
}

function parseList(html, catId) {
  const cat = CATEGORIES[catId] || { name: "", detail: "hall" };
  const category = cat.name;
  const items = [];
  const blocks = html.matchAll(/<div class="li">([\s\S]*?)(?=<div class="li">|$)/g);
  const linkRe = new RegExp('href="/ancient/' + cat.detail + '/(\\d+)\\.html"');
  for (const b of blocks) {
    const block = b[1];
    const link = block.match(linkRe);
    if (!link) continue;
    detailByItem.set(link[1], cat.detail);
    const id = link[1];
    const titleM = block.match(/class="f16"[^>]*>([\s\S]*?)<div class="box">/);
    const title = strip(titleM ? titleM[1] : (block.match(/<img[^>]+alt="([^"]+)"/) || [])[1] || "");
    const imgM = block.match(/<img[^>]+src="([^"]+)"/);
    const pic = imgM ? imgM[1] : "";
    const era = strip((block.match(/<span class="n">时代：<\/span>([^<]*)/) || [])[1] || "");
    const version = strip((block.match(/<span class="n">版本：<\/span>([^<]*)/) || [])[1] || "");
    items.push({
      sourceId: "gg:" + id,
      id,
      title,
      author: "",
      publishDate: era,
      publisher: "故宫博物院",
      edition: version,
      classification: version || category,
      category,
      cover: refImg(pic),
      kind: "catalog",
    });
  }
  return items;
}

async function allCategories() {
  const hits = Array.from(catalogCache.values());
  if (hits.length && Date.now() - hits[0].at < CACHE_TTL) {
    const merged = [];
    const seen = new Set();
    for (const h of hits) for (const item of h.items) if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
    return merged;
  }
  const results = await Promise.allSettled(Object.keys(CATEGORIES).map(async (id) => {
    const items = await fetchSearch(id, "");
    catalogCache.set(id, { at: Date.now(), items });
    return items;
  }));
  const merged = [];
  const seen = new Set();
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const item of r.value) if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
  }
  return merged;
}

export async function ggCatalog(page = 1, rows = 30) {
  const all = await allCategories();
  const start = (Math.max(1, Number(page) || 1) - 1) * rows;
  return { ok: true, total: all.length, pageCount: Math.max(1, Math.ceil(all.length / rows)), books: all.slice(start, start + rows) };
}

export async function ggSearch(q, page = 1, rows = 30) {
  const query = String(q || "").trim();
  if (!query) return ggCatalog(page, rows);
  const results = await Promise.allSettled(Object.keys(CATEGORIES).map(async (id) => fetchSearch(id, query)));
  const merged = [];
  const seen = new Set();
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const item of r.value) if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
  }
  const p = Math.max(1, Number(page) || 1);
  const limit = Math.max(1, Number(rows) || 30);
  const start = (p - 1) * limit;
  return { ok: true, query, total: merged.length, page: p, pageCount: Math.max(1, Math.ceil(merged.length / limit)), books: merged.slice(start, start + limit) };
}

export async function ggBookMeta(id) {
  const itemId = assertId(id);
  const hit = metaCache.get(itemId);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.v;
  let segments = [];
  if (detailByItem.has(itemId)) segments = [detailByItem.get(itemId)];
  else segments = Object.values(CATEGORIES).map((c) => c.detail);
  let r = null;
  let html = "";
  for (const seg of [...new Set(segments)]) {
    r = await fetch(BASE + "/ancient/" + seg + "/" + itemId + ".html", {
      headers: { "User-Agent": UA, Accept: "text/html", Referer: BASE + "/explore/ancients.html" },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (r.ok) { html = await r.text(); detailByItem.set(itemId, seg); break; }
  }
  if (!html) throw new Error("detail not found for " + itemId);
  const title = strip((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || "").replace(/\s*-\s*故宫博物院\s*$/, "");
  const img = (html.match(/<img[^>]+src="([^"]*Uploads\/Picture[^"]+)"/i) || [])[1] || "";
  const filePath = refImg(img);
  const v = {
    ok: true,
    sourceId: "gg:" + itemId,
    id: itemId,
    title: title || "(未命名)",
    author: "",
    publisher: "故宫博物院",
    publishDate: "",
    classification: "",
    identifier: itemId,
    filePath,
    pageCount: filePath ? 1 : 0,
    previewOnly: !filePath,
  };
  metaCache.set(itemId, { at: Date.now(), v });
  return v;
}

export async function ggPage(id, pageNumber) {
  const pn = Math.max(1, parseInt(pageNumber, 10) || 1);
  if (pn !== 1) return { ok: false, error: "此藏品为单图展示，仅第 1 页" };
  const meta = await ggBookMeta(id);
  if (!meta.filePath) return { ok: false, error: "此藏品暂无书影" };
  return { ok: true, filePath: meta.filePath, text: "", pageTotalNumber: 1, fullPage: true };
}

const SAFE_FILE = /^https:\/\/img\.dpm\.org\.cn\/Uploads\/[A-Za-z0-9_\-./\[\]]+\.(?:jpe?g|png)$/i;

export async function ggImage(filePath) {
  const f = String(filePath || "");
  if (!SAFE_FILE.test(f) || f.includes("..")) return { ok: false, error: "invalid image path" };
  const r = await fetch(f, { headers: { "User-Agent": UA, Referer: BASE + "/" }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error("image HTTP " + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 100) return { ok: false, error: "empty image" };
  return { ok: true, bytes: buf, type: r.headers.get("content-type") || "image/jpeg" };
}
