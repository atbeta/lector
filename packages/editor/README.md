# @lector/editor

IR 视图：未聚焦块自绘预览 DOM，聚焦块挂裸 CodeMirror 6 编该块源码。可用 Vite 单独打开验证手感（`input type=file` 打开本地 md + 下载保存），不依赖壳。

## 窗口启动与释放

- `main.ts` 加载字体和样式，安装全局错误上报，通知壳 WebView 就绪并注入资源解析器，然后调用 `startEditorApp`。
- `editorApp.ts` 管理当前页面的启动顺序。先挂窗口控件，再创建编辑器、视图和控制器。预览设置和外部应用名称在读取设置前订阅，语言、灯箱和阅读交互在设置落地后接入。页面进入往返缓存时保留实例，真正退出时统一释放。
- `editorViews.ts` 连接顶栏、状态行、侧栏、大纲与阅读位置。先读取大纲折叠偏好，再订阅编辑器通知，最后才允许文件事件触发首次绘制。
- `appControllers.ts` 装配文件、图片和菜单控制器。窗口命令与菜单共用图片插入入口，文件监听与关闭保护在等设置前生效。
- `startupDocument.ts` 只在最初的空会话仍有效时打开壳待处理文件或预览样例。若用户已经发起打开，等待其完成。取消选择后继续启动，换过文档或退出后放弃启动加载。

执行 `bun test startupDocument` 验证启动与打开请求的先后顺序。`bun run verify:ui -- --strict --ci` 包含延迟设置、取消选择、页面缓存与退出清理的真实入口测试。

## 编辑器与文件操作

- `documentEditor.ts` 装配每个编辑器的会话、渲染、历史、焦点和文件接口。只有 `editorApp.ts` 在运行时导入这个入口，菜单、快捷键和外框通过类型声明各自需要的能力。
- `activeSurface.ts` 按实际挂载状态选择块档、源码档或大文件档。切档过程中目标档位可能已经改变，结算旧正文时仍要读旧承载。保存回执交给此时挂载的承载，源码档还要同步旧块表的磁盘基线。
- `editorChanges.ts` 管理视图和正文订阅。先更新会话脏状态与页面标记，再通知大纲、草稿和状态栏。只有编辑推进修订号，只有编辑和保存成功通知草稿。回调内重开文档会终止旧会话的通知。
- `documentLifecycle.ts` 协调打开、重载和关闭。先释放旧承载，再由 `documentSession.ts` 原地重置会话。清理、切档或通知期间即使重开同一路径，旧流程也不能继续挂载或发布大纲。
- `largeDocument.ts` 的 `prepareOpen` 先按磁盘字节数和最长连续非空行数预检，通过后才采样首屏。密度投影超预算时丢弃采样结果，直接使用大文件档。普通长文在首屏绘制前登记尾部解析任务，换文档时一并取消。
- `documentModes.ts` 的 `renderInitial` 在首屏绘制前为纯空白文档选定编辑档和初始段落。绘制时读取当前聚焦目标，首帧前的段落插入和切档可以覆盖初始选择。
- `documentModes.ts` 负责切档时交接正文、历史和块表。进入源码档时分别传入当前正文和磁盘原文。离开前先取得保留原行尾的快照，只有正文变化时才重建块表。关闭文件时直接释放旧视图和历史。
- `documentFile.ts` 提供 `editor.file`，统一草稿读取与恢复。草稿只替换正文，保留当前文件的 BOM 和行尾规则。混合行尾文件保留草稿的实际分隔符，大文件跳过草稿。
- `documentSession.ts` 提供文件状态值快照和版本比较。读取状态不序列化正文，采纳外部时间戳只推进磁盘基线。
- `fileWrite.ts` 在结算聚焦块后获取当前承载的保存快照，封装编码后的内容、保存状态和写盘回执。写盘成功后调用同一快照的 `commit()`。返回 `dirty` 表示仍有本地改动，`stale` 表示该回执已失效。
- `fileController.ts` 装配每个窗口的文件操作。会话切换完成后，只有最终生效的文档可以更新标题和检查草稿。`documentSave.ts` 串行写盘，`recoveryController.ts` 通过 `captureDraft()` 获取草稿，`fileView.ts` 更新窗口标题、空态和外部修改提示。

等待异步结果时，先用 `sameBaseline` 检查会话和磁盘基线。即使路径和时间戳相同，重开或保存也会使旧读取失效。替换正文前再检查正文修订号，或直接用 `sameFileVersion` 检查三者。用户选择保留本地改动时，只有磁盘基线变化，仍要保留待写入的草稿。

