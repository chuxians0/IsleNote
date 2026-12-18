# 知屿 IsleNote

每篇笔记是一座岛，双链是岛之间的桥。

知屿 IsleNote 是本地优先的个人文档笔记程序（类似 Obsidian），为记录实验、排障与命令而写。VS Code 质感界面，亮暗双主题。

![知屿 IsleNote](ui/icon.png)

## 下载

到 [Releases](https://github.com/chuxians0/IsleNote/releases) 下载带版本号的 Windows 安装包（`IsleNote_x.y.z_x64-setup.exe`），双击安装。首次运行如遇 SmartScreen 提示，点「更多信息 → 仍要运行」。

## 首次启动

第一次打开先设置知识库文档位置：选择磁盘/文件夹作为知识库（可新建或选已有文件夹，已有 Obsidian 库可直接选）。设置成功后播放幼鸟叼叶落书小动画（可点击跳过），然后进入主界面。第二次及以后打开直接进入主界面，记住知识库路径；设置页可改路径、重播动画。

## 数据在自己手里

- 知识库就是你选的本地文件夹：笔记是 `.md` 文件，图片附件在 `assets/` 子文件夹。
- 正文图片一律相对路径引用（如 `![拓扑图](assets/20261218-001.png)`），绝不写绝对路径；整库搬到任何位置不断链。
- 可用 Git 同步到自己的私有仓库，历史版本可回溯。

## 功能（v0.1.0）

- 多级文件夹树、标签页、面包屑、大纲；文件夹分类配色、文件类型徽章（MD/PDF/IMG/DOC/XLS/TXT/ZIP/PY 分色），子文件夹同色系。
- Markdown / 纯文本 / 富文本三模式，分栏预览；`[[双链]]` 跳转与创建，标签，全文搜索。
- 图片粘贴（Ctrl+V）/拖拽/插入，自动存 assets 并写相对路径；附件添加，PDF 与图片程序内预览。
- 命令面板 Ctrl+Shift+P、快速打开 Ctrl+P、全局搜索 Ctrl+Shift+F、代码片段（ospf/vlan/acl/nat/vrrp/dhcp + Tab）、禅模式、小地图、底部日志面板、状态栏可点。
- 实验记录 / 排障记录 / 命令卡片模板；Git 改动查看与一键提交同步（需知识库已是 Git 仓库）。
- 设置：知识库路径、附件文件夹名、图片命名规则、主题（亮/暗/跟随系统）、字号、彩色图标、小地图、设置 JSON；关于页含版本号与归属权、检查更新入口。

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

## 许可证

MIT
