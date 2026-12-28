/**
 * dsh-books-plugin — library source index bridge.
 *
 * Reads the weekly-published dist/sources.json from the dsh-library-sources
 * project and exposes it to the online-library UI, so the panel can list many
 * public libraries instead of hard-coding a single one. Read-only: the index
 * only tells us which sources exist and whether an adapter is available.
 *
 * Resilience: remote fetch -> on-disk cache -> embedded fallback, so the panel
 * never breaks when GitHub is unreachable or the certificate chain is odd.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INDEX_URL = "https://raw.githubusercontent.com/KunWu1980/dsh-library-sources/main/dist/sources.json";
const BUNDLED = path.join(path.dirname(fileURLToPath(import.meta.url)), "sources-index.json");
const CACHE_FILE = path.join(homedir(), ".dsh", "books-plugin", "sources-index.json");
const TTL = 6 * 60 * 60 * 1000; // 6 hours
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 DSH-Books/1.0";

const memory = { at: 0, data: null };

// Keep the fallback minimal but honest: nlc + guangdong are readable.
const FALLBACK = {
  schema: 1,
  name: "dsh-library-sources",
  updatedAt: null,
  count: 15,
  activeCount: 14,
  sources: [
    { id: "nlc", name: "国家图书馆·民国地方文献", region: "全国", category: "民国文献", priority: 0, status: "active", adapter: "builtin:nlc", capabilities: ["search", "browse", "page-image", "ocr-text"], rightsNote: "仅在线浏览，不下载、不落盘。" },
    { id: "jiangsu", name: "江苏省古籍数字资源平台", region: "江苏", category: "古籍", priority: 1, status: "active", adapter: "builtin:js", capabilities: ["browse", "search", "page-image"], adapterNote: "古书籍影像，单册直链逐页看图", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "guangdong", name: "广东省立中山图书馆·广东通志", region: "广东", category: "古籍/地方文献", priority: 1, status: "active", adapter: "builtin:gd", capabilities: ["browse", "metadata", "read"], adapterNote: "开放 OCR 全文，纯文本逐页阅读", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "shaanxi", name: "陕西省历史文献数据库", region: "陕西", category: "历史文献", priority: 1, status: "active", adapter: "builtin:sx", capabilities: ["browse", "search", "page-image"], adapterNote: "104 部古籍/方志，逐卷展平页码，图片阅读", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "baotu", name: "广东省立中山图书馆·报图览粤", region: "广东", category: "画报", priority: 1, status: "active", adapter: "builtin:bt", capabilities: ["browse", "search", "page-image"], adapterNote: "清末民初广东画报 28 类图片故事，逐则看图", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "qinhai", name: "青海省图书馆·地方史志", region: "青海", category: "地方志", priority: 1, status: "active", adapter: "builtin:qh", capabilities: ["browse", "search", "page-image"], adapterNote: "青海文旅资源共享平台，180 部地方史志逐页大图", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "nlc-guji", name: "国家图书馆·中华古籍资源库", region: "全国", category: "古籍", priority: 1, status: "active", adapter: "builtin:gj", homepage: "http://read.nlc.cn/thematDataSearch/toGujiIndex", capabilities: ["browse", "search", "metadata", "preview-image"], adapterNote: "read.nlc.cn 匿名目录 + 书影；整册全文需国图账号", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "sichuan", name: "四川省图书馆·珍贵古籍", region: "四川", category: "古籍", priority: 1, status: "candidate", adapter: "none", adapterNote: "端点待逆向" },
    { id: "hunan", name: "湖南省图书馆古籍智慧化平台", region: "湖南", category: "古籍", priority: 2, status: "active", adapter: "builtin:hn", capabilities: ["browse", "search", "page-image", "ocr-text"], adapterNote: "古籍智慧化平台，逐页原图 + OCR 文本对照", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "hubei", name: "湖北省图书馆·湖北地方文献", region: "湖北", category: "地方志/年鉴/文史资料", priority: 1, status: "active", adapter: "builtin:hb", homepage: "http://data.library.hb.cn:8001/hbdfzzt/", capabilities: ["browse", "search", "page-image"], adapterNote: "省志/市县志/历代旧志/年鉴/文史资料，书影逐页翻阅", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "gansu", name: "甘肃省图书馆·古籍数字资源", region: "甘肃", category: "古籍/地方志/戏曲剧本", priority: 1, status: "active", adapter: "builtin:gs", homepage: "https://zszy.gslib.com.cn/ancient", capabilities: ["browse", "search", "page-image", "ocr-text"], adapterNote: "西北古籍善本/戏曲剧本/馆藏古籍逐页书影 + 馆藏古籍 OCR 文本；古籍普查 2.2 万条著录", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "tianyige", name: "天一阁博物院·古籍数字化服务平台", region: "浙江", category: "古籍/方志/家谱", priority: 1, status: "active", adapter: "builtin:tyg", homepage: "https://gj.tianyige.com.cn/", capabilities: ["browse", "search", "metadata", "page-image"], adapterNote: "天一阁博物院古籍数字化服务平台，匿名 API 检索/详情/分册/目录/逐页书影", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "shanghai-museum", name: "上海博物馆·数字文物库（古籍碑帖）", region: "上海", category: "古籍/碑帖", priority: 2, status: "active", adapter: "builtin:sm", homepage: "https://www.shanghaimuseum.net/mu/frontend/pg/m/lib/index", capabilities: ["browse", "search", "metadata", "page-image"], adapterNote: "上海博物馆数字文物库「古籍碑帖」4033 件/套（古籍 495、碑帖 3538），匿名检索与单图浏览", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "gugong", name: "故宫博物院·古籍（武英殿刻本等）", region: "北京", category: "古籍", priority: 2, status: "active", adapter: "builtin:gg", homepage: "https://www.dpm.org.cn/explore/ancients.html", capabilities: ["browse", "search", "metadata", "page-image"], adapterNote: "故宫博物院古籍频道八个栏目（武英殿刻本/元明清佳刻/明清抄本/地方志/宫中特藏/宫中档案/内府戏本/民族文字古籍），匿名检索与单图浏览", rightsNote: "仅在线阅读，不下载、不落盘。" },
    { id: "suzhou-museum", name: "苏州博物馆·古籍图书馆（苏博云书斋）", region: "江苏", category: "古籍/家谱", priority: 1, status: "active", adapter: "builtin:szm", homepage: "https://www.szmuseum.com/Ancient/BookList/gj", capabilities: ["browse", "search", "metadata", "page-image"], adapterNote: "苏州博物馆苏博云书斋，古籍 53 种 + 家谱 90 种，逐册逐页书影（带水印）", rightsNote: "仅在线阅读，不下载、不落盘。" },
  ],
};

function valid(data) {
  return Boolean(data && Array.isArray(data.sources) && data.sources.length > 0);
}

// Adapters this plugin actually ships. These override the weekly index so a
// stale remote/disk cache can never mark a locally-readable source as "none".
const LOCAL_ADAPTERS = {
  nlc: { adapter: "builtin:nlc", status: "active" },
  guangdong: { adapter: "builtin:gd", status: "active" },
  shaanxi: { adapter: "builtin:sx", status: "active" },
  jiangsu: { adapter: "builtin:js", status: "active" },
  hunan: { adapter: "builtin:hn", status: "active" },
  baotu: { adapter: "builtin:bt", status: "active" },
  qinhai: { adapter: "builtin:qh", status: "active" },
  "nlc-guji": { adapter: "builtin:gj", status: "active" },
  hubei: { adapter: "builtin:hb", status: "active" },
  gansu: { adapter: "builtin:gs", status: "active" },
  tianyige: { adapter: "builtin:tyg", status: "active" },
  "shanghai-museum": { adapter: "builtin:sm", status: "active" },
  gugong: { adapter: "builtin:gg", status: "active" },
  "suzhou-museum": { adapter: "builtin:szm", status: "active" },
};

// Older index snapshots spell Qinghai as `qinghai`; treat both as one source.
const ID_ALIASES = { qinghai: "qinhai" };

function withLocalAdapters(data) {
  if (!data || !Array.isArray(data.sources)) return data;
  const sources = data.sources.map((s) => {
    const o = LOCAL_ADAPTERS[ID_ALIASES[s.id] || s.id];
    return o ? { ...s, adapter: o.adapter, status: o.status } : s;
  });
  // The weekly index lives in a separate repo, so a source that only exists in
  // this plugin (e.g. nlc-guji) is absent from it. Merge local entries instead
  // of only overriding the ones already listed, otherwise the source silently
  // disappears whenever the remote index loads successfully.
  const present = new Set(sources.map((s) => s.id));
  for (const [id, local] of Object.entries(LOCAL_ADAPTERS)) {
    if (present.has(id)) continue;
    const fallback = FALLBACK.sources.find((s) => s.id === id);
    sources.push(fallback
      ? { ...fallback, adapter: local.adapter, status: local.status }
      : { id, name: id, region: "", category: "", priority: 9, status: local.status, adapter: local.adapter, capabilities: [] });
  }
  sources.sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9));
  const activeCount = sources.filter((s) => s.adapter && s.adapter !== "none").length;
  return { ...data, sources, activeCount, count: sources.length };
}

export { withLocalAdapters, LOCAL_ADAPTERS };

function readDisk() {
  try {
    if (!existsSync(CACHE_FILE)) return null;
    const data = JSON.parse(readFileSync(CACHE_FILE, "utf8").replace(/^\uFEFF/, ""));
    return valid(data) ? data : null;
  } catch {
    return null;
  }
}

function writeDisk(data) {
  try {
    mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify(data), "utf8");
  } catch {
    /* cache write is best-effort */
  }
}

