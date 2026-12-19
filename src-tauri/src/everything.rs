//! 全电脑文件搜索（Everything 式）。
//! 优先调用官方命令行 es.exe；没有 es.exe 时走 Everything 官方 IPC
//! （WM_COPYDATA / EVERYTHING_IPC_QUERYW，见 voidtools SDK 文档）。
//! Everything 未安装/未运行时返回带前缀的错误，前端据此友好提示，不崩溃。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;

#[derive(Serialize, Clone)]
pub struct EverythingItem {
    pub name: String,
    pub path: String,
    pub dir: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: i64,
}

#[derive(Serialize)]
pub struct EverythingStatus {
    pub es_path: Option<String>,
    pub everything_path: Option<String>,
    pub running: bool,
}

#[derive(Serialize)]
pub struct EverythingResult {
    pub method: String, // "es" | "ipc"
    pub items: Vec<EverythingItem>,
}

fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for var in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
        if let Ok(v) = std::env::var(var) {
            dirs.push(PathBuf::from(v).join("Everything"));
        }
    }
    if let Ok(v) = std::env::var("LOCALAPPDATA") {
        dirs.push(PathBuf::from(&v).join("Programs").join("Everything"));
        dirs.push(PathBuf::from(&v).join("Microsoft").join("WinGet").join("Links"));
        dirs.push(PathBuf::from(&v).join("Everything"));
    }
    if let Ok(v) = std::env::var("APPDATA") {
        dirs.push(PathBuf::from(v).join("Everything"));
    }
    // PATH 里找
    if let Ok(path) = std::env::var("PATH") {
        for p in std::env::split_paths(&path) {
            dirs.push(p);
        }
    }
    dirs
}

