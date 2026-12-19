mod everything;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,      // absolute path
    rel: String,       // relative to vault root, forward slashes
    is_dir: bool,
    children: Vec<Entry>,
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .map(|r| r.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| p.to_string_lossy().replace('\\', "/"))
}

fn walk(root: &Path, dir: &Path, depth: usize) -> Vec<Entry> {
    let mut out = Vec::new();
    if depth > 12 {
        return out;
    }
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return out,
    };
    let mut items: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|e| e.path())).collect();
    items.sort_by(|a, b| {
        let ad = a.is_dir();
        let bd = b.is_dir();
        bd.cmp(&ad).then_with(|| {
            a.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase()
                .cmp(&b.file_name().unwrap_or_default().to_string_lossy().to_lowercase())
        })
    });
    for p in items {
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue; // hide .git and dotfiles
        }
        let is_dir = p.is_dir();
        let children = if is_dir { walk(root, &p, depth + 1) } else { Vec::new() };
        out.push(Entry {
            name,
            path: p.to_string_lossy().to_string(),
            rel: rel_of(root, &p),
            is_dir,
            children,
        });
    }
    out
}

#[tauri::command]
fn list_tree(root: String) -> Result<Vec<Entry>, String> {
    let root_p = PathBuf::from(&root);
    if !root_p.is_dir() {
        return Err(format!("知识库文件夹不存在：{}", root));
    }
    Ok(walk(&root_p, &root_p, 0))
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_text(path: String, content: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&p, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_binary_base64(path: String, data: String) -> Result<(), String> {
    let bytes = STANDARD.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    let p = PathBuf::from(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&p, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err("目标已存在".to_string());
    }
    if let Some(parent) = Path::new(&to).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&from, &to).map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_path(path: String) -> Result<(), String> {
    // 移入 Windows 回收站（可还原）；失败把原因原样返回前端提示，不再静默。
    // 刚复制完的文件常被杀毒/索引短暂占用（destination is in use），
    // 自动重试几次骑过瞬时占用，真被其他程序占着才报错。
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        if !p.exists() {
            return Ok(());
        }
        let mut last_err = String::new();
        for attempt in 0..6 {
            match trash::delete(&p) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    last_err = format!("{}", e);
                    if !p.exists() {
                        return Ok(());
                    }
                    if attempt < 5 {
                        std::thread::sleep(std::time::Duration::from_millis(400));
                    }
                }
            }
        }
        Err(format!("移入回收站失败：{}", last_err))
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ---------- 知识库监听（轮询快照比对，防抖在前端） ----------
   只读目录与元数据（大小/修改时间），从不打开文件内容，不锁文件，
   不会造成复制完删除时 destination is in use 的占用。 */
static WATCH_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn snapshot(root: &Path, dir: &Path, map: &mut std::collections::HashMap<String, (u64, u128, bool)>, depth: usize) {
    if depth > 12 || map.len() > 20000 {
        return;
    }
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    for e in rd.flatten() {
        let p = e.path();
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue; // .obsidian/.git/.trash 不监听不打扰
        }
        let is_dir = p.is_dir();
        let (size, mtime) = match e.metadata() {
            Ok(m) => {
                let mt = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                (m.len(), mt)
            }
            Err(_) => (0, 0),
        };
        map.insert(rel_of(root, &p), (size, mtime, is_dir));
        if is_dir {
            snapshot(root, &p, map, depth + 1);
        }
    }
}

#[tauri::command]
fn watch_vault(app: tauri::AppHandle, root: String) {
    use std::sync::atomic::Ordering;
    use tauri::Emitter;
    let gen = WATCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let root_p = PathBuf::from(&root);
        let mut prev = std::collections::HashMap::new();
        snapshot(&root_p, &root_p, &mut prev, 0);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(1200));
            if WATCH_GEN.load(Ordering::SeqCst) != gen {
                return; // 已切换知识库，旧监听退出
            }
            if !root_p.is_dir() {
                continue;
            }
            let mut cur = std::collections::HashMap::new();
            snapshot(&root_p, &root_p, &mut cur, 0);
            if cur != prev {
                prev = cur;
                let _ = app.emit("vault-changed", root.clone());
            }
        }
    });
}

/* ---------- CHM 查看：hh.exe 解包到临时缓存，应用内渲染 ---------- */
#[derive(Serialize)]
struct ChmItem {
    name: String,
    local: String,
    level: usize,
}

