"use strict";
const T = window.__TAURI__;
const invoke = T ? T.core.invoke : async () => { throw new Error("请在 IsleNote EXE 中运行"); };
const convertFileSrc = T ? T.core.convertFileSrc : (p) => p;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const settings = Object.assign({
  vault: "", assets: "assets", naming: "date", theme: "dark",
  fontSize: 15, uiFontSize: 15, colorIcons: true, minimap: true, everythingEnabled: true, closeAction: "ask",
  sidebarW: 288, rightbarW: 248
}, JSON.parse(localStorage.getItem("islenote-settings") || "{}"));
if (!settings._fontV3) { settings.uiFontSize = Math.max(15, settings.uiFontSize || 15); settings.fontSize = Math.max(15, settings.fontSize || 15); settings._fontV3 = true; localStorage.setItem("islenote-settings", JSON.stringify(settings)); }
function saveSettings() { localStorage.setItem("islenote-settings", JSON.stringify(settings)); syncSettingsUI(); }

let tree = [];           // vault entries
let flatFiles = [];      // all files flat
let tabs = [];           // {path, rel, name, content, dirty, mode}
let activeTab = -1;
let selectedDir = "";    // rel dir for new note/folder ("" = root)
let splitOn = false;
let paletteMode = "command";
let paletteItems = [], paletteSel = 0;

const FOLDER_COLORS = {
  "数通实验": "#0f766e", "系统运维": "#f59e0b", "排障记录": "#ef4444",
  "命令卡片": "#a78bfa", "软考错题": "#fb923c", "assets": "#6e6e6e"
};
const PALETTE12 = ["#0f766e","#14b8a6","#38bdf8","#2563eb","#a78bfa","#ec4899","#ef4444","#fb923c","#f59e0b","#84cc16","#16a34a","#6e6e6e"];
const folderColorOverride = JSON.parse(localStorage.getItem("islenote-folder-colors") || "{}");
const BADGES = [
  [/\.md$|\.markdown$/i, "MD", "#0f766e"], [/\.pdf$/i, "PDF", "#dc2626"],
  [/\.(png|jpe?g|gif|webp|bmp|svg)$/i, "IMG", "#16a34a"], [/\.docx?$/i, "DOC", "#2563eb"],
  [/\.xlsx?$/i, "XLS", "#059669"], [/\.txt$/i, "TXT", "#6e6e6e"],
  [/\.(zip|rar|7z)$/i, "ZIP", "#b45309"], [/\.(py|js|ts|sh|ps1|bat)$/i, "PY", "#ca8a04"],
  [/\.pptx?$/i, "PPT", "#ea580c"]
];
function badgeFor(name) {
  for (const [re, label, color] of BADGES) if (re.test(name)) return { label, color };
  return { label: "FILE", color: "#6e6e6e" };
}
function folderColor(rel, depth) {
  if (!settings.colorIcons) return "#8a958c";
  const top = rel.split("/")[0];
  let base = folderColorOverride[rel] || FOLDER_COLORS[top];
  if (!base) {
    let h = 0; for (const c of top) h = (h * 31 + c.charCodeAt(0)) % 360;
    base = `hsl(${h},55%,45%)`;
  }
  if (depth > 0 && base.startsWith("#")) {
    const n = parseInt(base.slice(1), 16);
    const f = Math.min(0.22 * depth, 0.55);
    const r = Math.round(((n >> 16) & 255) + (255 - ((n >> 16) & 255)) * f);
    const g = Math.round(((n >> 8) & 255) + (255 - ((n >> 8) & 255)) * f);
    const b = Math.round((n & 255) + (255 - (n & 255)) * f);
    return `rgb(${r},${g},${b})`;
  }
  return base;
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const joinPath = (a, b) => a.replace(/[\\/]+$/, "") + "\\" + b.replace(/\//g, "\\");
const dirOf = (rel) => rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
function relFromTo(fromDirRel, targetRel) {
  const from = fromDirRel ? fromDirRel.split("/") : [];
  const to = targetRel.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return "../".repeat(from.length - i) + to.slice(i).join("/");
}
function log(msg) {
  const el = $("#panelLog");
  el.textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
  el.scrollTop = el.scrollHeight;
}
let toastTimer = null;
function toast(msg) {
  const el = $("#toast"); el.textContent = msg; el.classList.remove("hidden");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add("hidden"), 3600);
  log(msg);
}


/* ---------- 自绘对话框（替代原生 prompt / confirm / alert） ---------- */
let dialogResolve = null;
function closeAppDialog(value) {
  if (!dialogResolve) return;
  const resolve = dialogResolve;
  dialogResolve = null;
  $("#appDialog").classList.add("hidden");
  resolve(value);
}
function showAppDialog({ title, message = "", label = "", value = "", placeholder = "", confirmText = "确定", cancelText = "取消", extraText = "", input = false, selectValue = true }) {
  if (dialogResolve) closeAppDialog(input ? null : false);
  return new Promise((resolve) => {
    dialogResolve = resolve;
    $("#dialogTitle").textContent = title;
    const msg = $("#dialogMessage");
    msg.textContent = message;
    msg.classList.toggle("hidden", !message);
    const lab = $("#dialogLabel");
    lab.textContent = label;
    lab.classList.toggle("hidden", !input || !label);
    const field = $("#dialogInput");
    field.value = value;
    field.placeholder = placeholder;
    field.classList.toggle("hidden", !input);
    $("#dialogOk").textContent = confirmText;
    $("#dialogCancel").textContent = cancelText;
    $("#dialogExtra").textContent = extraText;
    $("#dialogExtra").classList.toggle("hidden", !extraText);
    $("#appDialog").classList.remove("hidden");
    requestAnimationFrame(() => {
      if (input) {
        field.focus();
        if (selectValue) field.select();
        else field.setSelectionRange(field.value.length, field.value.length);
      } else {
        $("#dialogOk").focus();
      }
    });
  });
}
function askPrompt(title, value = "", options = {}) {
  return showAppDialog({ title, label: options.label || title, value, placeholder: options.placeholder || "", confirmText: options.confirmText || "确定", input: true });
}
function askConfirm(title, message = "", options = {}) {
  return showAppDialog({ title, message, confirmText: options.confirmText || "确定", cancelText: options.cancelText || "取消", input: false });
}
$("#dialogOk").addEventListener("click", () => {
  const field = $("#dialogInput");
  closeAppDialog(field.classList.contains("hidden") ? true : field.value.trim());
});
$("#dialogExtra").addEventListener("click", () => closeAppDialog("extra"));
$("#dialogCancel").addEventListener("click", () => {
  const field = $("#dialogInput");
  closeAppDialog(field.classList.contains("hidden") ? false : null);
});
$("#appDialog").addEventListener("mousedown", (e) => {
  if (e.target === e.currentTarget) $("#dialogCancel").click();
});
$("#appDialog").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); $("#dialogCancel").click(); }
  else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); $("#dialogOk").click(); }
});

/* ---------- theme ---------- */
function applyTheme() {
  let t = settings.theme;
  if (t === "system") t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = t;
  $("#stTheme").textContent = t === "dark" ? "暗色主题" : "亮色主题";
  document.documentElement.style.setProperty("--ui-font", settings.uiFontSize + "px");
  document.documentElement.style.setProperty("--side-font", settings.uiFontSize + "px");
  document.documentElement.style.setProperty("--editor-font", settings.fontSize + "px");
  $("#editor").style.fontSize = settings.fontSize + "px";
  $("#lineNums").style.fontSize = (settings.fontSize - 1) + "px";
  $("#richEditor").style.fontSize = (settings.fontSize + 0.5) + "px";
  $("#preview").style.fontSize = settings.fontSize + "px";
  updateMinimapVisibility(); drawMinimap();
}
function toggleTheme() {
  settings.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  saveSettings(); applyTheme(); toast("已切换为" + (settings.theme === "dark" ? "暗色" : "亮色") + "主题");
}

/* ---------- vault / tree ---------- */
async function pickVault() {
  try {
    const picked = await T.dialog.open({ directory: true, multiple: false, title: "选择知识库文件夹" });
    if (!picked) return;
    settings.vault = picked; saveSettings();
    await loadTree();
    toast("知识库已打开：" + picked);
  } catch (e) { toast("选择文件夹失败：" + e); }
}
async function seedVault() {
  const samples = [
    ["数通实验/OSPF/OSPF基础配置.md", "# OSPF 基础配置\n\n## 实验拓扑\n\nR1、R2、R3 三台路由器在 area 0 里建邻居。拓扑图粘贴截图即可插入，图片存 assets 文件夹、正文写相对路径。\n\n## 配置命令\n\n```\n[R1] ospf 1 router-id 1.1.1.1\n[R1-ospf-1] area 0\n[R1-ospf-1-area-0.0.0.0] network 10.0.12.0 0.0.0.255\n```\n\n## 验证结果\n\n邻居状态 Full，互 ping 通。\n\n关联：[[BFD]] [[VRRP+BFD 联动]]\n\n#OSPF #路由 #软考下午题\n"],
    ["系统运维/Linux服务排障.md", "# Linux 服务排障\n\n## 常用命令\n\n```\nsystemctl status nginx\njournalctl -u nginx -n 50\nss -tlnp | grep 80\n```\n\n#Linux #排障\n"],
    ["排障记录/eNSP报错40排查.md", "# eNSP 报错 40 排查\n\n## 现象\n\nWindows 11 更新后 AR 启动报错 40。\n\n## 解决\n\n关 VBS 重启，Host-Only 网卡绑定名改 #2。\n\n#eNSP #Windows\n"],
    ["命令卡片/VLAN与Trunk.md", "# VLAN 与 Trunk\n\n```\n[SW1] vlan batch 10 20\n[SW1-GigabitEthernet0/0/1] port link-type trunk\n[SW1-GigabitEthernet0/0/1] port trunk allow-pass vlan 10 20\n```\n\n#交换 #命令\n"],
    ["软考错题/子网划分速算.md", "# 子网划分速算\n\n借位、可用主机数、广播地址一次算清。\n\n#软考 #计算\n"]
  ];
  for (const [rel, content] of samples) {
    await invoke("write_text", { path: joinPath(settings.vault, rel), content });
  }
  await invoke("create_dir", { path: joinPath(settings.vault, settings.assets) });
  await loadTree();
  toast("已生成示例笔记与分类文件夹，可以开始记录了");
}
async function loadTree() {
  if (!settings.vault) return;
  tree = await invoke("list_tree", { root: settings.vault });
  flatFiles = [];
  (function flat(list) { for (const e of list) { if (e.is_dir) flat(e.children); else flatFiles.push(e); } })(tree);
  $("#vaultPath").textContent = settings.vault;
  $("#titleCenterText").textContent = "知屿 IsleNote — " + settings.vault;
  $("#welcome").classList.add("hidden");
  $("#emptyState").classList.toggle("hidden", tree.length > 0 || !!cur());
  renderTree(); renderGraph(); updateStatus();
}
const expanded = new Set(JSON.parse(localStorage.getItem("islenote-expanded") || "[]"));
function renderTree() {
  const box = $("#tree"); box.innerHTML = "";
  const render = (list, depth) => {
    for (const e of list) {
      const row = document.createElement("div");
      row.className = "trow" + (tabs[activeTab] && tabs[activeTab].rel === e.rel ? " sel" : "");
      row.dataset.rel = e.rel; row.dataset.dir = e.is_dir ? "1" : "";
      row.style.paddingLeft = (10 + depth * 16) + "px";
      if (e.is_dir) {
        const open = expanded.has(e.rel);
        row.innerHTML = `<span class="chev">${open ? "▾" : "▸"}</span>` +
          `<svg class="folderIcon" viewBox="0 0 24 24" fill="${folderColor(e.rel, depth)}"><path d="M3 5a2 2 0 012-2h4l2 2h8a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>` +
          `<span>${esc(e.name)}</span>`;
        row.onclick = () => {
          if (justDragged()) return;
          selectedDir = e.rel;
          open ? expanded.delete(e.rel) : expanded.add(e.rel);
          localStorage.setItem("islenote-expanded", JSON.stringify([...expanded]));
          renderTree();
        };
        row.oncontextmenu = (ev) => { ev.preventDefault(); folderMenu(ev, e); };
        bindTreeDrag(row, e);
        box.appendChild(row);
        if (open) render(e.children, depth + 1);
      } else {
        const b = badgeFor(e.name);
        row.innerHTML = `<span class="chev"></span><span class="badge" style="background:${settings.colorIcons ? b.color : "#6e6e6e"}">${b.label}</span><span>${esc(e.name)}</span>`;
        row.onclick = () => { if (!justDragged()) openFile(e); };
        row.oncontextmenu = (ev) => { ev.preventDefault(); fileMenu(ev, e); };
        bindTreeDrag(row, e);
        box.appendChild(row);
      }
    }
  };
  render(tree, 0);
}