保存请求在结算聚焦块前入队，状态回调触发的下一次保存也要等待前一笔结束。发起写盘前复核会话和磁盘基线，结束通知后再检查正文版本，只有本次保存的干净版本可以安全关闭。

在仓库根目录执行 `bun test documentLifecycle documentFile editorChanges blockSurface` 验证加载、切档、通知和保存，执行 `bun run verify:ui -- --strict --session-only` 验证真实编辑器和草稿流程。

## 打开文件、窗口换绑与外部修改

- `fileOpen.ts` 统一处理文件选择、最近打开、冷启动和壳转发。读取成功后才确认是否丢弃修改。新建、关文件和关窗口共用离开检查，确认只对当时的正文版本有效。
- `fileBinding.ts` 串行切换壳的路径、相对图片目录和监听器。若换绑期间发生编辑或用户改选其他文件，先恢复当前文档的绑定，再允许下一次换绑或保存。只有换绑成功且版本仍有效，才能丢弃旧草稿并切换正文。
- `fileReload.ts` 处理手动重载与磁盘通知。后台通知等待正在进行的打开操作结束，再核对原会话的磁盘基线。同一版本的并发通知共用一次读取，读取期间发生编辑时保留本地内容并提示用户。
- `fileEvents.ts` 管理壳事件和浏览器关闭保护。重复绑定只注册一次。页面退出时调用 `files.dispose()`，同时清理草稿订阅和待处理的通知。关闭单个文档时仍保留窗口订阅。
- `recentFiles.ts` 管理空态的最近文件。先展示缓存，再从壳返回的列表中取前三项。清空期间重绘不重新读取，进入加载态或切换文档后旧请求不能重画空态。点击记录仍由 `fileOpen.ts` 打开。
- `externalAppCommands.ts` 根据当前磁盘路径和设置生成菜单标签、调用外部应用或定位文件。指定应用启动成功后，只把实际使用的应用合入最新设置的使用记录。

执行 `bun test fileBinding fileReload fileEvents recentFiles externalAppCommands` 验证换绑回滚、并发打开、外部重载、事件释放、最近列表和外部应用命令。浏览器会话测试使用可控的壳接口验证确认框、标题、空态交互和实际保存内容。

## 正文读写与块内编辑

- 菜单粘贴通过 `DocumentSurface.capturePaste()` 记录发起时的 CM、正文和选区。异步读完剪贴板后，三者仍一致才提交事务。光标按 CM 归一化后的文本长度定位。
- `documentSurface.ts` 定义三种承载的统一接口。`wholeDocumentSurface.ts` 适配两种整篇编辑器，`surfaceText.ts` 处理共享的 CM 事务，`saveSnapshot.ts` 捕获写盘内容并检查回执版本。
- `blockSurface.ts` 接入块表、保存基线、查找和聚焦块历史。查找目标跟随当前会话的解析进度，同一路径重开后旧目标失效。
- `blockSurfaceEdits.ts` 按文档顺序定位首个占位。聚焦块走 CM 事务，未聚焦块与查找替换共用批量写回。尾部命中先排空解析并复核会话，内容相同时只补画尾部。
- `blockText.ts` 统一更新块原文、脏标记和预览树。键入时立即更新原文，失焦或保存时再解析。待解析的输入跟随块对象，重建块表时复用 id 不会继承旧输入。
- 查找栏只在块档提供替换。全部替换先收集改动后的定义，再解析引用，最后统一通知正文变更。仅清理原文有变化的块的历史。进入或离开源码档时关闭查找栏，避免操作旧正文。

执行 `bun test packages/editor/test/blockSurface.test.ts packages/editor/test/mdastSync.test.ts` 验证替换、保存回执和预览树更新。

## 编辑器外框

- `editorChrome.ts` 装配顶栏、状态栏和当前窗口的 PDF 导出命令。`editorTitlebar.ts` 只创建一次档位按钮。切语言时原地更新文案，保留焦点和选择。保存按钮根据脏状态立即刷新。
- `editorStatus.ts` 管理状态栏 DOM、动作订阅和输入时的延迟刷新。`statusSummary.ts` 对块表进行增量统计，从源码档读取实时文本。大文件和分片解析期间只使用后台读数。
- `editorLocale.ts` 同步语言、设置面板、侧栏、空态、加载提示和灯箱。加载时只更新提示，不触发最近文件查询。
- `pdfExport.ts` 在选路径、准备图表和实际打印前复核文档。Windows 静默导出只在遮罩内临时改为浅色，不持久化临时主题。系统打印和静默导出共用 `shell-web` 的布局与缩放清理逻辑。

