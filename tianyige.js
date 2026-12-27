// # tianyige.js — 天一阁博物院·古籍数字化服务平台 只读适配器 (builtin:tyg)
// 平台: https://gj.tianyige.com.cn/（宁波市天一阁博物院，免登录）
// 形态: React SPA + 匿名 JSON API（/g/sw-anb/api/*），影像为切片拼图。
//   检索: POST /g/sw-anb/api/searchCatalogByES
//         body:{list:[{key:"title"|"author",value}],matchType:1,pageNum,pageSize,type:0}
//         -> data.{records,total,size,current,pages}
//   分类: GET  /g/sw-anb/api/getFirstClassCode（经史子集）
//   详情: GET  /g/sw-anb/api/getDetailCatalog?catalogId=
//   册:   GET  /g/sw-anb/api/getFasciclesByCataId?catalogId=  -> [{fascicleId,name,imageCount,...}]
//   目录: GET  /g/sw-anb/api/getDirectorys?catalogId=&fascicleId=&directoryName=
//   影像列表: POST /g/sw-anb/api/queryImageByCatalog?catalogId=  {param:{pageNum,pageSize}}
//             -> data.records（全量返回，按页序）[{imageId,imageName,fascicleId,...}]
//   影像文件信息: GET /g/sw-anb/api/queryOcrFileByimageId?imageId= -> data.file[{fileInfoId,fileOldname}]
//   图片切片: GET https://gj.tianyige.com.cn/g/sw-file/physicalFile/currentTime -> 服务器时间
//             GET .../physicalFile/getSplittedFile?requestId=<base58("i.fileInfoId.time")>
//             fileInfoId 前两字符奇偶决定切片数（6/8/9/12）与列数（3/4）。
// 版权边界: 仅在线阅读，不下载、不落盘；版权归天一阁博物院/原权利方所有。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "https://gj.tianyige.com.cn";
const API = BASE + "/g/sw-anb/api";
const FILE_API = BASE + "/g/sw-file/physicalFile";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DSH-Books/1.0";
const TIMEOUT = 25000;
const CACHE_TTL = 30 * 60 * 1000;
const PAGE_CACHE = path.join(homedir(), ".dsh", "books-plugin", "page-cache", "tyg");
const STITCHER = path.join(path.dirname(fileURLToPath(import.meta.url)), "stitch_grid.py");
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const here = path.dirname(fileURLToPath(import.meta.url));
const metaCache = new Map();
const imageCache = new Map();
const imageBytesCache = new Map();

function assertCatalogId(id) {
  const value = String(id || "").trim();
  if (!/^[a-f0-9]{32}$/i.test(value)) throw new Error("invalid catalogId");
  return value;
}

async function fetchJson(url, options = {}) {
  const r = await fetch(url, {
    ...options,
    headers: { "User-Agent": UA, Accept: "application/json", "Content-Type": "application/json", ...(options.headers || {}) },
    signal: AbortSignal.timeout(options.timeout || TIMEOUT),
  });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error("invalid JSON from " + url); }
  if (!j || j.code !== 200) throw new Error(j?.msg || "tianyige API error");
  return j;
}

async function getJson(url) { return fetchJson(url); }
async function postJson(url, body) {
  return fetchJson(url, { method: "POST", body: JSON.stringify(body) });
}

function rowToBook(r) {
  return {
    sourceId: "tyg:" + r.catalogId,
    id: r.catalogId,
    title: String(r.title || "").trim(),
    author: String(r.author || "").trim(),
    edition: String(r.coverageDynasty || "").trim(),
    publishDate: String(r.coverageDynasty || "").trim(),
    publisher: "天一阁博物院",
    classification: String(r.callNumber || "").trim(),
    callNumber: String(r.callNumber || "").trim(),
    actualVolume: String(r.actualVolume || "").trim(),
    bookNumber: String(r.bookNumber || "").trim(),
    kind: "catalog",
  };
}

function searchBody(key, value, pageNum, pageSize) {
  return {
    list: [{ key, value: String(value || "") }],
    matchType: 1,
    pageNum: Math.max(1, Number(pageNum) || 1),
    pageSize: Math.min(100, Math.max(1, Number(pageSize) || 30)),
    type: 0,
  };
}