/* ---------- 树内拖拽移动 ---------- */
function normRel(rel) {
  const out = [];
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop(); else out.push(seg);
  }
  return out.join("/");
}
function canDropTree(entry, targetDir) {
  if (!entry) return false;
  if (dirOf(entry.rel) === targetDir) return false;               // 已在该目录
  if (entry.is_dir && (targetDir === entry.rel || targetDir.startsWith(entry.rel + "/"))) return false; // 防环
  return true;
}
async function fixRefsAfterMove(entry, newRel) {
  // 修正被移动笔记内部的相对路径引用（图片/附件/链接）
  const moved = flatFiles.filter(f => entry.is_dir
    ? f.rel.startsWith(entry.rel + "/") : f.rel === entry.rel);
  for (const f of moved) {
    if (!/\.(md|markdown|txt)$/i.test(f.name)) continue;
    const fNewRel = newRel + f.rel.slice(entry.rel.length);
    let content;
    try { content = await invoke("read_text", { path: joinPath(settings.vault, fNewRel) }); } catch (e) { continue; }
    const fixed = content.replace(/(!?\[[^\]]*\]\()([^)\s]+)(\))/g, (m, pre, target, post) => {
      if (/^(https?:|data:|#|\/|[a-zA-Z]:)/i.test(target)) return m;
      let abs = normRel((dirOf(f.rel) ? dirOf(f.rel) + "/" : "") + decodeURIComponent(target));
      if (abs === entry.rel || abs.startsWith(entry.rel + "/")) abs = newRel + abs.slice(entry.rel.length);
      return pre + relFromTo(dirOf(fNewRel), abs) + post;
    });
    if (fixed !== content) await invoke("write_text", { path: joinPath(settings.vault, fNewRel), content: fixed });
  }
}
async function moveTreeEntry(entry, targetDir) {
  if (!canDropTree(entry, targetDir)) return;
  const newRel = (targetDir ? targetDir + "/" : "") + entry.name;
  try {
    await invoke("rename_path", { from: entry.path, to: joinPath(settings.vault, newRel) });
  } catch (e) { toast("移动失败：" + e); return; }
  await fixRefsAfterMove(entry, newRel);
  for (const t of tabs) {
    if (t.rel === entry.rel || t.rel.startsWith(entry.rel + "/")) {
      t.rel = newRel + t.rel.slice(entry.rel.length);
      t.path = joinPath(settings.vault, t.rel);
      try { t.content = await invoke("read_text", { path: t.path }); } catch (e) {}
    }
  }
  const remap = (r) => (r === entry.rel || r.startsWith(entry.rel + "/")) ? newRel + r.slice(entry.rel.length) : r;
  const exp = [...expanded].map(remap); expanded.clear(); exp.forEach(r => expanded.add(r));
  if (targetDir) expanded.add(targetDir);
  selectedDir = remap(selectedDir);
  localStorage.setItem("islenote-expanded", JSON.stringify([...expanded]));
  await loadTree(); renderTabs(); showActive();
  toast(`已移动到 ${targetDir || "知识库根目录"}：${entry.name}`);
}
/* 指针事件自绘拖拽（不用 HTML5 dragstart：Tauri 窗口默认 dragDropEnabled
   会拦截 WebView2 的 HTML5 拖拽，真机拖不动；指针事件不受影响） */
let lastDragEndAt = 0;
function justDragged() { return Date.now() - lastDragEndAt < 350; }
function bindTreeDrag(row, e) {
  bindPointerDrag(row, { kind: "tree", entry: e, label: e.name });
}
function bindPointerDrag(sourceEl, payload) {
  sourceEl.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || ev.target.closest("button")) return;
    const startX = ev.clientX, startY = ev.clientY;
    let dragging = false, ghost = null, drop = null, hoverTimer = null;
    const clearHi = () => {
      $$(".trow.dropTarget").forEach(x => x.classList.remove("dropTarget"));
      $("#tree").classList.remove("dropRoot");
      $("#editorArea").classList.remove("dropTarget");
    };
    const cleanup = () => {
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onCancel, true);
      document.removeEventListener("keydown", onKey, true);
      if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
      if (ghost) ghost.remove();
      sourceEl.classList.remove("dragging");
      document.body.classList.remove("ptr-dragging");
      clearHi();
    };
    const targetAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      if (!el || !el.closest) return null;
      if (payload.kind === "everything") {
        const act = el.closest('.act[data-view="files"]');
        if (act) return { type: "hoverFiles" };
        if (el.closest("#editorArea")) return { type: "editor" };
      }
      const row = el.closest(".trow");
      if (row && row.dataset.rel !== undefined) {
        const targetDir = row.dataset.dir ? row.dataset.rel : dirOf(row.dataset.rel);
        if (payload.kind === "tree") {
          return canDropTree(payload.entry, targetDir) ? { type: "dir", dir: targetDir, row } : null;
        }
        return { type: "dir", dir: targetDir, row };
      }
      if (el.closest("#tree")) {
        if (payload.kind === "tree" && !canDropTree(payload.entry, "")) return null;
        return { type: "root", dir: "" };
      }
      return null;
    };
    const onMove = (mv) => {
      if (!dragging) {
        if (Math.hypot(mv.clientX - startX, mv.clientY - startY) < 5) return;
        dragging = true;
        ghost = document.createElement("div");
        ghost.className = "dragGhost";
        ghost.textContent = payload.label;
        document.body.appendChild(ghost);
        sourceEl.classList.add("dragging");
        document.body.classList.add("ptr-dragging");
      }
      mv.preventDefault();
      ghost.style.left = (mv.clientX + 14) + "px";
      ghost.style.top = (mv.clientY + 16) + "px";
      // 树内拖到上下边缘自动滚动
      const treeEl = $("#tree"), tr = treeEl.getBoundingClientRect();
      if (mv.clientX >= tr.left && mv.clientX <= tr.right) {
        if (mv.clientY < tr.top + 28) treeEl.scrollTop -= 12;
        else if (mv.clientY > tr.bottom - 28) treeEl.scrollTop += 12;
      }
      drop = targetAt(mv.clientX, mv.clientY);
      clearHi();
      if (drop && drop.type === "dir" && drop.row) drop.row.classList.add("dropTarget");
      else if (drop && drop.type === "root") $("#tree").classList.add("dropRoot");
      else if (drop && drop.type === "editor") $("#editorArea").classList.add("dropTarget");
      // Everything 结果拖到「笔记」按钮悬停自动切回文件夹树
      if (drop && drop.type === "hoverFiles") {
        if (!hoverTimer) hoverTimer = setTimeout(() => { hoverTimer = null; switchView("files"); }, 350);
      } else if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
      ghost.classList.toggle("noDrop", !drop || drop.type === "hoverFiles");
    };
    const finish = (commit) => {
      const wasDragging = dragging, d = drop;
      cleanup();
      if (!wasDragging) return;
      lastDragEndAt = Date.now();
      if (!commit || !d) return;
      if (payload.kind === "tree") {
        if (d.type === "dir" || d.type === "root") moveTreeEntry(payload.entry, d.dir);
      } else if (d.type === "dir" || d.type === "root") {
        dropEverythingOnFolder(payload.item, d.dir);
      } else if (d.type === "editor") {
        insertEverythingRef(payload.item, cur() ? dirOf(cur().rel) : "")
          .catch(err => toast("拖入失败：" + err));
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (ke) => { if (ke.key === "Escape") finish(false); };
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onCancel, true);
    document.addEventListener("keydown", onKey, true);
  });
}

function showMenu(ev, items) {
  const m = $("#ctxMenu"); m.innerHTML = "";
  for (const [label, fn] of items) {
    const d = document.createElement("div"); d.textContent = label;
    d.onclick = () => { m.classList.add("hidden"); fn(); };
    m.appendChild(d);
  }
  m.style.left = ev.clientX + "px"; m.style.top = ev.clientY + "px";
  m.classList.remove("hidden");
}
document.addEventListener("click", (e) => { if (!e.target.closest("#ctxMenu")) closeCtxMenu(); });
function folderMenu(ev, e) {
  showMenu(ev, [
    ["在此新建笔记", () => newNote(null, e.rel)],
    ["新建子文件夹", () => newFolder(e.rel)],
    ["重命名", () => renameEntry(e)],
    ["换颜色", () => {
      const c = PALETTE12[Math.floor(Math.random() * PALETTE12.length)];
      folderColorOverride[e.rel] = c;
      localStorage.setItem("islenote-folder-colors", JSON.stringify(folderColorOverride));
      renderTree(); toast("文件夹颜色已更换（再点一次再换）");
    }],
    ["删除文件夹", async () => {
      if (!await askConfirm("删除文件夹", `删除文件夹「${e.name}」及其全部内容？此操作不可恢复。`, { confirmText: "删除" })) return;
      await invoke("delete_path", { path: e.path }); await loadTree(); toast("已删除 " + e.rel);
    }]
  ]);
}
function fileMenu(ev, e) {
  showMenu(ev, [
    ["打开", () => openFile(e)],
    ["重命名", () => renameEntry(e)],
    ["在资源管理器中显示", async () => { try { await T.opener.revealItemInDir(e.path); } catch (err) { toast("" + err); } }],
    ["删除", async () => {
      if (!await askConfirm("删除文件", `删除「${e.name}」？此操作不可恢复。`, { confirmText: "删除" })) return;
      await invoke("delete_path", { path: e.path });
      tabs = tabs.filter(t => t.rel !== e.rel); activeTab = Math.min(activeTab, tabs.length - 1);
      await loadTree(); renderTabs(); showActive();
    }]
  ]);
}
async function renameEntry(e) {
  const name = await askPrompt("重命名", e.name, { label: "新名称", confirmText: "重命名" });
  if (!name || name === e.name) return;
  const toRel = (dirOf(e.rel) ? dirOf(e.rel) + "/" : "") + name;
  try {
    await invoke("rename_path", { from: e.path, to: joinPath(settings.vault, toRel) });
    const t = tabs.find(t => t.rel === e.rel);
    if (t) { t.rel = toRel; t.path = joinPath(settings.vault, toRel); t.name = name; }
    await loadTree(); renderTabs(); showActive();
  } catch (err) { toast("重命名失败：" + err); }
}
async function newNote(template, dir = "") {
  if (!settings.vault) return pickVault();
  const name = await askPrompt("新建笔记", "未命名笔记", { label: `笔记名称（不用写 .md）· 位置：${dir || "知识库根目录"}`, confirmText: "创建" });
  if (!name) return;
  const rel = (dir ? dir + "/" : "") + name.replace(/\.md$/i, "") + ".md";
  const content = template || `# ${name}\n\n`;
  try {
    if (await invoke("path_exists", { path: joinPath(settings.vault, rel) })) return toast("同名笔记已存在");
    await invoke("write_text", { path: joinPath(settings.vault, rel), content });
    if (dir) expanded.add(dir);
    await loadTree();
    openFile(flatFiles.find(f => f.rel === rel));
  } catch (e) { toast("新建失败：" + e); }
}
async function newFolder(dir = "") {
  if (!settings.vault) return pickVault();
  const name = await askPrompt("新建文件夹", "新建文件夹", { label: `文件夹名称（可多级，如 OSPF/邻居状态）· 位置：${dir || "知识库根目录"}`, confirmText: "创建" });
  if (!name) return;
  const rel = (dir ? dir + "/" : "") + name;
  await invoke("create_dir", { path: joinPath(settings.vault, rel) });
  expanded.add(rel); if (dir) expanded.add(dir);
  await loadTree(); toast("已创建文件夹 " + rel);
}