fn find_exe(name: &str) -> Option<PathBuf> {
    for d in candidate_dirs() {
        let p = d.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub fn find_es() -> Option<PathBuf> {
    find_exe("es.exe")
}

pub fn find_everything() -> Option<PathBuf> {
    find_exe("Everything.exe").or_else(|| find_exe("Everything64.exe"))
}

#[cfg(windows)]
fn ipc_window() -> isize {
    win::find_everything_window()
}
#[cfg(not(windows))]
fn ipc_window() -> isize {
    0
}

pub fn status() -> EverythingStatus {
    EverythingStatus {
        es_path: find_es().map(|p| p.to_string_lossy().to_string()),
        everything_path: find_everything().map(|p| p.to_string_lossy().to_string()),
        running: ipc_window() != 0,
    }
}

fn item_from_path(path: &str) -> EverythingItem {
    let p = Path::new(path);
    let name = p
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    let dir = p
        .parent()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let (is_dir, size, modified_ms) = match fs::metadata(p) {
        Ok(m) => {
            let ms = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            (m.is_dir(), if m.is_dir() { 0 } else { m.len() }, ms)
        }
        Err(_) => (false, 0, 0),
    };
    EverythingItem {
        name,
        path: path.to_string(),
        dir,
        is_dir,
        size,
        modified_ms,
    }
}

fn no_window_cmd(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn try_launch_everything() {
    if let Some(exe) = find_everything() {
        let mut cmd = Command::new(exe);
        cmd.arg("-startup");
        no_window_cmd(&mut cmd);
        let _ = cmd.spawn();
        // 等 IPC 窗口出现，最多约 3 秒
        for _ in 0..30 {
            if ipc_window() != 0 {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
}

fn search_with_es(es: &Path, query: &str, max: u32) -> Result<Vec<EverythingItem>, String> {
    let run = |es: &Path| -> Result<std::process::Output, String> {
        let mut cmd = Command::new(es);
        cmd.arg("-n").arg(max.to_string());
        // 每个词单独一个参数，Everything 语法（ext:pdf、folder: 等）原样透传
        for term in query.split_whitespace() {
            cmd.arg(term);
        }
        no_window_cmd(&mut cmd);
        cmd.output().map_err(|e| format!("无法运行 es.exe：{}", e))
    };
    let mut out = run(es)?;
    if !out.status.success() {
        // 退出码 8 = Everything IPC 窗口未找到（未运行），尝试拉起后重试一次
        if ipc_window() == 0 && find_everything().is_some() {
            try_launch_everything();
            out = run(es)?;
        }
    }
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        if ipc_window() == 0 {
            return Err(format!(
                "NOT_RUNNING:Everything 没有在运行，请先打开 Everything 再搜。{}",
                msg
            ));
        }
        return Err(format!("es.exe 搜索失败：{}", msg));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let items = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .take(max as usize)
        .map(item_from_path)
        .collect();
    Ok(items)
}

pub fn search(query: &str, max: u32) -> Result<EverythingResult, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(EverythingResult {
            method: "none".into(),
            items: Vec::new(),
        });
    }
    let max = max.clamp(1, 500);
    // 1) 优先 es.exe
    if let Some(es) = find_es() {
        let items = search_with_es(&es, q, max)?;
        return Ok(EverythingResult {
            method: "es".into(),
            items,
        });
    }
    // 2) 没有 es.exe：走官方 IPC（Everything 在运行即可）
    #[cfg(windows)]
    {
        if ipc_window() == 0 && find_everything().is_some() {
            try_launch_everything();
        }
        if ipc_window() != 0 {
            let paths = win::ipc_query(q, max)?;
            let items = paths.iter().map(|p| item_from_path(p)).collect();
            return Ok(EverythingResult {
                method: "ipc".into(),
                items,
            });
        }
    }
    // 3) 都没有：区分未安装 / 已装未运行
    if find_everything().is_some() {
        Err("NOT_RUNNING:检测到已安装 Everything，但它没有在运行（且未找到 es.exe）。请先打开 Everything，再回来搜。".into())
    } else {
        Err("NOT_INSTALLED:没有检测到 Everything。全电脑搜索需要先安装 voidtools Everything（免费），装好并运行后即可在这里秒搜全盘文件。".into())
    }
}

/// 复制文件到目标路径；目标已存在时自动加 -1/-2 后缀，返回实际落盘路径。
pub fn copy_file_unique(src: &str, dest: &str) -> Result<String, String> {
    let src_p = Path::new(src);
    if !src_p.is_file() {
        return Err(format!("源文件不存在或不是文件：{}", src));
    }
    let dest_p = PathBuf::from(dest);
    if let Some(parent) = dest_p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut target = dest_p.clone();
    if target.exists() {
        let stem = dest_p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".into());
        let ext = dest_p
            .extension()
            .map(|s| format!(".{}", s.to_string_lossy()))
            .unwrap_or_default();
        let parent = dest_p.parent().map(|p| p.to_path_buf()).unwrap_or_default();
        for i in 1..1000 {
            let cand = parent.join(format!("{}-{}{}", stem, i, ext));
            if !cand.exists() {
                target = cand;
                break;
            }
        }
    }
    fs::copy(src_p, &target).map_err(|e| format!("复制失败：{}", e))?;
    Ok(target.to_string_lossy().to_string())
}

pub fn is_dir_path(path: &str) -> bool {
    Path::new(path).is_dir()
}

fn copy_dir_recursive(src: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| format!("创建文件夹失败 {}：{}", dest.display(), e))?;
    let entries =
        fs::read_dir(src).map_err(|e| format!("读取文件夹失败 {}：{}", src.display(), e))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = dest.join(entry.file_name());
        let ft = entry
            .file_type()
            .map_err(|e| format!("{}：{}", from.display(), e))?;
        if ft.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to)
                .map_err(|e| format!("复制失败 {}：{}", from.display(), e))?;
        }
    }
    Ok(())
}

