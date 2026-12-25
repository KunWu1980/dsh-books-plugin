// # gansu.js — 甘肃省图书馆·古籍数字资源发布平台 只读适配器 (builtin:gs)
// 平台: https://zszy.gslib.com.cn/ancient（甘肃省图书馆，免登录）
// 形态: Thymeleaf SSR + JSON API（全部 GET，无需任何鉴权头）。
//   四个专题库（列表均为 /api/v1/library/<table>/list?pageNum=&pageSize=，pageSize 上限实测 500）:
//     古籍普查        /api/v1/library/ancientBooksCensus/list   —— 2.2 万条著录，仅书目无书影
//     西北地方古籍善本 /api/v1/library/xbdfgjsb/list             —— 详情 /toXBDFGJSBBook/{id} 内嵌 var pages 数组
//     西北地方戏曲剧本 /api/v1/library/ancientMultiPdfBook/list  —— 详情 /viewAncientMultiPdf/{id} 内嵌 var pageNumber
//     馆藏古籍        /api/v1/library/ancientObjectBook/list    —— 卷册 /api/v1/library/ancientObjectBookCatalog/list?parentId={id}
//   联合检索 /api/v1/library/getAncientSourceList?title=|author=（四表并集，row.type: census|xbdfgjsb|xbdfxqjb|xml）
//   页图:
//     善本  /api/v1/library/ancient/bookJpg/{id}/simple|{catalogName}/{pages[n]}   （type=simple|catalog）
//           /api/v1/library/ancient/imageVolume/{id}/{pages[n]}                    （type=imageVolume）
//     剧本  /api/v1/library/getAncientPdfPageFile/{id}/{0基页码}
//     馆藏  /api/v1/library/ancient/bookObject/{objectBookId}/{bookId}/{catalogId}/{pages[n]}
//           OCR 文本 /api/v1/library/ancient/bookTxt/{objectBookId}/{bookId}/{catalogId}/{pages[n]→.txt}（JSON 数组 [{code,data}]）
// 版权边界: 仅在线阅读，不下载、不落盘；版权归甘肃省图书馆/原权利方所有。
const BASE = "https://zszy.gslib.com.cn";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-Books/1.0";
const TIMEOUT = 20000;
const PAGE_SIZE = 500; // 实测上限 ≥500，三个专题库一次取全

// kind: census=古籍普查(仅书目) / xbdfgjsb=善本 / xbdfxqjb=戏曲剧本 / record=馆藏古籍
const KINDS = {
  census: { label: "古籍普查", api: "/api/v1/library/ancientBooksCensus/list", readable: false },
  xbdfgjsb: { label: "西北地方古籍善本", api: "/api/v1/library/xbdfgjsb/list", readable: true },
  xbdfxqjb: { label: "西北地方戏曲剧本", api: "/api/v1/library/ancientMultiPdfBook/list", readable: true },
  record: { label: "馆藏古籍", api: "/api/v1/library/ancientObjectBook/list", readable: true },
};
// 联合检索的 row.type → 本地 kind（馆藏古籍在并集视图里叫 "xml"）
const UNION_TYPE = { census: "census", xbdfgjsb: "xbdfgjsb", xbdfxqjb: "xbdfxqjb", xml: "record", record: "record" };

async function get(url) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json,text/html,image/jpeg,image/png" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
  const buf = Buffer.from(await r.arrayBuffer());
  return { buf, txt: buf.toString("utf8"), status: r.status, ct: r.headers.get("content-type") || "" };
}

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
function strip(s) {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES["&" + e]).trim();
}

function assertId(kind, id) {
  if (!KINDS[kind]) throw new Error("unknown gansu kind: " + kind);
  if (!/^\d{10,30}$/.test(String(id || ""))) throw new Error("invalid gansu id");
  return String(id);
}

// ---- row → book ----
function toBook(kind, row) {
  if (!row || !row.id) return null;
  return {
    sourceId: "gs:" + row.id,
    id: String(row.id),
    gsKind: kind,
    title: strip(row.title || row.titleVolumes || row.name || "") || "(未命名)",
    author: strip(row.author || row.creator || ""),
    publisher: strip(row.publisher || ""),
    publishDate: strip(row.publishPeriod || row.publicationEra || row.editionYear || row.dateOfPublication || ""),
    editionType: strip(row.editionType || row.edition || ""),
    classification: strip(row.classification || row.fourPartClassification || ""),
    collectionUnit: strip(row.owner || "") || "甘肃省图书馆",
  };
}

