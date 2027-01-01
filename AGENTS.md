# AGENTS.md

Lector —— 阅读优先的 Markdown 编辑器。AI 编码 Agent 与人类协作者的本仓库级行为规范。

## 产品红线（任何需求先过这关）

- **磁盘 `.md` 是唯一权威**。打开 = 读文件，保存 = 写回同一路径。未改过的块保存时必须与原文字节级一致。
- **阅读优先**。AI 时代读远大于写；阅读体验（排版、大纲、秒开）是一等公民，编辑做到"顺手能改"即可。
- **不做文档管理**：无库、无文件夹树、无标签、无图谱、无同步、无账号、无跨文件搜索。
- **无应用内 Tab**。单进程多窗口；同一文件重复打开时聚焦已有窗口。macOS 用户可用系统原生"合并所有窗口"获得 Tab，应用不自建。
- 日后可"送到 NoteFast 收集箱"（HTTP 单向导入）；不嵌 NoteFast engine，不引其 workspace 包。
- 反面教材是 SoloMD：功能引力会让编辑器四年内长成 Agent 平台。新增功能需求对照本节，越界打回。

## 架构（已锁定，不要再选型）

- **内核 = 源码切片 IR**：micromark/mdast 解析（带 `position`），块级切片；未聚焦块自绘预览 DOM，聚焦块挂一个**裸 CodeMirror 6**（禁 `Decoration.replace` widget）只编该块源码。
- **禁止**：整页 CM 装饰（HyperMD 老路）、ProseMirror/Milkdown 当文档模型、Vditor 当内核、默认整篇 `remark-stringify`、Rust/GPUI 重写内核。
- **壳 = Tauri 2 双端**（macOS + Windows）。壳只做：文件对话框、文件关联、窗口管理、拖放、原子写盘、外部变更监听、以及**执行用户配置的图床上传命令**（上传配置专用；std::process::Command 不过 shell、不传额外环境变量、stdout 首个 http(s) URL 视为结果、失败按「要不要复制」降级本地副本）与**图片字节的临时暂存**（`stage_image` / `discard_staged_image`，落系统临时目录、只允许删自己暂存的文件）。文件 IO 走壳 IPC，Web 层不能读任意路径。
- Windows 关联文件图标用 NSIS 安装脚本写注册表 `HKCR\<ProgID>\DefaultIcon` 解决（Tauri 官方不支持，自行补丁）。
- 相对图片只允许已打开文件的目录树内（防路径穿越）；预览不执行 md 里的 HTML/script。
- **「整篇一份 CM」是源码档和大文件档的共用形态，能力挂 `wholeDocument`，不挂 `largeDocument`。**
  `largeDocument` 只是性能闸门（几十 MB 下不许逐键 `toString`）；源码档文档才几十 KB，
  没有这个限制。把能力挂在性能闸门上，源码档就会静默失去那些能力——已经发生过两次
  （脏标记不翻、查找不出高亮），`onDocChanged` 也是同一个坑的第三个变体。
  新增「整篇才能做」的能力时，判据一律写 `config.wholeDocument`。
- **读/写正文的功能一律走 `DocumentSurface`（packages/editor/src/documentSurface.ts）。**
  正文有三个承载：块表、源码档的整篇 CM、大文件档的整篇 CM。0.39.x 的脏标记、查找、
  草稿、图片写回那批 bug 全是同一个形状——某个功能忘了其中一个承载。
  新能力要在 `DocumentSurface` 上加方法，三个承载必须各自给出实现；
  功能代码里不许再新写 `sourceEditor.isActive()` / `large.isActive()` 分支
  （生命周期守卫——挂载、卸载、渲染分派——除外，那本来就只跟一个承载说话）。
- **切档不许丢撤销栈。** 源码档的 CM 状态在卸载时留下来（`savedState`），正文没变就接回去；
  块档同理走 `blockHistory`。`commitSourceView` 会整篇重解析、块 id 全换，若不做这件事，
  两条撤销栈会同时断掉——用户切个档再按 ⌘Z 就什么也撤不回来。

## 工程

