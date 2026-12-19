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
let selectedRel = "";        // 树中选中项（拖入后自动选中新文件）
let vaultIsObsidian = false; // 当前库含 .obsidian 配置目录
let vaultAttachDir = null;   // Obsidian attachmentFolderPath（null=用知屿设置）
let watchedVault = "";       // 已启动监听的知识库
const noteMeta = new Map();  // rel -> {aliases:[], tags:[], links:[]}（frontmatter/双链索引）
let noteMetaTimer = null;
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
  [/\.pptx?$/i, "PPT", "#ea580c"], [/\.canvas$/i, "CANVAS", "#7c3aed"],
  [/\.base$/i, "BASE", "#0891b2"], [/\.(mp3|wav|ogg|m4a|flac)$/i, "AUD", "#db2777"],
  [/\.(mp4|webm|mov|mkv)$/i, "VID", "#9333ea"], [/\.chm$/i, "CHM", "#0e7490"]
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



/* ---------- 复制进度（拖入大文件夹给直观感受） ----------
   后端分块复制并节流发 copy-progress 事件；前端进度面板显示当前文件、
   已复制/总大小、文件数、百分比、速度与预计剩余。复制中的目标行在
   文件树标记「复制中」，删除/重命名/移动会被拦下并说明原因，复制完
   自动解除，不再撞 destination is in use。 */
const copyJobs = new Map(); // jobId -> job
let copyJobSeq = 0;
function relFromAbs(abs) {
  const vaultNorm = (settings.vault || "").replace(/[\\\/]+$/, "");
  if (vaultNorm && abs && abs.toLowerCase().startsWith(vaultNorm.toLowerCase())) {
    return abs.slice(vaultNorm.length).replace(/^[\\\/]+/, "").replace(/\\/g, "/");
  }
  return "";
}
function activeCopyJobForRel(rel) {
  if (!rel) return null;
  for (const job of copyJobs.values()) {
    if (!job.active || !job.destRel) continue;
    const d = job.destRel;
    if (rel === d || rel.startsWith(d + "/") || d.startsWith(rel + "/")) return job;
  }
  return null;
}
function copyGuard(rel, action) {
  const job = activeCopyJobForRel(rel);
  if (!job) return false;
  toast(`「${job.label}」还在复制中（${Math.floor(job.percent || 0)}%），复制完成前不能${action}，等进度条走完自动解除`);
  return true;
}
function fmtEta(job) {
  if (!job.speed_bps || job.speed_bps <= 0 || !job.total_bytes) return "";
  const remain = Math.max(0, job.total_bytes - job.copied_bytes) / job.speed_bps;
  if (remain < 1) return "即将完成";
  if (remain < 60) return "约剩 " + Math.ceil(remain) + " 秒";
  return "约剩 " + Math.floor(remain / 60) + " 分 " + Math.ceil(remain % 60) + " 秒";
}
function renderCopyJobs() {
  const box = $("#copyJobs");
  if (!box) return;
  const jobs = [...copyJobs.values()];
  box.classList.toggle("hidden", jobs.length === 0);
  box.innerHTML = "";
  for (const job of jobs) {
    const card = document.createElement("div");
    card.className = "copyJob" + (job.phase === "done" ? " done" : job.phase === "failed" ? " failed" : "");
    const pct = job.phase === "done" ? 100 : Math.min(100, Math.max(0, job.percent || 0));
    let title, detail;
    if (job.phase === "scanning") {
      title = `正在统计「${job.label}」…`;
      detail = job.total_files ? `已发现 ${job.total_files} 个文件 · ${fmtSize(job.total_bytes)}` : "正在计算总大小";
    } else if (job.phase === "done") {
      title = job.failures && job.failures.length
        ? `「${job.label}」复制完成，${job.failures.length} 个失败`
        : `「${job.label}」复制完成`;
      detail = `${job.copied_files}/${job.total_files} 个文件 · ${fmtSize(job.copied_bytes)}` +
        (job.failures && job.failures.length ? "；失败：" + job.failures.slice(0, 3).join("；") : "");
    } else if (job.phase === "failed") {
      title = `「${job.label}」复制失败`;
      detail = job.error || (job.failures || []).join("；") || "未知原因";
    } else {
      title = `正在复制「${job.label}」 ${Math.floor(pct)}%`;
      detail = `${fmtSize(job.copied_bytes)} / ${fmtSize(job.total_bytes)} · ${job.copied_files}/${job.total_files} 个文件` +
        (job.speed_bps ? ` · ${fmtSize(job.speed_bps)}/s` : "") +
        (fmtEta(job) ? " · " + fmtEta(job) : "") +
        (job.current_file ? `\n当前：${job.current_file}` : "");
    }
    card.innerHTML =
      `<div class="copyJobHead"><span class="copyJobTitle"></span>` +
      (job.active ? "" : `<button class="copyJobClose" title="关闭">×</button>`) + `</div>` +
      `<div class="copyBar"><div class="copyBarFill" style="width:${pct.toFixed(1)}%"></div></div>` +
      `<div class="copyJobDetail"></div>`;
    card.querySelector(".copyJobTitle").textContent = title;
    card.querySelector(".copyJobDetail").textContent = detail;
    const close = card.querySelector(".copyJobClose");
    if (close) close.onclick = () => { copyJobs.delete(job.jobId); renderCopyJobs(); };
    box.appendChild(card);
  }
  updateCopyBadges();
}
function updateCopyBadges() {
  // 不整树重渲染，只更新行上的「复制中」标记（进度事件约 10 次/秒）
  $$("#tree .trow").forEach(row => {
    const rel = row.dataset.rel;
    const job = rel ? activeCopyJobForRel(rel) : null;
    let badge = row.querySelector(".copyingBadge");
    if (job) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "copyingBadge";
        row.appendChild(badge);
      }
      badge.textContent = "复制中 " + Math.floor(job.percent || 0) + "%";
      row.classList.add("copying");
      row.title = "正在复制，完成后可删除/重命名/移动";
    } else if (badge) {
      badge.remove();
      row.classList.remove("copying");
      row.removeAttribute("title");
    }
  });
}
function onCopyProgress(payload) {
  if (!payload || !payload.job_id) return;
  let job = copyJobs.get(payload.job_id);
  if (!job) return; // 只认本窗口发起的任务
  Object.assign(job, payload);
  const rel = relFromAbs(payload.dest);
  if (rel) job.destRel = rel;
  renderCopyJobs();
}
async function copyWithProgress(src, destAbs, destRel, label) {
  const jobId = "copy-" + Date.now() + "-" + (++copyJobSeq);
  const job = {
    jobId, label: label || baseNameOf(src), destRel: destRel || "",
    phase: "scanning", percent: 0, copied_bytes: 0, total_bytes: 0,
    copied_files: 0, total_files: 0, speed_bps: 0, current_file: "",
    failures: [], active: true,
  };
  copyJobs.set(jobId, job);
  renderCopyJobs();
  try {
    const outcome = await invoke("copy_path_progress", { jobId, src, dest: destAbs });
    job.phase = "done";
    job.percent = 100;
    job.copied_bytes = outcome.copied_bytes;
    job.total_bytes = outcome.total_bytes;
    job.copied_files = outcome.copied_files;
    job.total_files = outcome.total_files;
    job.failures = outcome.failures || [];
    job.current_file = "";
    const rel = relFromAbs(outcome.path);
    if (rel) job.destRel = rel;
    log(`复制完成：${job.label} ${job.copied_files}/${job.total_files} 个文件 ${fmtSize(job.copied_bytes)}` +
      (job.failures.length ? `，失败 ${job.failures.length} 个：${job.failures.join("；")}` : ""));
    return outcome;
  } catch (e) {
    job.phase = "failed";
    job.error = "" + e;
    throw e;
  } finally {
    job.active = false; // 复制结束立刻解除删除拦截
    renderCopyJobs();
    setTimeout(() => { copyJobs.delete(jobId); renderCopyJobs(); },
      job.phase === "failed" || (job.failures && job.failures.length) ? 12000 : 5000);
  }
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
  const scrollTop = $("#tree") ? $("#tree").scrollTop : 0;
  tree = await invoke("list_tree", { root: settings.vault });
  flatFiles = [];
  (function flat(list) { for (const e of list) { if (e.is_dir) flat(e.children); else flatFiles.push(e); } })(tree);
  $("#vaultPath").textContent = settings.vault + (vaultIsObsidian ? "（Obsidian 库）" : "");
  $("#titleCenterText").textContent = "知屿 IsleNote — " + settings.vault;
  $("#welcome").classList.add("hidden");
  $("#emptyState").classList.toggle("hidden", tree.length > 0 || !!cur());
  renderTree();
  if ($("#tree")) $("#tree").scrollTop = scrollTop;
  renderGraph(); updateStatus();
  detectObsidianVault();
  scheduleNoteMeta();
  startVaultWatcher();
}
/* Obsidian 库识别：只读 .obsidian/app.json 适配附件习惯，绝不改动配置目录；
   .obsidian/.git/.trash 等点目录在后端 list_tree/search 已隐藏不显示。 */