#[derive(Serialize)]
struct ChmInfo {
    dir: String,
    home: String,
    toc: Vec<ChmItem>,
    index: Vec<ChmItem>,
}

fn decode_maybe_gbk(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::GBK.decode(bytes).0.into_owned(),
    }
}

fn parse_sitemap(path: &Path) -> Vec<ChmItem> {
    // 解析 .hhc/.hhk（HTML sitemap）：OBJECT 里的 Name/Local 参数，UL 嵌套算层级
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(_) => return Vec::new(),
    };
    let text = decode_maybe_gbk(&bytes);
    let lower = text.to_lowercase();
    let mut items = Vec::new();
    let mut level: i32 = 0;
    let mut pos = 0usize;
    let param = |chunk: &str, key: &str| -> Option<String> {
        let cl = chunk.to_lowercase();
        let pat = format!("name=\"{}\"", key);
        let at = cl.find(&pat)?;
        let rest = &chunk[at + pat.len()..];
        let v = rest.to_lowercase().find("value=\"")?;
        let rest = &rest[v + 7..];
        let end = rest.find('"')?;
        Some(rest[..end].to_string())
    };
    while pos < text.len() {
        let next_ul = lower[pos..].find("<ul").map(|i| pos + i);
        let next_close = lower[pos..].find("</ul>").map(|i| pos + i);
        let next_obj = lower[pos..].find("<object").map(|i| pos + i);
        let mut cands: Vec<(usize, u8)> = Vec::new();
        if let Some(i) = next_ul { cands.push((i, 0)); }
        if let Some(i) = next_close { cands.push((i, 1)); }
        if let Some(i) = next_obj { cands.push((i, 2)); }
        if cands.is_empty() { break; }
        cands.sort();
        let (at, kind) = cands[0];
        match kind {
            0 => { level += 1; pos = at + 3; }
            1 => { level = (level - 1).max(0); pos = at + 5; }
            _ => {
                let end = lower[at..].find("</object>").map(|i| at + i + 9).unwrap_or(text.len());
                let chunk = &text[at..end];
                if let Some(name) = param(chunk, "name") {
                    let local = param(chunk, "local").unwrap_or_default().replace('\\', "/");
                    items.push(ChmItem {
                        name,
                        local,
                        level: (level - 1).max(0) as usize,
                    });
                }
                pos = end;
            }
        }
    }
    items
}

