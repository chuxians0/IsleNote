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
fn delete_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.is_dir() {
        fs::remove_dir_all(&p).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&p).map_err(|e| e.to_string())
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
            path_is_dir,
            exit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running IsleNote");
}
