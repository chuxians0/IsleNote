# 知屿 IsleNote

每篇笔记是一座岛，双链是岛之间的桥。

知屿 IsleNote 是本地优先的个人文档笔记程序（类似 Obsidian），为记录实验、排障与命令而写。JetBrains 新版 IDE（IntelliJ IDEA New UI）质感界面：扁平实色面板、圆角工具窗口、细分隔线、选中行实色高亮，亮暗双主题。

![知屿 IsleNote](ui/icon.png)

## 下载

到 [Releases](https://github.com/chuxians0/IsleNote/releases) 下载带版本号的 Windows 安装包（`IsleNote_x.y.z_x64-setup.exe`），双击安装。首次运行如遇 SmartScreen 提示，点「更多信息 → 仍要运行」。

## 首次启动

第一次打开先设置知识库文档位置：选择磁盘/文件夹作为知识库（可新建或选已有文件夹，已有 Obsidian 库可直接选）。默认不预装任何文件夹和文件，知识库保持空白；想看示例可在向导里勾选「生成示例分类与笔记」。接着是「全电脑搜索」一步：检测 Everything 是否已安装、服务是否运行并显示状态，未装给官方下载链接（装好默认后台服务常驻、不用手动开启），可跳过。设置完成后播放幼鸟叼叶落书小动画（可点击跳过），然后进入主界面。第二次及以后打开直接进入主界面，记住知识库路径；设置页可改路径、重播动画，也可开关全电脑搜索、查看 Everything 状态并重新检测。

## 数据在自己手里

- 知识库就是你选的本地文件夹：笔记是 `.md` 文件，图片附件在 `assets/` 子文件夹。
- 正文图片一律相对路径引用（如 `![拓扑图](assets/20261218-001.png)`），绝不写绝对路径；整库搬到任何位置不断链。
- 可用 Git 同步到自己的私有仓库，历史版本可回溯。

## 功能（v0.4.4）

- **复制进度（v0.4.4）**：拖入文件/大文件夹、Everything 导入时显示进度条——当前文件、已复制/总大小、文件数、百分比、速度与预计剩余，完成/失败明细都有提示；复制中的目标在文件树标记「复制中」，完成前删除/重命名/移动会被拦下并说明原因，复制完自动解除。复制完及时释放文件句柄，删除遇瞬时占用自动重试。
- **Obsidian 知识库兼容（v0.4.3）**：直接打开已有 Obsidian 库，`.obsidian` 配置目录不显示、不改动；`[[双链|别名]]`、`[[笔记#标题]]`、frontmatter 别名解析、`![[嵌入]]`（图片/PDF/音频/视频/笔记含标题段）、附件按 Obsidian 附件目录习惯存放、frontmatter 属性区显示且不破坏原文、嵌套标签与属性标签、callout 提示块、表格对齐、任务列表预览勾选回写、代码块语言标记、高亮/删除线、`%%注释%%` 隐藏、反向链接。Canvas 白板与 Bases 暂不支持打开（只提示定位、绝不覆盖原文件），列为后续。
- **实时刷新与删除修复（v0.4.3）**：外部拖入复制完成后自动刷新树、展开目标文件夹并选中新文件；知识库文件夹监听（防抖），外部增删改实时更新，编辑中文件被外部改动时提示选择不静默覆盖；右键删除改移入 Windows 回收站，失败如实报错，删除后树实时消失、已打开标签关闭（修复自动保存把已删文件写回的问题）。
- **CHM 文档查看（v0.4.3）**：双击/点击 `.chm` 在应用内查看——用 Windows 自带 hh.exe 解包到临时缓存后渲染，带目录/索引导航、内部链接跳转、图片显示、全文搜索；页面在沙箱 iframe 中显示、脚本禁用。解包失败时回退用系统 hh.exe 打开并如实提示。
- **头部按钮自适应换行（v0.4.2）**：左侧栏/右侧栏/编辑区面包屑行拖窄时，头部按钮组整组自适应落到下一行完整显示，不再被遮挡截断；拖宽后自动回到一行。
- **小地图真实文字缩略（v0.4.1）**：右侧小地图改为文档真实文字的缩小版（逐行真实字符，中文 MiSans、英文/代码 JetBrains Mono，标题行深青绿/琥珀强调），像 VS Code / JetBrains 的 minimap 一样能看出字形轮廓，不再是抽象色条；点击跳行、拖动滚动、悬停行号、可视区域框保持不变。
- **大纲重新设计 + 小地图可点可拖（v0.4.0）**：大纲按 JetBrains Structure 习惯重做——H1-H6 树形层级带引导线和级别徽章（H1 深青绿、H2 青、H3 以下灰），有子标题可折叠/展开，头部有标题计数和全部展开/收起，长标题单行省略，当前章节随光标/滚动自动高亮，点击标题准确跳到该行（重复标题不跳错，代码块里的 # 不误认），大纲高度可拖分隔调整并记住。右侧小地图改为全文缩略一屏看全（标题行深青绿/琥珀强调），带可视区域框：点击跳行、按住拖动连续滚动、拖可视框滚动、悬停显示行号、滚轮滚动编辑器，设置里可关闭。
- **外部文件拖入（v0.3.9）**：从 Windows 资源管理器把文件/文件夹直接拖进知屿，按日常习惯：拖到左侧文件夹就复制进该文件夹（拖到文件行进其所在文件夹、拖到树空白进根目录），多选文件和整个文件夹都能拖；拖到编辑区时附件进 assets 并在光标处插入相对路径引用，md/txt 进当前笔记所在文件夹并插入链接；没打开笔记时拖到编辑区复制进根目录并打开拖入的笔记。同名不覆盖自动加后缀，源文件保留（复制不移动）。
- **Everything 搜索修复（v0.3.8）**：修复全电脑搜索结果文件名/路径乱码、大小显示 0 B（回复解析偏移错误）；连续快速输入时旧查询的超时提示不再覆盖最新结果。

- **三面板拖拉调宽（v0.3.7）**：左资源管理器、中间编辑区、右双链栏之间的分隔线可拖动调整大小（悬停高亮、实时跟随、最小/最大宽限制、双击恢复默认），宽度记住下次打开恢复；窗口缩放时中间区自适应。
- **浮层关闭修复（v0.3.7）**：快速打开（顶部搜索/Ctrl+P）与命令面板（Ctrl+Shift+P）点外部空白、按 Esc、窗口失焦都会关闭，再点顶部搜索可切换开关；右键菜单、对话框同样点外部/Esc 关闭，不再锁死。

- **预装空白**：选空文件夹作知识库时什么都不生成——不预装分类文件夹、不预装示例笔记、连 assets 也不提前建（插入图片/附件时按需生成）。主界面空状态有新建笔记/新建文件夹引导；首次向导可选勾选「生成示例分类与笔记」，默认不勾。已有知识库内容不受影响。

- **全电脑搜索（Everything 式）**：Ctrl+Shift+E 或命令面板打开，调用 voidtools Everything 官方接口（优先 es.exe 命令行，没有 es.exe 时走官方 IPC）秒搜全盘文件名，结果在知屿内列表显示（名称/路径/大小/修改时间，文件类型徽章同色系）。可打开文件、打开所在文件夹、一键导入当前笔记；**搜索结果可直接拖拽**：拖到左侧文件夹树任意文件夹即复制进知识库（拖拽时高亮目标文件夹，图片/PDF 等附件进 `assets/`），拖到编辑区即导入并插入相对路径引用。未安装 Everything 时友好提示并给官方下载链接，知识库内搜索不受影响。Everything 语法（`ext:pdf`、`folder:`、`size:>10mb` 等）可直接用。

- 文件夹与文件可拖动整理：树内拖拽移动（文件拖进文件夹、文件夹拖成子级、拖到空白处回根级，防环，移动后相对路径引用自动修正），拖拽影子跟随、目标高亮、Esc 取消。界面为 JetBrains 新版 IDE 质感：扁平实色面板、圆角工具窗口、细分隔线、选中行实色高亮、标签页圆角、实色卡片浮层；中文 MiSans、英文/代码 JetBrains Mono。
- 多级文件夹树、标签页、面包屑、大纲；文件夹分类配色、文件类型徽章（MD/PDF/IMG/DOC/XLS/TXT/ZIP/PY 分色），子文件夹同色系。
- Markdown / 纯文本 / 富文本三模式，分栏预览；`[[双链]]` 跳转与创建，标签，全文搜索。
- 图片粘贴（Ctrl+V）/拖拽/插入，自动存 assets 并写相对路径；附件添加，PDF 与图片程序内预览。
- 命令面板 Ctrl+Shift+P、快速打开 Ctrl+P、全局搜索 Ctrl+Shift+F、代码片段（ospf/vlan/acl/nat/vrrp/dhcp + Tab）、禅模式、小地图、底部日志面板、状态栏可点。
- 实验记录 / 排障记录 / 命令卡片模板。Git 同步入口已暂时取消，后续版本带登录/创建仓库入口再做完整同步。
- 关于页应用内自动更新（检查新版、下载进度、自动安装重启；旧版需手动装一次带自动更新的版本）。关闭窗口可询问退出或最小化到系统托盘，设置里可改默认行为。
- 设置：知识库路径、附件文件夹名、图片命名规则、主题（亮/暗/跟随系统）、界面字体大小与编辑器字号（可调）、彩色图标、小地图、设置 JSON；关于页含版本号与归属权、检查更新入口。

## 归属权与防骗提示

© 2026 混屿工作室 · chuxians。混屿工作室出品，个人开源项目，**完全免费**。

**收费卖本工具的一律是骗子。** 请只从本仓库 Releases 下载；自愿赞助与否不影响任何功能。

## 开发

Tauri 2 + 原生 JS 前端。GitHub Actions 在推送 `vX.Y.Z` tag 时云端编译 Windows NSIS 安装包并发布 Release。

```bash
npm install
npm run tauri dev    # 本地开发（需 Rust 工具链）
npm run build        # 打包
```

## 卸载说明

- 在 Windows「设置 → 应用 → 已安装的应用」里找到 **IsleNote** 点卸载（或运行安装目录里的卸载程序）。当前版本尚未代码签名，安装/卸载时如遇 SmartScreen 提示，点「更多信息 → 仍要运行」。
- **卸载不会删除你的知识库**：知识库是你自己选的本地文件夹（`.md` 笔记 + `assets/` 附件），不在安装目录里，卸载后原样保留；不用了手动删那个文件夹即可。升级直接覆盖安装，知识库同样不受影响。
- 程序自身的设置（知识库路径、主题、字号等）存在本机应用数据目录（`%LOCALAPPDATA%` 下的 `com.chuxians.islenote`）里，卸载后如仍残留、想彻底清理，手动删除该文件夹即可；删它不影响知识库里的任何笔记。

## Code signing policy

> **Status: draft — not yet applied.** This project plans to apply for free code signing through the SignPath Foundation program once it has built up a verifiable public reputation (users, releases, third-party references). It has **not applied yet and is not approved**; current release binaries are **unsigned**. This section is prepared in advance so the policy is public before any application, and will be updated when an application is submitted and decided.

Planned statement upon approval: "Free code signing provided by SignPath.io, certificate by SignPath Foundation" ([SignPath.io](https://about.signpath.io) / [SignPath Foundation](https://signpath.org)).

**Team roles** (single-maintainer project; one person currently holds all three roles):

- **Authors**: [chuxians0](https://github.com/chuxians0) — trusted to modify the source code in this repository without additional review.
- **Reviewers**: [chuxians0](https://github.com/chuxians0) — reviews every change proposed by people who are not committers (pull requests).
- **Approvers**: [chuxians0](https://github.com/chuxians0) — approves each signing request and decides whether a release may be code signed.

All team members are required to use multi-factor authentication for both GitHub and SignPath access. Release binaries are built from this repository's source code by GitHub Actions (`.github/workflows/release.yml`, Tauri 2 + NSIS installer); signing, once approved, will only cover this project's own installer built that way.

**Privacy policy**: This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. IsleNote is local-first: notes and attachments live only in the knowledge-base folder the user chooses, settings stay on the local machine, and there is no telemetry, no account and no cloud sync built in. Network access happens only when the user explicitly asks for it — clicking "check for updates" / repository links opens GitHub in the browser, and the optional Git sync talks only to the remote the user configured for their own knowledge-base repository.

## 许可证

MIT
