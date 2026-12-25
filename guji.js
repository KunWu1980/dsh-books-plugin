/**
 * dsh-books-plugin — 国家图书馆《中华古籍资源库》read-only adapter.
 *
 * Source: read.nlc.cn (国家图书馆 / 国家古籍保护中心), anonymous access.
 * Covers 善本古籍, 普通古籍, 方志, 家谱, 碑帖 etc. — ~10 万部/件 open images.
 *
 * Discovered endpoints (2026-12-03, verified with curl):
 *   GET /allSearch/searchList?searchType=1002&showType=1&pageNo=N&searchWord=<kw>
 *       -> server-rendered HTML. Result cards live in
 *          <ul class="YMH2019_New_GJG_List1 ...">; each <li> has
 *          <a href="/allSearch/searchDetail?...&fid=<fid>">, a cover
 *          <img src="http://read.nlc.cn/img1/img892/<CODE>_00001.jpg">,
 *          title in <span class="tt"> and 责任者/出版者/出版发行项 in <p>.
 *       -> total count is emitted as `var pageTotal='<n>';` (12 per page).
 *   GET /allSearch/searchDetail?searchType=1002&showType=1&indexName=data_892&fid=<fid>
 *       -> detail HTML: hidden #title / #author, 出版发行项 label, and the
 *          volume list <a class="aa">第N册</a> + <a href="...OpenObjectBook?aid=892&bid=<bid>">.
 *   GET /OutOpenBook/OpenObjectBook?aid=892&bid=<bid>
 *       -> reader shell; embeds `var pdfname='data.../<CODE>/<vol>/<CODE>_<vol>.pdf'`,
 *          which is where the per-volume image CODE comes from.
 *   Page image: http://read.nlc.cn/img1/img892/<CODE>_<page:5>.jpg  (anonymous 200)
 *
 * Reading model: images only (no OCR text layer exposed anonymously), so the
 * adapter reports pageTotalNumber and lets the reader flip one scanned page
 * at a time. Page counts are discovered once per volume by probing the image
 * host (exponential + binary search) and cached in memory.
 */
const BASE = "http://read.nlc.cn";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-Books/1.0";
const TIMEOUT = 20000;
const PAGE_SIZE = 12;
const INDEX_NAME = "data_892";
const SEARCH_TYPE = "1002";
const MAX_PAGES = 4000; // sanity bound for page discovery

const memory = {
  total: null,
  totalAt: 0,
  detail: new Map(), // fid -> detail
  codes: new Map(), // bid -> image code
  pages: new Map(), // code -> last page number
};

/** Drop the oldest entry once a cache map grows past `limit`. */
function keepBounded(map, limit = 200) {
  if (map.size > limit) map.delete(map.keys().next().value);
}

async function get(url) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,image/*" },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
  const buf = Buffer.from(await r.arrayBuffer());
  return { buf, txt: buf.toString("utf8"), status: r.status, ct: r.headers.get("content-type") || "" };
}

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function plain(html) {
  return decodeEntities(String(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Same as plain(), but keeps CJK fragments joined (no space where tags were). */