// ---- catalog（三个可阅读专题库取全；普查书目 2.2 万条靠检索） ----
let catalogCache = null;
async function readableBooks() {
  if (catalogCache && Date.now() - catalogCache.at < 30 * 60 * 1000) return catalogCache.items;
  const order = ["xbdfgjsb", "xbdfxqjb", "record"];
  const results = await Promise.allSettled(order.map(async (kind) => {
    const { txt } = await get(BASE + KINDS[kind].api + "?pageNum=1&pageSize=" + PAGE_SIZE);
    const o = JSON.parse(txt);
    return (o.rows || []).map((r) => toBook(kind, r)).filter(Boolean);
  }));
  const items = [];
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const b of r.value) if (!items.some((x) => x.id === b.id)) items.push(b);
  }
  catalogCache = { at: Date.now(), items };
  return items;
}

export async function gsCatalog(page = 1, rows = 100) {
  const all = await readableBooks();
  const start = (Math.max(1, page) - 1) * rows;
  return {
    ok: true,
    total: all.length,
    pageCount: Math.max(1, Math.ceil(all.length / rows)),
    books: all.slice(start, start + rows),
  };
}

export async function gsSearch(q, page = 1, rows = 40) {
  const kw = String(q || "").trim();
  if (!kw) return gsCatalog(page, rows);
  // 联合检索（题名优先；0 命中时回退著者），覆盖含普查书目在内的全部 4 个专题库
  const rowsN = Math.min(Math.max(1, rows), 100);
  const call = (field) => get(BASE + "/api/v1/library/getAncientSourceList?pageNum=" + Math.max(1, page) + "&pageSize=" + rowsN + "&" + field + "=" + encodeURIComponent(kw));
  let data = null, byAuthor = false;
  try { data = JSON.parse((await call("title")).txt); } catch { data = null; }
  if (!data || !(data.total > 0)) {
    try {
      const d2 = JSON.parse((await call("author")).txt);
      if (d2 && d2.total > 0) { data = d2; byAuthor = true; }
    } catch { /* 保持题名结果 */ }
  }
  if (!data) throw new Error("gansu search unavailable");
  const books = (data.rows || []).map((r) => toBook(UNION_TYPE[r.type] || "census", r)).filter(Boolean);
  return { ok: true, query: kw, byAuthor, total: data.total || books.length, page: Math.max(1, page), pageCount: Math.max(1, Math.ceil((data.total || 0) / rowsN)), books };
}

// ---- meta ----
const metaCache = new Map();

function detailPage(kind, id) {
  if (kind === "xbdfgjsb") return BASE + "/toXBDFGJSBBook/" + id;
  if (kind === "xbdfxqjb") return BASE + "/viewAncientMultiPdf/" + id;
  if (kind === "record") return BASE + "/ancientObjectBookCatalog/" + id;
  return BASE + "/toCensusBook/" + id;
}

// 善本阅读页: var pages = ["DSC02957.JPG",...]; let id/catalogName/type
function parsePagesArray(html) {
  const m = html.match(/var pages\s*=\s*\[([\s\S]*?)\]/);
  if (!m) return [];
  const out = [];
  for (const s of m[1].matchAll(/["']([^"']+)["']/g)) {
    const f = strip(s[1]);
    if (f && !f.includes("..") && /^[A-Za-z0-9_\-]+\.(?:jpe?g|JPE?G|png|PNG)$/.test(f)) out.push(f);
  }
  return out;
}

// 馆藏古籍: 卷册视图 → {objectBookId, bookId, catalogId, catalogName, pages[]}
async function loadVolumes(id) {
  const { txt } = await get(BASE + "/api/v1/library/ancientObjectBookCatalog/list?pageNum=1&pageSize=100&parentId=" + id);
  const o = JSON.parse(txt);
  const vols = (o.rows || []).slice(0, 20);
  const out = [];
  for (const v of vols) {
    try {
      const vp = await get(BASE + "/ancientObjectBookView/" + v.id);
      const pages = parsePagesArray(vp.txt);
      if (!pages.length) continue;
      out.push({
        catalogId: (vp.txt.match(/let catalogId\s*=\s*"([^"]+)"/) || [])[1] || String(v.id),
        objectBookId: (vp.txt.match(/let objectBookId\s*=\s*"([^"]+)"/) || [])[1] || "",
        bookId: (vp.txt.match(/let bookId\s*=\s*"([^"]+)"/) || [])[1] || String(id),
        catalogName: (vp.txt.match(/let catalogName\s*=\s*"([^"]*)"/) || [])[1] || String(v.name || ""),
        name: strip(v.name || ""),
        pages,
      });
    } catch { /* 跳过取不到的卷 */ }
  }
  return out;
}

