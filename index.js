/**
 * dsh-books-plugin — Host side.
 *
 * Owns the book library on disk, extracts text with the bundled Python,
 * registers exact /api/books/* Fetch routes for the browser panel, and
 * registers agent tools so the model can read the same library.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync, statSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as nlc from "./nlc.js";
import * as gd from "./guangdong.js";
import * as sx from "./shaanxi.js";
import * as js from "./jiangsu.js";
import * as hn from "./hunan.js";
import * as bt from "./baotu.js";
import * as qh from "./qinghai.js";
import * as gj from "./guji.js";
import * as hb from "./hubei.js";
import * as gs from "./gansu.js";
import * as tyg from "./tianyige.js";
import * as sm from "./shanghai.js";
import * as gg from "./gugong.js";
import * as szm from "./suzhou.js";
import * as sources from "./sources.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXTRACTOR = path.join(here, "extractor.py");
const RENDERER = path.join(here, "render_page.py");
const PAGE_CACHE = path.join(homedir(), ".dsh", "books-plugin", "page-cache");
const EXTRACT_CACHE_DIR = path.join(homedir(), ".dsh", "books-plugin", "extract-cache");
const CONFIG_FILE = path.join(homedir(), ".dsh", "books-plugin", "config.json");
// Python packages the extractor needs but the DSH runtime does not ship (it
// carries pypdf and python-docx only). Installed into a plugin-private folder
// so a DSH upgrade cannot strip them again:
//   pymupdf  -> render_page.py, page images for scanned PDFs
//   ebooklib -> EPUB spine/HTML parsing
const PY_LIB_DIR = path.join(homedir(), ".dsh", "books-plugin", "pylib");
const PY_LIB_MODULES = ["fitz", "ebooklib"];
// The library starts unset on purpose: until the user picks a folder the shelf
// is empty and shows a hint, instead of silently pointing at ~/Books (which is
// how a lost config.json used to masquerade as an empty-but-working library).
const SUPPORTED = [".txt", ".epub", ".pdf", ".azw3", ".mobi", ".azw", ".doc", ".docx"];
// Hard caps for imported content: a book larger than this is almost certainly
// a mistake (or an attempt to fill the disk through the HTTP import route).
const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
const MAX_UPLOAD_FILES = 200;

const inject = ["tools"];

// Reading typography. Defaults follow GB/T 9704-2012 (党政机关公文格式):
// body in 仿宋, 22 lines per page, 28 characters per line, 1.75x line spacing.
const TYPO_DEFAULTS = {
	preset: "gov",
	lines: 22,
	chars: 28,
	lineHeight: 1.75,
	font: "fangsong",
	indent: true,
	justify: true,
	// Reading colour scheme. "auto" follows the host theme; the rest are
	// fixed palettes (paper, sepia for eye comfort, night, dark).
	theme: "auto",
};
const TYPO_PRESETS = ["gov", "comfort", "compact", "large", "auto", "custom"];
const TYPO_FONTS = ["fangsong", "song", "hei", "kai", "system"];
const TYPO_THEMES = ["auto", "paper", "sepia", "night", "dark"];

function clampNumber(value, lo, hi, fallback) {
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(hi, Math.max(lo, n));
}

function normalizeTypography(input) {
	const src = typeof input === "object" && input !== null ? input : {};
	const preset = TYPO_PRESETS.includes(String(src.preset)) ? String(src.preset) : TYPO_DEFAULTS.preset;
	return {
		preset,
		lines: Math.round(clampNumber(src.lines, 6, 40, TYPO_DEFAULTS.lines)),
		chars: Math.round(clampNumber(src.chars, 16, 60, TYPO_DEFAULTS.chars)),
		lineHeight: Number(clampNumber(src.lineHeight, 1.2, 2.6, TYPO_DEFAULTS.lineHeight).toFixed(2)),
		font: TYPO_FONTS.includes(String(src.font)) ? String(src.font) : TYPO_DEFAULTS.font,
		indent: src.indent === undefined ? TYPO_DEFAULTS.indent : Boolean(src.indent),
		justify: src.justify === undefined ? TYPO_DEFAULTS.justify : Boolean(src.justify),
		theme: TYPO_THEMES.includes(String(src.theme)) ? String(src.theme) : TYPO_DEFAULTS.theme,
	};
}

function readTypography(config) {
	return normalizeTypography(config?.typography);
}

// ---------------------------------------------------------------------------
// Reading progress and per-book typography overrides.
//   progress:        { [bookId]: { chapter, page, ratio, updatedAt } }
//   bookTypography:  { [bookId]: typography }
// Kept in config.json so a restart resumes exactly where the reader stopped.
// ---------------------------------------------------------------------------

function normalizeProgress(input) {
	const src = typeof input === "object" && input !== null ? input : {};
	const chapter = Math.round(clampNumber(src.chapter, -1, 100000, -1));
	const page = Math.round(clampNumber(src.page, 0, 100000, 0));
	const ratio = Number(clampNumber(src.ratio, 0, 1, 0).toFixed(4));
	return { chapter, page, ratio, updatedAt: Date.now() };
}

function readProgress(config, id) {
	const map = config?.progress && typeof config.progress === "object" ? config.progress : {};
	const entry = map[id];
	if (!entry || typeof entry !== "object") return null;
	return normalizeProgress({ ...entry, updatedAt: entry.updatedAt });
}

function readBookTypography(config, id) {
	const map = config?.bookTypography && typeof config.bookTypography === "object" ? config.bookTypography : {};
	const entry = map[id];
	return entry && typeof entry === "object" ? normalizeTypography(entry) : null;
}

/** Effective typography for a book: its own override, else the global setting. */
function effectiveTypography(config, id) {
	return readBookTypography(config, id) || readTypography(config);
}

function readConfig() {
	try {
		// Strip a UTF-8 BOM if present: JSON.parse() rejects it, which would
		// silently reset the config (and the library path) to defaults.
		const raw = readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, "");
		const value = JSON.parse(raw);
		return typeof value === "object" && value !== null ? value : {};
	} catch {
		return {};
	}
}

function writeConfig(patch) {
	const merged = { ...readConfig(), ...patch };
	try {
		mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
		writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), "utf8");
	} catch {
		// Config persistence is best-effort.
	}
	return merged;
}

/** Configured library root; "" means the user has not chosen a folder yet. */
function libRoot(config) {
	return String(config?.libraryPath || "");
}

/** True when the library location has been configured. */
function hasLibrary(config) {
	return Boolean(libRoot(config));
}

function normalizeLibPath(input) {
	const raw = String(input ?? "").trim();
	if (!raw) return ""; // empty = clear the configured location
	return path.resolve(raw);
}

/**
 * Guard the library location. A library may contain sub-folders and book
 * files, but pointing it at an unrelated folder (Documents, Desktop, ...)
 * would make "move existing books" relocate foreign files, so refuse that.
 */
function assertLibraryTarget(target, currentRoot) {
	if (!String(target || "").trim()) return ""; // clearing is always allowed
	const t = path.resolve(target);
	if (currentRoot && samePath(t, currentRoot)) return t;
	if (existsSync(t)) {
		let entries = [];
		try {
			entries = readdirSync(t, { withFileTypes: true });
		} catch {
			return t;
		}
		const foreign = entries.filter((e) => e.isFile() && !SUPPORTED.includes(path.extname(e.name).toLowerCase()));
		if (foreign.length) {
			throw new Error("Target folder already contains non-book files; choose an empty or dedicated folder");
		}
	}
	return t;
}

function samePath(a, b) {
	const pa = path.resolve(a);
	const pb = path.resolve(b);
	return process.platform === "win32" ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}

function isInside(child, parent) {
	const c = path.resolve(child);
	const p = path.resolve(parent);
	return c === p || c.startsWith(p + path.sep);
}

