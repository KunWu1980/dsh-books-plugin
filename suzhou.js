// # suzhou.js — 苏州博物馆·古籍图书馆（苏博云书斋）只读适配器 (builtin:szm)
// 平台: https://www.szmuseum.com/Ancient/BookList/gj（苏州博物馆，免登录）
// 形态: 服务端 HTML，无 JSON API。
//   分类: /Ancient/BookList/gj 古籍（53 种）、/Ancient/BookList/jp 家谱（90 种）
//   列表: ?page=N&bookName=<词>，每页 9 条；条目 /Ancient/BookDetails/<id>
//   详情: /Ancient/BookDetails/<id>；分册切换 ?guid=<册id>
//   页图: 详情页 #images 列表，https://file.szmuseum.com/WaterMark/古籍信息图片/*.JPG
//         1554×1262 JPEG、带水印；无命令行水印原图、无 OCR。
// 版权边界: 仅在线阅读，不下载、不落盘；版权归苏州博物馆/原权利方所有。
const BASE = "https://www.szmuseum.com";
const DETAIL_BASE = BASE + "/Ancient/BookDetails/";
const IMG_HOST = "file.szmuseum.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36 DSH-Books/1.0";
const TIMEOUT = 25000;
const CACHE_TTL = 30 * 60 * 1000;
const CATEGORIES = [
  { key: "gj", label: "古籍" },
  { key: "jp", label: "家谱" },
];

const metaCache = new Map();
const volumeCache = new Map();
const catalogCache = { at: 0, items: null };
const searchCache = new Map();

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'", "&nbsp;": " " };
function strip(s) {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, e) => ENTITIES["&" + e]).replace(/\s+/g, " ").trim();
}