fn find_file_ci(dir: &Path, exts: &[&str]) -> Option<PathBuf> {
    // 在解包目录（两层内）找指定扩展名文件
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    while let Some((d, depth)) = stack.pop() {
        if let Ok(rd) = fs::read_dir(&d) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    if depth < 2 { stack.push((p, depth + 1)); }
                } else {
                    let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                    if exts.contains(&ext.as_str()) {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

#[tauri::command]
async fn open_chm(path: String) -> Result<ChmInfo, String> {
    let p2 = path.clone();
    let r = tauri::async_runtime::spawn_blocking(move || open_chm_blocking(&path))
        .await
        .map_err(|e| e.to_string())?;
    if let Err(e) = &r {
        app_log(&format!("CHM 应用内解包失败：{}（{}）", e, p2));
    }
    r
}

fn open_chm_blocking(path: &str) -> Result<ChmInfo, String> {
    let src = PathBuf::from(path);
    if !src.is_file() {
        return Err(format!("CHM 文件不存在：{}", path));
    }
    // 缓存目录按路径+大小+修改时间命名，源文件变了自动重新解包
    let meta = fs::metadata(&src).map_err(|e| e.to_string())?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in path.bytes().chain(meta.len().to_le_bytes()).chain(mtime.to_le_bytes()) {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let cache = std::env::temp_dir()
        .join("islenote-chm")
        .join(format!("{:016x}", hash));
    let stamp = cache.join(".islenote-stamp");
    if !stamp.exists() {
        let _ = fs::remove_dir_all(&cache);
        fs::create_dir_all(&cache).map_err(|e| format!("建解包缓存目录失败：{}", e))?;
        // Windows 自带 hh.exe 解包；非 Windows 无此工具，直接报错走系统打开回退
        #[cfg(windows)]
        {
            let hh = PathBuf::from(r"C:\Windows\hh.exe");
            if !hh.exists() {
                return Err("系统没有 hh.exe（Windows 帮助查看器），无法解包".to_string());
            }
            let mut cmd = Command::new(&hh);
            cmd.arg("-decompile").arg(&cache).arg(&src);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
            }
            let out = cmd.output().map_err(|e| format!("运行 hh.exe 解包失败：{}", e))?;
            if find_file_ci(&cache, &["htm", "html", "hhc", "hhk"]).is_none() {
                return Err(format!(
                    "hh.exe 解包后没有找到页面（退出码 {:?}），该 CHM 可能损坏或加密",
                    out.status.code()
                ));
            }
        }
        #[cfg(not(windows))]
        {
            return Err("当前系统没有 hh.exe，无法解包 CHM".to_string());
        }
        let _ = fs::write(&stamp, "ok");
    }
    let toc = find_file_ci(&cache, &["hhc"]).map(|p| parse_sitemap(&p)).unwrap_or_default();
    let index = find_file_ci(&cache, &["hhk"]).map(|p| parse_sitemap(&p)).unwrap_or_default();
    // 首页：.hhp 的 Default topic > 目录第一项 > index/default 页 > 第一个页面
    let mut home = String::new();
    if let Some(hhp) = find_file_ci(&cache, &["hhp"]) {
        if let Ok(bytes) = fs::read(&hhp) {
            let text = decode_maybe_gbk(&bytes);
            for line in text.lines() {
                let l = line.trim();
                if l.to_lowercase().starts_with("default topic=") {
                    home = l[14..].trim().replace('\\', "/");
                    break;
                }
            }
        }
    }
    if home.is_empty() {
        if let Some(first) = toc.iter().find(|i| !i.local.is_empty()) {
            home = first.local.clone();
        }
    }
    if home.is_empty() || !cache.join(&home).exists() {
        for cand in ["index.htm", "index.html", "default.htm", "default.html", "main.htm"] {
            if cache.join(cand).exists() {
                home = cand.to_string();
                break;
            }
        }
    }
    if home.is_empty() {
        if let Some(p) = find_file_ci(&cache, &["htm", "html"]) {
            home = rel_of(&cache, &p);
        }
    }
    Ok(ChmInfo {
        dir: cache.to_string_lossy().to_string(),
        home,
        toc,
        index,
    })
}

#[derive(Serialize)]
struct ChmHit {
    local: String,
    title: String,
    snippet: String,
}

#[tauri::command]
async fn chm_search(dir: String, query: String) -> Result<Vec<ChmHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(&dir);
        let needle = query.trim().to_lowercase();
        let mut hits = Vec::new();
        if needle.is_empty() {
            return hits;
        }
        let mut stack = vec![root.clone()];
        while let Some(d) = stack.pop() {
            if hits.len() >= 100 {
                break;
            }
            if let Ok(rd) = fs::read_dir(&d) {
                for e in rd.flatten() {
                    let p = e.path();
                    if p.is_dir() {
                        stack.push(p);
                        continue;
                    }
                    let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                    if !["htm", "html"].contains(&ext.as_str()) {
                        continue;
                    }
                    if let Ok(bytes) = fs::read(&p) {
                        let raw = decode_maybe_gbk(&bytes);
                        // 去标签与脚本/样式后搜正文
                        let mut text = String::with_capacity(raw.len());
                        let mut in_tag = false;
                        for ch in raw.chars() {
                            match ch {
                                '<' => in_tag = true,
                                '>' => { in_tag = false; text.push(' '); }
                                _ => if !in_tag { text.push(ch) },
                            }
                        }
                        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                        if let Some(at) = text.to_lowercase().find(&needle) {
                            let start = text[..at].char_indices().rev().nth(40).map(|(i, _)| i).unwrap_or(0);
                            let end = text[at..].char_indices().nth(120).map(|(i, _)| at + i).unwrap_or(text.len());
                            let title = raw
                                .to_lowercase()
                                .find("<title>")
                                .and_then(|a| raw[a + 7..].to_lowercase().find("</title>").map(|b| raw[a + 7..a + 7 + b].trim().to_string()))
                                .filter(|t| !t.is_empty())
                                .unwrap_or_else(|| p.file_name().unwrap_or_default().to_string_lossy().to_string());
                            hits.push(ChmHit {
                                local: rel_of(&root, &p),
                                title,
                                snippet: text[start..end].to_string(),
                            });
                            if hits.len() >= 100 {
                                break;
                            }
                        }
                    }
                }
            }
        }
        hits
    })
    .await
    .map_err(|e| e.to_string())
}

