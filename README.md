# @local/books — 书架插件 for DeepSeek Harness

> 在 [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) 里看书：本地书架 + 在线古籍馆，侧边栏一键打开，多格式通吃，还能朗读。

## 为什么需要它？

Harness 能帮你写代码、管项目，但想让它陪你读书，还差一套书架：

| 你想做的事 | 裸 Harness | 装上本插件 |
|---|---|---|
| 让 AI 读你本地的书 | 打不开 | 拖进书库，模型调用 `books` 工具直接读 |
| 扫描版 PDF 没有文字层 | 读不了 | 自动切换逐页看图模式 |
| 书太多想分类 | 没有 | 自定义分类 + 文件夹分类 |
| 长时间阅读眼睛累 | 没有 | 五种配色主题 + 公文排版 |
| 想听书 | 没有 | 一键朗读，10 种中英语音 |
| 想查古籍 | 没有 | 在线图书馆，逐页阅读扫描件 |

## 功能一览

| 能力 | 说明 |
|---|---|
| 📚 书架面板 | 侧边栏新增书本图标，独立中央面板显示书库 |
| 📖 多格式阅读 | TXT / EPUB / PDF / AZW3 / DOC / DOCX / MOBI / AZW。TXT 自动识别 BOM / UTF-8 / GB18030；EPUB / AZW3 按 spine / 章节顺序抽取正文；DOCX 用 python-docx 抽取（标题/作者/章节/表格）；DOC 优先用本机 Microsoft Word COM 抽取，无 Word 时用 olefile 回退；有文字层的 PDF 逐页抽取文本；扫描版 PDF 自动切换为逐页看图模式（翻页、缩放、←/→ 键翻页） |
| 📄 整页翻页 | 文字书按窗口高度切成一屏一页，←/→ 键或按钮整屏翻动；章节下拉跳转、「全文」渐进加载（不卡顿） |
| 🏷️ 分类 | 自定义分类（手动勾选）+ 📁 文件夹分类（按书库目录结构自动生成） |
| 🔤 公文排版 | 默认按《党政机关公文格式》(GB/T 9704-2012)：正文三号仿宋、每面 22 行、每行 28 字、行距 1.75 倍、首行缩进 2 字、两端对齐。5 种预设（公文 / 舒适 / 紧凑 / 大字 / 自动）+ 自定义行数、每行字数、行距、字体；字号按可用屏幕自动反推并夹在 13–28px，窗口过小时自动缩减行数 |
| 🗑️ 删除书籍 | 每本书两个选项——仅从书架移除（保留本地文件，可重新导入）或移除并删除本地文件（不可撤销） |
| ⚙️ 自定义书库位置 | 原生目录选择窗口指定路径，可一键搬移已有书籍（跨磁盘自动复制后删除），也可恢复默认位置 |
| 📈 阅读进度 | 每本书自动保存阅读位置（章节/页码），书架卡片显示进度百分比，再次打开自动续读 |
| 🎨 配色主题 | 阅读界面可切换跟随系统 / 纸白 / 护眼米黄 / 夜间 / 深灰（不影响书架） |
| 🔍 书内搜索 | 当前书籍全部章节全文搜索关键词，点击结果跳转对应章节（扫描版 PDF 无文字层，不支持搜索） |
| 🔊 语音朗读 | 阅读器一键朗读当前段落，逐段高亮、自动续读并在章末自动翻章；可选 10 种中英语音、语速 -40%～+80%。默认调用 [edge-tts](https://github.com/rany2/edge-tts)（微软 Edge 神经语音，音频按段落缓存）；未安装 edge-tts 时自动回退到浏览器 Web Speech，朗读栏可切换「自动 / 浏览器本地语音」 |
| 🅰️ 每本书独立排版 | 排版可设为「全局」或「仅此书」，为不同书保存各自的排版偏好 |
| 🤖 Agent 工具 | 模型可通过 `books` 工具 `list` / `read` / `add` / `setpath` / `delete` 访问同一书库 |
| 🏛️ 在线图书馆 | 侧边栏切换到「在线图书馆」，检索并在线逐页阅读开放数字资源（见下节） |

## 在线图书馆

**纯在线浏览，不下载到本地、与本地书架完全分离，版权归原权利方所有。**

| 馆 | 资源 | 阅读方式 |
|---|---|---|
| 🇨🇳 国家图书馆·公版民国文献 | 约 319 种 | 关键词检索或浏览书目，逐页扫描图 + OCR 文字，←/→ 翻页 |
| 🇨🇳 广东省立中山图书馆·广东通志开放索引 | 25 个卷目标 | 开放 OCR 全文（繁简对照）纯文本逐页阅读；个别纯图页标注「此处为图表」 |
| 🇨🇳 陕西省图书馆·历史文献数据库 | 104 部古籍/方志（国家名录 48 + 省名录 56） | 逐卷展平为连续页码，原图逐页浏览（←/→、缩放）；平台未开放 OCR，纯图片 |
| 🇨🇳 江苏省古籍数字资源集成平台 | 2.6 万余条书目 / 327 万页影像 | 全库目录 + 标题检索，逐卷探测页数展平，原图逐页浏览；纯图片 |
| 🇨🇳 湖南省图书馆·古籍智慧化平台 | 346 部古籍 | 目录 + 检索，原图 + OCR 文本对照阅读（平台 AES 加密与签名已匿名破解，全文可读） |
| 🇨🇳 广东省立中山图书馆·报图览粤 | 清末民初广东画报，28 类约 1689 则 | 按分类浏览，逐则查看高清原图，图片直链无登录 |
| 🇨🇳 国家图书馆·中华古籍资源库（`builtin:gj`） | 10.7 万条古籍目录与书影 | 按书名/责任者检索、按册定位、书影逐页阅读；整册 PDF 全文受会话令牌保护，需登录国图账号 |
| 🌐 多馆切换 | 来自 [dsh-library-sources](https://github.com/KunWu1980/dsh-library-sources) 周度索引 | 顶部「图书馆源」切换条；当前 8 个适配器已就绪（绿色「可阅读」），其余标「待接入」；索引随仓库更新，新馆上线插件无需改代码 |

索引读取优先级：远程 → 本地缓存 → 插件内置基线，离线也能显示；插件内置的本地适配器会覆盖过期索引，保证已支持馆始终可读。

## 快速上手

本插件是一个 DeepSeek Harness **bundle 插件**，安装只需一步：

1. 克隆 / 下载本仓库到本地。
2. 在 Harness 里用插件管理器安装该目录（bundle 入口由 `package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`）；或让 Harness 执行 `plugin_manager install_bundle`，target 指向本目录。
3. 首次加载后如提示需要重启，重启 Harness，侧边栏出现书本图标。

## 依赖

Host 侧调用本机 Python 解析书籍，需要以下 Python 包（装入 Harness 的捆绑 Python 或系统 Python 均可）：

```
pip install pypdf ebooklib mobi beautifulsoup4 lxml pymupdf python-docx olefile pywin32
```

语音朗读需要额外安装 [edge-tts](https://github.com/rany2/edge-tts)：

```
pip install edge-tts
```

它使用与 Microsoft Edge「大声朗读」相同的神经语音，无需 API Key。未安装时插件仍可用，朗读会自动回退到浏览器内置语音。

其中 `python-docx` 用于 DOCX；DOC 优先用本机 Microsoft Word（通过 `pywin32` 的 COM）抽取，未安装 Word / 非 Windows 时退回到 `olefile`（纯文本提取，排版可能不完美）。`pywin32` 仅 Windows 需要。

Python 可执行文件的查找顺序：插件配置 `python` → 环境变量 `BOOKS_PYTHON` → Harness 捆绑 Python（`~/.dsh/dsh-runtimes/.../python.exe`）→ `PATH` 中的 `python`。

DRM 加密的书籍不支持。

## 隐私

插件不上传任何数据；所有书籍、配置、缓存都只保存在本机：

| 内容 | 位置 |
|---|---|
| 配置 | `~/.dsh/books-plugin/config.json` |
| 文本提取缓存 | `~/.dsh/books-plugin/extract-cache/` |
| 页面图片缓存 | `~/.dsh/books-plugin/page-cache/` |
| 朗读音频缓存 | `~/.dsh/books-plugin/tts-cache/`（上限 400 个片段，自动淘汰旧文件） |

默认书库位置是用户主目录下的 `Books` 文件夹，可在设置面板中随时更改。

语音朗读默认使用 edge-tts：点击朗读时，当前段落的文本会发送到微软 Edge 语音服务（`speech.platform.bing.com`）合成音频；不点朗读不会发起任何请求。切换到「浏览器本地语音」后完全由本机合成，文本不出本机。

「仅从书架移除」会把书号记入 `config.json` 的 `hiddenBooks` 列表（文件仍在磁盘上），重新导入同一文件即可恢复。「删除本地文件」则真正 `unlink` 磁盘文件并清理空目录。

## 常见问题

- **扫描版 PDF 不能搜索？** 对，扫描版没有文字层，只能逐页看图；书内搜索对其无效。
- **朗读没有声音？** 先确认装了 `edge-tts`（否则会自动回退到浏览器语音，需要在朗读栏手动切到「浏览器本地语音」）；edge-tts 走微软在线服务，网络受限时也会失败。
- **DOC 抽取乱码 / 排版乱？** DOC 优先用 Word COM，没装 Word 时用 olefile 纯文本回退，属于已知限制；转成 DOCX 通常更好。
- **换电脑 / 换书库位置？** 设置面板里选新目录，插件可一键搬移；配置文件与缓存跟着 `~/.dsh/books-plugin/` 走。
- **DRM 书籍？** 不支持。

## 版本更新

### 1.2.0 — 2026-12-03
- 🔊 新增**语音朗读**：阅读器可朗读当前段落，逐段高亮、自动续读、章末自动翻章。
- 新增宿主接口 `POST/GET /api/books/tts`（文本转 MP3）与 `GET /api/books/tts/voices`（音色列表）。
- 默认使用 [edge-tts](https://github.com/rany2/edge-tts)（10 种中英语音，语速可调）；未安装时自动回退到浏览器 Web Speech。
- 朗读音频按段落缓存于 `~/.dsh/books-plugin/tts-cache/`（上限 400 段，LRU 淘汰），并预取下一段减少停顿。
- 音色、语速、引擎选择保存到 `config.json` 并在启动时恢复。
- README 补充可选依赖安装与朗读隐私说明。

### 1.1.0 — 2026-12-03
- 🏛️ 新增**国家图书馆·中华古籍资源库**适配器（`builtin:gj`）：10.7 万条古籍目录、书名/责任者检索、按册定位、书影逐页阅读；整册全文需国图账号，插件内标注为书影预览。
- 修复 P0：`gj/*` 路由未注册导致 404、远程索引丢失插件内置源、切换图书馆源时串源。
- 安全加固：Word COM 打开 DOC 前禁用宏；导入与换库增加路径/大小/文件数校验；子进程增加超时；配置与缓存增加上限；写接口校验 Origin。
- 新增 `node:test` 契约测试（路由注册、源合并、旧 id 别名、图片代理防外链）。

### 1.0.0
- 首个版本：书架面板、TXT/EPUB/PDF/AZW3/DOC/DOCX 阅读、分类、公文排版、阅读进度、书内搜索、多馆在线图书馆。

## 目录结构

```
dsh-books-plugin/
├─ index.js            # 宿主侧：路由 / Agent 工具 / TTS 接口
├─ client.js           # 客户端：书架 + 阅读器面板
├─ extractor.py        # 文本抽取（TXT/EPUB/PDF/AZW3/DOC/DOCX/MOBI）
├─ render_page.py      # 扫描版 PDF 页面渲染
├─ nlc.js / guangdong.js / shaanxi.js / jiangsu.js / hunan.js / baotu.js / qinghai.js / guji.js
│                      # 在线图书馆适配器（内置）
├─ sources.js          # 图书馆源索引读取与合并
├─ sources-index.json  # 插件内置基线索引
├─ cordis.patch.yml    # 插件行
├─ locale/{en,zh}.json # 插件名与描述
├─ test/contract.test.mjs  # 契约测试
└─ icon.svg
```

## 许可

插件自身代码采用 MIT 许可（见 [LICENSE](LICENSE)）。其 Python 依赖（pypdf / ebooklib / mobi / PyMuPDF / python-docx / olefile / pywin32 等）各有独立许可，使用前请自行查阅；部分依赖为 copyleft 许可，本地个人使用通常无碍。