- **Bun + TypeScript**（bun workspaces）。`packages/core` 无 DOM、测试先行：`bun test` 覆盖切片无缝覆盖全文、未编辑保存恒等、脏一块只动一块、CRLF/BOM 还原。
- 质量门：`bun test` + `bun run typecheck`；改动完成前运行与变更范围匹配的检查。
- 改动界面、层叠或交互后运行 `bun run verify:ui -- --strict`。入口会自动启动 Vite（默认 5199）并查找浏览器。
  全量 28 组和 CI 子集以 `tools/verify-ui.mjs` 的 `SCRIPTS`、`CI_SCRIPTS` 为准，新增套件时同步维护两处清单和脚本文件。
  - `.github/workflows/ci.yml` 在 main 推送和 PR 中执行 `bun run verify:ui -- --strict --ci`，覆盖以下 18 组。
    - 启动和交互包括 `startup-verify`、`session-verify`、`bindings-verify`、`editor-chrome-verify`、`settings-verify`。
    - 渲染和编辑包括 `preview-verify`、`block-renderer-verify`、`code-preview-verify`、`cm-verify`。
    - 窗口和控件包括 `outline-verify`、`zoom-verify`、`sidebar-verify`、`window-chrome-verify`、`controls-verify`。
    - 正文承载包括 `large-document-verify`、`find-verify`、`source-document-verify`、`document-surface-verify`。
  - 全量验证另外运行 `ui-verify`、`outline-image-verify`、`statusbar-verify`、`soft-break-verify`、`refactor-verify`、
    `block-indicator-verify`、`source-dirty-verify`、`source-parse-verify`、`redo-verify`、`undo-focus-verify`。
  - 不加 `--strict` 时，缺少浏览器会打印 SKIP 并以 0 退出。可用 `LECTOR_BROWSER=<exe>` 指定浏览器。
- 文本完整性：**新增的行里不许出现替换字符（U+FFFD）**。仓库里那 455 处注释腐化不是一次
  事故，是历次编辑攒出来的（某些提交新增的行里就带着它），所以只清存量没用。
  本机装一次：`git config core.hooksPath .githooks`；CI 挂着同一条（只查本次新增的行）。
  绕过用 `git commit --no-verify`。整棵树的代码与字符串另有 `bun test` 的 text-integrity 守着。
- **别用 PowerShell 的 `Get-Content` / `Set-Content` 往返编辑含中文的文件**：那会把中文写成替换字符，
  仓库里那 455 处注释腐化就是这么来的（上一轮的临时脚本又踩了一次）。改文件走 `edit` / `write`
  工具，或在 `bun -e` 里用 `fs.readFileSync(f, 'utf8')` / `writeFileSync`；临时脚本也一样，
  别让它经过 PowerShell 的文本管道。
- 代码注释中文；**用户文案 i18n（zh-CN + en）从第一天就做**，不后补。
- 最小变更。不提交密钥。`testdata/` 只放自造夹具，不提交别人的私密笔记。
- **Commit messages 一律英文**。Conventional Commits `type(scope): subject`，简洁、祈使句、72 字符内。
  Subject 后面跟正文时，空一行再写正文。中文 commit message 不接受(混合语言造成 CHANGELOG 阅读成本,
  AI Agent 在跨仓库协作时也得能读懂——后面 release note 要批量 LLM 翻译,英文 commit 翻译质量更好)。
  代码注释可以继续中文(只在仓库内,不上用户界面);用户文案必须中英双语。
  现有老的中文 commit 不必改写——`git blame` 追溯比翻译更重要,CHANGELOG.md 顶部已注明这一点。

## 发版

- 版本号只有一个入口：`node tools/release.mjs <版本>`——改四处版本号 → 本地质量门 → 提交 → 打 tag → 推。
  不要手改版本号，也不要手打 tag 后才发现文件没跟。
- tag 必须等于打包版本号。CI 的 `check` job 第一件事就是查这个：对不上直接失败，
  否则 Release 里会躺着一个版本号不相符的安装器。
- `v*` tag 推上去后 CI 自动构建并发布 Windows 包与已公证的 macOS 包，不需要人工点确认。
  分支上的推送只出 artifact，不动 Release。