/* ---------- 系统打开（绕开 opener scope：任意盘符/中文路径都能开） ---------- */
fn app_log(msg: &str) {
    use std::io::Write;
    let p = std::env::temp_dir().join("islenote.log");
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&p) {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(f, "[{}] {}", secs, msg);
    }
}

#[tauri::command]
async fn open_with_system(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_with_system_blocking(&path))
        .await
        .map_err(|e| e.to_string())?
}

fn open_with_system_blocking(path: &str) -> Result<(), String> {
    let src = PathBuf::from(path);
    if !src.exists() {
        app_log(&format!("系统打开失败，文件不存在：{}", path));
        return Err(format!("文件不存在，可能已被移动或删除：{}", path));
    }
    let is_chm = src
        .extension()
        .map(|x| x.to_string_lossy().eq_ignore_ascii_case("chm"))
        .unwrap_or(false);
    #[cfg(windows)]
    {
        if is_chm {
            // hh.exe 对中文/空格/逗号/# 路径不稳定：复制到临时 ASCII 路径再打开
            let needs_ascii = !path.is_ascii() || path.contains(['#', ',', ' ']);
            let target = if needs_ascii {
                let meta = fs::metadata(&src).map_err(|e| e.to_string())?;
                let mut hash: u64 = 0xcbf29ce484222325;
                for b in path.bytes().chain(meta.len().to_le_bytes()) {
                    hash ^= b as u64;
                    hash = hash.wrapping_mul(0x100000001b3);
                }
                let dir = std::env::temp_dir().join("islenote-chm-open");
                fs::create_dir_all(&dir).map_err(|e| format!("建临时目录失败：{}", e))?;
                let dst = dir.join(format!("{:016x}.chm", hash));
                let fresh = fs::metadata(&dst).map(|m| m.len() == meta.len()).unwrap_or(false);
                if !fresh {
                    fs::copy(&src, &dst)
                        .map_err(|e| format!("复制 CHM 到临时路径失败：{}", e))?;
                }
                app_log(&format!("CHM 系统打开：{} -> {}", path, dst.display()));
                dst
            } else {
                src.clone()
            };
            let hh = PathBuf::from(r"C:\Windows\hh.exe");
            if !hh.exists() {
                app_log("CHM 系统打开失败：系统没有 hh.exe");
                return Err("系统没有 hh.exe（Windows 帮助查看器），无法打开 CHM".to_string());
            }
            // Command::arg 由标准库正确引用参数，中文/空格/逗号不再截断
            Command::new(&hh)
                .arg(&target)
                .spawn()
                .map_err(|e| {
                    app_log(&format!("hh.exe 启动失败：{}（{}）", e, target.display()));
                    format!("启动 Windows 帮助查看器失败：{}", e)
                })?;
            return Ok(());
        }
        // 其他文件/文件夹：explorer 按默认程序打开（退出码不可靠，只 spawn）
        Command::new("explorer.exe")
            .arg(&src)
            .spawn()
            .map_err(|e| {
                app_log(&format!("系统打开失败：{}（{}）", e, path));
                format!("系统打开失败：{}", e)
            })?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let prog = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        Command::new(prog)
            .arg(&src)
            .spawn()
            .map_err(|e| format!("系统打开失败：{}", e))?;
        Ok(())
    }
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    let src = PathBuf::from(&path);
    if !src.exists() {
        return Err(format!("文件不存在，可能已被移动或删除：{}", path));
    }
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", path))
            .spawn()
            .map_err(|e| format!("打开资源管理器失败：{}", e))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let dir = if src.is_dir() { src.clone() } else { src.parent().map(|p| p.to_path_buf()).unwrap_or(src) };
        let prog = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        Command::new(prog).arg(&dir).spawn().map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[derive(Serialize)]
struct SearchHit {
    path: String,
    rel: String,
    line: usize,
    text: String,
}

fn search_dir(root: &Path, dir: &Path, needle: &str, hits: &mut Vec<SearchHit>) {
    if hits.len() >= 300 {
        return;
    }
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    for e in rd.flatten() {
        let p = e.path();
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if p.is_dir() {
            search_dir(root, &p, needle, hits);
        } else {
            let ext = p.extension().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
            if ["md", "markdown", "txt"].contains(&ext.as_str()) {
                if let Ok(content) = fs::read_to_string(&p) {
                    for (i, line) in content.lines().enumerate() {
                        if line.to_lowercase().contains(needle) {
                            hits.push(SearchHit {
                                path: p.to_string_lossy().to_string(),
                                rel: rel_of(root, &p),
                                line: i + 1,
                                text: line.trim().chars().take(160).collect(),
                            });
                            if hits.len() >= 300 {
                                return;
                            }
                        }
                    }
                }
            }
        }
    }
}

#[tauri::command]
fn search_all(root: String, query: String) -> Vec<SearchHit> {
    let root_p = PathBuf::from(&root);
    let mut hits = Vec::new();
    let needle = query.trim().to_lowercase();
    if !needle.is_empty() {
        search_dir(&root_p, &root_p, &needle, &mut hits);
    }
    hits
}

fn run_git(root: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().map_err(|e| format!("无法运行 git：{}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    if out.status.success() {
        Ok(stdout)
    } else {
        Err(if stderr.trim().is_empty() { stdout } else { stderr })
    }
}

#[tauri::command]
fn git_status(root: String) -> Result<String, String> {
    run_git(&root, &["status", "--porcelain"])
}

#[tauri::command]
fn git_sync(root: String, message: String) -> Result<String, String> {
    let mut log = String::new();
    log.push_str(&run_git(&root, &["add", "-A"])?);
    match run_git(&root, &["commit", "-m", &message]) {
        Ok(s) => log.push_str(&s),
        Err(e) => {
            if e.contains("nothing to commit") {
                log.push_str("没有新的改动需要提交。\n");
            } else {
                return Err(e);
            }
        }
    }
    match run_git(&root, &["push"]) {
        Ok(s) => log.push_str(&s),
        Err(e) => log.push_str(&format!("push 未完成（可能未配置远程仓库）：{}", e)),
    }
    Ok(log)
}

#[tauri::command]
fn everything_status() -> everything::EverythingStatus {
    everything::status()
}

#[tauri::command]
async fn everything_search(
    query: String,
    max: Option<u32>,
) -> Result<everything::EverythingResult, String> {
    // es.exe / IPC 可能阻塞，放阻塞线程池，避免卡界面
    tauri::async_runtime::spawn_blocking(move || everything::search(&query, max.unwrap_or(200)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    // 真正退出进程：托盘存在时只关窗口 app 不会退，close 还会被前端拦截
    app.exit(0);
}

#[tauri::command]
fn copy_file_unique(src: String, dest: String) -> Result<String, String> {
    everything::copy_file_unique(&src, &dest)
}

#[tauri::command]
async fn copy_path_unique(src: String, dest: String) -> Result<String, String> {
    // 文件夹递归复制可能较慢，放阻塞线程池
    tauri::async_runtime::spawn_blocking(move || everything::copy_path_unique(&src, &dest))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn copy_path_progress(
    app: tauri::AppHandle,
    job_id: String,
    src: String,
    dest: String,
) -> Result<everything::CopyOutcome, String> {
    // 带进度的复制：后端分块复制、节流发 copy-progress 事件给前端进度条
    use tauri::Emitter;
    tauri::async_runtime::spawn_blocking(move || {
        everything::copy_path_unique_progress(&job_id, &src, &dest, &|progress| {
            let _ = app.emit("copy-progress", progress);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn path_is_dir(path: String) -> bool {
    everything::is_dir_path(&path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // 系统托盘：幼鸟图标，左键打开主界面，右键菜单 打开知屿 / 退出
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
            use tauri::Manager;
            let open_item = MenuItem::with_id(app, "open", "打开知屿", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &quit_item])?;
            let show_main = |app: &tauri::AppHandle| {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            };
            TrayIconBuilder::with_id("main-tray")
                .icon(app.default_window_icon().cloned().expect("missing app icon"))
                .tooltip("知屿 IsleNote")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(move |tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_tree,
            read_text,
            write_text,
            write_binary_base64,
            create_dir,
            rename_path,
            delete_path,
            path_exists,
            search_all,
            git_status,
            git_sync,
            everything_status,
            everything_search,
            copy_file_unique,
            copy_path_unique,
            copy_path_progress,
            path_is_dir,
            watch_vault,
            open_chm,
            chm_search,
            open_with_system,
            reveal_in_explorer,
            exit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running IsleNote");
}