/* ---------- tabs / editor ---------- */
async function openFile(entry) {
  if (!entry) return;
  const exist = tabs.findIndex(t => t.rel === entry.rel);
  if (exist >= 0) { activeTab = exist; renderTabs(); showActive(); return; }
  let content = "";
  const isText = /\.(md|markdown|txt|py|js|ts|sh|json|log)$/i.test(entry.name);
  if (isText) {
    try { content = await invoke("read_text", { path: entry.path }); }
    catch (e) { toast("读取失败：" + e); return; }
  }
  tabs.push({ path: entry.path, rel: entry.rel, name: entry.name, content, dirty: false, mode: "md" });
  activeTab = tabs.length - 1;
  renderTabs(); showActive(); renderTree();
}
function cur() { return tabs[activeTab]; }
function renderTabs() {
  const box = $("#tabs"); box.innerHTML = "";
  tabs.forEach((t, i) => {
    const d = document.createElement("div");
    d.className = "tab" + (i === activeTab ? " on" : "");
    d.innerHTML = `<span>${esc(t.name)}</span>${t.dirty ? '<span class="dirty">●</span>' : ""}<span class="x">×</span>`;
    d.onclick = (ev) => {
      if (ev.target.classList.contains("x")) { closeTab(i); return; }
      syncFromEditor(); activeTab = i; renderTabs(); showActive(); renderTree();
    };
    box.appendChild(d);
  });
}
async function closeTab(i) {
  if (tabs[i].dirty && !await askConfirm("关闭笔记", "这篇笔记有未保存改动，确定关闭？", { confirmText: "关闭" })) return;
  tabs.splice(i, 1);
  activeTab = Math.min(activeTab, tabs.length - 1);
  renderTabs(); showActive();
}
function syncFromEditor() {
  const t = cur(); if (!t) return;
  if (t.mode === "rich") {
    const md = htmlToMd($("#richEditor").innerHTML);
    if (md !== t.content) { t.content = md; t.dirty = true; }
  } else if (/\.(md|markdown|txt)$/i.test(t.name)) {
    const v = $("#editor").value;
    if (v !== t.content) { t.content = v; t.dirty = true; }
  }
}
function showActive() {
  const t = cur();
  $("#editWrap").classList.toggle("hidden", !t);
  $("#emptyState").classList.toggle("hidden", !!t || tree.length > 0 || !settings.vault);
  if (!t) { $("#crumbPath").textContent = ""; updateStatus(); renderRight(); renderOutline(); updateMinimapVisibility(); return; }
  $("#crumbPath").textContent = t.rel.split("/").join(" › ");
  const isPdf = /\.pdf$/i.test(t.name);
  const isImg = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(t.name);
  $("#pdfPane").classList.toggle("hidden", !(isPdf || isImg));
  $("#sourcePane").classList.toggle("hidden", isPdf || isImg);
  $("#previewPane").classList.toggle("hidden", isPdf || isImg || !splitOn || t.mode !== "md");
  if (isPdf || isImg) {
    $("#pdfFrame").src = convertFileSrc(t.path);
  } else {
    $("#editor").value = t.content;
    $("#richEditor").innerHTML = mdToHtml(t.content, t);
    applyMode(); refreshEditorMeta();
  }
  $$("#modeBtns [data-mode]").forEach(b => b.classList.toggle("on", b.dataset.mode === t.mode));
  $("#btnSplit").classList.toggle("on", splitOn);
  updateStatus(); renderRight(); renderOutline();
}
function applyMode() {
  const t = cur(); if (!t) return;
  $("#editor").classList.toggle("hidden", t.mode === "rich");
  $("#lineNums").classList.toggle("hidden", t.mode === "rich");
  $("#richEditor").classList.toggle("hidden", t.mode !== "rich");
  $("#previewPane").classList.toggle("hidden", !splitOn || t.mode !== "md");
  if (t.mode === "md") $("#preview").innerHTML = mdToHtml(t.content, t);
  updateMinimapVisibility();
}
async function saveCurrent(silent) {
  const t = cur(); if (!t) return;
  syncFromEditor();
  try {
    await invoke("write_text", { path: t.path, content: t.content });
    t.dirty = false; renderTabs(); updateStatus(); renderRight(); renderOutline();
    if (!silent) toast("已保存 " + t.rel);
  } catch (e) { toast("保存失败：" + e); }
}
let autosaveTimer = null;
function onEdit() {
  const t = cur(); if (!t) return;
  syncFromEditor(); renderTabs(); refreshEditorMeta(); updateStatus(); scheduleOutline();
  if (splitOn && t.mode === "md") $("#preview").innerHTML = mdToHtml(t.content, t);
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { if (t.dirty) saveCurrent(true); }, 1500);
}
function editorLineHeight() {
  const ed = $("#editor");
  const lh = parseFloat(getComputedStyle(ed).lineHeight);
  return lh > 0 ? lh : settings.fontSize * 1.75;
}
function refreshEditorMeta() {
  const v = $("#editor").value;
  const lines = v.split("\n").length;
  $("#lineNums").innerHTML = Array.from({ length: lines }, (_, i) => i + 1).join("<br>");
  scheduleDrawMinimap();
  syncScroll();
}
function syncScroll() {
  const ed = $("#editor");
  $("#lineNums").scrollTop = ed.scrollTop;
  updateMinimapViewport();
  scheduleOutlineCurrent();
}

/* ---------- 大纲（JetBrains Structure 式） ---------- */
let outlineItems = [];            // [{level,text,line,offset,key,hasChildren}]
const outlineCollapsedByRel = {}; // rel -> Set(key)
function outlineCollapsedSet() {
  const t = cur(); if (!t) return new Set();
  if (!outlineCollapsedByRel[t.rel]) outlineCollapsedByRel[t.rel] = new Set();
  return outlineCollapsedByRel[t.rel];
}
function parseHeadings(content) {
  const lines = content.split("\n");
  const items = [];
  const stack = []; // {level,text}
  const seen = {};
  let inFence = false, offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    else if (!inFence) {
      const m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (m) {
        const level = m[1].length, text = m[2].trim();
        while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
        const path = stack.map(s => s.level + ":" + s.text).join("/") + "/" + level + ":" + text;
        seen[path] = (seen[path] || 0) + 1;
        items.push({ level, text, line: i, offset, key: path + "#" + seen[path], hasChildren: false });
        stack.push({ level, text });
      }
    }
    offset += line.length + 1;
  }
  for (let i = 0; i < items.length; i++) {
    items[i].hasChildren = i + 1 < items.length && items[i + 1].level > items[i].level;
  }
  return items;
}
function renderOutline() {
  const t = cur(); const box = $("#outline");
  const prevScroll = box.scrollTop;
  box.innerHTML = "";
  outlineItems = [];
  const count = $("#outlineCount");
  if (!t || !/\.(md|markdown|txt)$/i.test(t.name)) {
    if (count) count.textContent = "";
    box.innerHTML = '<div class="outlineEmpty">打开一篇笔记后，这里显示它的大纲</div>';
    return;
  }
  outlineItems = parseHeadings(t.content);
  if (count) count.textContent = outlineItems.length ? "· " + outlineItems.length : "";
  if (!outlineItems.length) {
    box.innerHTML = '<div class="outlineEmpty">暂无标题，用 # 写一级标题后这里自动生成大纲</div>';
    return;
  }
  const collapsed = outlineCollapsedSet();
  let hideBelow = Infinity; // 折叠节点的后代 level 大于它时隐藏
  outlineItems.forEach((h, idx) => {
    if (h.level > hideBelow) return;
    if (h.level <= hideBelow) hideBelow = Infinity;
    const row = document.createElement("div");
    row.className = "orow lv" + h.level;
    row.dataset.idx = idx;
    row.title = h.text;
    // 层级引导线：每级一格竖线
    let guides = "";
    for (let g = 1; g < h.level; g++) guides += '<span class="oguide"></span>';
    const isCollapsed = collapsed.has(h.key);
    row.innerHTML = guides +
      `<span class="ochev${h.hasChildren ? "" : " leaf"}">${h.hasChildren ? (isCollapsed ? "▸" : "▾") : ""}</span>` +
      `<span class="obadge lv${h.level}">H${h.level}</span>` +
      `<span class="otext"></span>`;
    row.querySelector(".otext").textContent = h.text;
    row.querySelector(".ochev").onclick = (e) => {
      e.stopPropagation();
      if (!h.hasChildren) return;
      if (collapsed.has(h.key)) collapsed.delete(h.key); else collapsed.add(h.key);
      renderOutline();
    };
    row.onclick = () => jumpToHeading(h);
    box.appendChild(row);
    if (isCollapsed && h.hasChildren) hideBelow = h.level;
  });
  box.scrollTop = prevScroll;
  updateOutlineCurrent(true);
}
let outlineTimer = null;
function scheduleOutline() {
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(renderOutline, 150);
}
function jumpToHeading(h) {
  const ed = $("#editor");
  const t = cur(); if (!t) return;
  if (t.mode === "rich") { // 富文本：切回 Markdown 再定位，保证跳得准
    t.mode = "md"; syncFromEditor(); showActive();
  }
  ed.focus();
  ed.setSelectionRange(h.offset, h.offset);
  const lh = editorLineHeight();
  ed.scrollTop = Math.max(0, 16 + h.line * lh - ed.clientHeight / 4);
  syncScroll(); updateStatus();
  if (splitOn && t.mode === "md") {
    const pane = $("#previewPane");
    const el = pane.querySelector(`[data-hline="${h.line}"]`);
    if (el) pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 32;
  }
  updateOutlineCurrent(true);
}
let outlineCurrentRaf = 0;
function scheduleOutlineCurrent() {
  if (outlineCurrentRaf) return;
  outlineCurrentRaf = requestAnimationFrame(() => { outlineCurrentRaf = 0; updateOutlineCurrent(false); });
}
function updateOutlineCurrent(force) {
  if (!outlineItems.length) return;
  const ed = $("#editor");
  const lh = editorLineHeight();
  const topLine = Math.max(0, Math.floor((ed.scrollTop - 16) / lh));
  const bottomLine = topLine + Math.ceil(ed.clientHeight / lh);
  let refLine = topLine + 2;
  if (document.activeElement === ed) {
    const caretLine = ed.value.slice(0, ed.selectionStart).split("\n").length - 1;
    if (caretLine >= topLine && caretLine <= bottomLine) refLine = caretLine;
  }
  let current = -1;
  for (let i = 0; i < outlineItems.length; i++) {
    if (outlineItems[i].line <= refLine) current = i; else break;
  }
  const box = $("#outline");
  let changed = false;
  box.querySelectorAll(".orow").forEach(r => {
    const on = +r.dataset.idx === current;
    if (on !== r.classList.contains("current")) { r.classList.toggle("current", on); changed = true; }
    if (on && (changed || force)) {
      const rt = r.offsetTop, rb = rt + r.offsetHeight;
      if (rt < box.scrollTop) box.scrollTop = rt - 4;
      else if (rb > box.scrollTop + box.clientHeight) box.scrollTop = rb - box.clientHeight + 4;
    }
  });
}
function bindOutline() {
  const h = parseInt(localStorage.getItem("islenote-outline-h") || "240", 10);
  document.documentElement.style.setProperty("--outline-h", Math.min(600, Math.max(90, h || 240)) + "px");
  $("#btnOutlineExpand").onclick = () => { outlineCollapsedSet().clear(); renderOutline(); };
  $("#btnOutlineCollapse").onclick = () => {
    const set = outlineCollapsedSet();
    outlineItems.forEach(h => { if (h.hasChildren) set.add(h.key); });
    renderOutline();
  };
  const sp = $("#outlineSplitter");
  sp.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = $("#outlineBox").clientHeight;
    const sideH = $("#sideFiles").clientHeight;
    sp.classList.add("dragging");
    const move = (mv) => {
      const nh = Math.round(Math.min(sideH * 0.65, Math.max(90, startH - (mv.clientY - startY))));
      document.documentElement.style.setProperty("--outline-h", nh + "px");
      localStorage.setItem("islenote-outline-h", String(nh));
    };
    const up = () => {
      sp.classList.remove("dragging");
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
    };
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
  });
  sp.addEventListener("dblclick", () => {
    document.documentElement.style.setProperty("--outline-h", "240px");
    localStorage.setItem("islenote-outline-h", "240");
  });
}