/** Move every file from the old library root into a new one, preserving relative folders. */
function moveLibrary(oldRoot, newRoot) {
	const result = { moved: 0, skipped: 0, same: false, error: null };
	if (samePath(oldRoot, newRoot)) {
		result.same = true;
		return result;
	}
	try {
		mkdirSync(newRoot, { recursive: true });
	} catch (e) {
		result.error = "Cannot create target folder: " + String(e?.message || e);
		return result;
	}

	const files = [];
	const walk = (dir) => {
		let entries = [];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (isInside(full, newRoot)) continue; // never walk into the destination if nested
			if (entry.isSymbolicLink()) continue; // never follow links out of the library
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && SUPPORTED.includes(path.extname(entry.name).toLowerCase())) files.push(full);
		}
	};
	walk(oldRoot);

	for (const file of files) {
		const rel = path.relative(oldRoot, file);
		const dest = path.join(newRoot, rel);
		try {
			mkdirSync(path.dirname(dest), { recursive: true });
			if (existsSync(dest)) {
				result.skipped++;
				continue;
			}
			let done = false;
			try {
				renameSync(file, dest);
				done = true;
			} catch {
				// Cross-volume move: fall back to copy + delete.
				try {
					copyFileSync(file, dest);
					done = true;
					try { unlinkSync(file); } catch { /* leave source on failure */ }
				} catch { /* keep original */ }
			}
			if (done) result.moved++;
			else result.skipped++;
		} catch {
			result.skipped++;
		}
	}

	// Prune directories left empty in the old root (never touch the new root).
	if (!isInside(newRoot, oldRoot)) {
		const prune = (dir) => {
			let entries = [];
			try {
				entries = readdirSync(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				if (entry.isDirectory()) prune(path.join(dir, entry.name));
			}
			try {
				if (readdirSync(dir).length === 0 && !samePath(dir, newRoot)) rmdirSync(dir);
			} catch { /* not empty or protected */ }
		};
		prune(oldRoot);
	}
	return result;
}

function findPython(configured) {
	// DSH renamed its runtime from dsh-primary-runtime to dsh-next-primary-runtime.
	// Discover every installed runtime so a version bump never silently falls back
	// to a system "python" that lacks pypdf/ebooklib.
	const runtimeRoot = path.join(homedir(), ".dsh", "dsh-runtimes");
	const runtimePythons = [];
	try {
		for (const dir of readdirSync(runtimeRoot, { withFileTypes: true })) {
			if (!dir.isDirectory()) continue;
			const exe = path.join(runtimeRoot, dir.name, "dependencies", "python", "python.exe");
			if (existsSync(exe)) runtimePythons.push(exe);
		}
	} catch { /* no runtime dir */ }
	const candidates = [
		configured,
		process.env.BOOKS_PYTHON,
		// Prefer the newest runtime name; keep the legacy path for old installs.
		path.join(runtimeRoot, "dsh-next-primary-runtime", "dependencies", "python", "python.exe"),
		path.join(runtimeRoot, "dsh-primary-runtime", "dependencies", "python", "python.exe"),
		...runtimePythons,
		"python",
	].filter((item) => typeof item === "string" && item.length > 0);
	for (const candidate of candidates) {
		if (candidate === "python") continue; // try system python only as a last resort
		if (existsSync(candidate)) return candidate;
	}
	return "python";
}

/** True when the plugin-private Python packages are present. */
function pythonLibsReady() {
	return PY_LIB_MODULES.every((m) => existsSync(path.join(PY_LIB_DIR, m)));
}

/**
 * Install the packages the DSH runtime does not ship into PY_LIB_DIR.
 * `--no-deps` keeps numpy/lxml out of the private folder: PYTHONPATH would
 * otherwise shadow the runtime's own (older, matched) numpy used by pandas.
 */
function installPythonLibs(python) {
	if (pythonLibsReady()) return { ok: true, installed: false };
	mkdirSync(PY_LIB_DIR, { recursive: true });
	const r = spawnSync(python, ["-m", "pip", "install", "--disable-pip-version-check", "--no-warn-script-location", "--no-deps", "--target", PY_LIB_DIR, "pymupdf", "ebooklib"], {
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
		timeout: 300000,
		killSignal: "SIGKILL",
		windowsHide: true,
		env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
	});
	return { ok: pythonLibsReady(), installed: true, error: r.error ? String(r.error) : (r.status === 0 ? "" : (r.stderr || r.stdout || "").slice(0, 300)) };
}

/** Environment for every Python child: private libs first, UTF-8 I/O. */
function pythonEnv() {
	const env = { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };
	const existing = env.PYTHONPATH ? String(env.PYTHONPATH).split(path.delimiter) : [];
	if (existsSync(PY_LIB_DIR) && !existing.includes(PY_LIB_DIR)) env.PYTHONPATH = [PY_LIB_DIR, ...existing].join(path.delimiter);
	return env;
}

// ---------------------------------------------------------------------------
// Read-aloud (TTS).
//
// Synthesis is delegated to edge-tts (github.com/rany2/edge-tts, MIT), which
// speaks through Microsoft Edge's neural voices. It rides on the Python the
// extractor already needs, so no extra runtime is shipped. Audio is cached on
// disk by (text, voice, rate) and the client falls back to the browser's Web
// Speech API whenever the host cannot synthesise.
// ---------------------------------------------------------------------------
const TTS_CACHE_DIR = path.join(homedir(), ".dsh", "books-plugin", "tts-cache");
const TTS_CACHE_LIMIT = 400;
const TTS_MAX_CHARS = 3000;
const TTS_DEFAULT = { voice: "zh-CN-XiaoxiaoNeural", rate: 0, pitch: 0, engine: "auto" };
const TTS_VOICES = [
	{ id: "zh-CN-XiaoxiaoNeural", name: "晓晓", lang: "zh-CN", gender: "女", note: "温暖自然，适合小说" },
	{ id: "zh-CN-XiaoyiNeural", name: "晓伊", lang: "zh-CN", gender: "女", note: "活泼，适合轻松读物" },
	{ id: "zh-CN-YunxiNeural", name: "云希", lang: "zh-CN", gender: "男", note: "清朗，适合叙述" },
	{ id: "zh-CN-YunjianNeural", name: "云健", lang: "zh-CN", gender: "男", note: "浑厚，适合纪实" },
	{ id: "zh-CN-YunyangNeural", name: "云扬", lang: "zh-CN", gender: "男", note: "新闻播报风格" },
	{ id: "zh-CN-liaoning-XiaobeiNeural", name: "晓北", lang: "zh-CN", gender: "女", note: "东北方言" },
	{ id: "zh-CN-shaanxi-XiaoniNeural", name: "晓妮", lang: "zh-CN", gender: "女", note: "陕西方言" },
	{ id: "zh-TW-HsiaoChenNeural", name: "曉臻", lang: "zh-TW", gender: "女", note: "台湾国语" },
	{ id: "en-US-AriaNeural", name: "Aria", lang: "en-US", gender: "女", note: "English" },
	{ id: "en-US-GuyNeural", name: "Guy", lang: "en-US", gender: "男", note: "English" },
];

function normalizeTts(input) {
	const src = typeof input === "object" && input !== null ? input : {};
	const voice = TTS_VOICES.some((v) => v.id === src.voice) ? String(src.voice) : TTS_DEFAULT.voice;
	const engine = ["auto", "host", "browser"].includes(String(src.engine)) ? String(src.engine) : TTS_DEFAULT.engine;
	return {
		voice,
		rate: Math.round(clampNumber(src.rate, -50, 100, TTS_DEFAULT.rate)),
		pitch: Math.round(clampNumber(src.pitch, -50, 50, TTS_DEFAULT.pitch)),
		engine,
	};
}

function readTts(config) {
	return normalizeTts(config?.tts);
}

function ttsRateArg(rate) {
	const n = Math.round(clampNumber(rate, -50, 100, 0));
	return (n >= 0 ? "+" : "") + n + "%";
}

function ttsPitchArg(pitch) {
	const n = Math.round(clampNumber(pitch, -50, 50, 0));
	return (n >= 0 ? "+" : "") + n + "Hz";
}

/** Trim control characters and cap length so one request cannot flood the cache. */
function normalizeTtsText(text) {
	const clean = String(text || "")
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!clean) throw new Error("Empty text");
	return clean.slice(0, TTS_MAX_CHARS);
}

let ttsProbe = { at: 0, ok: false, version: "", python: "" };

/** Whether edge-tts is importable by the Python this plugin already uses. */
function probeTts(config, force) {
	const python = findPython(config?.python);
	if (!force && ttsProbe.python === python && Date.now() - ttsProbe.at < 5 * 60 * 1000) {
		return Promise.resolve(ttsProbe);
	}
	return new Promise((resolve) => {
		let done = false;
		let out = "";
		const finish = (value) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			ttsProbe = { at: Date.now(), python, ...value };
			resolve(ttsProbe);
		};
		const child = spawn(python, ["-c", "import edge_tts,sys;sys.stdout.write(edge_tts.__version__)"], { windowsHide: true });
		const timer = setTimeout(() => {
			try { child.kill(); } catch { /* already gone */ }
			finish({ ok: false, version: "" });
		}, 15000);
		child.stdout.on("data", (chunk) => { out += chunk; });
		child.on("error", () => finish({ ok: false, version: "" }));
		child.on("close", (code) => finish({ ok: code === 0, version: out.trim() }));
	});
}