/**
 * Return the source index. `force=true` bypasses the memory TTL and re-fetches.
 * Result always carries `origin` (remote|disk|fallback) and `cached` flags.
 */
export async function librarySources(force = false) {
  const now = Date.now();
  if (!force && memory.data && now - memory.at < TTL) {
    return { ...withLocalAdapters(memory.data), cached: true, origin: "memory" };
  }
  try {
    const r = await fetch(INDEX_URL, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
      cache: "no-store",
    });
    if (r.ok) {
      const data = await r.json();
      if (valid(data)) {
        memory.at = now;
        memory.data = data;
        writeDisk(data);
        return { ...withLocalAdapters(data), cached: false, origin: "remote" };
      }
    }
  } catch {
    /* fall through to disk / fallback */
  }
  const disk = readDisk();
  if (disk) {
    memory.at = now;
    memory.data = disk;
    return { ...withLocalAdapters(disk), cached: true, origin: "disk" };
  }
  // Bundled baseline (shipped with the plugin) — always available on a fresh install.
  try {
    const bundled = JSON.parse(readFileSync(BUNDLED, "utf8").replace(/^\uFEFF/, ""));
    if (valid(bundled)) {
      memory.at = now;
      memory.data = bundled;
      writeDisk(bundled);
      return { ...withLocalAdapters(bundled), cached: true, origin: "bundled" };
    }
  } catch { /* fall through to hardcoded fallback */ }
  memory.at = now;
  memory.data = FALLBACK;
  return { ...FALLBACK, cached: true, origin: "fallback" };
}