/* ---------- 小地图（JetBrains 式：全文缩略 + 可视框 + 点击/拖动） ---------- */
function minimapVisible() {
  const t = cur();
  return settings.minimap && t && t.mode !== "rich" && !/\.(pdf|png|jpe?g|gif|webp|bmp|svg)$/i.test(t.name);
}
function updateMinimapVisibility() {
  $("#minimap").classList.toggle("hidden", !minimapVisible());
  if (minimapVisible()) requestAnimationFrame(() => { drawMinimap(); updateMinimapViewport(); });
}
let minimapDrawTimer = null;
function scheduleDrawMinimap() {
  clearTimeout(minimapDrawTimer);
  minimapDrawTimer = setTimeout(drawMinimap, 120);
}
function drawMinimap() {
  const wrap = $("#minimap"), canvas = $("#minimapCanvas");
  if (!canvas || wrap.classList.contains("hidden")) return;
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (w < 10 || h < 10) return;
  const dpr = window.devicePixelRatio || 1;
  // 2 倍超采样：极小字号下字形轮廓更清楚，CSS 尺寸不变
  const scale = dpr * 2;
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const lines = $("#editor").value.split("\n");
  const total = Math.max(lines.length, 1);
  const slot = h / total;
  // 真实文字缩略（VS Code / JetBrains 式）：逐行 fillText 画真实字符，
  // 字号随行高缩放，短文档上限约 4px，长文档下限约 2px；
  // 行高小于字号时纵向压扁字形，避免相邻行笔画重叠成一团。
  const fontSize = Math.min(4, Math.max(2, slot * 1.15));
  const squash = Math.min(1, slot / fontSize);
  const fontStack = '"JetBrains Mono","MiSans","PingFang SC","Microsoft YaHei",sans-serif';
  const dark = document.documentElement.dataset.theme !== "light";
  const cText = dark ? "rgba(205,215,225,.80)" : "rgba(50,60,70,.78)";
  const cCode = dark ? "rgba(150,162,175,.55)" : "rgba(105,115,128,.60)";
  const cH1 = dark ? "#2dd4bf" : "#0f766e";
  const cH2 = dark ? "#e8a04c" : "#b45309";
  // 长行只画前段（小地图宽度内截断，不换行）；按字号估算可画字符数，避免逐字测量
  const maxChars = Math.max(24, Math.min(120, Math.floor((w - 8) / (fontSize * 0.5))));
  ctx.textBaseline = "alphabetic";
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!line.trim()) continue;
    const hm = !inFence && line.match(/^(#{1,6})\s/);
    const font = (hm ? "700 " : "") + fontSize + "px " + fontStack;
    const color = hm ? (hm[1].length === 1 ? cH1 : cH2) : (inFence ? cCode : cText);
    ctx.save();
    ctx.translate(0, i * slot);
    if (squash < 1) ctx.scale(1, squash);
    // save/restore 会还原 font/fillStyle，每行都要重设，不能跨行缓存
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(line.length > maxChars ? line.slice(0, maxChars) : line, 5, fontSize * 0.88);
    ctx.restore();
  }
}
function minimapGeom() {
  const wrap = $("#minimap"), ed = $("#editor");
  const total = Math.max(ed.value.split("\n").length, 1);
  const lh = editorLineHeight();
  const topLine = Math.max(0, (ed.scrollTop - 16) / lh);
  const visLines = ed.clientHeight / lh;
  return { h: wrap.clientHeight, total, lh, topLine, visLines };
}
function updateMinimapViewport() {
  const vp = $("#minimapViewport");
  if (!vp || $("#minimap").classList.contains("hidden")) return;
  const g = minimapGeom();
  if (g.h < 10) return;
  const top = Math.min(g.h - 14, (g.topLine / g.total) * g.h);
  const height = Math.max(16, Math.min(g.h - top, (g.visLines / g.total) * g.h));
  vp.style.top = top + "px";
  vp.style.height = height + "px";
}
function minimapScrollToLine(line, center) {
  const ed = $("#editor");
  const lh = editorLineHeight();
  const total = ed.value.split("\n").length;
  line = Math.max(0, Math.min(total - 1, line));
  ed.scrollTop = Math.max(0, 16 + line * lh - (center ? ed.clientHeight / 2 : 0));
  syncScroll();
}
function bindMinimap() {
  const wrap = $("#minimap"), tip = $("#minimapTip"), vp = $("#minimapViewport");
  let drag = null; // {mode:"center"|"viewport", grabOffset}
  const lineAt = (clientY) => {
    const r = wrap.getBoundingClientRect();
    const g = minimapGeom();
    return { line: Math.floor(((clientY - r.top) / r.height) * g.total), y: clientY - r.top, rect: r, g };
  };
  wrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    wrap.setPointerCapture(e.pointerId);
    const { line, y } = lineAt(e.clientY);
    const vpTop = vp.offsetTop, vpH = vp.offsetHeight;
    if (y >= vpTop && y <= vpTop + vpH) {
      drag = { mode: "viewport", grabOffset: y - vpTop };
    } else {
      drag = { mode: "center", grabOffset: 0 };
      minimapScrollToLine(line, true);
    }
    wrap.classList.add("dragging");
  });
  wrap.addEventListener("pointermove", (e) => {
    const { line, y, g } = lineAt(e.clientY);
    tip.textContent = "行 " + (Math.max(0, Math.min(g.total - 1, line)) + 1);
    tip.classList.remove("hidden");
    tip.style.top = Math.max(2, Math.min(wrap.clientHeight - 24, y - 10)) + "px";
    if (!drag) return;
    if (drag.mode === "center") minimapScrollToLine(line, true);
    else {
      const topLine = ((y - drag.grabOffset) / g.h) * g.total;
      minimapScrollToLine(topLine, false);
    }
  });
  const endDrag = () => { drag = null; wrap.classList.remove("dragging"); };
  wrap.addEventListener("pointerup", endDrag);
  wrap.addEventListener("pointercancel", endDrag);
  wrap.addEventListener("pointerleave", () => { tip.classList.add("hidden"); });
  wrap.addEventListener("wheel", (e) => {
    e.preventDefault();
    const ed = $("#editor");
    const unit = e.deltaMode === 1 ? editorLineHeight() : e.deltaMode === 2 ? ed.clientHeight : 1;
    ed.scrollTop += e.deltaY * unit;
    syncScroll();
  }, { passive: false });
  if (window.ResizeObserver) {
    new ResizeObserver(() => { drawMinimap(); updateMinimapViewport(); }).observe(wrap);
    new ResizeObserver(() => updateMinimapViewport()).observe($("#editor"));
  }
}

