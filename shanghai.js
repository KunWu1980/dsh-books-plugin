// # shanghai.js — 上海博物馆·数字文物库（古籍碑帖）只读适配器 (builtin:sm)
// 平台: https://www.shanghaimuseum.net/mu/frontend/pg/m/lib/index（上海博物馆，免登录）
// 形态: 数字文物库分类 + POST 检索 API + 详情页单图展示（每件 1 张图，无逐页书影/OCR）。
//   检索: POST /mu/frontend/pg/collection/search-antique
//         body {params:{langCode:"CATALOG_CHINESE",libTypes:["LIB_TYPE_0025/0001","LIB_TYPE_0025/0002"],libAges:[],searchText},page,limit}
//         -> {code:0,count,data:[{code,id,name,intraAgeCode,antiqueType1,{picPath,...}]}
//   分类: LIB_TYPE_0025/0001 古籍（495 件/套）；LIB_TYPE_0025/0002 碑帖（3538 件/套）
//   详情: GET /mu/frontend/pg/article/id/{code}  （标题/年代/类别 + 一张 upload/*.jpg）
//   图片: GET /mu/upload/<...>.jpg 匿名可读（单图）
// 版权边界: 仅在线阅读，不下载、不落盘；版权归上海博物馆/原权利方所有。
const BASE = "https://www.shanghaimuseum.net";
const API = BASE + "/mu/frontend/pg/collection/search-antique";
const ARTICLE_BASE = BASE + "/mu/frontend/pg/article/id/";
const IMG_BASE = BASE + "/mu/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-Books/1.0";
const TIMEOUT = 25000;
const TYPES = ["LIB_TYPE_0025/0001", "LIB_TYPE_0025/0002"]; // 古籍 + 碑帖
const CACHE_TTL = 30 * 60 * 1000;
const metaCache = new Map();

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
function strip(s) {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES["&" + e]).replace(/\s+/g, " ").trim();
}

function assertCode(code) {
  const v = String(code || "").trim();
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(v)) throw new Error("invalid collection code");
  return v;
}

async function getHtml(url) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html", Referer: BASE + "/mu/frontend/pg/m/lib/index" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
  return await r.text();
}

async function searchApi(q, page, rows) {
  const body = {
    params: { langCode: "CATALOG_CHINESE", libTypes: TYPES, libAges: [], searchText: String(q || "").trim() },
    page: Math.max(1, Number(page) || 1),
    limit: Math.min(100, Math.max(1, Number(rows) || 30)),
  };
  const r = await fetch(API, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/json",
      Accept: "application/json",
      Referer: BASE + "/mu/frontend/pg/m/lib/antique",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + API);
  let j;
  try { j = await r.json(); } catch { throw new Error("invalid JSON from Shanghai Museum API"); }
  if (!j || j.code !== 0) throw new Error(j?.msg || "Shanghai Museum API error");
  return { count: Number(j.count) || 0, data: Array.isArray(j.data) ? j.data : [] };
}

function refImg(p) {
  const raw = String(p || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return IMG_BASE + raw.replace(/^\/+/, "").replace(/^mu\//, "");
}

function rowToBook(item) {
  const type = item?.antiqueType1 && item.antiqueType1.entryItemName ? item.antiqueType1.entryItemName : (item?.intraAntiqueTypeCode || "");
  return {
    sourceId: "sm:" + item.code,
    id: item.code,
    title: String(item.name || "").trim(),
    author: "",
    publishDate: String(item.intraAgeCode || "").trim(),
    publisher: "上海博物馆",
    classification: String(type || "").trim(),
    picPath: String(item.picPath || "").trim(),
    cover: refImg(item.picPath),
    kind: "catalog",
  };
}

export async function smCatalog(page = 1, rows = 30) {
  const r = await searchApi("", page, rows);
  return { ok: true, total: r.count, pageCount: Math.max(1, Math.ceil(r.count / Math.min(100, Math.max(1, Number(rows) || 30)))), books: r.data.map(rowToBook) };
}

export async function smSearch(q, page = 1, rows = 30) {
  const query = String(q || "").trim();
  if (!query) return smCatalog(page, rows);
  const p = Math.max(1, Number(page) || 1);
  const limit = Math.min(100, Math.max(1, Number(rows) || 30));
  const r = await searchApi(query, p, limit);
  return { ok: true, query, total: r.count, page: p, pageCount: Math.max(1, Math.ceil(r.count / limit)), books: r.data.map(rowToBook) };
}

export async function smBookMeta(code) {
  const c = assertCode(code);
  const hit = metaCache.get(c);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.v;
  const html = await getHtml(ARTICLE_BASE + encodeURIComponent(c));
  const nameEl = (html.match(/<div class="name">([\s\S]*?)<\/div>/i) || [])[1] || "";
  const ageEl = (html.match(/<div class="age">([\s\S]*?)<\/div>/i) || [])[1] || "";
  const typeEl = (html.match(/<div class="type">([\s\S]*?)<\/div>/i) || [])[1] || "";
  const age = strip(ageEl).replace(/^年代\s*/, "");
  const type = strip(typeEl).replace(/^类别\s*/, "");
  const img = (html.match(/<img[^>]+src="([^"]*upload\/[^"]+)"/i) || [])[1] || "";
  const filePath = img ? img.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/+/, "").replace(/^mu\//, "") : "";
  const v = {
    ok: true,
    sourceId: "sm:" + c,
    id: c,
    title: strip(nameEl) || "(未命名)",
    author: "",
    publisher: "上海博物馆",
    publishDate: age,
    classification: type,
    identifier: c,
    filePath,
    pageCount: filePath ? 1 : 0,
    previewOnly: !filePath,
  };
  metaCache.set(c, { at: Date.now(), v });
  return v;
}

export async function smPage(code, pageNumber) {
  const pn = Math.max(1, parseInt(pageNumber, 10) || 1);
  if (pn !== 1) return { ok: false, error: "此藏品为单图展示，仅第 1 页" };
  const meta = await smBookMeta(code);
  if (!meta.filePath) return { ok: false, error: "此藏品暂无影像" };
  return { ok: true, filePath: meta.filePath, text: "", pageTotalNumber: 1, fullPage: true };
}

const SAFE_FILE = /^upload\/[A-Za-z0-9_\-./]+\.(?:jpe?g|png)$/i;

export async function smImage(filePath) {
  const f = String(filePath || "");
  if (!SAFE_FILE.test(f) || f.includes("..")) return { ok: false, error: "invalid image path" };
  const r = await fetch(IMG_BASE + f, { headers: { "User-Agent": UA, Referer: BASE + "/mu/" }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!r.ok) throw new Error("image HTTP " + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 100) return { ok: false, error: "empty image" };
  return { ok: true, bytes: buf, type: r.headers.get("content-type") || "image/jpeg" };
}