function pruneTtsCache() {
	let entries = [];
	try {
		entries = readdirSync(TTS_CACHE_DIR)
			.filter((name) => name.endsWith(".mp3"))
			.map((name) => {
				const full = path.join(TTS_CACHE_DIR, name);
				try { return { full, at: statSync(full).mtimeMs }; } catch { return null; }
			})
			.filter(Boolean)
			.sort((a, b) => b.at - a.at);
	} catch {
		return;
	}
	for (const entry of entries.slice(TTS_CACHE_LIMIT)) {
		try { unlinkSync(entry.full); } catch { /* locked */ }
	}
}

/** Spawn edge-tts, wait for the file, and fail loudly with its stderr. */
function runTts(python, args, timeoutMs) {
	return new Promise((resolve, reject) => {
		let stderr = "";
		let done = false;
		const child = spawn(python, args, { windowsHide: true });
		const timer = setTimeout(() => {
			if (done) return;
			done = true;
			try { child.kill(); } catch { /* already gone */ }
			reject(new Error("TTS timed out"));
		}, timeoutMs);
		child.stderr.on("data", (chunk) => { stderr += chunk; });
		child.on("error", (e) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			reject(e);
		});
		child.on("close", (code) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			if (code === 0) resolve();
			else reject(new Error(stderr.trim().slice(-300) || ("edge-tts exited with " + code)));
		});
	});
}

async function synthesizeTts(config, text, voice, rate, pitch) {
	const clean = normalizeTtsText(text);
	const chosen = TTS_VOICES.some((v) => v.id === voice) ? voice : TTS_DEFAULT.voice;
	const key = createHash("sha1").update(chosen + "|" + rate + "|" + pitch + "|" + clean).digest("hex");
	const file = path.join(TTS_CACHE_DIR, key + ".mp3");
	if (existsSync(file)) {
		try {
			if (statSync(file).size > 512) return file;
		} catch { /* rebuild below */ }
	}
	mkdirSync(TTS_CACHE_DIR, { recursive: true });
	const tmp = file + "." + process.pid + "." + Math.random().toString(36).slice(2) + ".tmp";
	const python = findPython(config?.python);
	await runTts(python, [
		"-m", "edge_tts",
		"--voice", chosen,
		"--rate", ttsRateArg(rate),
		"--pitch", ttsPitchArg(pitch),
		"--text", clean,
		"--write-media", tmp,
	], 60000);
	try {
		if (!existsSync(tmp) || statSync(tmp).size <= 512) throw new Error("TTS produced no audio");
		renameSync(tmp, file);
	} catch (e) {
		try { unlinkSync(tmp); } catch { /* nothing to clean */ }
		throw e;
	}
	pruneTtsCache();
	return file;
}


function encodeId(root, absPath) {
	const rel = path.relative(root, absPath).split(path.sep).join("/");
	return Buffer.from(rel, "utf8").toString("base64url");
}

function decodeId(root, id) {
	let rel;
	try {
		rel = Buffer.from(String(id), "base64url").toString("utf8");
	} catch {
		throw new Error("Invalid book id");
	}
	const abs = path.resolve(root, rel);
	const normalizedRoot = path.resolve(root);
	if (abs !== normalizedRoot && !abs.startsWith(normalizedRoot + path.sep)) {
		throw new Error("Book id escapes the library folder");
	}
	return abs;
}

/** Ids hidden via "delete record only" — the file stays on disk but is not shown. */
function hiddenIds(config) {
	const h = config?.hiddenBooks;
	return new Set(Array.isArray(h) ? h.filter((x) => typeof x === "string") : []);
}

function scanLibrary(config) {
	const root = libRoot(config);
	const hidden = hiddenIds(config);
	const books = [];
	if (!existsSync(root)) return books;
	const walk = (dir) => {
		let entries = [];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile() && SUPPORTED.includes(path.extname(entry.name).toLowerCase())) {
				try {
					const st = statSync(full);
					const id = encodeId(root, full);
					if (hidden.has(id)) continue; // record deleted from the shelf; file kept on disk
					books.push({
						id,
						title: path.basename(entry.name, path.extname(entry.name)),
						author: "",
						format: path.extname(entry.name).toLowerCase().slice(1),
						size: st.size,
						modified: st.mtimeMs,
						// Relative folder of this book inside the library ("": root). Used for
						// automatic, path-based categories in the panel.
						folder: path.relative(root, path.dirname(full)).split(path.sep).join("/"),
					});
				} catch {
					// Skip unreadable files.
				}
			}
		}
	};
	walk(root);
	books.sort((a, b) => a.title.localeCompare(b.title, "zh"));
	return books;
}

// ---------------------------------------------------------------------------
// Categories: two sources.
//   1. "folder" categories — derived automatically from the directory layout
//      of the library on disk (every folder that directly or indirectly
//      contains a supported book becomes a category, keyed by its relative
//      path). The user never has to manage these.
//   2. "custom" categories — created/renamed/deleted by the user, stored in
//      config.json as { categories: [{id,name}], bookCategories: {bookId:[catId]} }.
//      A book may belong to several custom categories.
// ---------------------------------------------------------------------------

function readCategories(config) {
	const cats = Array.isArray(config?.categories) ? config.categories : [];
	const map = config?.bookCategories && typeof config.bookCategories === "object" ? config.bookCategories : {};
	return {
		categories: cats.filter((c) => c && typeof c.id === "string" && typeof c.name === "string"),
		bookCategories: map,
	};
}

/** Build the folder-based categories from the current library scan. */
function folderCategories(books) {
	const counts = new Map();
	for (const b of books) {
		const folder = String(b.folder || "");
		if (!folder) continue;
		counts.set(folder, (counts.get(folder) || 0) + 1);
	}
	return [...counts.entries()]
		.sort((a, b) => a[0].localeCompare(b[0], "zh"))
		.map(([id, count]) => ({ id: "folder:" + id, name: id, type: "folder", count }));
}

/** Categories response used by the panel: folder categories + custom categories, with book counts. */
function categoriesResponse(config, scannedBooks) {
	const books = scannedBooks || scanLibrary(config);
	const { categories, bookCategories } = readCategories(config);
	const folders = folderCategories(books);
	const custom = categories.map((c) => {
		let count = 0;
		for (const b of books) {
			const ids = bookCategories[b.id];
			if (Array.isArray(ids) && ids.includes(c.id)) count++;
		}
		return { ...c, type: "custom", count };
	});
	// Assign each book its custom category ids so the panel can filter locally.
	const booksWithCats = books.map((b) => ({
		...b,
		categories: Array.isArray(bookCategories[b.id]) ? bookCategories[b.id] : [],
	}));
	return { ok: true, categories: [...folders, ...custom], books: booksWithCats };
}

const extractCache = new Map();

// Include the extractor's own mtime in the cache key so that editing
// extractor.py automatically invalidates every cached extraction.
function extractorStamp() {
	try { return String(statSync(EXTRACTOR).mtimeMs); } catch { return ""; }
}