function updateStatus() {
  const t = cur();
  $("#stSave").textContent = !settings.vault ? "● 未打开知识库" : t ? (t.dirty ? "● 未保存" : "● 已保存") : "● 知识库已打开";
  $("#stPath").textContent = t ? t.rel : settings.vault;
  const content = t ? t.content : "";
  $("#stWords").textContent = t ? "字数 " + content.replace(/\s/g, "").length : "";
  const ed = $("#editor");
  if (t && document.activeElement === ed) {
    const upto = ed.value.slice(0, ed.selectionStart);
    $("#stPos").textContent = `行 ${upto.split("\n").length}，列 ${upto.length - upto.lastIndexOf("\n")}`;
  } else $("#stPos").textContent = "";
}
/* ---------- markdown ---------- */
function resolveAsset(src, t) {
  if (/^(https?:|data:)/.test(src)) return src;
  const rel = src.startsWith("../") || src.startsWith("./")
    ? normalizeRel(dirOf(t.rel) + "/" + src) : src;
  return convertFileSrc(joinPath(settings.vault, rel));
}
function normalizeRel(p) {
  const out = [];
  for (const seg of p.split("/")) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return out.join("/");
}
function inlineMd(s, t) {
  s = esc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, src) => `<img alt="${alt}" src="${resolveAsset(src, t)}" title="${src}">`);
  s = s.replace(/\[\[([^\]]+)\]\]/g, (m, name) => `<span class="wikilink" data-wiki="${name}">${name}</span>`);
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|\s)#([\w\u4e00-\u9fa5-]+)/g, '$1<span class="tagchip" style="margin:0">#$2</span>');
  return s;
}
function mdToHtml(md, t) {
  const lines = md.split("\n"); let html = "", i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      let code = ""; i++;
      while (i < lines.length && !/^```/.test(lines[i])) code += lines[i++] + "\n";
      i++; html += `<pre>${esc(code)}</pre>`; continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+)/);
    if (h) { html += `<h${h[1].length} data-hline="${i}">${inlineMd(h[2], t)}</h${h[1].length}>`; i++; continue; }
    if (/^\s*---+\s*$/.test(line)) { html += "<hr>"; i++; continue; }
    if (/^\|/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1])) {
      const head = line.split("|").filter(Boolean).map(c => `<th>${inlineMd(c.trim(), t)}</th>`).join("");
      i += 2; let rows = "";
      while (i < lines.length && /^\|/.test(lines[i])) {
        rows += "<tr>" + lines[i].split("|").filter(Boolean).map(c => `<td>${inlineMd(c.trim(), t)}</td>`).join("") + "</tr>"; i++;
      }
      html += `<table><tr>${head}</tr>${rows}</table>`; continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      let items = "";
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items += `<li>${inlineMd(lines[i++].replace(/^\s*[-*]\s+/, ""), t)}</li>`;
      html += `<ul>${items}</ul>`; continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      let items = "";
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items += `<li>${inlineMd(lines[i++].replace(/^\s*\d+\.\s+/, ""), t)}</li>`;
      html += `<ol>${items}</ol>`; continue;
    }
    if (/^>\s?/.test(line)) { html += `<blockquote>${inlineMd(line.replace(/^>\s?/, ""), t)}</blockquote>`; i++; continue; }
    if (line.trim()) html += `<p>${inlineMd(line, t)}</p>`;
    i++;
  }
  return html;
}
function htmlToMd(html) {
  const tmp = document.createElement("div"); tmp.innerHTML = html;
  const walk = (node) => {
    let out = "";
    node.childNodes.forEach(n => {
      if (n.nodeType === 3) out += n.textContent;
      else if (n.nodeType === 1) {
        const tag = n.tagName.toLowerCase();
        if (tag === "h1") out += "\n# " + walk(n) + "\n";
        else if (tag === "h2") out += "\n## " + walk(n) + "\n";
        else if (tag === "h3") out += "\n### " + walk(n) + "\n";
        else if (tag === "pre") out += "\n```\n" + n.textContent + "\n```\n";
        else if (tag === "code") out += "`" + n.textContent + "`";
        else if (tag === "strong" || tag === "b") out += "**" + walk(n) + "**";
        else if (tag === "li") out += "- " + walk(n) + "\n";
        else if (tag === "br") out += "\n";
        else if (tag === "p" || tag === "div") out += walk(n) + "\n";
        else out += walk(n);
      }
    });
    return out;
  };
  return walk(tmp).replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/* ---------- right bar / graph / tags ---------- */
function wikiLinks(content) {
  return [...content.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1]);
}
function noteByName(name) {
  return flatFiles.find(f => f.name.replace(/\.md$/i, "") === name);
}
async function openWiki(name) {
  const f = noteByName(name);
  if (f) return openFile(f);
  if (await askConfirm("创建笔记", `笔记「${name}」还不存在，现在创建？`, { confirmText: "创建" })) {
    const rel = name + ".md";
    await invoke("write_text", { path: joinPath(settings.vault, rel), content: `# ${name}\n\n` });
    await loadTree(); openFile(flatFiles.find(x => x.rel === rel));
  }
}
function renderRight() {
  const t = cur();
  const bl = $("#backlinks"), at = $("#attachments"), tg = $("#tags");
  bl.innerHTML = ""; at.innerHTML = ""; tg.innerHTML = "";
  if (!t) { bl.innerHTML = '<div class="item">打开一篇笔记后显示</div>'; return; }
  const links = wikiLinks(t.content);
  bl.innerHTML = links.length ? "" : '<div class="item">暂无双链，用 [[笔记名]] 添加</div>';
  for (const name of links) {
    const d = document.createElement("div"); d.className = "item";
    d.textContent = "→ " + name + (noteByName(name) ? "" : "（未创建）");
    d.onclick = () => openWiki(name); bl.appendChild(d);
  }
  const attachRefs = [...t.content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)].map(m => m[1]).filter(s => !/^https?:/.test(s));
  const assets = flatFiles.filter(f => f.rel.startsWith(settings.assets + "/"));
  const shown = new Set();
  for (const ref of attachRefs) {
    const rel = normalizeRel(dirOf(t.rel) + "/" + ref);
    const f = flatFiles.find(x => x.rel === rel);
    if (f && !shown.has(f.rel)) { shown.add(f.rel); at.appendChild(attachCard(f)); }
  }
  if (!shown.size) at.innerHTML = '<div class="item">暂无附件，粘贴截图或点「添加附件」</div>';
  const tags = [...new Set([...t.content.matchAll(/(^|\s)#([\w\u4e00-\u9fa5-]+)/g)].map(m => m[2]))];
  tg.innerHTML = tags.length ? "" : '<div class="item">暂无标签，正文写 #标签 添加</div>';
  for (const tag of tags) {
    const s = document.createElement("span"); s.className = "tagchip"; s.textContent = "#" + tag;
    s.onclick = () => { switchView("search"); $("#searchInput").value = "#" + tag; doSearch(); };
    tg.appendChild(s);
  }
}
function attachCard(f) {
  const b = badgeFor(f.name);
  const d = document.createElement("div"); d.className = "attachCard";
  d.innerHTML = `<span class="badge" style="background:${b.color}">${b.label}</span> ${esc(f.name)}<small>${esc(f.rel)} · 点击打开</small>`;
  d.onclick = () => openFile(f);
  return d;
}
async function renderGraph() {
  const box = $("#graphList"); box.innerHTML = "";
  const notes = flatFiles.filter(f => /\.md$/i.test(f.name));
  if (!notes.length) { box.innerHTML = '<p class="hint">暂无笔记</p>'; return; }
  for (const f of notes) {
    let links = [];
    try { links = wikiLinks(await invoke("read_text", { path: f.path })); } catch (e) {}
    const d = document.createElement("div"); d.className = "hit";
    d.style.cssText = "padding:8px 14px;cursor:pointer;border-bottom:1px solid var(--border)";
    d.innerHTML = `<b style="color:var(--accent2)">${esc(f.name.replace(/\.md$/i, ""))}</b>` +
      `<div style="color:var(--dim);font-size:12px;margin-top:2px">${links.length ? "→ " + links.map(esc).join("、") : "暂无双链"}</div>`;
    d.onclick = () => openFile(f);
    box.appendChild(d);
  }
}

/* ---------- images / attachments ---------- */
function stampName(ext, original) {
  if (settings.naming === "original" && original) return original;
  const d = new Date();
  const base = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const count = flatFiles.filter(f => f.rel.startsWith(settings.assets + "/" + base)).length + 1;
  return `${base}-${String(count).padStart(3, "0")}.${ext}`;
}
async function saveAsset(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = ""; const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
  const ext = (file.name.split(".").pop() || "png").toLowerCase();
  const name = stampName(ext, file.name);
  const rel = settings.assets + "/" + name;
  await invoke("write_binary_base64", { path: joinPath(settings.vault, rel), data: btoa(bin) });
  await loadTree();
  return rel;
}
async function insertAssetFile(file, asImage) {
  const t = cur();
  if (!t) return toast("先打开一篇笔记再插入");
  try {
    const rel = await saveAsset(file);
    const ref = relFromTo(dirOf(t.rel), rel);
    const text = asImage ? `![${file.name.replace(/\.[^.]+$/, "")}](${ref})` : `[${file.name}](${ref})`;
    insertAtCursor(text + "\n");
    toast("已保存到 " + rel + "，正文引用相对路径 " + ref);
  } catch (e) { toast("插入失败：" + e); }
}
function insertAtCursor(text) {
  const ed = $("#editor");
  const start = ed.selectionStart;
  ed.value = ed.value.slice(0, start) + text + ed.value.slice(ed.selectionEnd);
  ed.focus(); ed.setSelectionRange(start + text.length, start + text.length);
  onEdit();
}

/* ---------- snippets ---------- */
const SNIPPETS = {
  ospf: "```\n[R1] ospf 1 router-id 1.1.1.1\n[R1-ospf-1] area 0\n[R1-ospf-1-area-0.0.0.0] network 10.0.12.0 0.0.0.255\n```\n",
  vlan: "```\n[SW1] vlan batch 10 20\n[SW1-GigabitEthernet0/0/1] port link-type trunk\n[SW1-GigabitEthernet0/0/1] port trunk allow-pass vlan 10 20\n```\n",
  acl: "```\n[R1] acl number 2000\n[R1-acl-basic-2000] rule 5 permit source 192.168.1.0 0.0.0.255\n```\n",
  nat: "```\n[R1] acl number 2000\n[R1-acl-basic-2000] rule 5 permit source 192.168.1.0 0.0.0.255\n[R1-GigabitEthernet0/0/1] nat outbound 2000\n```\n",
  vrrp: "```\n[R1-GigabitEthernet0/0/0] vrrp vrid 1 virtual-ip 192.168.1.254\n[R1-GigabitEthernet0/0/0] vrrp vrid 1 priority 120\n```\n",
  dhcp: "```\n[R1] dhcp enable\n[R1] ip pool LAN\n[R1-ip-pool-LAN] network 192.168.1.0 mask 24\n[R1-ip-pool-LAN] gateway-list 192.168.1.1\n```\n"
};
const TEMPLATES = {
  "实验记录": (n) => `# ${n}\n\n## 实验拓扑\n\n\n## 配置命令\n\n\`\`\`\n\n\`\`\`\n\n## 验证结果\n\n\n`,
  "排障记录": (n) => `# ${n}\n\n## 现象\n\n\n## 排查过程\n\n\n## 根因\n\n\n## 解决办法\n\n\n`,
  "命令卡片": (n) => `# ${n}\n\n## 命令\n\n\`\`\`\n\n\`\`\`\n\n## 作用\n\n\n## 关联\n\n[[]]\n`
};

/* ---------- palette / quick open / search ---------- */
const COMMANDS = [
  ["新建笔记", () => newNote()],
  ["新建文件夹（可多级）", () => newFolder()],
  ["新建实验记录", () => newNote(TEMPLATES["实验记录"]("实验记录"))],
  ["新建排障记录", () => newNote(TEMPLATES["排障记录"]("排障记录"))],
  ["新建命令卡片", () => newNote(TEMPLATES["命令卡片"]("命令卡片"))],
  ["选择知识库文件夹", () => pickVault()],
  ["保存当前笔记", () => saveCurrent()],
  ["切换亮暗主题", () => toggleTheme()],
  ["分栏预览开关", () => { splitOn = !splitOn; showActive(); }],
  ["禅模式开关", () => document.body.classList.toggle("zen")],
  ["插入图片", () => pickAsset(true)],
  ["添加附件", () => pickAsset(false)],
  ["全局搜索", () => switchView("search")],
  ["全电脑搜索（Everything）", () => switchView("everything")],
  ["打开设置", () => switchView("settings")],
  ["刷新文件树", () => loadTree()]
];
function isPaletteOpen() { return !$("#palette").classList.contains("hidden"); }
function closeCtxMenu() { $("#ctxMenu").classList.add("hidden"); }
function openPalette(mode) {
  closeCtxMenu();
  paletteMode = mode;
  $("#palette").classList.remove("hidden");
  const input = $("#paletteInput");
  input.value = "";
  input.placeholder = mode === "quick" ? "输入笔记名快速打开…" : "输入命令…";
  renderPalette("");
  input.focus();
}
function closePalette() { $("#palette").classList.add("hidden"); }
function togglePalette(mode) {
  if (isPaletteOpen() && paletteMode === mode) closePalette();
  else openPalette(mode);
}
function renderPalette(q) {
  const list = $("#paletteList"); list.innerHTML = "";
  if (paletteMode === "quick") {
    paletteItems = flatFiles.filter(f => f.rel.toLowerCase().includes(q.toLowerCase())).slice(0, 30)
      .map(f => ({ label: f.name, sub: f.rel, fn: () => openFile(f) }));
  } else {
    paletteItems = COMMANDS.filter(([label]) => label.includes(q))
      .map(([label, fn]) => ({ label, sub: "命令", fn }));
  }
  paletteSel = 0;
  paletteItems.forEach((item, i) => {
    const d = document.createElement("div");
    d.className = "pitem" + (i === paletteSel ? " sel" : "");
    d.innerHTML = `<span>${esc(item.label)}</span><small>${esc(item.sub)}</small>`;
    d.onclick = () => { closePalette(); item.fn(); };
    list.appendChild(d);
  });
  if (!paletteItems.length) list.innerHTML = '<div class="pitem">没有匹配项</div>';
}
async function doSearch() {
  const q = $("#searchInput").value.trim();
  const box = $("#searchResults"); box.innerHTML = "";
  if (!q || !settings.vault) return;
  const hits = await invoke("search_all", { root: settings.vault, query: q });
  if (!hits.length) { box.innerHTML = '<p class="hint">没有找到</p>'; return; }
  for (const h of hits) {
    const d = document.createElement("div"); d.className = "hit";
    d.innerHTML = `<b>${esc(h.rel)}:${h.line}</b><div>${esc(h.text)}</div>`;
    d.onclick = async () => {
      await openFile(flatFiles.find(f => f.rel === h.rel));
      const ed = $("#editor");
      const lines = ed.value.split("\n");
      const idx = lines.slice(0, h.line - 1).join("\n").length + (h.line > 1 ? 1 : 0);
      ed.focus(); ed.setSelectionRange(idx, idx + (lines[h.line - 1] || "").length);
    };
    box.appendChild(d);
  }
}
function pickAsset(asImage) {
  const fp = $("#filePicker");
  fp.accept = asImage ? "image/*" : "";
  fp.onchange = () => { if (fp.files[0]) insertAssetFile(fp.files[0], asImage); fp.value = ""; };
  fp.click();
}
async function gitStatus() {
  try {
    const out = await invoke("git_status", { root: settings.vault });
    $("#gitOut").textContent = out.trim() ? out : "工作区干净，没有未提交改动。";
  } catch (e) { $("#gitOut").textContent = "Git 状态读取失败（知识库可能还不是 Git 仓库）：\n" + e; }
}
async function gitSync() {
  try {
    const out = await invoke("git_sync", { root: settings.vault, message: "IsleNote 同步 " + new Date().toLocaleString() });
    $("#gitOut").textContent = out || "同步完成。";
    toast("Git 同步完成");
  } catch (e) { $("#gitOut").textContent = "Git 同步失败：\n" + e; }
}

/* ---------- 全电脑搜索（Everything） ---------- */
const EVERYTHING_DOWNLOAD = "https://www.voidtools.com/downloads/";
function fmtSize(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i ? n.toFixed(1) : n) + " " + u[i];
}
function everythingStatusText(s) {
  if (s.running) {
    return "✓ Everything 已安装且服务正在运行" + (s.es_path ? "（经 es.exe 调用）" : "（经官方 IPC 调用）") + "，Ctrl+Shift+E 即可秒搜全盘。";
  }
  if (s.everything_path || s.es_path) {
    return "已检测到 Everything 已安装，但服务没有在运行；搜索时知屿会自动尝试拉起它。Everything 默认后台服务常驻、开机自启，一般不用手动开启。";
  }
  return "未检测到 Everything。全电脑搜索需要先安装 voidtools Everything（免费），装好后默认后台服务常驻、开机自启，不用手动开启。";
}
async function fetchEverythingStatus() {
  return invoke("everything_status");
}
async function refreshEverythingStatus() {
  const el = $("#everythingStatus");
  const setEl = $("#setEverythingStatus");
  if (!settings.everythingEnabled) {
    const txt = "全电脑搜索已在设置中关闭，打开开关后可用 Ctrl+Shift+E。知识库内搜索（Ctrl+Shift+F）不受影响。";
    if (el) el.textContent = txt;
    if (setEl) setEl.textContent = txt;
    return null;
  }
  try {
    const s = await fetchEverythingStatus();
    const txt = everythingStatusText(s);
    if (setEl) setEl.textContent = txt + (s.everything_path ? " 安装位置：" + s.everything_path : "");
    if (el) {
      if (!s.running && !s.everything_path && !s.es_path) {
        el.innerHTML = `没有检测到 Everything。全电脑搜索需要先安装 voidtools Everything（免费，装好默认后台服务常驻）：<a href="#" id="evDownload">打开官方下载页</a>，装好后回来搜。知识库内搜索（Ctrl+Shift+F）不受影响。`;
        const a = $("#evDownload");
        if (a) a.onclick = async (e) => {
          e.preventDefault();
          try { await T.opener.openUrl(EVERYTHING_DOWNLOAD); } catch (err) { window.open(EVERYTHING_DOWNLOAD, "_blank"); }
        };
      } else {
        el.textContent = txt + " 输入关键词秒搜全盘。";
      }
    }
    return s;
  } catch (e) {
    if (el) el.textContent = "Everything 状态检测失败：" + e;
    if (setEl) setEl.textContent = "Everything 状态检测失败：" + e;
    return null;
  }
}
let everythingSeq = 0; // 搜索序号：只渲染最新一次的结果/错误，旧查询迟到或超时不覆盖界面
async function doEverythingSearch() {
  const seq = ++everythingSeq;
  const q = $("#everythingInput").value.trim();
  const box = $("#everythingResults");
  if (!settings.everythingEnabled) {
    box.innerHTML = '<p class="hint">全电脑搜索已关闭，在设置里打开开关后可用。</p>';
    refreshEverythingStatus();
    return;
  }
  if (!q) { box.innerHTML = ""; return; }
  box.innerHTML = '<p class="hint">正在搜全盘…</p>';
  try {
    const r = await invoke("everything_search", { query: q, max: 200 });
    if (seq !== everythingSeq) return; // 已有更新的搜索，丢弃旧结果
    refreshEverythingStatus();
    if (!r.items.length) { box.innerHTML = '<p class="hint">没有找到匹配的文件</p>'; return; }
    box.innerHTML = `<p class="hint">共 ${r.items.length} 条（${r.method === "es" ? "es.exe" : "IPC"}），可拖到文件夹树或编辑区</p>`;
    for (const item of r.items) box.appendChild(everythingRow(item));
  } catch (e) {
    if (seq !== everythingSeq) return; // 旧查询的超时/错误不覆盖最新搜索
    const msg = "" + e;
    if (msg.startsWith("NOT_INSTALLED:")) {
      box.innerHTML = `<p class="hint">${esc(msg.slice(14))}</p><p class="hint"><a href="#" id="evDownload2">打开 Everything 官方下载页</a></p>`;
      const a = $("#evDownload2");
      if (a) a.onclick = async (ev) => {
        ev.preventDefault();
        try { await T.opener.openUrl(EVERYTHING_DOWNLOAD); } catch (err) { window.open(EVERYTHING_DOWNLOAD, "_blank"); }
      };
    } else if (msg.startsWith("NOT_RUNNING:")) {
      box.innerHTML = `<p class="hint">${esc(msg.slice(12))}</p>`;
    } else {
      box.innerHTML = `<p class="hint">搜索失败：${esc(msg)}</p>`;
    }
    refreshEverythingStatus();
  }
}
function everythingRow(item) {
  const b = item.is_dir ? { label: "DIR", color: "#b45309" } : badgeFor(item.name);
  const d = document.createElement("div");
  d.className = "evhit";
  d.title = "拖到左侧文件夹树任意文件夹，或拖到编辑区插入引用";
  const date = item.modified_ms ? new Date(item.modified_ms).toLocaleString() : "";
  d.innerHTML =
    `<div class="evname"><span class="badge" style="background:${settings.colorIcons ? b.color : "#6e6e6e"}">${b.label}</span><span>${esc(item.name)}</span></div>` +
    `<div class="evpath">${esc(item.path)}</div>` +
    `<div class="evmeta">${item.is_dir ? "文件夹" : fmtSize(item.size)}${date ? " · " + date : ""}</div>` +
    `<div class="evbtns"><button data-act="open">打开</button><button data-act="reveal">所在文件夹</button>` +
    (item.is_dir ? "" : `<button data-act="import">导入当前笔记</button>`) + `</div>`;
  bindPointerDrag(d, { kind: "everything", item, label: item.name });
  d.querySelectorAll("button").forEach(btn => btn.onclick = async (e) => {
    e.stopPropagation();
    const act = btn.dataset.act;
    try {
      if (act === "open") await T.opener.openPath(item.path);
      else if (act === "reveal") await T.opener.revealItemInDir(item.path);
      else if (act === "import") await importEverythingToNote(item);
    } catch (err) { toast("操作失败：" + err); }
  });
  d.ondblclick = async () => { if (justDragged()) return; try { await T.opener.openPath(item.path); } catch (err) { toast("" + err); } };
  return d;
}
const isAttachmentName = (name) => !/\.(md|markdown|txt)$/i.test(name);
async function importEverythingFile(item, targetDirRel) {
  // 返回知识库内相对路径；附件统一进 assets，md/txt 进目标文件夹
  if (!settings.vault) { toast("先打开知识库再导入"); return null; }
  if (item.is_dir) { toast("文件夹不能直接导入，请拖里面的文件"); return null; }
  const destRel = isAttachmentName(item.name)
    ? settings.assets + "/" + item.name
    : (targetDirRel ? targetDirRel + "/" : "") + item.name;
  const actual = await invoke("copy_file_unique", { src: item.path, dest: joinPath(settings.vault, destRel) });
  await loadTree();
  // 实际落盘路径转回相对路径（可能被加了 -1 后缀）
  const vaultNorm = settings.vault.replace(/[\\/]+$/, "");
  const rel = actual.startsWith(vaultNorm)
    ? actual.slice(vaultNorm.length).replace(/^[\\/]+/, "").replace(/\\/g, "/")
    : destRel;
  return rel;
}
async function insertEverythingRef(item, targetDirRel) {
  const t = cur();
  const rel = await importEverythingFile(item, targetDirRel || "");
  if (!rel) return;
  if (t && /\.(md|markdown|txt)$/i.test(t.name)) {
    const ref = relFromTo(dirOf(t.rel), rel);
    const isImg = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(item.name);
    insertAtCursor((isImg ? `![${item.name.replace(/\.[^.]+$/, "")}](${ref})` : `[${item.name}](${ref})`) + "\n");
    toast("已导入 " + rel + "，当前笔记引用相对路径 " + ref);
  } else {
    toast("已导入知识库：" + rel + "（打开一篇笔记后拖入可自动插入引用）");
  }
}
async function importEverythingToNote(item) {
  if (!cur()) return toast("先打开一篇笔记再导入，或把结果拖到左侧文件夹树");
  try { await insertEverythingRef(item, dirOf(cur().rel)); }
  catch (e) { toast("导入失败：" + e); }
}
async function dropEverythingOnFolder(item, folderRel) {
  try {
    if (isAttachmentName(item.name) && cur()) {
      await insertEverythingRef(item, folderRel);
    } else {
      const rel = await importEverythingFile(item, folderRel);
      if (rel) toast("已复制进知识库：" + rel);
    }
  } catch (e) { toast("拖入失败：" + e); }
}
function clearDropTargets() {
  $$(".trow.dropTarget").forEach(x => x.classList.remove("dropTarget"));
  $("#tree").classList.remove("dropRoot");
  $("#editorArea").classList.remove("dropTarget");
}

/* ---------- 外部文件拖入（资源管理器 → 知屿，日常习惯对齐 VS Code/Obsidian） ----------
   EXE 里走 Tauri 原生拖放事件（dragDropEnabled=true），拿到真实路径；
   内部树内拖拽与 Everything 结果拖拽是自绘指针事件，不受影响。 */
const baseNameOf = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
function externalTargetAt(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el || !el.closest) return null;
  const row = el.closest(".trow");
  if (row && row.dataset.rel !== undefined) {
    return { type: "dir", dir: row.dataset.dir ? row.dataset.rel : dirOf(row.dataset.rel), row };
  }
  if (el.closest("#tree")) return { type: "root", dir: "" };
  if (el.closest("#editorArea")) return { type: "editor" };
  return null;
}
function highlightExternal(target) {
  clearDropTargets();
  if (!target) return;
  if (target.type === "dir" && target.row) target.row.classList.add("dropTarget");
  else if (target.type === "root") $("#tree").classList.add("dropRoot");
  else if (target.type === "editor") $("#editorArea").classList.add("dropTarget");
}
async function copyExternalInto(paths, dirRel) {
  // 原样复制进指定文件夹（不改道 assets），同名自动加后缀，源文件保留
  let ok = 0; const fails = [];
  for (const p of paths) {
    const name = baseNameOf(p);
    try {
      await invoke("copy_path_unique", {
        src: p,
        dest: joinPath(settings.vault, (dirRel ? dirRel + "/" : "") + name),
      });
      ok++;
    } catch (e) { fails.push(name + "：" + e); }
  }
  if (dirRel) expanded.add(dirRel);
  await loadTree();
  return { ok, fails };
}
async function handleExternalDrop(paths, target) {
  if (!paths || !paths.length) return;
  if (!settings.vault) { toast("先打开知识库，再把文件拖进来"); return; }
  if (!target) { toast("把文件拖到左侧文件夹或中间编辑区即可导入"); return; }
  try {
    if (target.type === "dir" || target.type === "root") {
      const { ok, fails } = await copyExternalInto(paths, target.dir);
      const where = target.dir || "知识库根目录";
      toast(ok
        ? `已复制 ${ok} 个到「${where}」` + (fails.length ? `；失败 ${fails.length} 个：${fails.join("；")}` : "")
        : "拖入失败：" + fails.join("；"));
      return;
    }
    // 编辑区
    if (cur()) {
      let ok = 0; const fails = [];
      for (const p of paths) {
        const name = baseNameOf(p);
        try {
          const isDir = await invoke("path_is_dir", { path: p });
          if (isDir) {
            const dirRel = dirOf(cur().rel);
            const actual = await invoke("copy_path_unique", {
              src: p, dest: joinPath(settings.vault, (dirRel ? dirRel + "/" : "") + name),
            });
            await loadTree();
            const vaultNorm = settings.vault.replace(/[\\/]+$/, "");
            const rel = actual.startsWith(vaultNorm)
              ? actual.slice(vaultNorm.length).replace(/^[\\/]+/, "").replace(/\\/g, "/")
              : (dirRel ? dirRel + "/" : "") + name;
            insertAtCursor(`[${name}](${relFromTo(dirRel, rel)})\n`);
          } else {
            // 附件进 assets 并插入相对引用，md/txt 进当前笔记所在文件夹并插入链接
            await insertEverythingRef({ name, path: p, is_dir: false }, dirOf(cur().rel));
          }
          ok++;
        } catch (e) { fails.push(name + "：" + e); }
      }
      await loadTree();
      toast(ok
        ? `已复制 ${ok} 个并插入当前笔记` + (fails.length ? `；失败 ${fails.length} 个：${fails.join("；")}` : "")
        : "拖入失败：" + fails.join("；"));
      return;
    }
    // 没打开笔记：复制进根目录，md/txt 顺手打开，绝不静默无反应
    const { ok, fails } = await copyExternalInto(paths, "");
    const firstNote = paths.map(baseNameOf).find(n => /\.(md|markdown|txt)$/i.test(n));
    if (firstNote) {
      const f = flatFiles.find(x => x.rel === firstNote) ||
        flatFiles.find(x => x.name.startsWith(firstNote.replace(/(\.[^.]+)$/, "-")));
      if (f) await openFile(f);
    }
    toast(ok
      ? `已复制 ${ok} 个到知识库根目录` + (firstNote ? "，已打开拖入的笔记" : "（打开一篇笔记后拖到编辑区可自动插入引用）")
        + (fails.length ? `；失败 ${fails.length} 个：${fails.join("；")}` : "")
      : "拖入失败：" + fails.join("；"));
  } catch (e) { toast("拖入失败：" + e); }
}
function bindExternalDrop() {
  // 阻止 WebView 默认打开拖入文件
  document.addEventListener("dragover", (e) => { e.preventDefault(); });
  if (T && T.webviewWindow && T.webviewWindow.getCurrentWebviewWindow) {
    // EXE：只走原生事件，HTML5 drop 不再导入，避免同一批文件重复复制
    document.addEventListener("drop", (e) => { e.preventDefault(); });
    try {
      T.webviewWindow.getCurrentWebviewWindow().onDragDropEvent((event) => {
        const payload = event.payload || {};
        const pos = payload.position || { x: 0, y: 0 };
        const x = pos.x / (window.devicePixelRatio || 1);
        const y = pos.y / (window.devicePixelRatio || 1);
        if (payload.type === "enter" || payload.type === "over") {
          highlightExternal(externalTargetAt(x, y));
        } else if (payload.type === "leave") {
          clearDropTargets();
        } else if (payload.type === "drop") {
          const target = externalTargetAt(x, y);
          clearDropTargets();
          handleExternalDrop(payload.paths || [], target);
        }
      }).catch(err => log("原生拖放监听失败：" + err));
    } catch (err) { log("原生拖放监听失败：" + err); }
  } else {
    // 浏览器预览兜底：无真实路径，只能把文件内容插入当前笔记
    document.addEventListener("drop", (e) => {
      e.preventDefault();
      const files = [...(e.dataTransfer.files || [])];
      if (!files.length) return;
      if (!cur()) { toast("先打开一篇笔记，再把文件拖到编辑区"); return; }
      files.forEach(f => insertAssetFile(f, f.type.startsWith("image/")));
    });
  }
}

/* ---------- views / settings ---------- */
/* ---------- 三面板拖拉调宽 ---------- */
const PANEL_LIMITS = { sidebarW: [180, 560], rightbarW: [160, 480] };
function clampPanelW(key, w) {
  const [lo, hi] = PANEL_LIMITS[key];
  // 窗口较窄时再收一档，保证中间编辑区至少留 320px
  const main = $("#main");
  const avail = main ? main.clientWidth - 44 - 12 - 320 : hi;
  const other = key === "sidebarW" ? (settings.rightbarW || 248) : (settings.sidebarW || 288);
  return Math.round(Math.max(lo, Math.min(hi, Math.max(lo, avail - other), w)));
}
function panelEffective(key) { return clampPanelW(key, settings[key] || (key === "sidebarW" ? 288 : 248)); }
function applyPanelWidths() {
  // 只钳制显示宽度、不改记住的宽度：窗口缩小时面板收窄，窗口放大后恢复原宽
  document.documentElement.style.setProperty("--sidebar-w", panelEffective("sidebarW") + "px");
  document.documentElement.style.setProperty("--rightbar-w", panelEffective("rightbarW") + "px");
}
function bindSplitter(el, key, sign) {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (key === "sidebarW") $("#sidebar").classList.remove("wide"); // Everything 宽模式下拖动以实际宽为准
    const startX = e.clientX, startW = panelEffective(key);
    el.classList.add("dragging"); document.body.classList.add("resizing");
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    const move = (ev) => { settings[key] = clampPanelW(key, startW + sign * (ev.clientX - startX)); applyPanelWidths(); };
    const up = () => {
      el.classList.remove("dragging"); document.body.classList.remove("resizing");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      saveSettings(); // 记住宽度，下次打开恢复
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  });
  el.addEventListener("dblclick", () => {
    settings[key] = key === "sidebarW" ? 288 : 248;
    applyPanelWidths(); saveSettings(); toast("面板宽度已恢复默认");
  });
}
function switchView(name) {
  closePalette(); closeCtxMenu();
  $$(".act[data-view]").forEach(b => b.classList.toggle("on", b.dataset.view === name));
  for (const v of ["Files", "Search", "Graph", "Settings", "About", "Everything"]) {
    $("#side" + v).classList.toggle("hidden", v.toLowerCase() !== name);
  }
  $("#sidebar").classList.toggle("wide", name === "everything");
  if (name === "graph") renderGraph();
  if (name === "search") $("#searchInput").focus();
  if (name === "everything") { refreshEverythingStatus(); $("#everythingInput").focus(); }
  if (name === "settings") refreshEverythingStatus();
}
function syncSettingsUI() {
  $("#setVault").value = settings.vault || "";
  $("#setAssets").value = settings.assets;
  $("#setNaming").value = settings.naming;
  $("#setTheme").value = settings.theme;
  $("#setFont").value = settings.fontSize;
  $("#setUiFont").value = settings.uiFontSize;
  $("#fontVal").textContent = settings.fontSize + "px";
  $("#uiFontVal").textContent = settings.uiFontSize + "px";
  $("#setColorIcons").checked = settings.colorIcons;
  $("#setMinimap").checked = settings.minimap;
  $("#setEverything").checked = settings.everythingEnabled !== false;
  $("#setCloseAction").value = settings.closeAction || "ask";
  $("#setJson").value = JSON.stringify(settings, null, 2);
}