/// 复制文件或整个文件夹到目标路径（外部拖入用）；同名自动加 -1/-2 后缀，
/// 不覆盖。源是文件夹且目标落在源自身/子级时拒绝，避免自己复制自己。
pub fn copy_path_unique(src: &str, dest: &str) -> Result<String, String> {
    let src_p = Path::new(src);
    if src_p.is_file() {
        return copy_file_unique(src, dest);
    }
    if !src_p.is_dir() {
        return Err(format!("源路径不存在：{}", src));
    }
    let dest_p = PathBuf::from(dest);
    // 防自复制：目标等于源、或在源的子级里（源在知识库内往自己里面拖）
    let src_canon = fs::canonicalize(src_p).unwrap_or_else(|_| src_p.to_path_buf());
    if let Some(parent) = dest_p.parent() {
        if let Ok(parent_canon) = fs::canonicalize(parent) {
            let dest_abs = parent_canon.join(dest_p.file_name().unwrap_or_default());
            if dest_abs == src_canon || dest_abs.starts_with(&src_canon) {
                return Err("不能把文件夹复制到它自己里面".into());
            }
        }
    }
    if let Some(parent) = dest_p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let name = dest_p
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "folder".into());
    let parent = dest_p.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let mut target = dest_p.clone();
    if target.exists() {
        for i in 1..1000 {
            let cand = parent.join(format!("{}-{}", name, i));
            if !cand.exists() {
                target = cand;
                break;
            }
        }
    }
    copy_dir_recursive(src_p, &target)?;
    Ok(target.to_string_lossy().to_string())
}

#[cfg(windows)]
mod win {
    //! Everything 官方 IPC（WM_COPYDATA）最小实现，协议见 voidtools SDK everything_ipc.h：
    //! 查询 dwData = EVERYTHING_IPC_COPYDATAQUERYW(2)，结构体为 5 个 DWORD + UTF-16 搜索串；
    //! 回复 EVERYTHING_IPC_LIST：7 个 DWORD 头 + 每项 {flags, filename_offset, path_offset}，
    //! 偏移相对于回复数据起始地址，字符串为 UTF-16 NUL 结尾。
    use std::cell::RefCell;
    use std::ffi::c_void;

    type Hwnd = isize;
    const WM_COPYDATA: u32 = 0x004A;
    const COPYDATA_QUERYW: usize = 2;
    const REPLY_MESSAGE: u32 = 0x4E49; // 'IN'，自定义回复 dwData
    const HWND_MESSAGE: Hwnd = -3;
    const MSGFLT_ALLOW: u32 = 1;

    #[repr(C)]
    struct CopyDataStruct {
        dw_data: usize,
        cb_data: u32,
        lp_data: *mut c_void,
    }

    #[repr(C)]
    struct WndClassExW {
        cb_size: u32,
        style: u32,
        lpfn_wnd_proc: Option<extern "system" fn(Hwnd, u32, usize, isize) -> isize>,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: isize,
        h_icon: isize,
        h_cursor: isize,
        hbr_background: isize,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
        h_icon_sm: isize,
    }