function assertId(id) {
  const v = String(id || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new Error("invalid Suzhou Museum record id");
  return v;
}
function assertGuid(guid) {
  const v = String(guid || "").trim();
  if (v && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw new Error("invalid Suzhou Museum volume id");
  return v;
}

async function getHtml(url) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", Referer: BASE + "/Ancient/BookList/gj" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
  return await r.text();
}

function listUrl(kind, page, query) {
  const u = new URL(BASE + "/Ancient/BookList/" + kind);
  u.searchParams.set("page", String(Math.max(1, Number(page) || 1)));
  u.searchParams.set("bookName", String(query || "").trim());
  return u.toString();
}

/** Parse the server-rendered search/list page into book cards. Exported for tests. */
export function szmParseList(html, categoryLabel = "古籍") {
  const areaMatch = /<ul[^>]*class=["'][^"']*pubpiclist[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i.exec(String(html || ""));
  const area = areaMatch ? areaMatch[1] : "";
  const books = [];
  for (const m of area.matchAll(/<a\b[^>]*href="\/Ancient\/BookDetails\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const id = m[1].trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
    const block = m[2];
    const h3 = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
    const titleAttr = block.match(/<h3[^>]*title="([^"]*)"/i);
    const title = strip(titleAttr ? titleAttr[1] : (h3 ? h3[1] : ""));
    const fields = {};
    for (const p of block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
      const text = strip(p[1]);
      const mm = text.match(/^(存卷数|册数|版本)[：:]\s*(.*)$/);
      if (mm) fields[mm[1]] = mm[2].trim();
    }
    const value = (k) => (fields[k] && fields[k] !== "暂无" ? fields[k] : "");
    const cover = (block.match(/<img[^>]+src="([^"]+)"/i) || [])[1] || "";
    const abstract = [value("存卷数") ? "存卷数：" + value("存卷数") : "", value("册数") ? "册数：" + value("册数") : ""]
      .filter(Boolean).join(" · ");
    books.push({
      sourceId: "szm:" + id,
      id,
      title: title || "(未命名)",
      author: "",
      publisher: "苏州博物馆古籍图书馆",
      publishDate: value("版本"),
      edition: value("版本"),
      classification: categoryLabel,
      category: categoryLabel,
      abstract,
      cover,
      kind: "catalog",
    });
  }
  return books;
}

/** Highest page number exposed by the server-rendered pager. */
export function szmParsePageCount(html) {
  const text = String(html || "");
  const pager = (text.match(/<ul[^>]*id=["']pager["'][\s\S]*?<\/ul>/i) || [""])[0];
  let max = 1;
  for (const m of pager.matchAll(/[?&]page=(\d+)/g)) max = Math.max(max, Number(m[1]) || 1);
  // Fallback for a list rendered without the #pager wrapper.
  if (max === 1) for (const m of text.matchAll(/BookList\/[a-z]+\?page=(\d+)&bookName=/gi)) max = Math.max(max, Number(m[1]) || 1);
  return max;
}

/** Parse the book brief (title, per-volume tabs, metadata). Exported for tests. */
export function szmParseDetail(html) {
  const text = String(html || "");
  const start = text.search(/class=["']briefinfo["']/i);
  const main = start >= 0 ? text.indexOf('class="maindetail"', start) : -1;
  const brief = start >= 0 ? text.slice(start, main > start ? main : start + 6000) : text;
  const h3 = brief.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
  const fields = {};
  for (const p of brief.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
    const value = strip(p[1]);
    const mm = value.match(/^(存卷数|册数|版本)[：:]\s*(.*)$/);
    if (mm) fields[mm[1]] = mm[2].trim();
  }
  const volumes = [];
  for (const m of brief.matchAll(/f_ChangeImg\('([^']+)'[^>]*>([^<]+)<\/li>/gi)) {
    const guid = m[1].trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(guid)) continue;
    volumes.push({ id: guid, name: strip(m[2]) });
  }
  const activeLi = brief.match(/<li[^>]*class=["'][^"']*active[^"']*["'][^>]*onclick="f_ChangeImg\('([^']+)'/i);
  return {
    title: strip(h3 ? h3[1] : ""),
    fields,
    volumes,
    activeGuid: activeLi ? activeLi[1] : (volumes[0]?.id || ""),
  };
}

export function szmIsAllowedImage(filePath) {
  const f = String(filePath || "").trim();
  if (!f) return false;
  let url;
  try { url = new URL(f); } catch { return false; }
  if (url.protocol !== "https:" || url.hostname !== IMG_HOST || url.username || url.password) return false;
  if (url.search || url.hash) return false;
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { return false; }
  if (!path.startsWith("/WaterMark/") || path.includes("..") || path.includes("\\")) return false;
  return /\.(?:jpe?g|png)$/i.test(path);
}

/** Parse page image URLs from the #images block of a detail page. */
export function szmParseImages(html) {
  const text = String(html || "");
  const start = text.search(/<ul[^>]*id=["']images["'][^>]*>/i);
  if (start < 0) return [];
  const tail = text.slice(start);
  const end = tail.search(/<\/ul>/i);
  const block = end > 0 ? tail.slice(0, end) : tail;
  const urls = new Set();
  for (const m of block.matchAll(/<a\b[^>]*href="([^"]+)"/gi)) urls.add(m[1].replace(/&amp;/g, "&"));
  if (urls.size === 0) for (const m of block.matchAll(/<img\b[^>]*src="([^"]+)"/gi)) urls.add(m[1].replace(/&amp;/g, "&"));
  return [...urls].filter((u) => szmIsAllowedImage(u));
}

async function getVolumeImages(id, guid) {
  const key = id + ":" + guid;
  const hit = volumeCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.images;
  const url = DETAIL_BASE + encodeURIComponent(id) + (guid ? "?guid=" + encodeURIComponent(guid) : "");
  const html = await getHtml(url);
  const images = szmParseImages(html);
  volumeCache.set(key, { at: Date.now(), images });
  return images;
}

export async function szmBookMeta(id) {
  const bookId = assertId(id);
  const hit = metaCache.get(bookId);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.v;
  const html = await getHtml(DETAIL_BASE + encodeURIComponent(bookId));
  const parsed = szmParseDetail(html, bookId);
  const rawVolumes = parsed.volumes.length ? parsed.volumes : [{ id: "", name: "" }];
  const volumes = [];
  for (const v of rawVolumes) {
    const images = await getVolumeImages(bookId, v.id);
    volumes.push({ ...v, pages: images.length });
  }
  const pageCount = volumes.reduce((n, v) => n + v.pages, 0);
  const description = ["存卷数", "册数", "版本"].map((k) => (parsed.fields[k] && parsed.fields[k] !== "暂无" ? k + "：" + parsed.fields[k] : "")).filter(Boolean).join(" · ");
  const v = {
    ok: true,
    sourceId: "szm:" + bookId,
    id: bookId,
    title: parsed.title || "(未命名)",
    author: "",
    publisher: "苏州博物馆古籍图书馆",
    publishDate: (parsed.fields["版本"] && parsed.fields["版本"] !== "暂无") ? parsed.fields["版本"] : "",
    edition: (parsed.fields["版本"] && parsed.fields["版本"] !== "暂无") ? parsed.fields["版本"] : "",
    classification: "",
    description,
    pageCount,
    volumes: volumes.map((x) => ({ id: x.id, name: x.name, pages: x.pages })),
    previewOnly: pageCount === 0,
  };
  metaCache.set(bookId, { at: Date.now(), v });
  return v;
}

export async function szmPage(id, pageNumber) {
  const bookId = assertId(id);
  const meta = await szmBookMeta(bookId);
  const pn = Math.max(1, parseInt(pageNumber, 10) || 1);
  if (pn > meta.pageCount) return { ok: false, error: "page out of range" };
  let offset = pn;
  for (const vol of meta.volumes) {
    if (offset > vol.pages) { offset -= vol.pages; continue; }
    const images = await getVolumeImages(bookId, vol.id);
    const url = images[offset - 1];
    if (!url) return { ok: false, error: "no image for this page" };
    return { ok: true, filePath: url, text: "", pageTotalNumber: meta.pageCount, pageInVolume: offset, volumeId: vol.id, volumeName: vol.name, fullPage: true };
  }
  return { ok: false, error: "page out of range" };
}

export async function szmImage(filePath) {
  const f = String(filePath || "");
  if (!szmIsAllowedImage(f)) return { ok: false, error: "invalid image path" };
  const r = await fetch(f, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error("image HTTP " + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 100) return { ok: false, error: "empty image" };
  return { ok: true, bytes: buf, type: r.headers.get("content-type") || "image/jpeg" };
}

async function fetchAllPages(kind, query) {
  const first = await getHtml(listUrl(kind, 1, query));
  const pages = szmParsePageCount(first);
  const groups = [szmParseList(first, CATEGORIES.find((c) => c.key === kind)?.label || "")];
  if (pages > 1) {
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => getHtml(listUrl(kind, i + 2, query))));
    for (const html of rest) groups.push(szmParseList(html, CATEGORIES.find((c) => c.key === kind)?.label || ""));
  }
  return { pages, books: groups.flat() };
}

async function loadCatalog() {
  if (catalogCache.items && Date.now() - catalogCache.at < CACHE_TTL) return catalogCache.items;
  const results = await Promise.all(CATEGORIES.map((c) => fetchAllPages(c.key, "")));
  const seen = new Set();
  const items = [];
  for (const r of results) for (const b of r.books) if (!seen.has(b.id)) { seen.add(b.id); items.push(b); }
  catalogCache.at = Date.now(); catalogCache.items = items;
  return items;
}

function slicePage(all, page, rows) {
  const p = Math.max(1, Number(page) || 1);
  const limit = Math.min(100, Math.max(1, Number(rows) || 30));
  const start = (p - 1) * limit;
  return { ok: true, page: p, total: all.length, pageCount: Math.max(1, Math.ceil(all.length / limit)), books: all.slice(start, start + limit) };
}

export async function szmCatalog(page = 1, rows = 30) {
  return slicePage(await loadCatalog(), page, rows);
}

export async function szmSearch(q, page = 1, rows = 30) {
  const query = String(q || "").trim();
  if (!query) return szmCatalog(page, rows);
  const key = query.toLowerCase();
  let all = null;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) all = hit.items;
  if (!all) {
    const results = await Promise.all(CATEGORIES.map((c) => fetchAllPages(c.key, query)));
    const seen = new Set();
    all = [];
    for (const r of results) for (const b of r.books) if (!seen.has(b.id)) { seen.add(b.id); all.push(b); }
    searchCache.set(key, { at: Date.now(), items: all });
  }
  return { ...slicePage(all, page, rows), query };
}