/* ---------- first run: setup + bird animation ---------- */
let animTimer = null;
function playBirdAnimation(done) {
  const fr = $("#firstRun"), stage = $("#animStage");
  $("#setupCard").classList.add("hidden");
  $("#everythingCard").classList.add("hidden");
  stage.classList.remove("hidden");
  fr.classList.remove("hidden");
  // restart CSS animations
  const svg = $("#animSvg");
  const clone = svg.cloneNode(true);
  svg.replaceWith(clone);
  let finished = false;
  const finish = () => {
    if (finished) return; finished = true;
    clearTimeout(animTimer);
    fr.classList.add("hidden");
    stage.classList.add("hidden");
    if (done) done();
  };
  stage.onclick = finish;               // click to skip
  animTimer = setTimeout(finish, 2900); // ~2.9s then enter main UI
}
async function firstRunSetup() {
  const fr = $("#firstRun");
  fr.classList.remove("hidden");
  $("#setupCard").classList.remove("hidden");
  $("#animStage").classList.add("hidden");
  let chosen = "";
  $("#btnSetupPick").onclick = async () => {
    try {
      const picked = await T.dialog.open({ directory: true, multiple: false, title: "选择知识库文档位置（可新建文件夹）" });
      if (!picked) return;
      chosen = picked;
      $("#setupPath").value = picked;
      $("#btnSetupDone").disabled = false;
      $("#setupHint").textContent = "知识库就在这里：" + picked + "（默认保持空白，什么都不预装；笔记与附件之后按需生成）";
    } catch (e) { toast("选择位置失败：" + e); }
  };
  $("#btnSetupDone").onclick = async () => {
    if (!chosen) return;
    settings.vault = chosen;
    saveSettings();
    try {
      await loadTree();
      // 预装默认什么都没有：不建文件夹、不建文件；用户主动勾选才生成示例
      if ($("#setupSeed").checked && !flatFiles.some(f => /\.md$/i.test(f.name))) await seedVault();
    } catch (e) { toast("打开知识库失败：" + e); }
    // 第二步：全电脑搜索（Everything）检测，可跳过
    $("#setupCard").classList.add("hidden");
    $("#everythingCard").classList.remove("hidden");
    const finishSetup = () => {
      settings.firstRunDone = true;
      saveSettings();
      $("#everythingCard").classList.add("hidden");
      playBirdAnimation(() => toast("欢迎来到知屿，知识库：" + chosen));
    };
    const detect = async () => {
      const el = $("#setupEverythingStatus");
      el.textContent = "正在检测 Everything 是否已安装、服务是否运行…";
      try {
        const s = await fetchEverythingStatus();
        el.textContent = everythingStatusText(s) +
          (s.everything_path ? " 安装位置：" + s.everything_path : "");
        $("#btnSetupEverythingDownload").classList.toggle("hidden", !!(s.running || s.everything_path || s.es_path));
      } catch (e) {
        el.textContent = "检测失败：" + e + "。可以先跳过，之后在设置里重新检测。";
        $("#btnSetupEverythingDownload").classList.remove("hidden");
      }
    };
    $("#setupEverythingEnable").checked = settings.everythingEnabled !== false;
    $("#btnSetupEverythingRecheck").onclick = detect;
    $("#btnSetupEverythingDownload").onclick = async () => {
      try { await T.opener.openUrl(EVERYTHING_DOWNLOAD); } catch (e) { window.open(EVERYTHING_DOWNLOAD, "_blank"); }
    };
    $("#btnSetupEverythingDone").onclick = () => {
      settings.everythingEnabled = $("#setupEverythingEnable").checked;
      finishSetup();
    };
    $("#btnSetupEverythingSkip").onclick = (e) => { e.preventDefault(); finishSetup(); };
    detect();
  };
}