let obsidianCheckedFor = "";
async function detectObsidianVault() {
  if (obsidianCheckedFor === settings.vault) return;
  obsidianCheckedFor = settings.vault;
  vaultIsObsidian = false; vaultAttachDir = null;
  try {
    const raw = await invoke("read_text", { path: joinPath(settings.vault, ".obsidian/app.json") });
    vaultIsObsidian = true;
    try {
      const cfg = JSON.parse(raw);
      if (typeof cfg.attachmentFolderPath === "string") vaultAttachDir = cfg.attachmentFolderPath;
    } catch (e) { /* 配置损坏只当普通库打开，不改它 */ }
    $("#vaultPath").textContent = settings.vault + "（Obsidian 库）";
    log("已识别 Obsidian 知识库：.obsidian 配置只读不改，附件目录习惯=" +
      (vaultAttachDir === null ? "未设置" : JSON.stringify(vaultAttachDir)));
    toast("已打开 Obsidian 知识库，配置目录不显示、不改动");
  } catch (e) { /* 不是 Obsidian 库，正常使用 */ }
}
function scheduleNoteMeta() {
  clearTimeout(noteMetaTimer);
  noteMetaTimer = setTimeout(buildNoteMeta, 350);
}
async function buildNoteMeta() {
  // 索引 frontmatter 别名/标签与双链目标，供 [[别名]] 解析和反向链接；只读不改文件
  const notes = flatFiles.filter(f => /\.(md|markdown)$/i.test(f.name)).slice(0, 2000);
  const seen = new Set();
  for (const f of notes) {
    seen.add(f.rel);
    try {
      const content = await invoke("read_text", { path: f.path });
      const fm = parseFrontmatter(content);
      noteMeta.set(f.rel, {
        aliases: fm.aliases, tags: fm.tags,
        links: wikiLinks(content).map(x => x.target)
      });
    } catch (e) { /* 读不了就跳过 */ }
  }
  for (const rel of [...noteMeta.keys()]) if (!seen.has(rel)) noteMeta.delete(rel);
  renderRight();
}
/* 知识库监听：后端轮询快照比对发 vault-changed，前端防抖刷新树；
   编辑中文件被外部改动时提示选择，绝不静默覆盖。 */