    #[repr(C)]
    struct Msg {
        hwnd: Hwnd,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt_x: i32,
        pt_y: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> Hwnd;
        fn RegisterClassExW(wc: *const WndClassExW) -> u16;
        fn UnregisterClassW(class: *const u16, instance: isize) -> i32;
        fn CreateWindowExW(
            ex_style: u32,
            class: *const u16,
            title: *const u16,
            style: u32,
            x: i32,
            y: i32,
            w: i32,
            h: i32,
            parent: Hwnd,
            menu: isize,
            instance: isize,
            param: *mut c_void,
        ) -> Hwnd;
        fn DestroyWindow(hwnd: Hwnd) -> i32;
        fn DefWindowProcW(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize;
        fn SendMessageW(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize;
        fn PeekMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32, remove: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn ChangeWindowMessageFilterEx(hwnd: Hwnd, msg: u32, action: u32, filter: *mut c_void) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> isize;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn find_everything_window() -> Hwnd {
        // 1.4 及以前；1.5a 实例窗口类名带后缀，逐个试
        for class in [
            "EVERYTHING_TASKBAR_NOTIFICATION",
            "EVERYTHING_TASKBAR_NOTIFICATION_(1.5a)",
        ] {
            let c = wide(class);
            let h = unsafe { FindWindowW(c.as_ptr(), std::ptr::null()) };
            if h != 0 {
                return h;
            }
        }
        0
    }

    thread_local! {
        static RESULTS: RefCell<Option<Vec<String>>> = const { RefCell::new(None) };
    }

    unsafe fn read_wide(base: *const u8, offset: u32, total: usize) -> String {
        let start = offset as usize;
        if start >= total {
            return String::new();
        }
        let mut units: Vec<u16> = Vec::new();
        let mut i = start;
        while i + 1 < total {
            let u = u16::from_le_bytes([*base.add(i), *base.add(i + 1)]);
            if u == 0 {
                break;
            }
            units.push(u);
            i += 2;
        }
        String::from_utf16_lossy(&units)
    }

    extern "system" fn wnd_proc(hwnd: Hwnd, msg: u32, w: usize, l: isize) -> isize {
        if msg == WM_COPYDATA {
            unsafe {
                let cds = &*(l as *const CopyDataStruct);
                if cds.dw_data as u32 == REPLY_MESSAGE && !cds.lp_data.is_null() {
                    let base = cds.lp_data as *const u8;
                    let total = cds.cb_data as usize;
                    let dword = |idx: usize| -> u32 {
                        let o = idx * 4;
                        if o + 4 <= total {
                            u32::from_le_bytes([
                                *base.add(o),
                                *base.add(o + 1),
                                *base.add(o + 2),
                                *base.add(o + 3),
                            ])
                        } else {
                            0
                        }
                    };
                    // EVERYTHING_IPC_LIST 头：totfolders, totfiles, totitems,
                    // numfolders, numfiles, numitems, offset。
                    // 注意：头部第 7 个 DWORD（offset）是「第一条结果的索引偏移」
                    // （通常为 0），不是 items 数组的字节偏移；items 固定紧跟
                    // 7 个 DWORD 头部之后，字节偏移恒为 28。
                    let _result_index_offset = dword(6);
                    let items_offset = 28usize;
                    // num_items 上限：既不超过请求上限量级，也不能超过数据实际容纳量
                    let capacity = total.saturating_sub(items_offset) / 12;
                    let num_items = (dword(5) as usize).min(1000).min(capacity);
                    let mut paths = Vec::new();
                    for i in 0..num_items {
                        let item_off = items_offset + i * 12; // flags, filename_offset, path_offset
                        if item_off + 12 > total {
                            break;
                        }
                        let at = |o: usize| -> u32 {
                            u32::from_le_bytes([
                                *base.add(o),
                                *base.add(o + 1),
                                *base.add(o + 2),
                                *base.add(o + 3),
                            ])
                        };
                        let filename_off = at(item_off + 4) as usize;
                        let path_off = at(item_off + 8) as usize;
                        // 偏移越界说明该项数据异常，跳过，避免读出乱码
                        if filename_off >= total || path_off >= total {
                            continue;
                        }
                        let filename = read_wide(base, filename_off as u32, total);
                        let path = read_wide(base, path_off as u32, total);
                        if filename.is_empty() {
                            continue;
                        }
                        if path.is_empty() {
                            paths.push(filename);
                        } else {
                            paths.push(format!("{}\\{}", path.trim_end_matches('\\'), filename));
                        }
                    }
                    RESULTS.with(|r| *r.borrow_mut() = Some(paths));
                    return 1;
                }
            }
        }
        unsafe { DefWindowProcW(hwnd, msg, w, l) }
    }

    // 串行化 IPC 查询：Everything 同一窗口只处理一个查询，且回复窗口
    // 使用同名类，并发注册/注销会互相干扰；同一时刻只允许一个查询在飞。
    static IPC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    pub fn ipc_query(query: &str, max: u32) -> Result<Vec<String>, String> {
        let _guard = IPC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // 在专用线程建消息窗口、发查询、泵消息等回复（带超时）
        let query = query.to_string();
        let handle = std::thread::spawn(move || -> Result<Vec<String>, String> {
            unsafe {
                let everything_hwnd = find_everything_window();
                if everything_hwnd == 0 {
                    return Err("NOT_RUNNING:Everything 没有在运行，请先打开 Everything 再搜。".into());
                }
                let class_name = wide("IsleNoteEverythingReply");
                let instance = GetModuleHandleW(std::ptr::null());
                let wc = WndClassExW {
                    cb_size: std::mem::size_of::<WndClassExW>() as u32,
                    style: 0,
                    lpfn_wnd_proc: Some(wnd_proc),
                    cb_cls_extra: 0,
                    cb_wnd_extra: 0,
                    h_instance: instance,
                    h_icon: 0,
                    h_cursor: 0,
                    hbr_background: 0,
                    lpsz_menu_name: std::ptr::null(),
                    lpsz_class_name: class_name.as_ptr(),
                    h_icon_sm: 0,
                };
                RegisterClassExW(&wc);
                let hwnd = CreateWindowExW(
                    0,
                    class_name.as_ptr(),
                    class_name.as_ptr(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    0,
                    instance,
                    std::ptr::null_mut(),
                );
                if hwnd == 0 {
                    UnregisterClassW(class_name.as_ptr(), instance);
                    return Err("创建 Everything IPC 回复窗口失败".into());
                }
                // Everything 若以管理员运行，允许跨完整性级别收到 WM_COPYDATA
                ChangeWindowMessageFilterEx(hwnd, WM_COPYDATA, MSGFLT_ALLOW, std::ptr::null_mut());
                RESULTS.with(|r| *r.borrow_mut() = None);

                // EVERYTHING_IPC_QUERYW：reply_hwnd, reply_copydata_message,
                // search_flags, offset, max_results, search_string[]
                let search = wide(&query);
                let mut buf: Vec<u8> = Vec::with_capacity(20 + search.len() * 2);
                for v in [hwnd as u32, REPLY_MESSAGE, 0u32, 0u32, max] {
                    buf.extend_from_slice(&v.to_le_bytes());
                }
                for u in &search {
                    buf.extend_from_slice(&u.to_le_bytes());
                }
                let cds = CopyDataStruct {
                    dw_data: COPYDATA_QUERYW,
                    cb_data: buf.len() as u32,
                    lp_data: buf.as_mut_ptr() as *mut c_void,
                };
                let sent = SendMessageW(
                    everything_hwnd,
                    WM_COPYDATA,
                    hwnd as usize,
                    &cds as *const CopyDataStruct as isize,
                );

                // 泵消息等回复，最多约 5 秒
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                let mut got: Option<Vec<String>> = None;
                loop {
                    if let Some(r) = RESULTS.with(|r| r.borrow_mut().take()) {
                        got = Some(r);
                        break;
                    }
                    if std::time::Instant::now() >= deadline {
                        break;
                    }
                    let mut msg = Msg {
                        hwnd: 0,
                        message: 0,
                        w_param: 0,
                        l_param: 0,
                        time: 0,
                        pt_x: 0,
                        pt_y: 0,
                    };
                    if PeekMessageW(&mut msg, 0, 0, 0, 1) != 0 {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    } else {
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                }
                DestroyWindow(hwnd);
                UnregisterClassW(class_name.as_ptr(), instance);
                match got {
                    Some(paths) => Ok(paths),
                    None => {
                        if sent == 0 {
                            Err("NOT_RUNNING:Everything IPC 无响应，请确认 Everything 正在运行后重试。".into())
                        } else {
                            Err("Everything 搜索超时，请重试。".into())
                        }
                    }
                }
            }
        });
        handle
            .join()
            .map_err(|_| "Everything 搜索线程异常".to_string())?
    }
}