/* ---------- 关闭窗口：退出 / 最小化到托盘 ---------- */
let allowRealClose = false;
async function exitApp(win) {
  allowRealClose = true;
  try { await invoke("exit_app"); return; } catch (e) { /* 旧后端无此命令时退回关窗口 */ }
  try { if (T && T.process && T.process.exit) { await T.process.exit(0); return; } } catch (e) {}
  if (win) win.close();
}
async function requestClose(win) {
  const act = settings.closeAction || "ask";
  if (act === "exit") { exitApp(win); return; }
  if (act === "tray") { await win.hide(); toast("已最小化到后台，点系统托盘幼鸟图标打开"); return; }
  const r = await showAppDialog({
    title: "关闭知屿 IsleNote",
    message: "退出程序，还是最小化到后台（系统托盘）？最小化后点托盘幼鸟图标可直接打开主界面。之后可在设置「关闭窗口时」里改默认行为。",
    confirmText: "退出程序", extraText: "最小化到后台", cancelText: "取消"
  });
  if (r === true) { exitApp(win); }
  else if (r === "extra") { await win.hide(); toast("已最小化到后台，点系统托盘幼鸟图标打开"); }
}

/* ---------- 自动更新（Tauri updater） ---------- */
async function checkForUpdate() {
  const status = $("#updateStatus"), btn = $("#btnCheckUpdate");
  if (!T || !T.updater) { status.textContent = "当前环境不支持应用内更新，请到 GitHub Release 页下载最新版。"; return; }
  btn.disabled = true;
  status.textContent = "正在检查更新…";
  try {
    const update = await T.updater.check();
    if (!update) { status.textContent = "已是最新版本 v0.4.1。"; toast("已是最新版本"); return; }
    status.textContent = "发现新版本 v" + update.version + "（当前 v" + (update.currentVersion || "0.4.1") + "）" +
      (update.body ? "。更新说明：" + update.body.split("\n").slice(0, 6).join(" ") : "");
    const ok = await askConfirm("发现新版本 v" + update.version,
      "下载并自动安装更新？安装完成后程序会自动重启，知识库不受影响。", { confirmText: "下载并安装" });
    if (!ok) { status.textContent = "已取消更新，可随时再点「检查更新」。"; return; }
    let downloaded = 0, total = 0;
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") { total = ev.data.contentLength || 0; status.textContent = "正在下载更新…"; }
      else if (ev.event === "Progress") {
        downloaded += ev.data.chunkLength;
        status.textContent = total
          ? "正在下载更新 " + Math.min(100, Math.round(downloaded / total * 100)) + "%（" + (downloaded / 1048576).toFixed(1) + " / " + (total / 1048576).toFixed(1) + " MB）"
          : "正在下载更新，已下载 " + (downloaded / 1048576).toFixed(1) + " MB";
      } else if (ev.event === "Finished") status.textContent = "下载完成，正在安装并重启…";
    });
    status.textContent = "安装完成，正在重启…";
    if (T.process && T.process.relaunch) await T.process.relaunch();
  } catch (e) {
    status.textContent = "检查更新失败：" + e + "。可稍后重试，或到 GitHub Release 页手动下载。";
  } finally { btn.disabled = false; }
}