执行 `bun test statusSummary pdfExport` 验证统计和导出时序。浏览器回归 `editor-chrome-verify` 通过模拟 IPC 验证 Windows 打印失败后的界面恢复。

## 设置面板

- `settingsModal.ts` 管理单个弹窗的焦点、快捷键和释放。切换语言会重建面板，保留分区和关闭回调。直接关闭、按 Esc、点击遮罩和离开页面共用同一条清理路径。
- `settingsPanel.ts` 构建分区、导航、搜索与底栏。切分区和搜索只改变可见性，保留原控件。通用行、开关及文本输入绑定在 `settingsRows.ts`。
- `settingsForm.ts` 负责表单写入，按每次操作读取最新设置，关联字段一起提交。控件共用一次设置订阅，输入时保留原始文本和光标，失焦后同步规范化的值。`settings.ts` 继续负责应用和持久化设置。
- `settingsPreferences.ts` 处理外观、阅读、编辑和 Markdown。`settingsFiles.ts` 管理文件安全选项与外部应用，旧选择器回执不能覆盖更新的选择。`settingsImages.ts` 按 `imagePipeline` 显示生效值，命令、参数或超时变化后丢弃旧测试结果。`settingsReference.ts` 构建快捷键与关于页。

执行 `bun test settingsForm` 验证写入和异步选择顺序。`bun run verify:ui -- --strict --ci` 包含 `settings-verify`，使用模拟的应用选择器和图床命令回执，不执行外部命令。

## 窗口事件与交互生命周期

- `appBindings.ts` 绑定顶栏、状态行、快捷键、右键和原生菜单。`documentClick.ts` 处理正文点击，链接先拦截默认导航，普通拖选保留选区，任务勾选与右键共用目标定位。
- `appShortcuts.ts` 读取焦点和输入法状态，`shortcutDispatch.ts` 判定按键归属。`appCommands.ts` 把原生菜单和快捷键映射到同一组命令。保存直接调用文件接口，延迟插段前核对会话、块和编辑器实例。
- `readingEvents.ts` 跟随当前正文滚动层，按帧更新大纲与侧栏。`interactionLifecycle.ts` 管理绑定的释放和迟到的壳订阅。重新绑定同一正文容器时先释放同组旧监听。

执行 `bun test shortcutDispatch appCommands interactionLifecycle` 验证快捷键和命令分派。执行 `bun run verify:ui -- --strict --ci` 验证浏览器交互、会话和预览。

## 文档菜单

- `documentMenus.ts` 连接正文右键、块把手和文件按钮。`documentMenuTarget.ts` 从当前编辑器容器提取块、任务、链接、选区和表单控件，交给 `menuTarget.ts` 判定优先级。任务的点击与右键使用同一份块内索引和原始勾选态。
- `documentMenuItems.ts` 生成标签、顺序、分隔线和禁用状态。`menuPolicy.ts` 在展示和执行时检查权限。阅读档保留复制、查找等操作，唯一允许修改正文的菜单项是勾选任务。表单编辑权限由控件自身决定。
- `documentMenuCommands.ts` 执行正文、表单、链接和文件命令。剪切整块先确认复制成功，再校验文档、档位、块对象和原文。表格和选图对话框返回时也要核对目标。已经插入的图片占位仍可在切档后完成写回。

执行 `bun test menuTarget documentMenuItems menuPolicy imageWriteback` 验证菜单规则和延迟操作。浏览器会话测试覆盖剪贴板失败、选区变化、切档和同路径重开。

## 图片插入和上传

- `imageController.ts` 负责图片菜单、预览事件和依赖装配。`imageTransfer.ts` 识别粘贴与拖放的文件和落点，整批交给同一个请求处理。
- `imageWriteback.ts` 在选图、读取拖放路径和异步写盘前记录会话与文档路径。插入经 `DocumentSurface` 写入唯一占位，完成时只替换对应地址。输入、普通保存和切档期间仍可完成写回。另存为后只清理本次占位，重开文件后不再操作正文。修改已有图片通过 `editBlock` 校验块对象和原文，并登记一次撤销。
- `imagePersistence.ts` 检查文件大小和磁盘路径，展开副本目录并按内容和设置复用任务。同一编辑器内的并发请求共享一次写盘或上传。换路径或重开文件后使用独立缓存，失败的任务允许重试。
- `imageUpload.ts` 在发起操作时固定命令、参数和超时，执行 `imagePipeline` 的复制与上传策略。上传失败时使用已有副本或补存到文档目录。暂存文件始终尝试清理，清理失败不影响已获得的地址。