function tight(html) {
  return decodeEntities(String(html).replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

/**
 * NLC catalogues often store a romanized title next to the Chinese one, e.g.
 * "Shi ji 史記". Keep the Chinese form when both are present.
 */
function cleanTitle(raw) {
  let t = tight(raw).replace(/\s*-->\s*/g, " ").trim();
  if (t.includes("###")) {
    const parts = t.split("###").map((x) => x.trim()).filter(Boolean);
    t = parts.find((x) => /[\u4e00-\u9fff]/.test(x)) || parts[parts.length - 1] || t;
  }
  // "Shi ji 史記" -> "史記": drop a leading romanized chunk when a Chinese
  // title follows it.
  if (/^[A-Za-z][A-Za-z0-9 .'\-()]*\s+[\u4e00-\u9fff]/.test(t)) {
    t = t.slice(t.search(/[\u4e00-\u9fff]/)).trim();
  }
  return t;
}

function listPageUrl(pageNo, word) {
  let u = BASE + "/allSearch/searchList?searchType=" + SEARCH_TYPE + "&showType=1&pageNo=" + pageNo;
  if (word) u += "&searchWord=" + encodeURIComponent(word);
  return u;
}

function detailUrl(indexName, fid) {
  return BASE + "/allSearch/searchDetail?searchType=" + SEARCH_TYPE + "&showType=1&indexName="
    + encodeURIComponent(indexName || INDEX_NAME) + "&fid=" + encodeURIComponent(fid);
}

/** Book refs are `<indexName>|<fid>` so sub-collections stay addressable. */
function splitRef(ref) {
  const s = String(ref || "");
  const i = s.indexOf("|");
  if (i > 0) return { indexName: s.slice(0, i), fid: s.slice(i + 1) };
  return { indexName: INDEX_NAME, fid: s };
}

function parseTotal(html) {
  const m = html.match(/var\s+pageTotal\s*=\s*'(\d+)'/);
  return m ? Number(m[1]) : null;
}

/** Parse one result card into the book shape the panel expects. */
function parseCard(rawBlock) {
  // Each card repeats the title inside HTML comments (highlighted + plain
  // variants); drop comments first or the captured title is duplicated.
  const block = String(rawBlock).replace(/<!--[\s\S]*?-->/g, "");
  const fidMatch = block.match(/searchDetail\?[^"']*?fid=(\d+)/);
  if (!fidMatch) return null;
  const fid = fidMatch[1];
  const idxMatch = block.match(/searchDetail\?[^"']*?indexName=([^&"']+)/);
  const indexName = idxMatch ? idxMatch[1] : INDEX_NAME;
  const cover = block.match(/<img[^>]+src="([^"]+?)_\d{5}\.jpg"/);
  // Anchor the title on the following <span class="txt">, since the title
  // itself is split into highlight <span>s.
  const titleMatch = block.match(/<span class="tt"[^>]*>([\s\S]*?)<\/span>\s*<span class="txt">/)
    || block.match(/<span class="tt"[^>]*>([\s\S]*?)<\/span>/);
  const lines = [...block.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((m) => plain(m[1]));
  const field = (label) => {
    const hit = lines.find((l) => l.startsWith(label));
    return hit ? hit.slice(label.length).replace(/^[:：]\s*/, "").trim() : "";
  };
  return {
    sourceId: "gj:" + fid,
    id: indexName + "|" + fid,
    indexName,
    fid,
    title: titleMatch ? cleanTitle(titleMatch[1]) : "",
    author: field("责任者"),
    publisher: field("出版者"),
    publishDate: field("出版发行项"),
    classification: "",
    pageCount: null,
    cover: cover ? cover[1] + "_00001.jpg" : "",
  };
}

function parseCards(html) {
  const ul = html.match(/<ul class="YMH2019_New_GJG_List1[\s\S]*?<\/ul>/);
  if (!ul) return [];
  const out = [];
  for (const m of ul[0].matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const card = parseCard(m[1]);
    if (card) out.push(card);
  }
  return out;
}

/** Fetch enough 12-row result pages to satisfy `page`/`rows`. */
async function fetchWindow(page, rows, word) {
  const start = (page - 1) * rows;
  let total = memory.total;
  if (!word && (!total || Date.now() - memory.totalAt > 30 * 60 * 1000)) {
    const first = await get(listPageUrl(1, ""));
    total = parseTotal(first.txt) ?? 0;
    memory.total = total;
    memory.totalAt = Date.now();
    const items = parseCards(first.txt);
    const pagesNeeded = Math.min(Math.ceil(total / PAGE_SIZE), Math.ceil((start + rows) / PAGE_SIZE));
    const books = items.slice();
    for (let p = 2; p <= pagesNeeded; p++) {
      const next = await get(listPageUrl(p, ""));
      books.push(...parseCards(next.txt));
    }
    return { total, books: books.slice(start, start + rows) };
  }
  const first = await get(listPageUrl(1, word));
  const t = parseTotal(first.txt);
  if (t !== null) total = t;
  const pagesNeeded = Math.min(Math.ceil((total || 0) / PAGE_SIZE) || 1, Math.ceil((start + rows) / PAGE_SIZE));
  const books = parseCards(first.txt);
  for (let p = 2; p <= pagesNeeded; p++) {
    const next = await get(listPageUrl(p, word));
    books.push(...parseCards(next.txt));
  }
  return { total: total || books.length, books: books.slice(start, start + rows) };
}

export async function gjCatalog(page = 1, rows = 30) {
  const { total, books } = await fetchWindow(Number(page) || 1, Number(rows) || 30, "");
  return { ok: true, total, pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)), books };
}

export async function gjSearch(q, page = 1, rows = 30) {
  const word = String(q || "").trim();
  if (!word) return gjCatalog(page, rows);
  const { total, books } = await fetchWindow(Number(page) || 1, Number(rows) || 30, word);
  return { ok: true, total, pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)), books };
}

/** Per-volume image code, read from the reader shell's embedded pdfname. */
async function volumeCode(bid, fallback) {
  if (memory.codes.has(bid)) return memory.codes.get(bid);
  let code = "";
  try {
    const { txt } = await get(BASE + "/OutOpenBook/OpenObjectBook?aid=892&bid=" + encodeURIComponent(bid));
    const m = txt.match(/var\s+pdfname\s*=\s*'([^']+)'/) || txt.match(/PDF2\/([^/'"]+)\//);
    if (m) {
      const path = m[1];
      const hit = path.match(/([A-Za-z][A-Za-z0-9_\-]*)_(\d{4,6})\.pdf$/);
      code = hit ? hit[1] : (path.match(/PDF2\/([^/'"]+)\//) || [])[1] || "";
    }
  } catch {
    /* fall back to the cover code */
  }
  if (!code) code = fallback || "";
  if (code) { memory.codes.set(bid, code); keepBounded(memory.codes); }
  return code;
}

async function detail(fid, indexName) {
  const key = (indexName || INDEX_NAME) + "|" + fid;
  if (memory.detail.has(key)) return memory.detail.get(key);
  const { txt } = await get(detailUrl(indexName, fid));
  const inputVal = (id) => {
    const m = txt.match(new RegExp('id="' + id + '"[^>]*value="([^"]*)"'));
    return m ? decodeEntities(m[1]) : "";
  };
  const label = (name) => {
    const m = txt.match(new RegExp(name + '：</span><span class="t1">([\\s\\S]*?)</span>'));
    return m ? plain(m[1]) : "";
  };
  const cover = txt.match(/<img[^>]+src="([^"]+?)_\d{5}\.jpg"/);
  const coverCode = cover ? (cover[1].match(/\/([^/]+)$/) || [])[1] || "" : "";
  const imgPrefix = cover ? cover[1].replace(/[^/]+$/, "") : BASE + "/img1/img892/";

  const volumes = [];
  const ulMatch = txt.match(/<ul class="ul2[\s\S]*?<\/ul>/);
  if (ulMatch) {
    for (const li of ulMatch[0].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)) {
      const block = li[1];
      const bid = (block.match(/bid=([0-9.]+)/) || [])[1];
      if (!bid) continue;
      const labelMatch = block.match(/class="aa"[^>]*>([^<]*)</);
      volumes.push({ bid, label: labelMatch ? plain(labelMatch[1]) : "第" + (volumes.length + 1) + "册" });
    }
  }
  if (!volumes.length) {
    const single = txt.match(/OpenObjectBook\?aid=892&bid=([0-9.]+)/);
    if (single) volumes.push({ bid: single[1], label: "第1册" });
  }

  const data = {
    fid,
    indexName: indexName || INDEX_NAME,
    title: cleanTitle(inputVal("title") || plain((txt.match(/<div class="title">([\s\S]*?)<\/div>/) || [])[1] || "")),
    author: inputVal("author") || label("责任者"),
    publication: label("出版发行项"),
    publisher: label("出版者"),
    imgPrefix,
    coverCode,
    volumes,
  };
  memory.detail.set(key, data);
  keepBounded(memory.detail);
  return data;
}

function imageUrl(prefix, code, pageNum) {
  return prefix + code + "_" + String(pageNum).padStart(5, "0") + ".jpg";
}

/** HEAD (or ranged GET) probe: does this scanned page exist? */
async function pageExists(url) {
  try {
    let r = await fetch(url, { method: "HEAD", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) });
    if (r.status === 405 || r.status === 403 || !r.ok) {
      r = await fetch(url, {
        headers: { "User-Agent": UA, Range: "bytes=0-1023" },
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok && r.status !== 206) return false;
      const len = Number(r.headers.get("content-length") || 0);
      if (r.status === 206) return true;
      return len > 4096;
    }
    const len = Number(r.headers.get("content-length") || 0);
    return len === 0 ? true : len > 4096;
  } catch {
    return false;
  }
}

/** Discover the last scanned page number for one volume (cached). */
async function lastPage(prefix, code) {
  const key = code || prefix;
  if (memory.pages.has(key)) return memory.pages.get(key);
  if (!code) return 0;
  const at = (n) => imageUrl(prefix, code, n);
  if (!(await pageExists(at(1)))) {
    memory.pages.set(key, 0);
    keepBounded(memory.pages);
    return 0;
  }
  let lo = 1;
  let hi = 2;
  while (hi <= MAX_PAGES && (await pageExists(at(hi)))) {
    lo = hi;
    hi *= 2;
  }
  if (hi > MAX_PAGES) hi = MAX_PAGES;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (await pageExists(at(mid))) lo = mid;
    else hi = mid;
  }
  memory.pages.set(key, lo);
  keepBounded(memory.pages);
  return lo;
}

export async function gjBookMeta(ref, volume = 1) {
  const { fid, indexName } = splitRef(ref);
  const d = await detail(fid, indexName);
  const idx = Math.max(0, Math.min(d.volumes.length - 1, (Number(volume) || 1) - 1));
  const vol = d.volumes[idx];
  const code = vol ? await volumeCode(vol.bid, d.coverCode) : d.coverCode;
  const total = vol ? await lastPage(d.imgPrefix, code) : 0;
  return {
    ok: true,
    title: d.title || String(fid),
    author: d.author,
    publication: d.publication,
    publisher: d.publisher,
    pageCount: total,
    identifier: String(fid),
    volumeCount: d.volumes.length,
    volumes: d.volumes.map((v, i) => ({ index: i + 1, label: v.label })),
    volume: idx + 1,
    // Anonymous access exposes the catalogue, metadata and the preview image
    // set only; full volumes live behind the reader's session token. A very
    // short image run is the observable signal of a preview-only record.
    previewOnly: total > 0 && total < 20,
  };
}

export async function gjPage(ref, pageNum, volume = 1) {
  const { fid, indexName } = splitRef(ref);
  const d = await detail(fid, indexName);
  const idx = Math.max(0, Math.min(d.volumes.length - 1, (Number(volume) || 1) - 1));
  const vol = d.volumes[idx];
  if (!vol) return { ok: false, error: "no volume" };
  const code = await volumeCode(vol.bid, d.coverCode);
  const total = await lastPage(d.imgPrefix, code);
  const p = Number(pageNum) || 1;
  if (p < 1 || p > total) return { ok: false, error: "page out of range" };
  return {
    ok: true,
    filePath: imageUrl(d.imgPrefix, code, p),
    text: "",
    pageTotalNumber: total,
    fullPage: true,
  };
}

const SAFE_IMAGE = /^https?:\/\/read\.nlc\.cn\/img\d+\/img\d+\/[A-Za-z0-9_\-]+_\d{5}\.jpg$/;

export async function gjImage(filePath) {
  if (!SAFE_IMAGE.test(filePath) || filePath.includes("..")) return { ok: false, error: "invalid file path" };
  const { buf, ct } = await get(filePath);
  if (buf.length < 100) return { ok: false, error: "empty image" };
  return { ok: true, bytes: buf, type: ct.includes("image") ? ct : "image/jpeg" };
}