/* ---------- events ---------- */
function bindEvents() {
  $$(".act[data-view]").forEach(b => b.onclick = () => switchView(b.dataset.view));
  $("#actTheme").onclick = toggleTheme;
  $("#stTheme").onclick = toggleTheme;
  $("#stPanel").onclick = () => $("#bottomPanel").classList.toggle("hidden");
  $("#btnClosePanel").onclick = () => $("#bottomPanel").classList.add("hidden");
  $("#btnNewNote").onclick = () => newNote();
  $("#btnEmptyNewNote").onclick = () => newNote();
  $("#btnEmptyNewFolder").onclick = () => newFolder();
  $("#btnNewFolder").onclick = () => newFolder();
  $("#btnRefresh").onclick = () => loadTree();
  $("#btnWelcomePick").onclick = pickVault;
  $("#btnPickVault").onclick = pickVault;
  $("#btnReplayAnim").onclick = () => playBirdAnimation();
  const openUrl = async (u) => { try { await T.opener.openUrl(u); } catch (e) { window.open(u, "_blank"); } };
  $("#btnCheckUpdate").onclick = checkForUpdate;
  $("#btnOpenRepo").onclick = () => openUrl("https://github.com/chuxians0/IsleNote");
  $("#btnInsertImg").onclick = () => pickAsset(true);
  $("#btnAttach").onclick = () => pickAsset(false);
  $("#btnZen").onclick = () => document.body.classList.toggle("zen");
  $("#btnSplit").onclick = () => { splitOn = !splitOn; showActive(); };
  $$("#modeBtns [data-mode]").forEach(b => b.onclick = () => {
    const t = cur(); if (!t) return;
    syncFromEditor(); t.mode = b.dataset.mode;
    if (t.mode === "rich") $("#richEditor").innerHTML = mdToHtml(t.content, t);
    if (t.mode !== "rich") $("#editor").value = t.content;
    $$("#modeBtns [data-mode]").forEach(x => x.classList.toggle("on", x === b));
    applyMode();
  });
  $$("#titlebar .menu").forEach(m => m.onclick = () => {
    const map = { newNote: () => newNote(), palette: () => togglePalette("command"),
      toggleTheme, quickOpen: () => togglePalette("quick"),
      about: () => switchView("about") };
    if (map[m.dataset.cmd]) map[m.dataset.cmd]();
  });
  const win = T && T.window ? T.window.getCurrentWindow() : null;
  if (win) {
    $("#btnMin").onclick = () => win.minimize();
    $("#btnMax").onclick = () => win.toggleMaximize();
    $("#btnClose").onclick = () => requestClose(win);
    if (win.onCloseRequested) win.onCloseRequested((e) => {
      if (allowRealClose) return;
      e.preventDefault();
      requestClose(win);
    });
    const syncMaxIcon = async () => {
      try {
        const maxed = await win.isMaximized();
        $("#maxRect").classList.toggle("hidden", maxed);
        $("#restorePath").classList.toggle("hidden", !maxed);
        $("#btnMax").title = maxed ? "还原" : "最大化";
        document.body.classList.toggle("maximized", maxed);
      } catch (e) { /* 图标同步失败不影响使用 */ }
    };
    if (win.onResized) win.onResized(syncMaxIcon);
    syncMaxIcon();
    // 自定义标题栏拖动（双击最大化/还原），按钮与菜单不触发拖动
    $("#titlebar").addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.target.closest("#winBtns,.menu")) return;
      if (e.detail === 2) { win.toggleMaximize(); return; }
      win.startDragging();
    });
  }
  let titleDownPos = null;
  $("#titleCenter").addEventListener("mousedown", (e) => { titleDownPos = [e.clientX, e.clientY]; });
  $("#titleCenter").addEventListener("click", (e) => {
    if (titleDownPos && Math.hypot(e.clientX - titleDownPos[0], e.clientY - titleDownPos[1]) > 4) return;
    togglePalette("quick");
  });
  const ed = $("#editor");
  ed.addEventListener("input", onEdit);
  ed.addEventListener("scroll", syncScroll);
  ed.addEventListener("keyup", () => { updateStatus(); scheduleOutlineCurrent(); });
  ed.addEventListener("click", () => { updateStatus(); scheduleOutlineCurrent(); });
  ed.addEventListener("select", scheduleOutlineCurrent);
  bindOutline();
  bindMinimap();
  $("#richEditor").addEventListener("input", onEdit);
  ed.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = ed.selectionStart;
      const before = ed.value.slice(0, start);
      const m = before.match(/([a-z]+)$/);
      if (m && SNIPPETS[m[1]]) {
        ed.value = before.slice(0, before.length - m[1].length) + SNIPPETS[m[1]] + ed.value.slice(start);
        const pos = before.length - m[1].length + SNIPPETS[m[1]].length;
        ed.setSelectionRange(pos, pos);
        toast("已展开 " + m[1] + " 命令模板");
      } else {
        ed.value = before + "  " + ed.value.slice(start);
        ed.setSelectionRange(start + 2, start + 2);
      }
      onEdit();
    }
  });
  document.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData || {}).items || []].find(i => i.type.startsWith("image/"));
    if (item && cur()) {
      e.preventDefault();
      const file = item.getAsFile();
      const named = new File([file], "截图.png", { type: file.type });
      insertAssetFile(named, true);
    }
  });
  // 外部文件（资源管理器）拖入：EXE 走 Tauri 原生拖放（真实路径、多文件/文件夹），
  // 可拖到左侧文件夹/根目录/编辑区；内部拖拽走指针事件，不经这里。
  bindExternalDrop();
  $("#everythingInput").addEventListener("input", () => {
    clearTimeout(window._evT); window._evT = setTimeout(doEverythingSearch, 250);
  });
  $("#everythingInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { clearTimeout(window._evT); doEverythingSearch(); }
  });
  $("#preview").addEventListener("click", (e) => {
    const wiki = e.target.closest("[data-wiki]");
    if (wiki) return openWiki(wiki.dataset.wiki);
    if (e.target.tagName === "IMG") window.open(e.target.src, "_blank");
  });
  $("#richEditor").addEventListener("click", (e) => {
    const wiki = e.target.closest("[data-wiki]");
    if (wiki) openWiki(wiki.dataset.wiki);
  });
  $("#searchInput").addEventListener("input", () => {
    clearTimeout(window._searchT); window._searchT = setTimeout(doSearch, 300);
  });
  applyPanelWidths();
  bindSplitter($("#splitLeft"), "sidebarW", 1);
  bindSplitter($("#splitRight"), "rightbarW", -1);
  window.addEventListener("resize", applyPanelWidths); // 窗口缩放：中间区 flex 自适应，左右面板重新钳制
  const pi = $("#paletteInput");
  pi.addEventListener("input", () => renderPalette(pi.value.trim()));
  pi.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      paletteSel = (paletteSel + (e.key === "ArrowDown" ? 1 : -1) + paletteItems.length) % Math.max(paletteItems.length, 1);
      $$("#paletteList .pitem").forEach((d, i) => d.classList.toggle("sel", i === paletteSel));
    } else if (e.key === "Enter" && paletteItems[paletteSel]) {
      const item = paletteItems[paletteSel]; closePalette(); item.fn();
    } else if (e.key === "Escape") closePalette();
  });
  // 浮层关闭：#palette 只是顶部小框、不是全屏遮罩，点空白处事件根本不进它，
  // 旧的 #palette click 判断永远等不到外部点击，所以弹窗锁死不消失。
  // 改在 document 捕获阶段听 pointerdown：点到浮层外（且不是打开它的顶部搜索框/菜单，
  // 那两处走 toggle）就关快速打开/命令面板与右键菜单。
  document.addEventListener("pointerdown", (e) => {
    if (isPaletteOpen() && !e.target.closest("#palette,#titleCenter,#titlebar .menu")) closePalette();
    if (!e.target.closest("#ctxMenu")) closeCtxMenu();
  }, true);
  document.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("#ctxMenu")) closeCtxMenu();
    if (isPaletteOpen() && !e.target.closest("#palette")) closePalette();
  }, true);
  // 失焦关闭：Tab 把焦点移出输入框、或整个窗口失去焦点时收起浮层。
  // 点击列表项时 relatedTarget 为空，不在这里关，交给上面的 pointerdown 判断，
  // 免得 blur 先关掉浮层、列表项的 click 落空。
  pi.addEventListener("blur", (e) => {
    if (e.relatedTarget && !$("#palette").contains(e.relatedTarget)) closePalette();
  });
  window.addEventListener("blur", () => { closePalette(); closeCtxMenu(); });
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.shiftKey && e.code === "KeyP") { e.preventDefault(); openPalette("command"); }
    else if (mod && e.shiftKey && e.code === "KeyF") { e.preventDefault(); switchView("search"); }
    else if (mod && e.shiftKey && e.code === "KeyE") { e.preventDefault(); switchView("everything"); }
    else if (mod && e.code === "KeyP") { e.preventDefault(); openPalette("quick"); }
    else if (mod && e.code === "KeyS") { e.preventDefault(); saveCurrent(); }
    else if (e.key === "Escape") {
      if (!$("#appDialog").classList.contains("hidden")) { $("#dialogCancel").click(); return; }
      closePalette(); closeCtxMenu(); document.body.classList.remove("zen");
    }
  });
  // settings bindings
  $("#setAssets").onchange = (e) => { settings.assets = e.target.value.trim() || "assets"; saveSettings(); };
  $("#setNaming").onchange = (e) => { settings.naming = e.target.value; saveSettings(); };
  $("#setTheme").onchange = (e) => { settings.theme = e.target.value; saveSettings(); applyTheme(); };
  $("#setFont").oninput = (e) => { settings.fontSize = Math.min(22, Math.max(13, +e.target.value || 15)); saveSettings(); applyTheme(); };
  $("#setUiFont").oninput = (e) => { settings.uiFontSize = Math.min(19, Math.max(13, +e.target.value || 15)); saveSettings(); applyTheme(); };
  $("#setColorIcons").onchange = (e) => { settings.colorIcons = e.target.checked; saveSettings(); renderTree(); };
  $("#setMinimap").onchange = (e) => { settings.minimap = e.target.checked; saveSettings(); applyTheme(); };
  $("#setCloseAction").onchange = (e) => { settings.closeAction = e.target.value; saveSettings(); toast("关闭窗口时：" + e.target.selectedOptions[0].textContent); };
  $("#setEverything").onchange = (e) => {
    settings.everythingEnabled = e.target.checked; saveSettings(); refreshEverythingStatus();
    toast(settings.everythingEnabled ? "全电脑搜索已启用，Ctrl+Shift+E 打开" : "全电脑搜索已关闭");
  };
  $("#btnEverythingRecheck").onclick = async () => {
    $("#setEverythingStatus").textContent = "正在重新检测 Everything…";
    const s = await refreshEverythingStatus();
    if (s && !s.running && !s.everything_path && !s.es_path) {
      $("#setEverythingStatus").innerHTML =
        `未检测到 Everything，请先安装（免费，装好默认后台服务常驻）：<a href="#" id="evDownloadSet">打开官方下载页</a>`;
      const a = $("#evDownloadSet");
      if (a) a.onclick = async (e) => {
        e.preventDefault();
        try { await T.opener.openUrl(EVERYTHING_DOWNLOAD); } catch (err) { window.open(EVERYTHING_DOWNLOAD, "_blank"); }
      };
    }
  };
  $("#btnApplyJson").onclick = () => {
    try {
      Object.assign(settings, JSON.parse($("#setJson").value));
      saveSettings(); applyTheme(); loadTree(); toast("设置 JSON 已应用");
    } catch (e) { toast("JSON 格式不对：" + e.message); }
  };
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (settings.theme === "system") applyTheme();
  });
}

/* ---------- init ---------- */
(async function init() {
  bindEvents();
  syncSettingsUI();
  applyTheme();
  log("知屿 IsleNote v0.4.1 启动");
  if (!settings.vault || !settings.firstRunDone) {
    // first launch: setup vault location, then bird animation, then main UI
    await firstRunSetup();
  } else {
    // returning user: straight into main UI, remembered vault, no animation
    try { await loadTree(); }
    catch (e) {
      toast("原知识库路径打不开（" + settings.vault + "），请重新设置位置");
      settings.firstRunDone = false; saveSettings();
      await firstRunSetup();
    }
  }
})();