export async function tygCatalog(page = 1, rows = 30) {
  const j = await postJson(`${API}/searchCatalogByES`, searchBody("title", "", page, rows));
  const d = j.data || {};
  return {
    ok: true,
    total: Number(d.total) || 0,
    pageCount: Math.max(1, Number(d.pages) || 1),
    books: (d.records || []).map(rowToBook),
  };
}

export async function tygSearch(q, page = 1, rows = 30) {
  const query = String(q || "").trim();
  if (!query) return tygCatalog(page, rows);
  const p = Math.max(1, Number(page) || 1);
  const limit = Math.min(100, Math.max(1, Number(rows) || 30));
  let field = "title";
  let j = await postJson(`${API}/searchCatalogByES`, searchBody("title", query, p, limit));
  let d = j.data || {};
  if (!(Number(d.total) > 0)) {
    field = "author";
    j = await postJson(`${API}/searchCatalogByES`, searchBody("author", query, p, limit));
    d = j.data || {};
  }
  return {
    ok: true,
    query,
    matchedBy: field,
    total: Number(d.total) || 0,
    page: p,
    pageCount: Math.max(1, Number(d.pages) || 1),
    books: (d.records || []).map(rowToBook),
  };
}

async function imageRecords(catalogId) {
  const cid = assertCatalogId(catalogId);
  const hit = imageCache.get(cid);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit;
  const j = await postJson(`${API}/queryImageByCatalog?catalogId=${encodeURIComponent(cid)}`, { param: { pageNum: 1, pageSize: 10 } });
  const d = j.data || {};
  const records = Array.isArray(d.records) ? d.records : [];
  const v = { at: Date.now(), total: Number(d.total) || records.length, records };
  imageCache.set(cid, v);
  return v;
}

export async function tygBookMeta(catalogId) {
  const cid = assertCatalogId(catalogId);
  const hit = metaCache.get(cid);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.v;
  const detail = (await getJson(`${API}/getDetailCatalog?catalogId=${encodeURIComponent(cid)}`)).data || {};
  let fascicles = [];
  try {
    const fs = await getJson(`${API}/getFasciclesByCataId?catalogId=${encodeURIComponent(cid)}`);
    fascicles = Array.isArray(fs.data) ? fs.data : [];
  } catch { /* some records have no fascicle table */ }
  let pageCount = fascicles.reduce((sum, f) => sum + (Number(f.imageCount) || 0), 0);
  if (!pageCount) {
    try { pageCount = (await imageRecords(cid)).total || 0; } catch { pageCount = 0; }
  }
  const v = {
    ok: true,
    sourceId: "tyg:" + cid,
    id: cid,
    title: String(detail.title || "").trim(),
    author: String(detail.author || "").trim(),
    edition: String(detail.coverageDynasty || "").trim(),
    classification: String(detail.callNumber || "").trim(),
    publisher: "天一阁博物院",
    description: [detail.actualVolume, detail.bookNumber].filter(Boolean).join(" · "),
    pageCount,
    volumes: fascicles.map((f) => ({ id: f.fascicleId, name: f.name || "", pages: Number(f.imageCount) || 0 })),
    previewOnly: pageCount === 0,
  };
  metaCache.set(cid, { at: Date.now(), v });
  return v;
}

export async function tygPage(catalogId, pageNumber) {
  const cid = assertCatalogId(catalogId);
  const { records, total } = await imageRecords(cid);
  const pn = Math.max(1, parseInt(pageNumber, 10) || 1);
  if (pn > total || !records[pn - 1]) return { ok: false, error: "page out of range" };
  const rec = records[pn - 1];
  const ocr = await getJson(`${API}/queryOcrFileByimageId?imageId=${encodeURIComponent(rec.imageId)}`);
  const files = (ocr.data && ocr.data.file) || [];
  const chosen = files.find((f) => !String(f.fileOldname || "").includes("_c")) || files[0];
  if (!chosen || !chosen.fileInfoId) return { ok: false, error: "no image data for this page" };
  return {
    ok: true,
    filePath: `tyg:${cid}:${rec.imageId}:${chosen.fileInfoId}`,
    text: "",
    pageTotalNumber: total,
    fullPage: true,
  };
}