async function startVaultWatcher() {
  if (!T || watchedVault === settings.vault) return;
  watchedVault = settings.vault;
  try { await invoke("watch_vault", { root: settings.vault }); }
  catch (e) { log("知识库监听启动失败：" + e); }
}
let vaultRefreshTimer = null, vaultRefreshing = false, vaultRefreshQueued = false;
function onVaultChanged() {
  clearTimeout(vaultRefreshTimer);
  vaultRefreshTimer = setTimeout(refreshFromDisk, 400); // 防抖：批量增删只刷一次
}
async function refreshFromDisk() {
  if (vaultRefreshing) { vaultRefreshQueued = true; return; }
  vaultRefreshing = true;
  try {
    await loadTree();
    for (const t of [...tabs]) {
      if (!/\.(md|markdown|txt)$/i.test(t.name)) continue;
      let disk = null;
      try { disk = await invoke("read_text", { path: t.path }); } catch (e) { disk = null; }
      if (disk === null) {
        if (t.lastDisk !== undefined && t.lastDisk !== null) {
          t.lastDisk = null;
          toast("「" + t.name + "」已被外部删除，编辑器内容保留，保存可重新写回");
        }
        continue;
      }
      if (disk === t.lastDisk) continue;              // 自己保存触发的，不处理
      if (!t.dirty) {                                  // 没在编辑：直接同步外部新内容
        t.content = disk; t.lastDisk = disk;
        if (t === cur()) { showActive(); }
        toast("「" + t.name + "」已在外部更新，已同步最新内容");
      } else if (!t.externalConflict) {                // 编辑中被外部改：提示，不覆盖
        t.externalConflict = true;                     // 暂停自动保存，等用户选择
        const reload = await askConfirm("文件被外部修改",
          "「" + t.name + "」正在编辑，同时被外部程序改动。载入外部版本会丢弃当前未保存改动；保留我的改动则自动保存暂停，手动保存时以你的内容为准。",
          { confirmText: "载入外部版本", cancelText: "保留我的改动" });
        if (reload) {
          t.content = disk; t.dirty = false; t.externalConflict = false;
          if (t === cur()) showActive();
          renderTabs(); updateStatus();
        }
        t.lastDisk = disk;
      } else {
        t.lastDisk = disk;
      }
    }
    renderRight();
  } catch (e) { log("外部变更刷新失败：" + e); }
  vaultRefreshing = false;
  if (vaultRefreshQueued) { vaultRefreshQueued = false; onVaultChanged(); }
}
const expanded = new Set(JSON.parse(localStorage.getItem("islenote-expanded") || "[]"));
function copyingBadgeHtml(rel) {
  const job = activeCopyJobForRel(rel);
  return job ? `<span class="copyingBadge">复制中 ${Math.floor(job.percent || 0)}%</span>` : "";
}
function renderTree() {
  const box = $("#tree"); box.innerHTML = "";
  const render = (list, depth) => {
    for (const e of list) {
      const row = document.createElement("div");
      row.className = "trow" + ((tabs[activeTab] && tabs[activeTab].rel === e.rel) || selectedRel === e.rel ? " sel" : "");
      row.dataset.rel = e.rel; row.dataset.dir = e.is_dir ? "1" : "";
      row.style.paddingLeft = (10 + depth * 16) + "px";
      if (e.is_dir) {
        const open = expanded.has(e.rel);
        row.innerHTML = `<span class="chev">${open ? "▾" : "▸"}</span>` +
          `<svg class="folderIcon" viewBox="0 0 24 24" fill="${folderColor(e.rel, depth)}"><path d="M3 5a2 2 0 012-2h4l2 2h8a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>` +
          `<span>${esc(e.name)}</span>` + copyingBadgeHtml(e.rel);
        row.onclick = () => {
          if (justDragged()) return;
          selectedDir = e.rel; selectedRel = e.rel;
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
        row.innerHTML = `<span class="chev"></span><span class="badge" style="background:${settings.colorIcons ? b.color : "#6e6e6e"}">${b.label}</span><span>${esc(e.name)}</span>` + copyingBadgeHtml(e.rel);
        row.onclick = () => { if (!justDragged()) { selectedRel = e.rel; openFile(e); } };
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
  if (copyGuard(entry.rel, "移动")) return;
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
    ["删除文件夹", () => deleteEntry(e, true)]
  ]);
}
function fileMenu(ev, e) {
  showMenu(ev, [
    ["打开", () => openFile(e)],
    ["重命名", () => renameEntry(e)],
    ["在资源管理器中显示", async () => { try { await invoke("reveal_in_explorer", { path: e.path }); } catch (err) { toast("" + err); } }],
    ["删除", () => deleteEntry(e, false)]
  ]);
}
async function deleteEntry(e, isDir) {
  if (copyGuard(e.rel, "删除")) return;
  const ok = await askConfirm(isDir ? "删除文件夹" : "删除文件",
    (isDir ? `删除文件夹「${e.name}」及其全部内容？` : `删除「${e.name}」？`) +
    "将移入 Windows 回收站，可在回收站还原；其中已打开的笔记标签会一并关闭。",
    { confirmText: "删除" });
  if (!ok) return;
  // 先关掉该路径下已打开标签并取消自动保存，防止删完又被自动保存写回（删除不生效的真凶之一）
  clearTimeout(autosaveTimer);
  const under = (rel) => rel === e.rel || rel.startsWith(e.rel + "/");
  const hadActive = cur() && under(cur().rel);
  tabs = tabs.filter(t => !under(t.rel));
  activeTab = Math.min(activeTab, tabs.length - 1);
  if (hadActive) { renderTabs(); showActive(); }
  try {
    await invoke("delete_path", { path: e.path });
  } catch (err) {
    // 失败必须如实报出来（占用/只读/权限），不再静默无反应
    toast("删除失败：" + err + "。若文件正被其他程序占用，关掉后重试");
    await loadTree(); renderTabs(); showActive();
    return;
  }
  // 校验真删掉了再报成功
  let stillThere = false;
  try { stillThere = await invoke("path_exists", { path: e.path }); } catch (err) {}
  if (selectedRel && under(selectedRel)) selectedRel = "";
  if (selectedDir && under(selectedDir)) selectedDir = dirOf(e.rel);
  for (const rel of [...noteMeta.keys()]) if (under(rel)) noteMeta.delete(rel);
  await loadTree(); renderTabs(); showActive(); renderRight();
  if (stillThere) toast("删除未生效：「" + e.name + "」仍在原处，可能被其他程序占用，关掉后重试");
  else toast("已删除（移入回收站）：" + e.rel);
}
async function renameEntry(e) {
  if (copyGuard(e.rel, "重命名")) return;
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
  if (/\.chm$/i.test(entry.name)) return openChm(entry);
  const isText = /\.(md|markdown|txt|py|js|ts|sh|json|log|ya?ml|toml|ini|csv)$/i.test(entry.name);
  const isViewable = /\.(pdf|png|jpe?g|gif|webp|bmp|svg|mp3|wav|ogg|m4a|flac|mp4|webm|mov)$/i.test(entry.name);
  if (!isText && !isViewable) {
    // Canvas 白板/.base/二进制等暂不支持预览编辑：只提示并定位，绝不以空内容打开再保存覆盖原文件
    const kind = /\.canvas$/i.test(entry.name) ? "Canvas 白板" : /\.base$/i.test(entry.name) ? "Bases 数据库" : "此类型文件";
    toast(kind + "「" + entry.name + "」暂不支持在知屿内打开（后续支持），原文件未改动，已在资源管理器中显示");
    try { await invoke("reveal_in_explorer", { path: entry.path }); } catch (e) {}
    return;
  }
  let content = "";
  if (isText) {
    try { content = await invoke("read_text", { path: entry.path }); }
    catch (e) { toast("读取失败：" + e); return; }
  }
  tabs.push({ path: entry.path, rel: entry.rel, name: entry.name, content, dirty: false, mode: "md", lastDisk: content, externalConflict: false });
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
    let md = htmlToMd($("#richEditor").innerHTML);
    const fm = parseFrontmatter(t.content);   // 富文本不渲染属性区，保存时原样带回 frontmatter 不破坏
    if (fm.raw && !md.startsWith("---")) md = fm.raw + md.replace(/^\n+/, "");
    if (md !== t.content) { t.content = md; t.dirty = true; }
  } else if (/\.(md|markdown|txt)$/i.test(t.name)) {
    const v = $("#editor").value;
    if (v !== t.content) { t.content = v; t.dirty = true; }
  }
}
function showActive() {
  const t = cur();
  $("#editWrap").classList.toggle("hidden", !t);
  if (!t) $("#chmPane").classList.add("hidden");
  $("#emptyState").classList.toggle("hidden", !!t || tree.length > 0 || !settings.vault);
  if (!t) { $("#crumbPath").textContent = ""; updateStatus(); renderRight(); renderOutline(); updateMinimapVisibility(); return; }
  $("#crumbPath").textContent = t.rel.split("/").join(" › ");
  const isChm = t.mode === "chm";
  $("#chmPane").classList.toggle("hidden", !isChm);
  if (isChm) {
    $("#pdfPane").classList.add("hidden");
    $("#sourcePane").classList.add("hidden");
    $("#previewPane").classList.add("hidden");
    renderChmNav();
    updateStatus(); renderRight(); renderOutline(); updateMinimapVisibility();
    return;
  }
  const isPdf = /\.pdf$/i.test(t.name);
  const isImg = /\.(png|jpe?g|gif|webp|bmp|svg|mp3|wav|ogg|m4a|flac|mp4|webm|mov)$/i.test(t.name);
  $("#pdfPane").classList.toggle("hidden", !(isPdf || isImg));
  $("#sourcePane").classList.toggle("hidden", isPdf || isImg);
  $("#previewPane").classList.toggle("hidden", isPdf || isImg || !splitOn || t.mode !== "md");
  if (isPdf || isImg) {
    $("#pdfFrame").src = convertFileSrc(t.path);
  } else {
    $("#editor").value = t.content;
    $("#richEditor").innerHTML = mdToHtml(t.content, t, { hideProps: true });
    hydrateEmbeds($("#richEditor"), t, 0);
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
  if (t.mode === "md") { $("#preview").innerHTML = mdToHtml(t.content, t); hydrateEmbeds($("#preview"), t, 0); }
  updateMinimapVisibility();
}
async function saveCurrent(silent) {
  const t = cur(); if (!t) return;
  if (!/\.(md|markdown|txt|py|js|ts|sh|json|log|ya?ml|toml|ini|csv)$/i.test(t.name)) return;
  syncFromEditor();
  try {
    t.lastDisk = t.content;  // 先记自己写入的内容，监听到自己的保存不误报外部修改
    await invoke("write_text", { path: t.path, content: t.content });
    t.dirty = false; t.externalConflict = false;
    renderTabs(); updateStatus(); renderRight(); renderOutline(); scheduleNoteMeta();
    if (!silent) toast("已保存 " + t.rel);
  } catch (e) { toast("保存失败：" + e); }
}
let autosaveTimer = null;
function onEdit() {
  const t = cur(); if (!t) return;
  syncFromEditor(); renderTabs(); refreshEditorMeta(); updateStatus(); scheduleOutline();
  if (splitOn && t.mode === "md") { $("#preview").innerHTML = mdToHtml(t.content, t); hydrateEmbeds($("#preview"), t, 0); }
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { if (t.dirty && !t.externalConflict) saveCurrent(true); }, 1500);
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
function normalizeRel(p) {
  const out = [];
  for (const seg of p.split("/")) {
    if (seg === "..") out.pop();
    else if (seg && seg !== ".") out.push(seg);
  }
  return out.join("/");
}
/* Obsidian 式引用解析：相对笔记目录、相对库根、裸文件名全库查找、省略 .md、%20 编码都认 */
function resolveFileRef(ref, t) {
  if (!ref) return null;
  let r = ref.split("#")[0].split("^")[0].trim();
  try { r = decodeURIComponent(r); } catch (e) {}
  r = r.replace(/\\/g, "/").replace(/^\//, "");
  if (!r) return null;
  const cands = [];
  const push = (x) => { if (x && !cands.includes(x)) cands.push(x); };
  if (t) push(normalizeRel((dirOf(t.rel) ? dirOf(t.rel) + "/" : "") + r));
  push(normalizeRel(r));
  for (const c of [...cands]) if (!/\.[a-z0-9]+$/i.test(c)) push(c + ".md");
  for (const c of cands) {
    const f = flatFiles.find(x => x.rel === c);
    if (f) return f;
  }
  // 裸文件名/别名全库查找（Obsidian 默认最短路径链接）
  const base = r.split("/").pop().toLowerCase();
  const byName = flatFiles.filter(x =>
    x.name.toLowerCase() === base || x.name.replace(/\.md$/i, "").toLowerCase() === base);
  if (byName.length) {
    byName.sort((a, b) => a.rel.length - b.rel.length);
    return byName[0];
  }
  for (const [rel, meta] of noteMeta) {
    if ((meta.aliases || []).some(a => a.toLowerCase() === base)) {
      const f = flatFiles.find(x => x.rel === rel);
      if (f) return f;
    }
  }
  return null;
}
function resolveAsset(src, t) {
  if (/^(https?:|data:)/.test(src)) return src;
  const f = resolveFileRef(src, t);
  if (f) return convertFileSrc(f.path);
  const rel = src.startsWith("../") || src.startsWith("./")
    ? normalizeRel(dirOf(t ? t.rel : "") + "/" + src) : src;
  return convertFileSrc(joinPath(settings.vault, rel));
}
/* frontmatter 属性：解析显示、不破坏原文（编辑器里始终是原文，富文本保存原样带回） */
function parseFrontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/);
  if (!m) return { raw: "", body: md, props: [], tags: [], aliases: [] };
  const props = [], tags = [], aliases = [];
  const lines = m[1].split(/\r?\n/);
  let curKey = null;
  const clean = (v) => v.trim().replace(/^["']|["']$/g, "");
  for (const line of lines) {
    const item = line.match(/^\s+-\s+(.+)$/);
    if (item && curKey) {
      const v = clean(item[1]);
      const prop = props.find(p => p[0] === curKey);
      if (prop) prop[1] = prop[1] ? prop[1] + "、" + v : v;
      if (curKey === "tags" || curKey === "tag") tags.push(v.replace(/^#/, ""));
      if (curKey === "aliases" || curKey === "alias") aliases.push(v);
      continue;
    }
    const kv = line.match(/^([\w\u4e00-\u9fa5-]+):\s*(.*)$/);
    if (!kv) continue;
    curKey = kv[1];
    let v = kv[2].trim();
    if (v.startsWith("[") && v.endsWith("]")) {
      const arr = v.slice(1, -1).split(",").map(clean).filter(Boolean);
      if (curKey === "tags" || curKey === "tag") tags.push(...arr.map(x => x.replace(/^#/, "")));
      if (curKey === "aliases" || curKey === "alias") aliases.push(...arr);
      v = arr.join("、");
    } else {
      v = clean(v);
      if ((curKey === "tags" || curKey === "tag") && v) tags.push(...v.split(/[,\s]+/).map(x => x.replace(/^#/, "")).filter(Boolean));
      if ((curKey === "aliases" || curKey === "alias") && v) aliases.push(v);
    }
    props.push([curKey, v]);
  }
  return { raw: m[0], body: md.slice(m[0].length), props, tags, aliases };
}
function embedHtml(target, size, t) {
  const f = resolveFileRef(target, t);
  const name = target.split("/").pop();
  if (!f) return `<span class="embedMissing">嵌入未找到：${esc(target)}</span>`;
  const w = size && /^\d+$/.test(size) ? ` style="width:${size}px"` : "";
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(f.name))
    return `<img alt="${esc(name)}" src="${convertFileSrc(f.path)}" title="${esc(f.rel)}"${w}>`;
  if (/\.pdf$/i.test(f.name))
    return `<iframe class="embedPdf" src="${convertFileSrc(f.path)}" title="${esc(f.rel)}"></iframe>`;
  if (/\.(mp3|wav|ogg|m4a|flac)$/i.test(f.name))
    return `<audio controls src="${convertFileSrc(f.path)}"></audio>`;
  if (/\.(mp4|webm|mov)$/i.test(f.name))
    return `<video controls src="${convertFileSrc(f.path)}"${w}></video>`;
  if (/\.(md|markdown|txt)$/i.test(f.name)) {
    const heading = target.includes("#") ? target.split("#").slice(1).join("#") : "";
    return `<div class="noteEmbed" data-embed-rel="${esc(f.rel)}" data-embed-heading="${esc(heading)}">` +
      `<div class="noteEmbedTitle" data-wiki="${esc(f.rel.replace(/\.md$/i, ""))}">${esc(f.name.replace(/\.md$/i, ""))}${heading ? " › " + esc(heading) : ""}</div>` +
      `<div class="noteEmbedBody">加载嵌入…</div></div>`;
  }
  return `<span class="wikilink" data-wiki="${esc(target)}">${esc(name)}</span>`;
}
async function hydrateEmbeds(container, t, depth) {
  if (!container || depth >= 3) return;
  for (const el of container.querySelectorAll(".noteEmbed[data-embed-rel]")) {
    const rel = el.dataset.embedRel, heading = el.dataset.embedHeading || "";
    el.removeAttribute("data-embed-rel");
    const f = flatFiles.find(x => x.rel === rel);
    const bodyEl = el.querySelector(".noteEmbedBody");
    if (!f || !bodyEl) continue;
    try {
      let content = await invoke("read_text", { path: f.path });
      if (heading) content = extractHeadingSection(content, heading);
      bodyEl.innerHTML = mdToHtml(content, f, { hideProps: true });
      hydrateEmbeds(bodyEl, f, depth + 1);
    } catch (e) { bodyEl.textContent = "嵌入加载失败：" + e; }
  }
}
function extractHeadingSection(md, heading) {
  const lines = md.split("\n");
  let start = -1, level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m && m[2].trim() === heading) { start = i; level = m[1].length; break; }
  }
  if (start < 0) return md;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+/);
    if (m && m[1].length <= level) { end = i; break; }
  }
  return lines.slice(start, end).join("\n");
}
function inlineMd(s, t) {
  const stash = [];
  const keep = (html) => { stash.push(html); return "\u0001" + (stash.length - 1) + "\u0002"; };
  // 代码片段先保护，里面的 [[ ]] # 等不被当语法
  s = s.replace(/`([^`]+)`/g, (m, c) => keep("<code>" + esc(c) + "</code>"));
  s = esc(s);
  // ![[嵌入]] 图片/PDF/音频/视频/笔记，支持 |宽度
  s = s.replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, target, size) =>
    keep(embedHtml(target.trim(), (size || "").trim(), t)));
  // [[双链|别名]] [[笔记#标题]] [[文件夹/笔记]]
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, target, alias) => {
    target = target.trim();
    const display = (alias || target).trim();
    const exists = !!resolveFileRef(target, t);
    return keep(`<span class="wikilink${exists ? "" : " missing"}" data-wiki="${esc(target)}">${esc(display)}</span>`);
  });
  // ![alt|宽度](src)
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, src) => {
    const w = alt.match(/\|(\d+)$/);
    return keep(`<img alt="${alt.replace(/\|\d+$/, "")}" src="${resolveAsset(src.trim(), t)}" title="${src}"${w ? ` style="width:${w[1]}px"` : ""}>`);
  });
  // [文字](目标)：库内文件走双链打开，外链新窗口
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, text, href) => {
    href = href.trim();
    if (/^(https?:|mailto:)/i.test(href)) return keep(`<a href="${href}" target="_blank">${text}</a>`);
    if (href.startsWith("#")) return keep(`<span class="wikilink" data-wiki="${esc((t ? t.rel.replace(/\.md$/i, "") : "") + href)}">${text}</span>`);
    const f = resolveFileRef(href, t);
    if (f) return keep(`<span class="wikilink" data-wiki="${esc(href)}">${text}</span>`);
    return keep(`<a href="${href}" target="_blank">${text}</a>`);
  });
  s = s.replace(/==([^=]+)==/g, "<mark>$1</mark>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  // 标签含嵌套 #父/子，行首标题 # 后有空格不会误伤
  s = s.replace(/(^|\s)#([\w\u4e00-\u9fa5][\w\u4e00-\u9fa5\/-]*)/g,
    '$1<span class="tagchip" style="margin:0">#$2</span>');
  return s.replace(/\u0001(\d+)\u0002/g, (m, i) => stash[+i]);
}
const CALLOUT_TYPES = {
  note: ["笔记", "#2563eb"], abstract: ["摘要", "#0891b2"], summary: ["摘要", "#0891b2"],
  info: ["信息", "#2563eb"], todo: ["待办", "#2563eb"], tip: ["技巧", "#0f766e"],
  hint: ["技巧", "#0f766e"], important: ["重要", "#7c3aed"], success: ["成功", "#16a34a"],
  check: ["成功", "#16a34a"], done: ["成功", "#16a34a"], question: ["问题", "#d97706"],
  help: ["问题", "#d97706"], faq: ["问题", "#d97706"], warning: ["警告", "#d97706"],
  caution: ["警告", "#d97706"], attention: ["注意", "#d97706"], danger: ["危险", "#dc2626"],
  error: ["错误", "#dc2626"], bug: ["缺陷", "#dc2626"], example: ["示例", "#7c3aed"],
  quote: ["引用", "#6e6e6e"], cite: ["引用", "#6e6e6e"]
};
function splitTableRow(line) {
  const cells = [];
  let cur = "", escPipe = false;
  const body = line.trim().replace(/^\||\|$/g, "");
  for (const ch of body) {
    if (escPipe) { cur += ch; escPipe = false; }
    else if (ch === "\\") escPipe = true;
    else if (ch === "|") { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}
function mdToHtml(md, t, opts) {
  opts = opts || {};
  const fm = parseFrontmatter(md);
  let html = "";
  if (fm.props.length && !opts.hideProps) {
    html += '<div class="props"><div class="propsTitle">属性</div>' +
      fm.props.map(([k, v]) => `<div class="propRow"><span class="propKey">${esc(k)}</span><span class="propVal">${esc(v)}</span></div>`).join("") +
      "</div>";
  }
  // %% Obsidian 注释 %% 预览隐藏
  const body = fm.body.replace(/%%[\s\S]*?%%/g, (m) => "\n".repeat((m.match(/\n/g) || []).length));
  const lineOff = fm.raw ? fm.raw.split("\n").length - 1 : 0;
  const lines = body.split("\n"); let i = 0;
  const isBlockStart = (line) =>
    /^(#{1,6})\s+/.test(line) || /^\s*(```|~~~)/.test(line) || /^>\s?/.test(line) ||
    /^\s*([-*+]|\d+\.)\s+/.test(line) || /^\|/.test(line) || /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line);
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const mark = fence[1]; let code = ""; i++;
      while (i < lines.length && !new RegExp("^\\s*" + (mark === "```" ? "```" : "~~~")).test(lines[i])) code += lines[i++] + "\n";
      i++;
      html += `<pre>${fence[2] ? `<span class="codeLang">${esc(fence[2])}</span>` : ""}${esc(code.replace(/\n$/, ""))}</pre>`;
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.+)/);
    if (h) { html += `<h${h[1].length} data-hline="${i + lineOff}">${inlineMd(h[2].replace(/\s*\^[a-zA-Z0-9-]+\s*$/, ""), t)}</h${h[1].length}>`; i++; continue; }
    if (i + 1 < lines.length && line.trim() && /^(=+|-+)\s*$/.test(lines[i + 1]) && !/^\s*[-*+]\s/.test(line)) {
      const lv = lines[i + 1].startsWith("=") ? 1 : 2;
      html += `<h${lv} data-hline="${i + lineOff}">${inlineMd(line.trim(), t)}</h${lv}>`; i += 2; continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { html += "<hr>"; i++; continue; }
    if (/^\|/.test(line.trim()) && i + 1 < lines.length && /^\|?[\s:|-]+\|?$/.test(lines[i + 1].trim()) && lines[i + 1].includes("-")) {
      const aligns = splitTableRow(lines[i + 1]).map(c =>
        /^:-+:$/.test(c) ? "center" : /^-+:$/.test(c) ? "right" : "left");
      const head = splitTableRow(line).map((c, j) =>
        `<th style="text-align:${aligns[j] || "left"}">${inlineMd(c, t)}</th>`).join("");
      i += 2; let rows = "";
      while (i < lines.length && /^\|/.test(lines[i].trim())) {
        rows += "<tr>" + splitTableRow(lines[i]).map((c, j) =>
          `<td style="text-align:${aligns[j] || "left"}">${inlineMd(c, t)}</td>`).join("") + "</tr>"; i++;
      }
      html += `<div class="tableWrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const block = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) block.push(lines[i++].replace(/^>\s?/, ""));
      const call = block[0] && block[0].match(/^\[!(\w+)\]([+-]?)\s*(.*)$/);
      if (call) {
        const [label, color] = CALLOUT_TYPES[call[1].toLowerCase()] || [call[1], "#2563eb"];
        const title = call[3].trim() || label;
        const inner = mdToHtml(block.slice(1).join("\n"), t, { hideProps: true });
        html += `<div class="callout" style="--callout:${color}"><div class="calloutTitle">${esc(title)}</div><div class="calloutBody">${inner}</div></div>`;
      } else {
        html += `<blockquote>${block.map(l => inlineMd(l, t)).join("<br>")}</blockquote>`;
      }
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      let items = "";
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        const raw = lines[i];
        const indent = (raw.match(/^\s*/)[0].replace(/\t/g, "  ").length);
        const text = raw.replace(/^\s*([-*+]|\d+\.)\s+/, "");
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
          const done = task[1].toLowerCase() === "x";
          items += `<li class="task${done ? " done" : ""}" style="margin-left:${indent * 9}px">` +
            `<input type="checkbox" data-task-line="${i + lineOff}"${done ? " checked" : ""}> ${inlineMd(task[2], t)}</li>`;
        } else {
          items += `<li style="margin-left:${indent * 9}px">${inlineMd(text, t)}</li>`;
        }
        i++;
      }
      html += ordered ? `<ol>${items}</ol>` : `<ul>${items}</ul>`;
      continue;
    }
    if (line.trim()) {
      // 段落：连续普通行合并，单换行保留为 <br>（Obsidian 习惯）
      const para = [line]; i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++]);
      html += `<p>${para.map(l => inlineMd(l, t)).join("<br>")}</p>`;
      continue;
    }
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
        if (n.classList && n.classList.contains("props")) return; // 属性区不写回正文
        if (tag === "h1") out += "\n# " + walk(n) + "\n";
        else if (tag === "h2") out += "\n## " + walk(n) + "\n";
        else if (tag === "h3") out += "\n### " + walk(n) + "\n";
        else if (tag === "pre") out += "\n```\n" + n.textContent + "\n```\n";
        else if (tag === "code") out += "`" + n.textContent + "`";
        else if (tag === "strong" || tag === "b") out += "**" + walk(n) + "**";
        else if (tag === "em" || tag === "i") out += "*" + walk(n) + "*";
        else if (tag === "mark") out += "==" + walk(n) + "==";
        else if (tag === "del") out += "~~" + walk(n) + "~~";
        else if (n.classList && n.classList.contains("wikilink")) out += "[[" + (n.dataset.wiki || n.textContent) + "]]";
        else if (tag === "img") out += "![" + (n.alt || "") + "](" + (n.title || n.src) + ")";
        else if (tag === "li") out += "- " + walk(n) + "\n";
        else if (tag === "br") out += "\n";
        else if (tag === "p" || tag === "div" || tag === "blockquote") out += walk(n) + "\n";
        else out += walk(n);
      }
    });
    return out;
  };
  return walk(tmp).replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/* ---------- right bar / graph / tags ---------- */
function wikiLinks(content) {
  // 返回 [{target, alias, embed}]，target 含可能的 #标题；代码块/行内代码里的不算
  content = content.replace(/```[\s\S]*?```/g, "").replace(/`[^`]+`/g, "");
  return [...content.matchAll(/(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)]
    .map(m => ({ target: m[2].trim(), alias: (m[3] || "").trim(), embed: m[1] === "!" }));
}
function noteByName(name, t) { return resolveFileRef(name, t || cur()); }
async function openWiki(name) {
  const hashAt = name.indexOf("#");
  const target = hashAt >= 0 ? name.slice(0, hashAt) : name;
  const heading = hashAt >= 0 ? name.slice(hashAt + 1) : "";
  const f = target ? resolveFileRef(target, cur()) : cur() && flatFiles.find(x => x.rel === cur().rel);
  if (f) {
    await openFile(f);
    if (heading && cur()) {
      const h = parseHeadings(cur().content).find(x => x.text === heading);
      if (h) jumpToHeading(h);
      else toast("笔记里没有标题「" + heading + "」");
    }
    return;
  }
  const base = target.split("/").pop();
  if (await askConfirm("创建笔记", `笔记「${base}」还不存在，现在创建？`, { confirmText: "创建" })) {
    const rel = (target.includes("/") ? target : base) + ".md";
    await invoke("write_text", { path: joinPath(settings.vault, rel), content: `# ${base}\n\n` });
    await loadTree(); openFile(flatFiles.find(x => x.rel === rel));
  }
}
function renderRight() {
  const t = cur();
  const bl = $("#backlinks"), at = $("#attachments"), tg = $("#tags");
  bl.innerHTML = ""; at.innerHTML = ""; tg.innerHTML = "";
  if (!t) { bl.innerHTML = '<div class="item">打开一篇笔记后显示</div>'; return; }
  const links = wikiLinks(t.content);
  const addItem = (text, fn) => {
    const d = document.createElement("div"); d.className = "item"; d.textContent = text;
    if (fn) d.onclick = fn;
    bl.appendChild(d);
  };
  if (!links.length) addItem("暂无双链，用 [[笔记名]] 添加");
  for (const { target, alias, embed } of links) {
    const f = resolveFileRef(target, t);
    addItem((embed ? "⤵ 嵌入 " : "→ ") + (alias || target) + (f ? "" : "（未创建）"), () => openWiki(target));
  }
  // 反向链接：哪些笔记链到当前笔记（含别名解析）
  const incoming = [];
  for (const [rel, meta] of noteMeta) {
    if (rel === t.rel) continue;
    for (const target of meta.links || []) {
      const src = flatFiles.find(x => x.rel === rel);
      if (src && resolveFileRef(target, src) && resolveFileRef(target, src).rel === t.rel) {
        incoming.push(src); break;
      }
    }
  }
  if (incoming.length) {
    const head = document.createElement("div"); head.className = "item";
    head.style.cssText = "font-weight:700;color:var(--bright);cursor:default";
    head.textContent = "反向链接（" + incoming.length + "）";
    bl.appendChild(head);
    for (const src of incoming) addItem("← " + src.name.replace(/\.md$/i, ""), () => openFile(src));
  }
  const attachRefs = [
    ...[...t.content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)].map(m => m[1]),
    ...links.filter(l => l.embed).map(l => l.target)
  ].filter(x => !/^https?:/.test(x));
  const shown = new Set();
  for (const ref of attachRefs) {
    const f = resolveFileRef(ref, t);
    if (f && f.rel !== t.rel && !shown.has(f.rel)) { shown.add(f.rel); at.appendChild(attachCard(f)); }
  }
  if (!shown.size) at.innerHTML = '<div class="item">暂无附件，粘贴截图或点「添加附件」</div>';
  const fm = parseFrontmatter(t.content);
  const bodyTags = [...parseFrontmatter(t.content).body.matchAll(/(^|\s)#([\w\u4e00-\u9fa5][\w\u4e00-\u9fa5\/-]*)/g)].map(m => m[2]);
  const tags = [...new Set([...fm.tags, ...bodyTags])];
  tg.innerHTML = tags.length ? "" : '<div class="item">暂无标签，正文写 #标签 或属性 tags 添加</div>';
  for (const tag of tags) {
    const el = document.createElement("span"); el.className = "tagchip"; el.textContent = "#" + tag;
    el.onclick = () => { switchView("search"); $("#searchInput").value = "#" + tag; doSearch(); };
    tg.appendChild(el);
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
    try { links = wikiLinks(await invoke("read_text", { path: f.path })).map(x => x.target); } catch (e) {}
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
function assetDirFor(t) {
  // Obsidian 附件习惯优先：""=库根、"./"=笔记同目录、"./x"=笔记下子目录、"x"=库内指定文件夹
  if (vaultIsObsidian && vaultAttachDir !== null) {
    const dir = t ? dirOf(t.rel) : "";
    if (vaultAttachDir === "") return "";
    if (vaultAttachDir === "./" || vaultAttachDir === ".") return dir;
    if (vaultAttachDir.startsWith("./")) return normalizeRel((dir ? dir + "/" : "") + vaultAttachDir.slice(2));
    return normalizeRel(vaultAttachDir);
  }
  return settings.assets;
}
async function saveAsset(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = ""; const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
  const ext = (file.name.split(".").pop() || "png").toLowerCase();
  const name = stampName(ext, file.name);
  const dir = assetDirFor(cur());
  const rel = (dir ? dir + "/" : "") + name;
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
      if (act === "open") await invoke("open_with_system", { path: item.path });
      else if (act === "reveal") await invoke("reveal_in_explorer", { path: item.path });
      else if (act === "import") await importEverythingToNote(item);
    } catch (err) { toast("操作失败：" + err); }
  });
  d.ondblclick = async () => { if (justDragged()) return; try { await invoke("open_with_system", { path: item.path }); } catch (err) { toast("" + err); } };
  return d;
}
const isAttachmentName = (name) => !/\.(md|markdown|txt)$/i.test(name);
async function importEverythingFile(item, targetDirRel) {
  // 返回知识库内相对路径；附件统一进 assets，md/txt 进目标文件夹
  if (!settings.vault) { toast("先打开知识库再导入"); return null; }
  if (item.is_dir) { toast("文件夹不能直接导入，请拖里面的文件"); return null; }
  const aDir = assetDirFor(cur());
  const destRel = isAttachmentName(item.name)
    ? (aDir ? aDir + "/" : "") + item.name
    : (targetDirRel ? targetDirRel + "/" : "") + item.name;
  const outcome = await copyWithProgress(item.path, joinPath(settings.vault, destRel), destRel, item.name);
  const actual = outcome.path;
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
  let ok = 0; const fails = []; const rels = [];
  const vaultNorm = settings.vault.replace(/[\\/]+$/, "");
  for (const p of paths) {
    const name = baseNameOf(p);
    try {
      const destRel = (dirRel ? dirRel + "/" : "") + name;
      const outcome = await copyWithProgress(p, joinPath(settings.vault, destRel), destRel, name);
      const actual = outcome.path;
      if (outcome.failures && outcome.failures.length) {
        fails.push(name + " 有 " + outcome.failures.length + " 个文件失败：" + outcome.failures.slice(0, 3).join("；"));
      }
      rels.push(actual.startsWith(vaultNorm)
        ? actual.slice(vaultNorm.length).replace(/^[\\/]+/, "").replace(/\\/g, "/")
        : (dirRel ? dirRel + "/" : "") + name);
      ok++;
    } catch (e) { fails.push(name + "：" + e); }
  }
  // 拖入后立刻自动刷新：展开目标文件夹及祖先、选中第一个新文件并滚动到可见，不用手动刷新
  let acc = "";
  for (const seg of (dirRel ? dirRel.split("/") : [])) { acc = acc ? acc + "/" + seg : seg; expanded.add(acc); }
  if (rels.length) {
    selectedRel = rels[0];
    selectedDir = dirRel || "";
    let a2 = "";
    for (const seg of dirOf(rels[0]).split("/").filter(Boolean)) { a2 = a2 ? a2 + "/" + seg : seg; expanded.add(a2); }
  }
  localStorage.setItem("islenote-expanded", JSON.stringify([...expanded]));
  await loadTree();
  const row = document.querySelector(`.trow[data-rel="${CSS.escape(selectedRel)}"]`);
  if (row) row.scrollIntoView({ block: "nearest" });
  return { ok, fails, rels };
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
            const destRel = (dirRel ? dirRel + "/" : "") + name;
            const outcome = await copyWithProgress(p, joinPath(settings.vault, destRel), destRel, name);
            const actual = outcome.path;
            if (outcome.failures && outcome.failures.length) {
              fails.push(name + " 有 " + outcome.failures.length + " 个文件失败：" + outcome.failures.slice(0, 3).join("；"));
            }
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
    if (!update) { status.textContent = "已是最新版本 v0.4.4。"; toast("已是最新版本"); return; }
    status.textContent = "发现新版本 v" + update.version + "（当前 v" + (update.currentVersion || "0.4.2") + "）" +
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

/* ---------- CHM 查看（hh.exe 解包缓存 + 沙箱 iframe，脚本禁用） ---------- */
let chmNavMode = "toc";
async function openChm(entry) {
  const exist = tabs.findIndex(t => t.rel === entry.rel);
  if (exist >= 0) { activeTab = exist; renderTabs(); showActive(); return; }
  toast("正在解包 CHM「" + entry.name + "」…");
  try {
    const info = await invoke("open_chm", { path: entry.path });
    tabs.push({
      path: entry.path, rel: entry.rel, name: entry.name, content: "", dirty: false,
      mode: "chm", lastDisk: "", externalConflict: false,
      chm: { dir: info.dir, home: info.home, toc: info.toc || [], index: info.index || [], current: info.home }
    });
    activeTab = tabs.length - 1;
    renderTabs(); showActive(); renderTree();
    chmGoto(info.home);
    toast("CHM 已打开：目录 " + (info.toc || []).length + " 条，索引 " + (info.index || []).length + " 条（页面脚本已禁用）");
  } catch (e) {
    // 解包失败回退系统 hh.exe 打开，如实提示
    toast("应用内解包失败（" + e + "），改用系统帮助查看器打开");
    try { await invoke("open_with_system", { path: entry.path }); }
    catch (err) { toast("系统打开也失败：" + err); }
  }
}
function chmUrl(local) {
  const t = cur();
  const clean = (local || "").split("#")[0].replace(/\\/g, "/").replace(/^\//, "");
  return convertFileSrc(joinPath(t.chm.dir, clean)) +
    (local && local.includes("#") ? "#" + local.split("#").slice(1).join("#") : "");
}
function chmGoto(local) {
  const t = cur();
  if (!t || t.mode !== "chm" || !local) return;
  t.chm.current = local;
  $("#chmFrame").src = chmUrl(local);
  $("#chmStatus").textContent = local;
  renderChmNav();
}
function renderChmNav() {
  const t = cur();
  const nav = $("#chmNav");
  if (!t || t.mode !== "chm") { nav.innerHTML = ""; return; }
  $("#chmTocBtn").classList.toggle("on", chmNavMode === "toc");
  $("#chmIndexBtn").classList.toggle("on", chmNavMode === "index");
  const items = chmNavMode === "toc" ? t.chm.toc : t.chm.index;
  nav.innerHTML = "";
  if (!items.length) {
    nav.innerHTML = '<div class="chmItem">' + (chmNavMode === "toc" ? "这个 CHM 没有目录" : "这个 CHM 没有索引") + "</div>";
    return;
  }
  for (const item of items) {
    const d = document.createElement("div");
    d.className = "chmItem" + (item.local && item.local === t.chm.current ? " sel" : "");
    d.style.paddingLeft = (10 + (item.level || 0) * 16) + "px";
    d.textContent = item.name;
    d.title = item.local || item.name;
    if (item.local) d.onclick = () => chmGoto(item.local);
    nav.appendChild(d);
  }
}
async function chmSearch(q) {
  const t = cur();
  if (!t || t.mode !== "chm" || !q.trim()) { renderChmNav(); return; }
  $("#chmStatus").textContent = "正在 CHM 内搜索「" + q + "」…";
  try {
    const hits = await invoke("chm_search", { dir: t.chm.dir, query: q.trim() });
    const nav = $("#chmNav"); nav.innerHTML = "";
    $("#chmStatus").textContent = "搜索「" + q + "」共 " + hits.length + " 页";
    if (!hits.length) { nav.innerHTML = '<div class="chmItem">没有找到</div>'; return; }
    for (const h of hits) {
      const d = document.createElement("div");
      d.className = "chmItem chmHit";
      d.innerHTML = "";
      const b = document.createElement("b"); b.textContent = h.title;
      const sm = document.createElement("small"); sm.textContent = h.snippet;
      d.appendChild(b); d.appendChild(sm);
      d.onclick = () => chmGoto(h.local);
      nav.appendChild(d);
    }
  } catch (e) { $("#chmStatus").textContent = "搜索失败：" + e; }
}
function bindChm() {
  $("#chmHome").onclick = () => { const t = cur(); if (t && t.chm) chmGoto(t.chm.home); };
  $("#chmTocBtn").onclick = () => { chmNavMode = "toc"; renderChmNav(); };
  $("#chmIndexBtn").onclick = () => { chmNavMode = "index"; renderChmNav(); };
  $("#chmSystem").onclick = async () => {
    const t = cur(); if (!t) return;
    try { await invoke("open_with_system", { path: t.path }); } catch (e) { toast("系统打开失败：" + e); }
  };
  $("#chmSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") chmSearch(e.target.value);
    if (e.key === "Escape") { e.target.value = ""; renderChmNav(); }
  });
  // 内部链接跳转：沙箱禁脚本但同源可读，拦截 a 点击在应用内导航
  $("#chmFrame").addEventListener("load", () => {
    const t = cur();
    if (!t || t.mode !== "chm") return;
    try {
      const doc = $("#chmFrame").contentDocument;
      if (!doc) return;
      doc.addEventListener("click", (e) => {
        const a = e.target.closest && e.target.closest("a[href]");
        if (!a) return;
        const href = a.getAttribute("href") || "";
        if (/^(https?:|mailto:)/i.test(href)) {
          e.preventDefault();
          T.opener.openUrl(href).catch(() => {});
          return;
        }
        if (href.startsWith("#") || href.toLowerCase().startsWith("javascript:")) {
          if (href.toLowerCase().startsWith("javascript:")) e.preventDefault();
          return;
        }
        e.preventDefault();
        const base = (t.chm.current || "").split("#")[0];
        const dir = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : "";
        const target = normalizeRel((dir ? dir + "/" : "") + href.split("#")[0]) +
          (href.includes("#") ? "#" + href.split("#").slice(1).join("#") : "");
        chmGoto(target);
      });
    } catch (err) { /* 跨源读不到时链接走默认导航，图片与页面仍可显示 */ }
  });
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
    const t = cur(); if (!t || t.mode === "chm") return;
    syncFromEditor(); t.mode = b.dataset.mode;
    if (t.mode === "rich") { $("#richEditor").innerHTML = mdToHtml(t.content, t, { hideProps: true }); hydrateEmbeds($("#richEditor"), t, 0); }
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
  bindChm();
  if (T && T.event && T.event.listen) {
    T.event.listen("vault-changed", () => onVaultChanged())
      .catch(err => log("知识库监听事件注册失败：" + err));
    T.event.listen("copy-progress", (e) => onCopyProgress(e.payload))
      .catch(err => log("复制进度事件注册失败：" + err));
  }
  $("#everythingInput").addEventListener("input", () => {
    clearTimeout(window._evT); window._evT = setTimeout(doEverythingSearch, 250);
  });
  $("#everythingInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { clearTimeout(window._evT); doEverythingSearch(); }
  });
  $("#preview").addEventListener("click", (e) => {
    const task = e.target.closest("input[data-task-line]");
    if (task && cur()) {
      // 预览勾选任务直接回写源码对应行
      const lines = cur().content.split("\n");
      const idx = +task.dataset.taskLine;
      if (lines[idx] !== undefined) {
        lines[idx] = lines[idx].replace(/\[([ xX])\]/, task.checked ? "[x]" : "[ ]");
        cur().content = lines.join("\n"); cur().dirty = true;
        $("#editor").value = cur().content;
        renderTabs(); updateStatus();
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => { if (cur() && cur().dirty && !cur().externalConflict) saveCurrent(true); }, 600);
      }
      return;
    }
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
  log("知屿 IsleNote v0.4.4 启动");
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
