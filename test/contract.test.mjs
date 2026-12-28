import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { withLocalAdapters } from "../sources.js";
import { gjImage } from "../guji.js";
import { qhImage } from "../qinghai.js";
import { nlcImage } from "../nlc.js";
import { szmImage } from "../suzhou.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

test("host registers every route a built-in adapter needs", () => {
  const src = readFileSync(path.join(root, "index.js"), "utf8");
  const m = src.match(/const routes = \[([\s\S]*?)\]\.map/);
  assert.ok(m, "routes array not found in index.js");
  const names = [...m[1].matchAll(/"([a-z]+\/[a-z]+)"/g)].map((x) => x[1]);

  // GJ is the newest adapter; if it is missing from the registry the whole
  // source 404s even though handleApi knows how to serve it.
  for (const verb of ["catalog", "search", "meta", "page", "image"]) {
    assert.ok(names.includes(`gj/${verb}`), `missing route gj/${verb}`);
  }
  for (const ns of ["nlc", "sx", "js", "hn", "bt", "qh"]) {
    assert.ok(names.includes(`${ns}/catalog`), `missing route ${ns}/catalog`);
  }
  for (const verb of ["catalog", "search", "meta", "page", "image"]) {
    assert.ok(names.includes(`szm/${verb}`), `missing route szm/${verb}`);
  }
  assert.equal(new Set(names).size, names.length, "duplicate route registrations");

  // Read-aloud: the panel posts text to /tts and lists voices from /tts/voices.
  assert.ok(m[1].includes('"tts"'), "missing route tts");
  assert.ok(names.includes("tts/voices"), "missing route tts/voices");
});

test("remote index does not drop plugin-only sources", () => {
  const remote = {
    count: 1,
    activeCount: 1,
    sources: [{ id: "nlc", name: "NLC", adapter: "builtin:nlc", status: "active", priority: 0 }],
  };
  const out = withLocalAdapters(remote);
  const ids = out.sources.map((s) => s.id);
  assert.ok(ids.includes("nlc-guji"), "nlc-guji missing after merge");
  assert.equal(out.count, out.sources.length);
  assert.ok(out.activeCount >= 2);
});

test("legacy qinghai id resolves to the qh adapter", () => {
  const out = withLocalAdapters({ sources: [{ id: "qinghai", adapter: "none", status: "candidate" }] });
  const hit = out.sources.find((s) => s.id === "qinghai");
  assert.equal(hit.adapter, "builtin:qh");
  assert.equal(hit.status, "active");
});

test("image proxies refuse foreign hosts", async () => {
  assert.equal((await gjImage("http://evil.example/x.jpg")).ok, false);
  assert.equal((await qhImage("http://evil.example/x.jpg")).ok, false);
  assert.equal((await gjImage("https://read.nlc.cn.evil.example/img1/img892/X_00001.jpg")).ok, false);
  assert.equal((await szmImage("https://evil.example/x.jpg")).ok, false);
  assert.equal((await szmImage("https://file.szmuseum.com/ThumbCover/a.JPG")).ok, false);
  await assert.rejects(() => nlcImage("../../etc/passwd"));
});
