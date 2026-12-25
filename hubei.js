// # hubei.js — 湖北省图书馆·湖北地方文献专题 只读适配器 (builtin:hb)
// 平台: http://data.library.hb.cn:8001/hbdfzzt/（湖北省图书馆，免登录）
// 形态: gov-CMS 静态页。
//   列表  /hbdfzzt/<栏目>/index[_N].shtml，createPageHTML(N,...) 给出总页数，每页 20 条
//   详情  .../tYYYYMMDD_<id>.shtml —— 书目元数据 + 目录 XML（P0*.xml）+ 阅读入口
//   阅读  .../<id>_fy.shtml 内嵌 var mid / page_num；页图 /hbdfzzt/pdf_images/<mid>/<mid>_NN.png（两位零填充）
//   检索  search.library.hb.cn:8080/was5/web/search?channelid=281543&searchword=...（覆盖地方志全栏目）
// 版权边界: 仅在线阅读，不下载、不落盘；版权归湖北省图书馆/原权利方所有。
const BASE = "http://data.library.hb.cn:8001";
const SEARCH_URL = "http://search.library.hb.cn:8080/was5/web/search";
const SEARCH_CHANNEL = "281543";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-Books/1.0";
const TIMEOUT = 20000;
const MAX_PAGES_PER_SECTION = 12;

const SECTIONS = [
  { name: "省志", path: "/hbdfzzt/dfz/hbsz12/" },
  { name: "市（州县）志", path: "/hbdfzzt/dfz/xsqz12/" },
  { name: "历代旧志", path: "/hbdfzzt/dfz/ldjz12/" },
  { name: "年鉴", path: "/hbdfzzt/nj/" },
  { name: "文史资料", path: "/hbdfzzt/wszl/" },
];

async function get(url) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,image/png,application/json" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
  const buf = Buffer.from(await r.arrayBuffer());
  return { buf, txt: buf.toString("utf8"), status: r.status, ct: r.headers.get("content-type") || "" };
}

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
function strip(s) {
  return String(s || "").replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES["&" + e]).trim();
}

// 列表条目: <a href="http://data.library.hb.cn:8001/hbdfzzt/.../t20230704_651069.shtml" ... title="汉口租界志">
const ITEM_RE = /<a href="(https?:\/\/data\.library\.hb\.cn:8001\/[^"]+?\/t\d{8}_\d+\.shtml)"[^>]*?title="([^"]*)"/g;

function collectItems(html, section, into) {
  for (const m of html.matchAll(ITEM_RE)) {
    const idm = m[1].match(/t\d{8}_(\d+)\.shtml/);
    const title = strip(m[2]);
    if (!idm || !title) continue;
    const id = idm[1];
    if (!into.has(id)) into.set(id, {
      sourceId: "hb:" + id,
      id,
      detailUrl: m[1],
      title,
      category: section,
      kind: "catalog",
    });
  }
}

async function sectionItems(sec) {
  const first = await get(BASE + sec.path + "index.shtml");
  const pm = first.txt.match(/createPageHTML\((\d+),/);
  const pages = Math.min(pm ? parseInt(pm[1], 10) || 1 : 1, MAX_PAGES_PER_SECTION);
  const map = new Map();
  collectItems(first.txt, sec.name, map);
  const rest = [];
  for (let p = 1; p < pages; p++) rest.push(BASE + sec.path + "index_" + p + ".shtml");
  await Promise.all(rest.map(async (u) => {
    try { collectItems((await get(u)).txt, sec.name, map); } catch { /* skip page */ }
  }));
  return [...map.values()];
}

// ---- catalog / search ----
let catalogCache = null;
async function allBooks() {
  if (catalogCache && Date.now() - catalogCache.at < 30 * 60 * 1000) return catalogCache.items;
  const results = await Promise.allSettled(SECTIONS.map((s) => sectionItems(s)));
  const items = [];
  const seen = new Set();
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const b of r.value) {
      if (seen.has(b.id)) continue; // 栏目间可能重复收录同一书
      seen.add(b.id);
      items.push(b);
    }
  }
  catalogCache = { at: Date.now(), items };
  return items;
}

export async function hbCatalog(page = 1, rows = 100) {
  const all = await allBooks();
  const start = (Math.max(1, page) - 1) * rows;
  return { ok: true, total: all.length, pageCount: Math.max(1, Math.ceil(all.length / rows)), books: all.slice(start, start + rows) };
}

export async function hbSearch(q, page = 1, rows = 40) {
  const kw = String(q || "").trim();
  if (!kw) return hbCatalog(page, rows);
  // WAS5 全文检索（题名/全文）；分页参数上游支持有限，返回首页命中（rows 内）。
  const u = SEARCH_URL + "?channelid=" + SEARCH_CHANNEL + "&searchword=" + encodeURIComponent(kw);
  const { txt } = await get(u);
  const total = parseInt((txt.match(/id="num">(\d+)</) || [])[1] || "0", 10) || 0;
  const books = [];
  const re = /<li class="resultitem"[\s\S]*?<a href="(https?:\/\/[^"]+?\/t\d{8}_\d+\.shtml)"[\s\S]*?class="dfztitle">\s*<h3>([\s\S]*?)<\/h3>/g;
  for (const m of txt.matchAll(re)) {
    const idm = m[1].match(/t\d{8}_(\d+)\.shtml/);
    if (!idm) continue;
    books.push({ sourceId: "hb:" + idm[1], id: idm[1], detailUrl: m[1], title: strip(m[2]), kind: "catalog" });
  }
  return { ok: true, query: kw, total, page: 1, pageCount: 1, books: books.slice(0, rows) };
}

