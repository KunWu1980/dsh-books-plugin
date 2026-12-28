import test from "node:test";
import assert from "node:assert/strict";
import { szmParseList, szmParsePageCount, szmParseDetail, szmParseImages, szmIsAllowedImage, szmBookMeta, szmPage } from "../suzhou.js";

const LIST_HTML = `<ul class="pubpiclist">
  <li><a href="/Ancient/BookDetails/bc4d093e-7537-4809-9f33-1f81f7b2af6c">
    <div class="imgstyle"><img src="https://file.szmuseum.com/ThumbCover/古籍信息管理/a.JPG" /></div>
    <div class="cont"><h3 title="二十一史弹"> 二十一史弹 </h3>
      <div><p>存卷数：暂无</p><p>册数：2册</p><p>版本：清刻本</p></div>
    </div></a></li>
  <li><a href="/Ancient/BookDetails/589">
    <div class="imgstyle"><img src="https://file.szmuseum.com/ThumbCover/古籍信息管理/b.JPG" /></div>
    <div class="cont"><h3 title="洞庭王氏家谱"> 洞庭王氏家谱 </h3>
      <div><p>存卷数：存卷六至八</p><p>册数：9册</p><p>版本：木活字本</p></div>
    </div></a></li>
</ul>`;

test("szmParseList parses titles, metadata, category and search ids", () => {
  const rows = szmParseList(LIST_HTML, "古籍");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "bc4d093e-7537-4809-9f33-1f81f7b2af6c");
  assert.equal(rows[0].title, "二十一史弹");
  assert.equal(rows[0].sourceId, "szm:bc4d093e-7537-4809-9f33-1f81f7b2af6c");
  assert.equal(rows[0].publishDate, "清刻本");
  assert.equal(rows[0].classification, "古籍");
  assert.equal(rows[0].abstract, "册数：2册");
  assert.equal(rows[1].id, "589");
  assert.match(rows[1].abstract, /存卷数：存卷六至八/);
  assert.equal(rows[1].publisher, "苏州博物馆古籍图书馆");
});

test("szmParsePageCount reads the max pager page", () => {
  const pager = `<ul class="pages" id="pager"><li><a href="/Ancient/BookList/gj?page=1&bookName=">1</a></li><li><a href="/Ancient/BookList/gj?page=6&bookName=">6</a></li></ul>`;
  assert.equal(szmParsePageCount(pager), 6);
  assert.equal(szmParsePageCount("<html></html>"), 1);
});

test("szmParseDetail reads title, fields, volumes and active volume", () => {
  const detail = `<div class="publicinfo" id="publicinfo"><div class="briefinfo"><div class="info">
    <h3> 二十一史弹 </h3><p>存卷数：暂无</p><p>册数：2册</p><p>版本：暂无</p>
    <ul class='detail_ceshu'>
      <li class="active" onclick="f_ChangeImg('8cad4e10-fd5e-4076-9cd0-3f6101b8ca48',this);">一册</li>
      <li onclick="f_ChangeImg('a9fe7544-d564-4d76-b7aa-4f4a869eceb7',this);">二册</li>
    </ul></div></div><div class="maindetail"></div></div>`;
  const parsed = szmParseDetail(detail);
  assert.equal(parsed.title, "二十一史弹");
  assert.equal(parsed.fields["册数"], "2册");
  assert.equal(parsed.volumes.length, 2);
  assert.equal(parsed.volumes[1].name, "二册");
  assert.equal(parsed.activeGuid, "8cad4e10-fd5e-4076-9cd0-3f6101b8ca48");
});

test("szmParseImages extracts deduplicated WaterMark images only", () => {
  const html = `<ul id="images">
    <li><a href="https://file.szmuseum.com/WaterMark/古籍信息图片/a.JPG"><img src="https://file.szmuseum.com/WaterMark/古籍信息图片/a.JPG"></a></li>
    <li><a href="https://file.szmuseum.com/WaterMark/古籍信息图片/b.JPG"><img src="https://file.szmuseum.com/WaterMark/古籍信息图片/b.JPG"></a></li>
    <li><a href="https://evil.example/x.JPG">x</a></li>
    <li><a href="https://file.szmuseum.com/WaterMark/古籍信息图片/a.JPG">dup</a></li>
  </ul>`;
  const images = szmParseImages(html);
  assert.equal(images.length, 2);
  assert.match(images[0], /WaterMark/);
});

test("szmIsAllowedImage refuses non-whitelisted or malformed hosts/paths", () => {
  assert.equal(szmIsAllowedImage("https://file.szmuseum.com/WaterMark/古籍信息图片/a.JPG"), true);
  assert.equal(szmIsAllowedImage("https://file.szmuseum.com/ThumbCover/a.JPG"), false);
  assert.equal(szmIsAllowedImage("https://file.szmuseum.com/WaterMark/../ThumbCover/a.JPG"), false);
  assert.equal(szmIsAllowedImage("http://file.szmuseum.com/WaterMark/a.JPG"), false);
  assert.equal(szmIsAllowedImage("https://file.szmuseum.com.evil.example/WaterMark/a.JPG"), false);
  assert.equal(szmIsAllowedImage("https://file.szmuseum.com/WaterMark/a.JPG?x=1"), false);
  assert.equal(szmIsAllowedImage("javascript:alert(1)"), false);
});

test("szmBookMeta flattens page counts across volumes and szmPage maps global page indexes", async () => {
  const originalFetch = globalThis.fetch;
  const volumeImages = {
    v1: ["https://file.szmuseum.com/WaterMark/古籍信息图片/a1.JPG", "https://file.szmuseum.com/WaterMark/古籍信息图片/a2.JPG"],
    v2: ["https://file.szmuseum.com/WaterMark/古籍信息图片/b1.JPG"],
  };
  const detail = (guid) => `<div class="briefinfo"><div class="info"><h3>测试书</h3><p>存卷数：二卷</p><p>册数：2册</p><p>版本：清抄本</p>
    <ul><li class="active" onclick="f_ChangeImg('v1',this);">一册</li><li onclick="f_ChangeImg('v2',this);">二册</li></ul></div></div><div class="maindetail"></div>
    <ul id="images">${(volumeImages[guid] || []).map((u) => `<li><a href="${u}">x</a></li>`).join("")}</ul>`;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("BookDetails/t1")) {
      const guid = new URL(u).searchParams.get("guid") || "v1";
      return new Response(detail(guid), { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("not found", { status: 404 });
  };
  try {
    const meta = await szmBookMeta("t1");
    assert.equal(meta.title, "测试书");
    assert.equal(meta.pageCount, 3);
    assert.deepEqual(meta.volumes.map((v) => v.pages), [2, 1]);
    assert.equal(meta.description, "存卷数：二卷 · 册数：2册 · 版本：清抄本");

    const p1 = await szmPage("t1", 1);
    const p2 = await szmPage("t1", 2);
    const p3 = await szmPage("t1", 3);
    assert.equal(p1.pageInVolume, 1);
    assert.equal(p1.volumeName, "一册");
    assert.equal(p2.pageInVolume, 2);
    assert.equal(p3.pageInVolume, 1);
    assert.equal(p3.volumeName, "二册");
    assert.equal(p3.pageTotalNumber, 3);
    assert.match(p3.filePath, /b1\.JPG$/);

    const outOfRange = await szmPage("t1", 4);
    assert.equal(outOfRange.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