function extractBook(config, id) {
	const root = libRoot(config);
	const abs = decodeId(root, id);
	if (!existsSync(abs)) throw new Error("Book file not found");
	let st;
	try {
		st = statSync(abs);
	} catch {
		st = null;
	}
	const cacheKey = abs + "|" + (st ? st.mtimeMs : "") + "|" + extractorStamp();
	// L1: in-memory cache (fastest).
	if (extractCache.has(cacheKey)) return extractCache.get(cacheKey);
	// L2: persistent disk cache — survives Host reloads and app restarts, so a
	// book is only ever run through Python once until the file/extractor changes.
	const digest = createHash("sha256").update(cacheKey).digest("hex").slice(0, 32);
	const cacheFile = path.join(EXTRACT_CACHE_DIR, digest.slice(0, 2), digest + ".json");
	if (existsSync(cacheFile)) {
		try {
			const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
			// A previous run may have cached a failed extraction (e.g. the host
			// swapped Python runtimes and pypdf/ebooklib were missing). Never
			// serve that as the final answer — re-extract with the current Python.
			const failed = !cached.chapters || cached.chapters.length === 0
				&& /Extraction failed|ModuleNotFoundError|No module named/i.test(String(cached.warning || ""));
			if (failed) {
				try { unlinkSync(cacheFile); } catch { /* best effort */ }
			} else {
				cached.id = id;
				extractCache.set(cacheKey, cached);
				return cached;
			}
		} catch { /* corrupt cache file — fall through to re-extract */ }
	}

	const python = findPython(config.python);
	if (!pythonLibsReady()) installPythonLibs(python);
	const r = spawnSync(python, ["-u", EXTRACTOR, abs], {
		encoding: "utf8",
		maxBuffer: 128 * 1024 * 1024,
		timeout: 120000,
		killSignal: "SIGKILL",
		windowsHide: true,
		env: pythonEnv(),
	});
	if (r.error) throw r.error;
	let result;
	try {
		result = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() || "{}");
	} catch {
		throw new Error("Extractor returned invalid JSON: " + (r.stderr || r.stdout || "").slice(0, 500));
	}
	if (r.status !== 0 && !result.title && !result.chapters) {
		throw new Error("Extractor failed: " + (r.stderr || "").slice(0, 500));
	}
	result.id = id;
	extractCache.set(cacheKey, result);
	// Keep the in-memory layer bounded; the disk cache is the durable one.
	if (extractCache.size > 24) extractCache.delete(extractCache.keys().next().value);
	try {
		mkdirSync(path.dirname(cacheFile), { recursive: true });
		writeFileSync(cacheFile, JSON.stringify(result), "utf8");
	} catch { /* disk cache is best-effort */ }
	return result;
}

/**
 * Full-text search inside one book. Works off the cached extraction, so a book
 * is never re-parsed just to look for a word. Returns at most `limit` hits,
 * each carrying its chapter index (so the panel can jump there) plus a short
 * context snippet.
 */
function searchBook(book, query, limit) {
	const needle = String(query || "").toLowerCase();
	const chapters = Array.isArray(book?.chapters) ? book.chapters : [];
	const matches = [];
	for (let ci = 0; ci < chapters.length && matches.length < limit; ci++) {
		const text = String(chapters[ci]?.text || "");
		if (!text) continue;
		const lower = text.toLowerCase();
		let at = lower.indexOf(needle);
		while (at >= 0 && matches.length < limit) {
			const from = Math.max(0, at - 24);
			const to = Math.min(text.length, at + needle.length + 36);
			matches.push({
				chapter: ci,
				heading: String(chapters[ci]?.heading || ""),
				offset: at,
				snippet: (from > 0 ? "…" : "") + text.slice(from, to).replace(/\s+/g, " ").trim() + (to < text.length ? "…" : ""),
			});
			at = lower.indexOf(needle, at + needle.length);
		}
	}
	return { ok: true, query, total: matches.length, truncated: matches.length >= limit, matches };
}

/** Render one page of a (scanned) PDF to a cached PNG; return the file path. */
function renderPage(config, id, pageNo, zoom) {
	const root = libRoot(config);
	const abs = decodeId(root, id);
	if (!existsSync(abs)) throw new Error("Book file not found");
	if (path.extname(abs).toLowerCase() !== ".pdf") throw new Error("Page rendering is only available for PDFs");
	let st;
	try { st = statSync(abs); } catch { st = null; }
	let p = Number(pageNo);
	if (!Number.isFinite(p) || p < 0) p = 0;
	p = Math.floor(p);
	let z = Number(zoom);
	if (!Number.isFinite(z) || z <= 0) z = 1.4;
	z = Math.min(4, Math.max(0.4, z));
	const stamp = extractorStamp();
	const key = abs + "|" + (st ? st.mtimeMs : "") + "|" + stamp + "|" + p + "|" + z;
	const digest = createHash("sha256").update(key).digest("hex").slice(0, 32);
	const outDir = path.join(PAGE_CACHE, digest.slice(0, 2));
	const out = path.join(outDir, digest + ".png");
	if (existsSync(out)) return out;
	const python = findPython(config.python);
	if (!pythonLibsReady()) installPythonLibs(python);
	const r = spawnSync(python, ["-u", RENDERER, abs, String(p), out, String(z)], {
		encoding: "utf8",
		maxBuffer: 16 * 1024 * 1024,
		timeout: 60000,
		killSignal: "SIGKILL",
		windowsHide: true,
		env: pythonEnv(),
	});
	if (r.error) throw r.error;
	if (!existsSync(out)) throw new Error("Page render failed: " + (r.stderr || r.stdout || "").slice(0, 300));
	return out;
}

function importPaths(state, paths) {
	const config = state.getConfig();
	if (!hasLibrary(config)) throw new Error("Library location is not configured; choose a library folder in the Books panel first");
	const root = libRoot(config);
	mkdirSync(root, { recursive: true });
	const added = [];
	const failed = [];
	const unhide = new Set();
	for (const raw of paths) {
		const src = String(raw || "").trim();
		if (!src) continue;
		try {
			const abs = path.resolve(src);
			if (!existsSync(abs)) {
				failed.push({ path: src, error: "Not a file" });
				continue;
			}
			const srcStat = statSync(abs);
			if (!srcStat.isFile()) {
				failed.push({ path: src, error: "Not a file" });
				continue;
			}
			if (srcStat.size > MAX_IMPORT_BYTES) {
				failed.push({ path: src, error: "File too large" });
				continue;
			}
			if (!SUPPORTED.includes(path.extname(abs).toLowerCase())) {
				failed.push({ path: src, error: "Unsupported format" });
				continue;
			}
			const dest = path.join(root, path.basename(abs));
			copyFileSync(abs, dest);
			added.push(path.basename(abs));
			unhide.add(encodeId(root, dest));
		} catch (e) {
			failed.push({ path: src, error: String(e?.message || e) });
		}
	}
	// Re-importing a previously hidden book makes it visible again.
	if (unhide.size) {
		const h = hiddenIds(config);
		for (const id of unhide) h.delete(id);
		state.applyConfig({ hiddenBooks: [...h] }, false);
	}
	return { added, failed, books: scanLibrary(state.getConfig()) };
}

/**
 * Delete a book from the shelf.
 *   mode = "record" — hide it from the library by id; the file on disk is kept.
 *   mode = "file"   — also delete the physical file (and prune empty folders).
 * Both modes also clear the book's category assignments and image/extract caches.
 */
function deleteBook(state, id, mode) {
	const conf = state.getConfig();
	const root = libRoot(conf);
	const bookId = String(id || "");
	if (!bookId) throw new Error("A book id is required");
	const abs = decodeId(root, bookId);
	// Reject ids that do not point at a real file inside the library: otherwise a stale
	// or forged id would silently pile up entries in hiddenBooks and never hide anything.
	if (!existsSync(abs) || !isInside(abs, root) || samePath(abs, root)) {
		throw new Error("Book file not found");
	}
	const hidden = hiddenIds(conf);
	const nextHidden = new Set(hidden);
	nextHidden.add(bookId);

	if (mode === "file") {
		unlinkSync(abs);
		// Prune empty parent folders up to (but not including) the library root.
		let dir = path.dirname(abs);
		while (isInside(dir, root) && !samePath(dir, root)) {
			try {
				if (readdirSync(dir).length > 0) break;
				rmdirSync(dir);
			} catch { break; }
			dir = path.dirname(dir);
		}
	}

	// Clear category assignments for this book.
	const { categories, bookCategories } = readCategories(conf);
	const nextMap = { ...bookCategories };
	delete nextMap[bookId];

	state.applyConfig({ hiddenBooks: [...nextHidden], bookCategories: nextMap }, false);
	const updated = state.getConfig();
	return { ok: true, mode, deletedFileName: path.basename(abs), fileGone: !existsSync(abs), books: scanLibrary(updated) };
}