// ---- meta（详情 + 翻页影像参数 + 目录） ----
const metaCache = new Map();

async function tocFromXml(xmlUrl) {
  try {
    const { txt } = await get(xmlUrl);
    const toc = [];
    const re = /<Title>([^<]*)<\/Title>(?:(?!<Title>)[\s\S])*?<PageNum>(\d+)<\/PageNum>/g;
    for (const m of txt.matchAll(re)) {
      toc.push({ title: strip(m[1]), page: parseInt(m[2], 10) || 1 });
      if (toc.length >= 500) break;
    }
    return toc;
  } catch { return []; }
}

export async function hbBookMeta(detailUrl) {
  const url = String(detailUrl || "").trim();
  if (!/^https?:\/\/data\.library\.hb\.cn:8001\/.+?t\d{8}_\d+\.shtml$/.test(url)) throw new Error("缺少有效的详情页地址");
  const hit = metaCache.get(url);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.v;
  const d = await get(url);
  const pick = (id) => strip((d.txt.match(new RegExp('<span id="' + id + '">([\\s\\S]*?)</span>')) || [])[1]);
  const id = (url.match(/t\d{8}_(\d+)\.shtml/) || [])[1] || "";
  const title = strip((d.txt.match(/<h3 id="dfztitle">([\s\S]*?)<\/h3>/) || [])[1]);
  const fy = (d.txt.match(/window\.open\('([^']+?_fy\.shtml)'\)/) || [])[1] || "";
  const pdfEntry = (d.txt.match(/window\.open\('([^']+?_pdf\.shtml)'\)/) || [])[1] || "";
  const xmlUrl = (d.txt.match(/var url = '(https?:\/\/[^']+?\.xml)';/) || [])[1] || "";
  const cover = (d.txt.match(/class="cover">\s*<a[^>]*><img src="([^"]+)"/) || [])[1] || "";
  let mid = "", pageTotal = 0, pdfUrl = "";
  if (fy) {
    try {
      const fyPage = await get(fy);
      mid = (fyPage.txt.match(/var mid = '([^']+)';/) || [])[1] || "";
      pageTotal = parseInt((fyPage.txt.match(/var page_num = (\d+)/) || [])[1] || "0", 10);
    } catch { /* 阅读页不可达时保留书目 */ }
  }
  if (!mid && pdfEntry) {
    try {
      pdfUrl = (await get(pdfEntry)).txt.match(/var DEFAULT_URL = '([^']+?\.pdf)';/)?.[1] || pdfEntry;
    } catch { pdfUrl = pdfEntry; }
  }
  const toc = xmlUrl ? await tocFromXml(xmlUrl) : [];
  const v = {
    ok: true,
    sourceId: "hb:" + id,
    id,
    title: title || "(未命名)",
    author: pick("author"),
    publisher: pick("press"),
    publishDate: pick("date"),
    classification: pick("clc"),
    isbn: pick("isbn"),
    collectionUnit: pick("submit_unit"),
    pageCount: pageTotal,
    cover,
    toc,
    mid,
    pdfUrl,
    previewOnly: !mid,
  };
  metaCache.set(url, { at: Date.now(), v });
  return v;
}

// ---- page / image（逐页书影） ----
export async function hbPage(detailUrl, pageNumber) {
  const meta = await hbBookMeta(detailUrl);
  if (!meta.mid || !meta.pageCount) return { ok: false, error: "此书仅提供 PDF 直链阅读，无逐页影像" };
  const pn = Math.max(1, parseInt(pageNumber, 10) || 1);
  if (pn > meta.pageCount) return { ok: false, error: "page out of range" };
  const idx = String(pn - 1).padStart(2, "0");
  return {
    ok: true,
    filePath: `${BASE}/hbdfzzt/pdf_images/${meta.mid}/${meta.mid}_${idx}.png`,
    text: "",
    pageTotalNumber: meta.pageCount,
    fullPage: true,
  };
}

const SAFE_FILE = /^https?:\/\/data\.library\.hb\.cn:8001\/hbdfzzt\/pdf_images\/[A-Za-z0-9_\-]+\/[A-Za-z0-9_\-]+_\d{2,}\.png$/;

export async function hbImage(filePath) {
  const f = String(filePath || "");
  if (!SAFE_FILE.test(f) || f.includes("..")) return { ok: false, error: "invalid file path" };
  const { buf, ct } = await get(f);
  if (buf.length < 100) return { ok: false, error: "empty image" };
  return { ok: true, bytes: buf, type: ct.includes("image") ? ct : "image/png" };
}