- macOS 只发 Developer ID 签名 + 公证 + staple 的 DMG/ZIP（流水线对齐 NoteFast：`build-macos.yml` 自己 codesign / notarytool，不靠 Tauri 内置公证）。不发未签名、未公证的包。
- **CHANGELOG.md 是面向用户的版本日志**:每版按 Conventional Commits 前缀(`feat:` `fix:` `refactor:` `perf:` `style:` `ci:` `docs:`)归入 **Added / Fixed / Improved / Internal** 四栏(英文段头,跟当前 commit 风格一致)。
  `chore:` 与 `test:` 不进版本日志。发版时 `tools/release.mjs` 从 CHANGELOG.md 抽出本版小节写进 `.github/release-notes/<version>.md`,
  CI 的 release job 拿这个文件作发行说明;CHANGELOG.md 缺失或没本版小节则退回 `.github/release-notes.md`(这份保留装说明作 fallback)。
  bullet 原话来自 commit message——可能有中英混杂,翻译会破坏 `git blame` 追溯,有意不做。
- 发布前的 CHANGELOG.md 维护:上一版 `chore(release): vX.Y.Z` 与本版之间所有 commit,
  按上面的分类规则整理进 CHANGELOG.md;旧版的 rot / encoding 修复 / 仓库维护 commit 直接跳过。

## 目录

```
lector/
├── packages/core       # SourceDocument、parse、serialize、BlockView —— 无 DOM
├── packages/editor     # IR 视图 + 聚焦块 CM，可 vite 单独打开
├── packages/shell-web  # 菜单绑定、打开保存、最近列表、窗口协调
├── clients/tauri       # Tauri 2 薄壳（macOS + Windows）
└── testdata/           # 真实 md 夹具（中文、CRLF、GFM、frontmatter）
```

## 成功标准（v1）

1. 应用已在跑时双击普通 md，看见正文 < 300ms；冷启动 < 1.5s（做不到就先纯文本降级再切 IR）。
2. ⌘S / Ctrl+S 写回同一路径，未改段落字节级一致。
3. 中文 IME 段落内输入不丢字、候选窗跟光标。
4. 粘贴/拖入图片的落点由两根正交的轴决定——**要不要复制**（副本目录模板，默认 md 同目录 `./images/`，可写 `{filename}.assets`）与**要不要上传**（用户配置的命令；自动或只在图片菜单里手动传）。只复制写相对路径；复制+自动上传成功写图床 http(s) URL、失败退回本地副本；不复制则经临时文件中转、正文只留 URL，上传失败仍会补落一份本地副本兜底（绝不丢图）——任何模式下都不进任何库。

## Cursor Cloud specific instructions

Linux 云端机器用来跑内核、编辑器预览和渲染层验证。桌面壳只在 Windows / macOS 上构建；这台环境没有 webkitgtk，不要跑 `tauri:dev` / `tauri:build`。

- Bun 与 CI 相同，固定 **1.3.14**（见 `.github/workflows/ci.yml`）。README 里的「≥ 1.4」在这里不要另装一版。
- 依赖：`bun install --frozen-lockfile`。质量门：`bun test`、`bun run typecheck`、`node tools/design-audit.mjs`。
- 浏览器预览：在 `packages/editor` 执行 `bun run dev`。地址写死 `http://127.0.0.1:5173/`（`strictPort`，端口被占就直接失败）。默认载入内置样例。阅读档点块不进编辑；先切到编辑档（顶栏 `button[data-mode=edit]`，或 Ctrl+2）再点块。
- `bun run verify:ui` 会自己在 5199 起 Vite。系统 Chrome 在 `/usr/bin/google-chrome`。`outline-image-verify` 直接启动 Playwright 自带的 Chromium，需要 `bun x playwright install chromium`（环境安装脚本会做）。有几条断言写死了中文菜单文案，跑的时候要 `LANG=zh_CN.UTF-8`（login shell 已设置）。
- 提交钩子：`git config core.hooksPath .githooks`（安装脚本会做）。它挡住新增行里的 U+FFFD。