执行 `bun test image` 验证去重、异常处理、上传和写回。浏览器会话测试另行覆盖跨档写回、重开同路径、批量拖放顺序和替换图片后的撤销重做。

## 块表和磁盘基线

- `blockTable.ts` 负责首屏建表与整篇重解析。只有原文和类型都相同的首尾块可沿用旧 id。重建后，块表生命周期负责清理失效预览，`editorHistory.ts` 只接回保留 id 的输入历史并丢弃绑定旧块对象的结构操作。
- `saveSnapshot.ts` 的 `acceptSave` 校验回执的会话和修订号，再更新磁盘版本。`blockBaseline.ts` 用实际写出的快照更新各块基线。写盘期间继续编辑时，当前正文保持不变。
- 块表顺序和 id 都与保存快照一致时，逐块判脏。结构有变化时，先比总长度，长度相同再逐片对照磁盘原文。撤销回磁盘内容后按当前块表重新建立干净基线。源码档由整篇 CM 独立判脏。

执行 `bun test packages/editor/test/blockTable.test.ts packages/editor/test/documentSession.test.ts` 验证块身份、切片、存盘和回执处理。

## 聚焦块和撤销历史

- `focusedBlock.ts` 协调聚焦切换。`blockEditor.ts` 挂载和释放块内 CodeMirror 与实时预览，`caretNavigation.ts` 管理定位与跨块按键。`session.focusedId` 表示待聚焦的目标。卸载时用实际挂载的块保存历史，避免拆段时把旧段的历史交给新段。保存文件沿用当前视图，保留选区和输入法组合状态。
- `editorHistory.ts` 决定一次撤销或重做交给谁。失焦块的历史只在原文匹配时接回，切档时在旧承载卸载前结算快照，换文件时清空。每个 CM 销毁后，它排队的撤销和重做也随之失效。
- `blockOperations.ts` 为每个编辑器组装结构编辑、块内容修改和历史。调用方提交编辑意图，撤销闭包留在操作内部。
- `blockStructure.ts` 负责插入、删除、拆段和合段。操作前排空尾部解析并复核会话，回放时按块对象定位，连同空白缝一起恢复。图片占位稍后会被真实地址替换，临时地址不进重做栈。
- `blockContent.ts` 的 `editBlock` 处理任务、表格和图片修改，写回前核对块身份和发起时的原文。`setBlockRaw` 用于同步块内 CM 历史和图片占位结果，避免重复记账。
- `operationHistory.ts` 先记录可撤销操作，再通知正文变更和绘制。块表重建时丢弃依赖旧块对象的历史，保留按整篇原文还原的切档快照。两者共用重做栈，重放前检查正文基线。

执行 `bun test blockOperations operationHistory editorHistory undoStack` 验证历史顺序和块操作。浏览器会话测试覆盖拆段合段后的焦点和存盘字节、中文组合输入时保存、过期弹窗和跨文件延迟按键。

## 长文解析和块绘制

- `progressiveParse.ts` 负责解析任务的启动、暂停、恢复和取消。结构编辑前用 `flush()` 同步排空剩余片段，避免在过期的切片边界上插入新块。
- `parseSchedule.ts` 控制时间片预算、滚动时的让出间隔和状态通知频率。暂停或取消会使旧回调失效。
- `progressiveBlocks.ts` 试算首屏，按批次更新块表、尾部占位和磁盘基线。收尾时合并折叠块、拆分缩进附录，保留聚焦块以及编辑或保存过的不同原文。
- `blockRenderer.ts` 管理块元素、绘制缓存、屏外占位和布局测量。普通时间片只追加尾部，文末定义引发的中段替换按块表顺序重新对齐 DOM。
- `blockTable.ts` 的 `createBlockTableLifecycle` 在绘制开始时暂停解析，最后一轮屏外占位挂完才能恢复。切到源码档时用 `detach()` 保留预览，原文未改就接着解析。重建块表或换文档时取消旧解析任务。