/** Base58 (Bitcoin alphabet) of the UTF-8 string, matching the platform's requestId encoding. */
export function tygBase58(value) {
  const s = String(value || "");
  const digits = [0];
  for (const ch of s) {
    let n = ch.charCodeAt(0);
    for (let c = 0; c < digits.length; c++) {
      n += digits[c] << 8;
      digits[c] = n % 58;
      n = Math.floor(n / 58);
    }
    while (n > 0) { digits.push(n % 58); n = Math.floor(n / 58); }
  }
  let out = "";
  for (const ch of s) { if (ch.charCodeAt(0) === 0) out += "1"; else break; }
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}

/** Tile grid derived from the first two characters of fileInfoId (same rule as the web viewer). */
export function tygLayout(fileInfoId) {
  const f = String(fileInfoId || "");
  let count = 8;
  if (f.length >= 2) {
    const a = f.charCodeAt(0) % 2 === 0;
    const b = f.charCodeAt(1) % 2 === 0;
    count = a ? (b ? 12 : 9) : (b ? 8 : 6);
  }
  const columns = count === 6 || count === 9 ? 3 : 4;
  return { count, columns, rows: count / columns };
}

async function fetchTile(fileInfoId, index, timeStamp) {
  const requestId = tygBase58(`${index}.${fileInfoId}.${timeStamp}`);
  const r = await fetch(`${FILE_API}/getSplittedFile?requestId=${encodeURIComponent(requestId)}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error("tile HTTP " + r.status);
  return Buffer.from(await r.arrayBuffer());
}

/**
 * Fetch, stitch and cache one page image. `file` is the token returned by tygPage.
 * `python` should be the runtime Python that has Pillow (passed by the host).
 */
export async function tygImage(file, python = process.env.BOOKS_PYTHON || "python") {
  const token = String(file || "");
  const m = /^tyg:([a-f0-9]{32}):([a-f0-9]{32}):([A-Za-z0-9]{8,64})$/i.exec(token);
  if (!m) return { ok: false, error: "invalid image reference" };
  const fileInfoId = m[3];
  const hit = imageBytesCache.get(token);
  if (hit && Date.now() - hit.at < CACHE_TTL) return { ok: true, bytes: hit.bytes, type: "image/jpeg" };
  mkdirSync(PAGE_CACHE, { recursive: true });
  const digest = createHash("sha1").update(token).digest("hex");
  const cacheFile = path.join(PAGE_CACHE, digest + ".jpg");
  if (existsSync(cacheFile)) {
    const bytes = readFileSync(cacheFile);
    if (bytes.length > 100) {
      imageBytesCache.set(token, { at: Date.now(), bytes });
      return { ok: true, bytes, type: "image/jpeg" };
    }
  }
  const layout = tygLayout(fileInfoId);
  const timeResp = await getJson(`${FILE_API}/currentTime`);
  const timeStamp = String(timeResp.data || "");
  if (!timeStamp) return { ok: false, error: "no server time" };
  const tiles = [];
  for (let i = 1; i <= layout.count; i++) tiles.push(await fetchTile(fileInfoId, i, timeStamp));
  const workDir = path.join(tmpdir(), `tyg-${process.pid}-${digest.slice(0, 12)}`);
  const tileFiles = [];
  try {
    mkdirSync(workDir, { recursive: true });
    for (let i = 0; i < tiles.length; i++) {
      const p = path.join(workDir, `tile-${i + 1}.jpg`);
      writeFileSync(p, tiles[i]);
      tileFiles.push(p);
    }
    const out = path.join(workDir, "page.jpg");
    const r = spawnSync(python, ["-u", STITCHER, out, String(layout.columns), ...tileFiles], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60000,
      killSignal: "SIGKILL",
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
    });
    if (r.error) throw r.error;
    if (!existsSync(out)) throw new Error("image stitch failed: " + String(r.stderr || r.stdout || "").slice(0, 240));
    const bytes = readFileSync(out);
    if (bytes.length <= 100) throw new Error("empty stitched image");
    writeFileSync(cacheFile, bytes);
    imageBytesCache.set(token, { at: Date.now(), bytes });
    return { ok: true, bytes, type: "image/jpeg" };
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