/** Mutate custom categories in config; returns the updated categories view. */
function mutateCategories(state, action, payload) {
	const conf = state.getConfig();
	const { categories, bookCategories } = readCategories(conf);
	const nextCats = categories.map((c) => ({ ...c }));
	const nextMap = { ...bookCategories };

	if (action === "create") {
		const name = String(payload?.name || "").trim();
		if (!name) throw new Error("Category name is required");
		if (nextCats.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
			throw new Error("A category with that name already exists");
		}
		const id = "custom:" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
		nextCats.push({ id, name });
	} else if (action === "rename") {
		const id = String(payload?.id || "");
		const name = String(payload?.name || "").trim();
		if (!name) throw new Error("Category name is required");
		const cat = nextCats.find((c) => c.id === id);
		if (!cat) throw new Error("Category not found");
		if (nextCats.some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) {
			throw new Error("A category with that name already exists");
		}
		cat.name = name;
	} else if (action === "delete") {
		const id = String(payload?.id || "");
		if (!nextCats.some((c) => c.id === id)) throw new Error("Category not found");
		const idx = nextCats.findIndex((c) => c.id === id);
		if (idx >= 0) nextCats.splice(idx, 1);
		for (const key of Object.keys(nextMap)) {
			if (Array.isArray(nextMap[key])) nextMap[key] = nextMap[key].filter((x) => x !== id);
		}
	} else if (action === "assign") {
		const bookId = String(payload?.bookId || "");
		const ids = Array.isArray(payload?.categories) ? payload.categories.filter((x) => typeof x === "string" && x.startsWith("custom:")) : [];
		if (!bookId) throw new Error("bookId is required");
		// Only allow ids that still exist, so deleted categories never linger.
		const valid = new Set(nextCats.map((c) => c.id));
		nextMap[bookId] = ids.filter((x) => valid.has(x));
	} else {
		throw new Error("Unknown category action: " + action);
	}

	state.applyConfig({ categories: nextCats, bookCategories: nextMap }, false);
	return categoriesResponse(state.getConfig());
}

function jsonResponse(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
	});
}

// js/hn adapters return { total, list } while the panel reads { ok, total, books }.
function normList(r) {
	return { ok: true, total: Number(r && r.total) || 0, books: (r && (r.books || r.list)) || [] };
}

/**
 * Reject cross-site writes. Browsers hide responses from CSRF, but a plain
 * multipart/form-data POST is a "simple request" and still reaches the host,
 * so origin/site checks are the only thing standing between a random page and
 * the library folder. Desktop shells (app://, file://) are allowed through;
 * only HTTP(S) origins can be cross-site here.
 */
function allowedOrigin(request) {
	const origin = request.headers.get("origin");
	if (origin) {
		try {
			const o = new URL(origin);
			if (o.protocol !== "http:" && o.protocol !== "https:") return true;
			// dsh 0.2.2 bridges /api onto an internal pseudo-host ("dsh.internal"),
			// so request.url no longer carries the public host:port. Compare the
			// origin against the real Host header instead; if it is missing, fall
			// back to Sec-Fetch-Site and fail closed.
			const host = request.headers.get("host");
			if (host) return o.host === host;
			const site = request.headers.get("sec-fetch-site");
			return site === "same-origin" || site === "same-site" || site === "none";
		} catch {
			return true;
		}
	}
	const site = request.headers.get("sec-fetch-site");
	if (site && site !== "same-origin" && site !== "same-site" && site !== "none") return false;
	return true;
}