执行 `bun test progressiveParse progressiveBlocks` 验证调度、增量更新和解析收尾。浏览器会话测试另行检查长文的块顺序、存盘字节和跨文档焦点。

## 视图模式（三档，名字已锁定）

顶栏右侧的分段控件，三档常驻、当前档常亮：**阅读 / 编辑 / 源码**（`html[data-mode]`）。

| 档 | id | 行为 |
|---|---|---|
| 阅读 | `read` | 纯预览，点块不进编辑。默认档 |
| 编辑 | `edit` | 预览 + 点块就地改源码 |
| 源码 | `source` | 整篇源码在同一个 CodeMirror 实例中编辑 |

`editorViews.ts` 在首次加载文档前通过 `editor.subscribeView()` 接入视图更新。
文件控制器单独订阅正文变更，刷新视图不会触发草稿写入。

`viewMode.ts` 管理目标档位。失焦或通知期间再次选档时，只有最后一次选择发起交接。`documentModes.ts` 根据实际挂载情况交接正文。源码编辑器挂载失败时，恢复原档位、聚焦块和选区。

`editorHistory.ts` 在旧承载卸载前读取存盘正文，交接成功后才提交切档快照。撤销或重做切档快照时同步更新切档基线，防止下一次切档把回放误记为新编辑。未修改源码时直接复用块表和分片进度。

执行 `bun test viewMode documentLifecycle blockTable editorHistory` 验证档位、块表与历史。浏览器回归 `source-document-verify` 覆盖挂载失败重试、混合行尾和跨档重做。

三条约束：

1. **不要叫「分屏」**。它从来没有第二条栏——旧版的「分屏」档就是「预览 + 点块编辑」，
   名字在承诺一件不存在的事。真正的并排分栏与本产品「一个文档一个窗口」的模型冲突，
   要做也是另一个功能，不要借这个名字塞进视图档位。
2. **档位由编辑器持有**。点击、菜单、快捷键和文档加载都走 `editor.getViewMode()` /
   `editor.setViewMode()`。顶栏将当前档位同步到分段控件和供样式使用的 `html[data-mode]`。
3. **热键冲突**：块内的裸 CM 会接管它认识的键（`Mod-e` 行内代码、`Mod-b` 粗体…）
   并 `preventDefault`，而全局快捷键挂在 window 冒泡阶段。全局 handler 第一行必须
   `if (e.defaultPrevented) return`，否则 Windows 上 `Ctrl+E` 会既加行内代码又切档。

## 阅读主题（纸墨 + 排版性格）

一款主题 = **一套纸墨**（`src/styles/reading-themes.css`，按 `data-reading-theme` 生效）
+ **一套标定排版**（`packages/core/src/readingThemes.ts` 的 `preset`）。

- 与 `theme`（明暗）正交：`theme` 管白天/晚上，`readingTheme` 管「读起来像什么」。
  不要造「米黄夜间」这类组合项——那会立刻变成排列组合地狱。
- **数值在 core，纸墨在 CSS**。标定的字号/行距/栏宽/字体写进设置（用户可逐项微调，
  微调后卡片打「已微调」）；CSS 只写颜色与排版性格（缩进、对齐、标题处理、装饰强弱），
  不写那四项数值——写了会和设置里的滑块打架。
- 新增一款主题要同时改两处，且两侧 id 必须一致（`tools/design-audit.mjs` 会核对）。
  少一边的后果是静默的：用户选了它，页面什么都不变。
- 规格行（卡片上那行数字）格式固定四段「特征 · 字号 · 行距 · 栏宽」，
  `packages/core/test/readingThemes.test.ts` 会卡格式与数值一致。
- 主题预览卡自己带 `data-reading-theme`，所以卡上显示的纸墨就是选中后的样子；
  不要为卡片另画一套示意图，那一定会和真实效果漂移。
- 纸墨是手写的，改任何色值都要重跑 `node tools/design-audit.mjs`
  （6 款 × 明暗的正文/次级/链接对纸面必须全过 AA）。

## 红线

- 块档的 CM 实例只编焦点块。源码档和大文件档用整篇裸 CM。禁止整页预览装饰和 `Decoration.replace` widget
- 预览不执行 md 内 HTML/script；HTML 块显示为源码
- 用户文案 i18n（zh-CN + en）从第一天做
- 快捷键提示走 `keys.ts` 的 `mod()` / `modShift()`（mac 出 ⌘，Windows 出 Ctrl+），
  不要在文案里硬写 ⌘ 符号