async function fetchMeta(kind, id) {
  const rowHit = (catalogCache && Date.now() - catalogCache.at < 30 * 60 * 1000)
    ? catalogCache.items.find((b) => b.id === id) : null;
  const { txt } = await get(detailPage(kind, id));
  const h3 = strip((txt.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1]);
  const h1 = strip((txt.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1]);
  const crumb = strip((txt.match(/class="base_bdcnav_location_a_last-child">([^<]*)<\/a>/) || [])[1]);
  const base = {
    ok: true, gsKind: kind, id,
    sourceId: "gs:" + id,
    title: (rowHit && rowHit.title !== "(未命名)" ? rowHit.title : "") || crumb || h1 || h3 || "(未命名)",
    author: rowHit ? rowHit.author : "",
    publisher: rowHit ? rowHit.publisher : "",
    publishDate: rowHit ? rowHit.publishDate : "",
    editionType: rowHit ? rowHit.editionType : "",
    classification: rowHit ? rowHit.classification : "",
    collectionUnit: "甘肃省图书馆",
    cover: "",
    toc: [],
    previewOnly: false,
  };
  if (kind === "census") {
    // 著录字段: <p>标签：<span>值</span></p>
    const pairs = [];
    for (const m of txt.matchAll(/<p>\s*([^<>：]{1,24})：\s*<span>([\s\S]*?)<\/span><\/p>/g)) {
      const label = strip(m[1]), val = strip(m[2]);
      if (label && val) pairs.push(label + "：" + val);
      if (pairs.length >= 60) break;
    }
    const coverImg = strip((txt.match(/show_wenxian1">\s*<img[^>]*src="([^"]+)"/) || [])[1]);
    const titleVol = pairs.map((p) => p.startsWith("題名卷數：") ? p.slice("題名卷數：".length) : "").find(Boolean) || "";
    return { ...base, title: (rowHit && rowHit.title) || titleVol || base.title, abstract: pairs.join("\n"), cover: coverImg.startsWith("http") ? coverImg : "", previewOnly: true, pageCount: 0 };
  }
  if (kind === "xbdfgjsb") {
    const pages = parsePagesArray(txt);
    const type = (txt.match(/let type\s*=\s*"([^"]+)"/) || [])[1] || "simple";
    const catalogName = (txt.match(/let catalogName\s*=\s*"([^"]*)"/) || [])[1] || "";
    return {
      ...base,
      pageCount: pages.length || parseInt((txt.match(/number-pages">(\d+)/) || [])[1] || "0", 10),
      pages, urlType: type, catalogName,
      cover: BASE + "/api/v1/library/xbdfgjsb/bookObjectCover/" + id,
    };
  }
  if (kind === "xbdfxqjb") {
    const total = parseInt((txt.match(/var pageNumber\s*=\s*"(\d+)"/) || [])[1] || "0", 10);
    return {
      ...base,
      pageCount: total,
      cover: BASE + "/api/v1/library/getAncientPdfPageFile/" + id + "/0",
    };
  }
  // record（馆藏古籍）：详情字段 + 卷册清单 + 每卷页文件
  const fields = {};
  for (const m of txt.matchAll(/book-info-container-left">([^<]+)<\/div>\s*<div class="book-info-container-right">([\s\S]*?)<\/div>/g)) {
    const val = strip(m[2]);
    if (val) fields[strip(m[1])] = val;
    if (Object.keys(fields).length >= 30) break;
  }
  const volumes = await loadVolumes(id);
  const total = volumes.reduce((s, v) => s + v.pages.length, 0);
  return {
    ...base,
    author: base.author || fields["题名与责任者"] || "",
    publisher: base.publisher || fields["出版/印刷机构"] || "",
    publishDate: base.publishDate || fields["出版时间"] || "",
    editionType: base.editionType || fields["版本类型"] || "",
    classification: base.classification || fields["图书分类号"] || "",
    alternative: fields["其他题名信息"] || "",
    pageCount: total,
    volumes: volumes.map((v) => ({ catalogId: v.catalogId, catalogName: v.catalogName || v.name, count: v.pages.length })),
    toc: volumes.map((v, i) => ({ title: "第" + (i + 1) + "册" + (v.catalogName || v.name ? "（" + (v.catalogName || v.name) + "）" : ""), page: volumes.slice(0, i).reduce((s, x) => s + x.pages.length, 0) + 1 })),
    volumesData: volumes,
    cover: BASE + "/api/v1/library/ancient/bookObjectCover/" + id,
    previewOnly: total === 0,
  };
}

export async function gsBookMeta(kind, id) {
  const k = String(kind || ""), i = assertId(k, id);
  const key = k + ":" + i;
  const hit = metaCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.v;
  const v = await fetchMeta(k, i);
  metaCache.set(key, { at: Date.now(), v });
  return v;
}

// ---- page（逐页书影） ----
export async function gsPage(kind, id, pageNumber) {
  const meta = await gsBookMeta(kind, id);
  const pn = Math.max(1, parseInt(pageNumber, 10) || 1);
  if (meta.previewOnly || !meta.pageCount) {
    return { ok: false, error: kind === "census" ? "古籍普查书目仅提供著录信息，无书影影像" : "此书暂无可翻阅的影像" };
  }
  if (pn > meta.pageCount) return { ok: false, error: "page out of range" };
  if (kind === "xbdfxqjb") {
    return {
      ok: true,
      filePath: BASE + "/api/v1/library/getAncientPdfPageFile/" + id + "/" + (pn - 1),
      text: "",
      pageTotalNumber: meta.pageCount,
      fullPage: true,
    };
  }
  if (kind === "xbdfgjsb") {
    const file = meta.pages[pn - 1];
    if (!file) return { ok: false, error: "page out of range" };
    const seg = meta.urlType === "imageVolume"
      ? "/api/v1/library/ancient/imageVolume/" + id + "/" + encodeURIComponent(file)
      : "/api/v1/library/ancient/bookJpg/" + id + "/" + (meta.urlType === "simple" ? "simple" : meta.catalogName) + "/" + file;
    return { ok: true, filePath: BASE + seg, text: "", pageTotalNumber: meta.pageCount, fullPage: true };
  }
  // record: 跨册全局页码 → 定位卷
  let off = 0;
  for (const v of meta.volumesData || []) {
    if (pn <= off + v.pages.length) {
      const file = v.pages[pn - off - 1];
      const filePath = BASE + "/api/v1/library/ancient/bookObject/" + v.objectBookId + "/" + v.bookId + "/" + v.catalogId + "/" + file;
      let text = "";
      try {
        const t = await get(BASE + "/api/v1/library/ancient/bookTxt/" + v.objectBookId + "/" + v.bookId + "/" + v.catalogId + "/" + file.replace(/\.(jpe?g|JPE?G)$/i, ".txt"));
        const o = JSON.parse(t.txt);
        text = strip(String(Array.isArray(o) ? o[0]?.data : o?.data) || "");
      } catch { text = ""; }
      return { ok: true, filePath, text, pageTotalNumber: meta.pageCount, fullPage: true };
    }
    off += v.pages.length;
  }
  return { ok: false, error: "page out of range" };
}

// ---- image（宿主代理白名单） ----
const SAFE_FILE = /^https:\/\/zszy\.gslib\.com\.cn\/api\/v1\/library\/(?:ancient\/bookJpg\/\d+\/(?:simple|[A-Za-z0-9_\-]+)\/[A-Za-z0-9_\-]+\.(?:jpe?g|png)|ancient\/imageVolume\/\d+\/[A-Za-z0-9_\-]+\.(?:jpe?g|png)|ancient\/bookObject\/\d+\/\d+\/\d+\/[A-Za-z0-9_\-]+\.(?:jpe?g|png)|getAncientPdfPageFile\/\d+\/\d+|xbdfgjsb\/bookObjectCover\/\d+|ancient\/bookObjectCover\/\d+)$/i;

export async function gsImage(filePath) {
  const f = String(filePath || "");
  if (!SAFE_FILE.test(f) || f.includes("..")) return { ok: false, error: "invalid file path" };
  const { buf, ct } = await get(f);
  if (buf.length < 100) return { ok: false, error: "empty image" };
  return { ok: true, bytes: buf, type: ct.includes("image") ? ct : "image/jpeg" };
}