async function handleApi(request, state) {
	const url = new URL(request.url);
	const p = url.pathname;
	const method = request.method;
	const config = state.getConfig();

	if (p === "/api/books/bootstrap" && method === "GET") {
		// One scan, one round-trip: everything the panel needs on initial load.
		const books = scanLibrary(config);
		const view = categoriesResponse(config, books);
		return jsonResponse({
			ok: true,
			libraryPath: libRoot(config),
			libraryConfigured: hasLibrary(config),
			// Attach the saved reading position so the shelf can show progress
			// badges without a second request.
			books: view.books.map((b) => ({
				...b,
				progress: readProgress(config, b.id),
				hasTypography: Boolean(config?.bookTypography && config.bookTypography[b.id]),
			})),
			categories: view.categories,
			typography: readTypography(config),
			tts: readTts(config),
		});
	}
	if (p === "/api/books/status" && method === "GET") {
		return jsonResponse({
			ok: true, libraryPath: libRoot(config),
			libraryConfigured: hasLibrary(config),
			python: findPython(config.python), books: scanLibrary(config).length,
		});
	}
	if (p === "/api/books/tts/voices" && method === "GET") {
		const probe = await probeTts(config);
		return jsonResponse({
			ok: true,
			available: probe.ok,
			engine: "edge-tts",
			version: probe.version,
			voices: TTS_VOICES,
			defaults: readTts(config),
		});
	}
	if (p === "/api/books/tts" && (method === "GET" || method === "POST")) {
		if (method === "POST" && !allowedOrigin(request)) return jsonResponse({ ok: false, error: "Cross-origin request rejected" }, 403);
		let text = "";
		let voice = "";
		let rate = 0;
		let pitch = 0;
		if (method === "POST") {
			try {
				const body = await request.json();
				text = String(body?.text || "");
				voice = String(body?.voice || "");
				rate = body?.rate ?? 0;
				pitch = body?.pitch ?? 0;
			} catch {
				return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
			}
		} else {
			text = url.searchParams.get("text") || "";
			voice = url.searchParams.get("voice") || "";
			rate = url.searchParams.get("rate") ?? 0;
			pitch = url.searchParams.get("pitch") ?? 0;
		}
		if (!text.trim()) return jsonResponse({ ok: false, error: "Empty text" }, 400);
		if (text.length > TTS_MAX_CHARS) return jsonResponse({ ok: false, error: "Text too long" }, 413);
		const probe = await probeTts(config);
		if (!probe.ok) {
			return jsonResponse({ ok: false, error: "edge-tts is not installed for this Python", fallback: "browser" }, 501);
		}
		try {
			const file = await synthesizeTts(config, text, voice, rate, pitch);
			const bytes = readFileSync(file);
			return new Response(bytes, {
				status: 200,
				headers: {
					"content-type": "audio/mpeg",
					"cache-control": "private, max-age=86400",
					"content-length": String(bytes.length),
				},
			});
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 500);
		}
	}
	if (p === "/api/books/list" && method === "GET") {
		return jsonResponse({ ok: true, books: scanLibrary(config), libraryPath: libRoot(config), libraryConfigured: hasLibrary(config) });
	}
	if (p === "/api/books/read" && method === "GET") {
		const id = url.searchParams.get("id") || "";
		try {
			// The saved position and the book's effective typography travel with
			// the text so opening a book resumes exactly where it stopped.
			return jsonResponse({
				ok: true,
				book: extractBook(config, id),
				progress: readProgress(config, id),
				typography: effectiveTypography(config, id),
			});
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
		}
	}
	if (p === "/api/books/progress" && method === "POST") {
		if (!allowedOrigin(request)) return jsonResponse({ ok: false, error: "Cross-origin request rejected" }, 403);
		let body;
		try {
			body = await request.json();
		} catch {
			return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
		}
		const id = String(body?.id || "");
		try {
			decodeId(libRoot(config), id); // reject ids that do not resolve to a file
		} catch {
			return jsonResponse({ ok: false, error: "Book file not found" }, 400);
		}
		const entry = normalizeProgress(body);
		const map = { ...(config.progress && typeof config.progress === "object" ? config.progress : {}) };
		map[id] = entry;
		// Bound the progress table: drop the oldest entries once it grows.
		const keys = Object.keys(map);
		if (keys.length > 2000) {
			keys.sort((a, b) => Number(map[a]?.updatedAt || 0) - Number(map[b]?.updatedAt || 0));
			for (const k of keys.slice(0, keys.length - 2000)) delete map[k];
		}
		state.applyConfig({ progress: map }, false);
		return jsonResponse({ ok: true, progress: entry });
	}
	if (p === "/api/books/search" && method === "GET") {
		const id = url.searchParams.get("id") || "";
		const q = (url.searchParams.get("q") || "").trim();
		const limit = Math.round(clampNumber(url.searchParams.get("limit"), 1, 200, 60));
		if (!q) return jsonResponse({ ok: false, error: "Empty query" }, 400);
		try {
			return jsonResponse(searchBook(extractBook(config, id), q, limit));
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
		}
	}
	if (p === "/api/books/page" && method === "GET") {
		const id = url.searchParams.get("id") || "";
		const pageNo = url.searchParams.get("page") || "0";
		const zoom = url.searchParams.get("zoom") || "1.4";
		try {
			const png = renderPage(config, id, pageNo, zoom);
			const bytes = readFileSync(png);
			return new Response(bytes, {
				status: 200,
				headers: {
					"content-type": "image/png",
					"cache-control": "public, max-age=86400",
					"content-length": String(bytes.length),
				},
			});
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
		}
	}
	if (p === "/api/books/categories" && method === "GET") {
		return jsonResponse(categoriesResponse(config));
	}
	if (p === "/api/books/categories" && method === "POST") {
		if (!allowedOrigin(request)) return jsonResponse({ ok: false, error: "Cross-origin request rejected" }, 403);
		let body;
		try {
			body = await request.json();
		} catch {
			return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
		}
		try {
			return jsonResponse(mutateCategories(state, String(body?.action || ""), body));
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
		}
	}
	if (p === "/api/books/config" && method === "GET") {
		return jsonResponse({
			ok: true, libraryPath: libRoot(config),
			libraryConfigured: hasLibrary(config),
			typography: readTypography(config),
		});
	}
	if (p === "/api/books/config" && method === "POST") {
		if (!allowedOrigin(request)) return jsonResponse({ ok: false, error: "Cross-origin request rejected" }, 403);
		let body;
		try {
			body = await request.json();
		} catch {
			return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
		}
		// Typography and library location are saved independently: the panel
		// posts {typography} while changing layout, and {libraryPath} or
		// {reset} while changing where books live.
		if (body?.typography) {
			state.applyConfig({ typography: normalizeTypography(body.typography) }, false);
		}
		if (body?.tts) {
			state.applyConfig({ tts: normalizeTts(body.tts) }, false);
		}
		if (body?.bookTypography && typeof body.bookTypography === "object") {
			// Per-book overrides, e.g. { bookTypography: { <id>: typography } }.
			const cur = state.getConfig();
			const map = cur.bookTypography && typeof cur.bookTypography === "object" ? { ...cur.bookTypography } : {};
			// Cap the override table so a caller cannot grow config.json without bound.
			for (const [bid, value] of Object.entries(body.bookTypography).slice(0, 500)) {
				if (value === null) delete map[bid];
				else map[bid] = normalizeTypography(value);
			}
			state.applyConfig({ bookTypography: map }, false);
		}
		let moveResult = null;
		if (body?.reset || Object.prototype.hasOwnProperty.call(body || {}, "libraryPath")) {
			try {
				// {reset:true} and {libraryPath:""} both clear the location; the
				// library then returns to the "not configured" state.
				const target = body?.reset ? "" : normalizeLibPath(body?.libraryPath);
				const move = body?.move !== false;
				moveResult = state.applyConfig({ libraryPath: target }, move);
			} catch (e) {
				return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
			}
		}
		const updated = state.getConfig();
		return jsonResponse({
			ok: true, libraryPath: libRoot(updated),
			libraryConfigured: hasLibrary(updated),
			books: moveResult ? scanLibrary(updated) : undefined,
			move: moveResult,
			typography: readTypography(updated),
			tts: readTts(updated),
		});
	}
	if (p === "/api/books/import" && method === "POST") {
		if (!allowedOrigin(request)) return jsonResponse({ ok: false, error: "Cross-origin request rejected" }, 403);
		const contentType = request.headers.get("content-type") || "";
		try {
			if (contentType.includes("application/json")) {
				const body = await request.json();
				const paths = Array.isArray(body?.paths) ? body.paths : (body?.path ? [body.path] : []);
				return jsonResponse({ ok: true, ...importPaths(state, paths) });
			}
			const form = await request.formData();
			if (!hasLibrary(config)) return jsonResponse({ ok: false, error: "Library location is not configured; choose a library folder in the Books panel first" }, 400);
			const root = libRoot(config);
			mkdirSync(root, { recursive: true });
			const added = [];
			const failed = [];
			const unhide = new Set();
			let totalBytes = 0;
			let fileCount = 0;
			for (const [name, value] of form.entries()) {
				if (typeof value === "string") continue;
				fileCount += 1;
				if (fileCount > MAX_UPLOAD_FILES) {
					failed.push({ path: name, error: "Too many files" });
					break;
				}
				const declared = Number(value.size || 0);
				if (declared > MAX_IMPORT_BYTES) {
					failed.push({ path: name, error: "File too large" });
					continue;
				}
				totalBytes += declared;
				if (totalBytes > MAX_IMPORT_BYTES * 2) {
					failed.push({ path: name, error: "Upload quota exceeded" });
					break;
				}
				try {
					const buf = Buffer.from(await value.arrayBuffer());
					const fileName = path.basename(value.name || name || "book.bin");
					if (!SUPPORTED.includes(path.extname(fileName).toLowerCase())) {
						failed.push({ path: fileName, error: "Unsupported format" });
						continue;
					}
					writeFileSync(path.join(root, fileName), buf);
					added.push(fileName);
					unhide.add(encodeId(root, path.join(root, fileName)));
				} catch (e) {
					failed.push({ path: name, error: String(e?.message || e) });
				}
			}
			if (unhide.size) {
				const h = hiddenIds(config);
				for (const id of unhide) h.delete(id);
				state.applyConfig({ hiddenBooks: [...h] }, false);
			}
			return jsonResponse({ ok: true, added, failed, books: scanLibrary(state.getConfig()) });
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
		}
	}
	if (p === "/api/books/delete" && method === "POST") {
		if (!allowedOrigin(request)) return jsonResponse({ ok: false, error: "Cross-origin request rejected" }, 403);
		let body;
		try {
			body = await request.json();
		} catch {
			return jsonResponse({ ok: false, error: "Invalid JSON" }, 400);
		}
		try {
			const mode = body?.mode === "file" ? "file" : "record";
			return jsonResponse(deleteBook(state, String(body?.id || ""), mode));
		} catch (e) {
			return jsonResponse({ ok: false, error: String(e?.message || e) }, 400);
		}
	}
	// ---- Library source index (public libraries open/public-domain collections) ----
	// Read-only: lists sources from the dsh-library-sources weekly index. The UI
	// uses this to offer a multi-library switcher; adapters are added over time.
	if (p === "/api/books/sources" && method === "GET") {
		try {
			const force = url.searchParams.get("force") === "1";
			return jsonResponse(await sources.librarySources(force));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	// ---- National Library of China (public-domain Republican gazetteers) ----
	// These are read-only browsing proxies. Nothing is written to the local shelf.
	if (p === "/api/books/nlc/catalog" && method === "GET") {
		try {
			return jsonResponse(await nlc.nlcCatalog(url.searchParams.get("page") || 1, url.searchParams.get("rows") || 20));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/nlc/search" && method === "GET") {
		try {
			return jsonResponse(await nlc.nlcSearch(url.searchParams.get("q") || "", url.searchParams.get("page") || 1, url.searchParams.get("rows") || 30));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/nlc/meta" && method === "GET") {
		try {
			return jsonResponse(await nlc.nlcBookMeta(url.searchParams.get("sourceId") || "", url.searchParams.get("volume") || "001"));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/nlc/page" && method === "GET") {
		try {
			return jsonResponse(await nlc.nlcPage(
				url.searchParams.get("sourceId") || "", url.searchParams.get("volume") || "001",
				url.searchParams.get("page") || 1,
			));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/nlc/image" && method === "GET") {
		try {
			const bytes = await nlc.nlcImage(url.searchParams.get("file") || "");
			return new Response(bytes, {
				status: 200,
				headers: {
					"content-type": "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	// ---- Guangdong provincial library (open OCR text of 广东通志) ----
	// Read-only, text-only browsing. Nothing is written to the local shelf.
	if (p === "/api/books/gd/catalog" && method === "GET") {
		try {
			return jsonResponse(await gd.gdCatalog(url.searchParams.get("page") || 1, url.searchParams.get("rows") || 100));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gd/search" && method === "GET") {
		try {
			return jsonResponse(await gd.gdSearch(url.searchParams.get("q") || "", url.searchParams.get("page") || 1, url.searchParams.get("rows") || 100));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gd/meta" && method === "GET") {
		try {
			return jsonResponse(await gd.gdBookMeta(url.searchParams.get("treeId") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gd/page" && method === "GET") {
		try {
			return jsonResponse(await gd.gdPage(
				url.searchParams.get("treeId") || "", url.searchParams.get("page") || 1,
			));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sx/catalog" && method === "GET") {
		try {
			return jsonResponse(await sx.sxCatalog(url.searchParams.get("page") || 1, url.searchParams.get("rows") || 100));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sx/search" && method === "GET") {
		try {
			return jsonResponse(await sx.sxSearch(url.searchParams.get("q") || "", url.searchParams.get("page") || 1, url.searchParams.get("rows") || 100));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sx/meta" && method === "GET") {
		try {
			return jsonResponse(await sx.sxBookMeta(url.searchParams.get("wholeId") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sx/page" && method === "GET") {
		try {
			return jsonResponse(await sx.sxPage(
				url.searchParams.get("wholeId") || "", url.searchParams.get("volumeId") || "",
				url.searchParams.get("page") || 1,
			));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sx/image" && method === "GET") {
		try {
			const bytes = await sx.sxImage(url.searchParams.get("file") || "");
			return new Response(bytes, {
				status: 200,
				headers: {
					"content-type": "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/js/catalog" && method === "GET") {
		try {
			return jsonResponse(normList(await js.jsCatalog(url.searchParams.get("page") || 1, url.searchParams.get("rows") || 15)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/js/search" && method === "GET") {
		try {
			return jsonResponse(normList(await js.jsSearch(url.searchParams.get("q") || "", url.searchParams.get("page") || 1, url.searchParams.get("rows") || 30)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/js/meta" && method === "GET") {
		try {
			return jsonResponse(await js.jsBookMeta(url.searchParams.get("id") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/js/page" && method === "GET") {
		try {
			return jsonResponse(await js.jsPage(url.searchParams.get("id") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/js/image" && method === "GET") {
		try {
			const bytes = await js.jsImage(url.searchParams.get("file") || "");
			return new Response(bytes, {
				status: 200,
				headers: {
					"content-type": "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hn/catalog" && method === "GET") {
		try {
			return jsonResponse(normList(await hn.hnCatalog(url.searchParams.get("page") || 1, url.searchParams.get("rows") || 50)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hn/search" && method === "GET") {
		try {
			return jsonResponse(normList(await hn.hnSearch(url.searchParams.get("q") || "", url.searchParams.get("page") || 1, url.searchParams.get("rows") || 50)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hn/meta" && method === "GET") {
		try {
			return jsonResponse(await hn.hnBookMeta(url.searchParams.get("id") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hn/page" && method === "GET") {
		try {
			return jsonResponse(await hn.hnPage(url.searchParams.get("id") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hn/image" && method === "GET") {
		try {
			const bytes = await hn.hnImage(url.searchParams.get("id") || "", url.searchParams.get("page") || 1);
			return new Response(bytes, {
				status: 200,
				headers: {
					"content-type": "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/bt/catalog" && method === "GET") {
		try {
			return jsonResponse(await bt.btCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "50", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/bt/search" && method === "GET") {
		try {
			return jsonResponse(await bt.btSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "50", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/bt/meta" && method === "GET") {
		try {
			return jsonResponse(await bt.btBookMeta(url.searchParams.get("chapterId") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/bt/page" && method === "GET") {
		try {
			return jsonResponse(await bt.btPage(url.searchParams.get("chapterId") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/bt/image" && method === "GET") {
		try {
			const r = await bt.btImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/qh/catalog" && method === "GET") {
		try {
			return jsonResponse(await qh.qhCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "50", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/qh/search" && method === "GET") {
		try {
			return jsonResponse(await qh.qhSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "50", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/qh/meta" && method === "GET") {
		try {
			return jsonResponse(await qh.qhBookMeta(url.searchParams.get("bookId") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/qh/page" && method === "GET") {
		try {
			return jsonResponse(await qh.qhPage(url.searchParams.get("bookId") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/qh/image" && method === "GET") {
		try {
			const r = await qh.qhImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gj/catalog" && method === "GET") {
		try {
			return jsonResponse(await gj.gjCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gj/search" && method === "GET") {
		try {
			return jsonResponse(await gj.gjSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gj/meta" && method === "GET") {
		try {
			return jsonResponse(await gj.gjBookMeta(url.searchParams.get("fid") || "", url.searchParams.get("volume") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gj/page" && method === "GET") {
		try {
			return jsonResponse(await gj.gjPage(url.searchParams.get("fid") || "", url.searchParams.get("page") || 1, url.searchParams.get("volume") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gj/image" && method === "GET") {
		try {
			const r = await gj.gjImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hb/catalog" && method === "GET") {
		try {
			return jsonResponse(await hb.hbCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "100", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hb/search" && method === "GET") {
		try {
			return jsonResponse(await hb.hbSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "40", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hb/meta" && method === "GET") {
		try {
			return jsonResponse(await hb.hbBookMeta(url.searchParams.get("detail") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hb/page" && method === "GET") {
		try {
			return jsonResponse(await hb.hbPage(url.searchParams.get("detail") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/hb/image" && method === "GET") {
		try {
			const r = await hb.hbImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/png",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gs/catalog" && method === "GET") {
		try {
			return jsonResponse(await gs.gsCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "100", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gs/search" && method === "GET") {
		try {
			return jsonResponse(await gs.gsSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "40", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gs/meta" && method === "GET") {
		try {
			return jsonResponse(await gs.gsBookMeta(url.searchParams.get("kind") || "", url.searchParams.get("id") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gs/page" && method === "GET") {
		try {
			return jsonResponse(await gs.gsPage(url.searchParams.get("kind") || "", url.searchParams.get("id") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gs/image" && method === "GET") {
		try {
			const r = await gs.gsImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/tyg/catalog" && method === "GET") {
		try {
			return jsonResponse(await tyg.tygCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/tyg/search" && method === "GET") {
		try {
			return jsonResponse(await tyg.tygSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/tyg/meta" && method === "GET") {
		try {
			return jsonResponse(await tyg.tygBookMeta(url.searchParams.get("catalogId") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/tyg/page" && method === "GET") {
		try {
			return jsonResponse(await tyg.tygPage(url.searchParams.get("catalogId") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/tyg/image" && method === "GET") {
		try {
			const r = await tyg.tygImage(url.searchParams.get("file") || "", findPython(config.python));
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sm/catalog" && method === "GET") {
		try {
			return jsonResponse(await sm.smCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sm/search" && method === "GET") {
		try {
			return jsonResponse(await sm.smSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sm/meta" && method === "GET") {
		try {
			return jsonResponse(await sm.smBookMeta(url.searchParams.get("code") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sm/page" && method === "GET") {
		try {
			return jsonResponse(await sm.smPage(url.searchParams.get("code") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/sm/image" && method === "GET") {
		try {
			const r = await sm.smImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gg/catalog" && method === "GET") {
		try {
			return jsonResponse(await gg.ggCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gg/search" && method === "GET") {
		try {
			return jsonResponse(await gg.ggSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gg/meta" && method === "GET") {
		try {
			return jsonResponse(await gg.ggBookMeta(url.searchParams.get("id") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gg/page" && method === "GET") {
		try {
			return jsonResponse(await gg.ggPage(url.searchParams.get("id") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/gg/image" && method === "GET") {
		try {
			const r = await gg.ggImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/szm/catalog" && method === "GET") {
		try {
			return jsonResponse(await szm.szmCatalog(parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/szm/search" && method === "GET") {
		try {
			return jsonResponse(await szm.szmSearch(url.searchParams.get("q") || "", parseInt(url.searchParams.get("page") || "1", 10), parseInt(url.searchParams.get("rows") || "30", 10)));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/szm/meta" && method === "GET") {
		try {
			return jsonResponse(await szm.szmBookMeta(url.searchParams.get("id") || ""));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/szm/page" && method === "GET") {
		try {
			return jsonResponse(await szm.szmPage(url.searchParams.get("id") || "", url.searchParams.get("page") || 1));
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	if (p === "/api/books/szm/image" && method === "GET") {
		try {
			const r = await szm.szmImage(url.searchParams.get("file") || "");
			if (!r.ok) return jsonResponse({ ok: false, error: r.error }, 400);
			return new Response(r.bytes, {
				status: 200,
				headers: {
					"content-type": r.type || "image/jpeg",
					"cache-control": "public, max-age=86400",
					"content-length": String(r.bytes.length),
				},
			});
		} catch (e) { return jsonResponse({ ok: false, error: String(e?.message || e) }, 400); }
	}
	return jsonResponse({ ok: false, error: "Unknown route" }, 404);
}

const TOOL_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		action: { type: "string", enum: ["list", "read", "add", "setpath", "delete"], description: "list: show library books and current location; read: extract a book's text; add: copy local file paths into the library; setpath: change the library location (optionally moving existing books); delete: remove a book from the shelf (mode=record hides it, mode=file also deletes the local file)." },
		id: { type: "string", description: "Book id from list (required for read/delete)." },
		paths: { type: "array", items: { type: "string" }, description: "Local file paths to import (required for add)." },
		chapter: { type: "integer", description: "Optional 1-based chapter index for read; omit to read all." },
		path: { type: "string", description: "New library folder path (required for setpath; an empty string clears the configured location)." },
		move: { type: "boolean", description: "For setpath: move existing files into the new folder (default true)." },
		mode: { type: "string", enum: ["record", "file"], description: "For delete: record hides the shelf entry (keeps the file); file also deletes the local file (default record)." },
	},
	required: ["action"],
};

const TOOL_OUTPUT = {
	schema: {
		type: "object",
		additionalProperties: false,
		properties: {
			ok: { type: "boolean" },
			text: { type: "string" },
		},
		required: ["ok", "text"],
	},
	render: (_args, value) => [{ type: "text", text: String(value?.text || "") }],
};

export function apply(ctx) {
	// Mutable so that config changes are visible to every route and tool.
	let config = readConfig();
	const state = {
		getConfig: () => config,
		applyConfig(patch, move) {
			const oldRoot = libRoot(config);
			let target = oldRoot;
			// Only the "libraryPath" key changes the location; an empty string
			// explicitly clears it (the plugin returns to the unset state).
			if (patch && Object.prototype.hasOwnProperty.call(patch, "libraryPath")) {
				target = normalizeLibPath(patch.libraryPath);
				assertLibraryTarget(target, oldRoot);
			}
			let moveResult = null;
			if (move && oldRoot && target && !samePath(oldRoot, target)) moveResult = moveLibrary(oldRoot, target);
			config = writeConfig({ ...patch, libraryPath: target });
			return moveResult;
		},
	};

	// The connection service may not exist yet when this plugin is applied during a
	// cold start (plugin load order is not guaranteed). Register immediately when it
	// is available, otherwise wait for it instead of silently giving up — a silently
	// skipped registration made every /api/books/* route 404 until the plugin was
	// toggled off and on again.
	ctx.effect(() => {
		let stopped = false;
		const disposers = [];
		let registered = false;

		const registerRoutes = () => {
			if (registered || stopped) return true;
			const connection = ctx.get("connection");
			if (!connection?.fetch?.register) return false;
			const routes = ["bootstrap", "status", "list", "read", "page", "config", "import", "categories", "delete", "progress", "search", "sources", "tts", "tts/voices", "nlc/catalog", "nlc/search", "nlc/meta", "nlc/page", "nlc/image", "gd/catalog", "gd/search", "gd/meta", "gd/page", "sx/catalog", "sx/search", "sx/meta", "sx/page", "sx/image", "js/catalog", "js/search", "js/meta", "js/page", "js/image", "hn/catalog", "hn/search", "hn/meta", "hn/page", "hn/image", "bt/catalog", "bt/search", "bt/meta", "bt/page", "bt/image", "qh/catalog", "qh/search", "qh/meta", "qh/page", "qh/image", "gj/catalog", "gj/search", "gj/meta", "gj/page", "gj/image", "hb/catalog", "hb/search", "hb/meta", "hb/page", "hb/image", "gs/catalog", "gs/search", "gs/meta", "gs/page", "gs/image", "tyg/catalog", "tyg/search", "tyg/meta", "tyg/page", "tyg/image", "sm/catalog", "sm/search", "sm/meta", "sm/page", "sm/image", "gg/catalog", "gg/search", "gg/meta", "gg/page", "gg/image", "szm/catalog", "szm/search", "szm/meta", "szm/page", "szm/image"].map((name) =>
				connection.fetch.register({
					path: "/api/books/" + name,
					methods: ["GET", "POST"],
					requestBody: "buffered",
					fetch: (request) => handleApi(request, state),
				}),
			);
			disposers.push(...routes);
			registered = true;
			return true;
		};

		if (!registerRoutes()) {
			ctx.logger?.info?.("[books] waiting for the connection service to register /api/books/* routes");
			// React as soon as the service shows up (cordis emits this when a service is provided).
			const unsubscribe = ctx.on?.("internal/service", () => registerRoutes());
			if (typeof unsubscribe === "function") disposers.push(unsubscribe);
			// Belt and braces: poll briefly in case the event name differs in this build.
			let attempts = 0;
			const timer = setInterval(() => {
				attempts += 1;
				if (registerRoutes() || attempts > 120) clearInterval(timer);
			}, 500);
			if (timer.unref) timer.unref();
			disposers.push(() => clearInterval(timer));
		}

		return () => {
			stopped = true;
			const pending = disposers.splice(0);
			return Promise.allSettled(pending.map((dispose) => (typeof dispose === "function" ? dispose() : dispose)));
		};
	}, "books /api routes");

	ctx.effect(() => ctx.tools.register({
		name: "books",
		description: "Read and manage the local book library (TXT/EPUB/PDF/AZW3). Use action=list to see books, their ids and the current library location; action=read with an id to extract the book's text (optionally one chapter); action=add with paths to import files; action=setpath with a path to change the library location and move existing books (an empty path clears the configured location; the library starts unset, so setpath is needed before add); action=delete with an id (and mode=record|file) to remove a book. This is the same library shown in the Books sidebar panel.",
		parameters: TOOL_PARAMETERS,
		output: TOOL_OUTPUT,
		timeoutMs: 180000,
		async execute(args) {
			const action = String(args.action || "list");
			const conf = state.getConfig();
			if (action === "list") {
				const books = hasLibrary(conf) ? scanLibrary(conf) : [];
				const view = categoriesResponse(conf);
				const catLine = view.categories.length
					? "\nCategories: " + view.categories.map((c) => `${c.name}(${c.type},${c.count})`).join(", ")
					: "";
				const header = hasLibrary(conf)
					? `Library: ${libRoot(conf)}${catLine}`
					: "Library location is not configured yet (no library folder chosen).";
				return { ok: true, text: header + "\n" + (books.length === 0
					? (hasLibrary(conf) ? "The book library is empty." : "Set a library folder first (Books panel > 更换书库位置, or action=setpath with a path).")
					: books.map((b, i) => `${i + 1}. [${b.id}] ${b.title} (${b.format}, ${Math.round(b.size / 1024)} KB${b.folder ? ", folder=" + b.folder : ""})`).join("\n")) };
			}
			if (action === "read") {
				if (!args.id) throw new Error("action=read requires an id (use action=list first)");
				const book = extractBook(conf, String(args.id));
				let text = `《${book.title || "Untitled"}》${book.author ? " — " + book.author : ""}\n\n`;
				const chapters = args.chapter
					? [book.chapters[Number(args.chapter) - 1]].filter(Boolean)
					: book.chapters;
				if (!chapters.length) {
					if (book.mode === "images") {
						text += `This is an image-only (scanned) PDF with ${book.pageCount || 0} pages and no text layer. It cannot be read as text; use the Books panel to view it page by page.`;
					} else {
						text += book.warning || "No text extracted.";
					}
				}
				for (const ch of chapters) text += `\n## ${ch.heading}\n\n${ch.text}\n`;
				return { ok: true, text: text.slice(0, 200000) };
			}
			if (action === "add") {
				const paths = Array.isArray(args.paths) ? args.paths : (args.path ? [args.path] : []);
				if (!paths.length) throw new Error("action=add requires paths");
				const outcome = importPaths(state, paths);
				return { ok: true, text: `Added ${outcome.added.length} file(s): ${outcome.added.join(", ")}${outcome.failed.length ? "\nFailed: " + outcome.failed.map((f) => f.path + ": " + f.error).join("; ") : ""}` };
			}
			if (action === "setpath") {
				const raw = args.path ?? args.libraryPath;
				// An empty/whitespace path (or {path:""}) clears the configured
				// location; files are never moved when clearing.
				if (typeof args.path !== "string" && typeof args.libraryPath !== "string") {
					throw new Error("action=setpath requires a path");
				}
				const target = normalizeLibPath(String(raw ?? ""));
				const clearing = !target;
				// Clearing must still persist the config (empty libraryPath); it just
				// never moves files — there is nowhere to move them to.
				const mv = state.applyConfig(
					{ libraryPath: target },
					clearing ? false : args.move !== false,
				);
				const detail = mv && !mv.same
					? ` Moved ${mv.moved} file(s), skipped ${mv.skipped}${mv.error ? "; error: " + mv.error : ""}.`
					: "";
				return { ok: true, text: clearing
					? "Library location cleared (no library folder configured)."
					: `Library location set to ${target}.${detail}` };
			}
			if (action === "delete") {
				if (!args.id) throw new Error("action=delete requires an id (use action=list first)");
				const mode = args.mode === "file" ? "file" : "record";
				const outcome = deleteBook(state, String(args.id), mode);
				return { ok: true, text: mode === "file"
					? `Deleted ${outcome.deletedFileName} from the shelf and disk (file gone: ${outcome.fileGone}).`
					: `Removed ${outcome.deletedFileName} from the shelf; the file is kept on disk.` };
			}
			throw new Error("Unknown action: " + action);
		},
	}), "books agent tool");

	ctx.logger?.info?.("[books] ready: library=" + libRoot(config));
}

export { inject };
