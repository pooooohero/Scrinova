//! IPC 桥：浏览器扩展经 scrinova-host（Native Messaging）转发过来的
//! JSON 请求在这里处理。协议：每条消息一行 JSON，请求/响应同构。
//!
//! 传输层（平台分支）：
//! - Windows：命名管道 `\\.\pipe\scrinova-bridge`
//! - macOS  ：Unix Domain Socket `$TMPDIR/scrinova-bridge.sock`
//!
//! Native Messaging 宿主安装（平台分支）：
//! - Windows：manifest 写应用数据目录 + HKCU 注册表（Chrome/Edge）
//! - macOS  ：manifest 直接放浏览器目录（无需注册表）：
//!   ~/Library/Application Support/Google/Chrome/NativeMessagingHosts/
//!   ~/Library/Application Support/Microsoft Edge/NativeMessagingHosts/
//!
//! 请求：
//!   {"type":"status"}                          → {"ok":true,"unlocked":bool}
//!   {"type":"get","url":"https://…"}           → {"ok":true,"accounts":[{id,title,username,password,url}]}
//!   {"type":"save","url","username","password","title"?} → {"ok":true,"id":…}
//! 保险库锁定时一律拒绝（ok:false, error:"locked"）。

use tauri::Manager;

use crate::dto::{AccountFull, NamedUrl};
use crate::AppState;

// ---------- 共享：诊断日志 ----------

/// 诊断日志（临时目录 kn-bridge.log），排查 IPC 问题时用
fn blog(msg: &str) {
    use std::io::Write;
    let path = std::env::temp_dir().join("kn-bridge.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{msg}");
    }
}

// ---------- 共享：URL 主机提取 ----------

/// 提取 URL 主机名（小写、去 www. 前缀）
pub fn host_of(url: &str) -> Option<String> {
    let with_scheme = if url.starts_with("http") {
        url.to_string()
    } else {
        format!("https://{url}")
    };
    let after = with_scheme.split_once("://")?.1;
    let host = after.split('/').next()?;
    let host = host.split('@').next_back().unwrap_or(host);
    let host = host.split(':').next()?;
    if host.is_empty() {
        return None;
    }
    let host = host.to_lowercase();
    Some(host.strip_prefix("www.").unwrap_or(&host).to_string())
}

// ---------- 共享：消息处理（协议层，与传输无关） ----------

/// 单条消息（去空白后的 JSON 文本）→ 响应 JSON 文本
fn handle_message(app: &tauri::AppHandle, msg: &str) -> String {
    let v: serde_json::Value = match serde_json::from_str(msg) {
        Ok(v) => v,
        Err(_) => return r#"{"ok":false,"error":"bad json"}"#.to_string(),
    };
    let id = v.get("id").cloned();
    let out = dispatch(app, &v);
    // 回带请求 id：浏览器扩展按 id 匹配响应，缺失会被丢弃（表现为超时）
    match id {
        Some(id) => match serde_json::from_str::<serde_json::Value>(&out) {
            Ok(mut j) => {
                j["id"] = id;
                serde_json::to_string(&j).unwrap_or(out)
            }
            Err(_) => out,
        },
        None => out,
    }
}

fn dispatch(app: &tauri::AppHandle, v: &serde_json::Value) -> String {
    let kind = v["type"].as_str().unwrap_or("").to_string();
    blog(&format!("handle start type={kind}"));
    let state = app.state::<AppState>();
    let guard = match state.0.lock() {
        Ok(g) => g,
        Err(_) => {
            blog("handle: state poisoned");
            return r#"{"ok":false,"error":"state poisoned"}"#.to_string();
        }
    };
    blog("handle: lock acquired");
    let out = match kind.as_str() {
        "status" => {
            let unlocked = guard.status().unlocked;
            format!(r#"{{"ok":true,"unlocked":{unlocked}}}"#)
        }
        "get" => {
            let url = v["url"].as_str().unwrap_or("");
            if !guard.status().unlocked {
                return r#"{"ok":false,"error":"locked"}"#.to_string();
            }
            let want = match host_of(url) {
                Some(h) => h,
                None => return r#"{"ok":true,"accounts":[]}"#.to_string(),
            };
            let items = match guard.list_accounts() {
                Ok(l) => l,
                Err(e) => return format!(r#"{{"ok":false,"error":{}}}"#, json_str(&e)),
            };
            let mut out: Vec<serde_json::Value> = Vec::new();
            for it in items {
                let full = match guard.get_account(&it.id) {
                    Ok(f) => f,
                    Err(_) => continue,
                };
                let hit = full.urls.iter().any(|u| host_of(&u.url).as_deref() == Some(want.as_str()));
                if hit {
                    out.push(serde_json::json!({
                        "id": it.id,
                        "title": it.title,
                        "username": full.username,
                        "password": full.password,
                        "url": full.urls.first().map(|u| u.url.clone()).unwrap_or_default(),
                    }));
                }
            }
            format!(r#"{{"ok":true,"accounts":{}}}"#, serde_json::to_string(&out).unwrap_or_default())
        }
        "totp" => {
            if !guard.status().unlocked {
                return r#"{"ok":false,"error":"locked"}"#.to_string();
            }
            let aid = v["account_id"].as_str().unwrap_or("");
            match guard.totp_now(aid) {
                Ok(r) => format!(
                    r#"{{"ok":true,"code":{},"remaining":{}}}"#,
                    json_str(&r.code),
                    r.remaining
                ),
                Err(e) => format!(r#"{{"ok":false,"error":{}}}"#, json_str(&e)),
            }
        }
        "update" => {
            if !guard.status().unlocked {
                return r#"{"ok":false,"error":"locked"}"#.to_string();
            }
            let aid = v["account_id"].as_str().unwrap_or("");
            let password = v["password"].as_str().unwrap_or("").to_string();
            let username = v["username"].as_str().unwrap_or("").to_string();
            match guard.get_account(aid) {
                Ok(mut acc) => {
                    if !password.is_empty() {
                        acc.password = password;
                    }
                    if !username.is_empty() {
                        acc.username = username;
                    }
                    match guard.save_account(&acc) {
                        Ok(item) => format!(r#"{{"ok":true,"id":{}}}"#, json_str(&item.id)),
                        Err(e) => format!(r#"{{"ok":false,"error":{}}}"#, json_str(&e)),
                    }
                }
                Err(e) => format!(r#"{{"ok":false,"error":{}}}"#, json_str(&e)),
            }
        }
        "save" => {
            if !guard.status().unlocked {
                return r#"{"ok":false,"error":"locked"}"#.to_string();
            }
            let url = v["url"].as_str().unwrap_or("").trim().to_string();
            let username = v["username"].as_str().unwrap_or("").to_string();
            let password = v["password"].as_str().unwrap_or("").to_string();
            let title = v["title"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| host_of(&url).unwrap_or_else(|| "未命名".into()));
            let account = AccountFull {
                id: None,
                title,
                username,
                password,
                urls: if url.is_empty() {
                    Vec::new()
                } else {
                    vec![NamedUrl {
                        label: "网址".into(),
                        url,
                    }]
                },
                totp: None,
                notes: String::new(),
                custom_fields: Vec::new(),
                tags: Vec::new(),
                dev: false,
                favorite: false,
                clone_src: None,
                pw_history: Vec::new(),
                updated_at: None,
            };
            match guard.save_account(&account) {
                Ok(item) => format!(r#"{{"ok":true,"id":{}}}"#, json_str(&item.id)),
                Err(e) => format!(r#"{{"ok":false,"error":{}}}"#, json_str(&e)),
            }
        }
        _ => r#"{"ok":false,"error":"unknown type"}"#.to_string(),
    };
    blog(&format!("handle done type={kind} resp_len={}", out.len()));
    out
}

fn json_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_default()
}

// ---------- IPC 服务端（平台分支） ----------

#[cfg(windows)]
pub use ipc_windows::spawn_bridge;

#[cfg(windows)]
mod ipc_windows {
    use super::{blog, handle_message};
    use std::thread;
    use std::time::Duration;
    use windows::Win32::Foundation::{CloseHandle, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE};
    use windows::Win32::Storage::FileSystem::{
        FlushFileBuffers, ReadFile, WriteFile, PIPE_ACCESS_DUPLEX,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_MESSAGE,
        PIPE_TYPE_MESSAGE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows::core::PCWSTR;

    const PIPE_NAME: &str = r"\\.\pipe\scrinova-bridge";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 启动管道服务线程（整个应用生命周期常驻）。
    /// 每个连接一线程 + 无限实例数：浏览器宿主会长期占住自己那条连接，
    /// 单实例串行会让其他客户端（第二浏览器 / 诊断脚本）全部超时。
    pub fn spawn_bridge(app: tauri::AppHandle) {
        thread::spawn(move || {
            let name = wide(PIPE_NAME);
            blog(&format!("bridge thread start, name wide len={}", name.len()));
            loop {
                unsafe {
                    let pipe = CreateNamedPipeW(
                        PCWSTR(name.as_ptr()),
                        PIPE_ACCESS_DUPLEX,
                        PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT,
                        PIPE_UNLIMITED_INSTANCES,
                        64 * 1024,
                        64 * 1024,
                        0,
                        None,
                    );
                    if pipe == INVALID_HANDLE_VALUE {
                        blog(&format!(
                            "CreateNamedPipeW failed, err={}",
                            windows::Win32::Foundation::GetLastError().0
                        ));
                        thread::sleep(Duration::from_secs(2));
                        continue;
                    }
                    blog(&format!("instance created h={}", pipe.0 as usize));
                    let connected = ConnectNamedPipe(pipe, None).is_ok()
                        || windows::Win32::Foundation::GetLastError() == ERROR_PIPE_CONNECTED;
                    blog(&format!("ConnectNamedPipe -> {connected} h={}", pipe.0 as usize));
                    if connected {
                        let handle = app.clone();
                        // HANDLE(*mut c_void) 不是 Send：转成 usize 传进线程再还原
                        let pipe_addr = pipe.0 as usize;
                        thread::spawn(move || {
                            let pipe =
                                windows::Win32::Foundation::HANDLE(pipe_addr as *mut std::ffi::c_void);
                            serve_client(&handle, pipe);
                            let _ = CloseHandle(pipe);
                        });
                    } else {
                        let _ = CloseHandle(pipe);
                    }
                }
            }
        });
    }

    /// 单连接内循环处理消息，直到客户端断开
    fn serve_client(app: &tauri::AppHandle, pipe: windows::Win32::Foundation::HANDLE) {
        blog("client handler start");
        loop {
            let mut buf = [0u8; 16 * 1024];
            let mut read = 0u32;
            let ok = unsafe {
                ReadFile(pipe, Some(&mut buf), Some(&mut read), None)
            };
            match ok {
                Ok(()) if read > 0 => {
                    let msg = String::from_utf8_lossy(&buf[..read as usize]).to_string();
                    // 安全：save/update 请求体含明文密码，日志只记录类型与长度，绝不落内容
                    let kind = serde_json::from_str::<serde_json::Value>(&msg)
                        .ok()
                        .and_then(|v| v["type"].as_str().map(|s| s.to_string()))
                        .unwrap_or_default();
                    blog(&format!("read msg len={} type={}", read, kind));
                    let resp = handle_message(app, msg.trim());
                    let mut written = 0u32;
                    let _ = unsafe {
                        WriteFile(
                            pipe,
                            Some(resp.as_bytes()),
                            Some(&mut written),
                            None,
                        )
                    };
                    blog(&format!("wrote resp len={} written={}", resp.len(), written));
                    let _ = unsafe { FlushFileBuffers(pipe) };
                }
                _ => {
                    blog("read failed -> close client");
                    break;
                }
            }
        }
        let _ = unsafe { DisconnectNamedPipe(pipe) };
    }
}

#[cfg(unix)]
pub use ipc_unix::spawn_bridge;

#[cfg(unix)]
mod ipc_unix {
    use super::{blog, handle_message};
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::thread;
    use std::time::Duration;

    /// socket 路径与 scrinova-host 约定一致（同一用户同一 $TMPDIR）
    fn socket_path() -> std::path::PathBuf {
        std::env::temp_dir().join("scrinova-bridge.sock")
    }

    /// 启动 UDS 服务线程（整个应用生命周期常驻）。
    /// 每个连接一线程：浏览器宿主会长期占住自己那条连接。
    /// socket 文件放在 per-user 临时目录（macOS 为 /var/folders/<user>，
    /// 目录本身 700 权限），其他用户无法访问，安全性等同命名管道。
    pub fn spawn_bridge(app: tauri::AppHandle) {
        thread::spawn(move || {
            let path = socket_path();
            blog(&format!("bridge thread start, sock={}", path.display()));
            loop {
                // 清掉上次退出残留的 socket 文件（bind 要求路径不存在）
                let _ = std::fs::remove_file(&path);
                let listener = match UnixListener::bind(&path) {
                    Ok(l) => l,
                    Err(e) => {
                        blog(&format!("bind failed: {e}"));
                        thread::sleep(Duration::from_secs(2));
                        continue;
                    }
                };
                blog("uds listening");
                for stream in listener.incoming() {
                    match stream {
                        Ok(s) => {
                            let handle = app.clone();
                            thread::spawn(move || serve_client(&handle, s));
                        }
                        Err(e) => blog(&format!("accept failed: {e}")),
                    }
                }
                // listener 意外关闭（不应发生）：循环重建
                blog("uds listener closed, rebinding");
            }
        });
    }

    /// 单连接内循环处理消息，直到客户端断开（一行 JSON 一条）
    fn serve_client(app: &tauri::AppHandle, stream: UnixStream) {
        blog("client handler start");
        let Ok(reader_half) = stream.try_clone() else {
            return;
        };
        let mut reader = BufReader::new(reader_half);
        let mut writer = stream;
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => {
                    blog("read failed -> close client");
                    break;
                }
                Ok(_) => {
                    // 安全：save/update 请求体含明文密码，日志只记录类型与长度，绝不落内容
                    let kind = serde_json::from_str::<serde_json::Value>(line.trim())
                        .ok()
                        .and_then(|v| v["type"].as_str().map(|s| s.to_string()))
                        .unwrap_or_default();
                    blog(&format!("read msg len={} type={}", line.len(), kind));
                    let resp = handle_message(app, line.trim());
                    if writer.write_all(resp.as_bytes()).is_err()
                        || writer.write_all(b"\n").is_err()
                        || writer.flush().is_err()
                    {
                        blog("write failed -> close client");
                        break;
                    }
                    blog(&format!("wrote resp len={}", resp.len()));
                }
            }
        }
    }
}

// ---------- scrinova-host 二进制定位（跨平台） ----------

/// scrinova-host 宿主程序的位置：
/// - Windows：与主程序同目录（NSIS 把所有 bin 打进安装目录）
/// - macOS 开发模式：与主程序同目录（cargo 一起编译的 target/release|debug）
/// - macOS bundle 模式：.app/Contents/Resources/（tauri.macos.conf.json 的
///   bundle.resources 携带；Tauri 的 .app 只放主二进制，不会自动带第二个 bin）
pub fn host_path() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let same_dir = exe.with_file_name(if cfg!(windows) { "scrinova-host.exe" } else { "scrinova-host" });
    if same_dir.exists() {
        return Some(same_dir);
    }
    if !cfg!(windows) {
        // .app bundle：exe 在 Contents/MacOS/ 下，宿主在 Contents/Resources/
        let bundled = exe
            .parent()
            .and_then(|d| d.parent())
            .map(|contents| contents.join("Resources").join("scrinova-host"));
        if let Some(p) = bundled.filter(|p| p.exists()) {
            return Some(p);
        }
    }
    None
}

// ---------- Native Messaging 宿主安装 / 状态（平台分支） ----------

/// 写 Native Messaging 清单并注册到 Chrome/Edge（幂等）。返回清单路径。
/// - Windows：manifest 写 manifest_dir（应用数据目录），HKCU 注册表指向它
/// - macOS  ：manifest 直接写进两个浏览器的 NativeMessagingHosts 目录
///   （浏览器原生支持，无需注册表；manifest_dir 参数不参与定位，仅为兼容签名）
pub fn apply_native_host(
    ext_id: Option<&str>,
    manifest_dir: &std::path::Path,
    host_exe: &std::path::Path,
) -> Result<String, String> {
    let origins: Vec<String> = ext_id
        .filter(|id| !id.trim().is_empty())
        .map(|id| vec![format!("chrome-extension://{id}/")])
        .unwrap_or_default();
    let manifest = serde_json::json!({
        "name": "com.scrinova.host",
        "description": "Scrinova 密码管理器 Native Messaging 宿主",
        "path": host_exe.to_string_lossy(),
        "type": "stdio",
        "allowed_origins": origins,
    });
    let manifest_json = serde_json::to_string_pretty(&manifest).unwrap_or_default();

    #[cfg(windows)]
    let out = host_install_windows::apply(manifest_dir, &manifest_json);
    #[cfg(unix)]
    let out = {
        // macOS 上清单位置由浏览器目录决定，不用 manifest_dir（仅为兼容签名保留）
        let _ = manifest_dir;
        host_install_unix::apply(&manifest_json)
    };
    out
}

/// 当前宿主安装状态：(全部就绪, 清单路径, 清单正确, 注册正确, 宿主程序存在)
/// 「注册正确」在 Windows 指注册表键值；在 macOS 指浏览器目录里的 manifest。
pub fn host_status(
    manifest_dir: &std::path::Path,
    host_exe: &std::path::Path,
) -> (bool, String, bool, bool, bool) {
    #[cfg(windows)]
    let out = host_install_windows::status(manifest_dir, host_exe);
    #[cfg(unix)]
    let out = {
        let _ = manifest_dir;
        host_install_unix::status(host_exe)
    };
    out
}

// ---------- Windows：manifest + 注册表 ----------

#[cfg(windows)]
mod host_install_windows {
    const HOST_SUBKEYS: [&str; 2] = [
        r"Software\Google\Chrome\NativeMessagingHosts\com.scrinova.host",
        r"Software\Microsoft\Edge\NativeMessagingHosts\com.scrinova.host",
    ];

    pub(super) fn apply(
        manifest_dir: &std::path::Path,
        manifest_json: &str,
    ) -> Result<String, String> {
        use windows::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
        use windows::core::HSTRING;

        std::fs::create_dir_all(manifest_dir).map_err(|e| e.to_string())?;
        let manifest_path = manifest_dir.join("com.scrinova.host.json");
        std::fs::write(&manifest_path, manifest_json)
            .map_err(|e| format!("写入清单失败: {e}"))?;

        let data: Vec<u16> = manifest_path
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let bytes = unsafe { std::slice::from_raw_parts(data.as_ptr() as *const u8, data.len() * 2) };
        for sub in HOST_SUBKEYS {
            let r = unsafe {
                RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(sub),
                    None,
                    REG_SZ.0,
                    Some(bytes.as_ptr() as *const _),
                    bytes.len() as u32,
                )
            };
            if r.0 != 0 {
                return Err(format!("注册表写入失败：{sub}（错误码 {}）", r.0));
            }
        }
        Ok(manifest_path.to_string_lossy().to_string())
    }

    /// 注册表键是否存在（判断宿主是否已注册）
    fn registry_host_present() -> bool {
        use windows::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, KEY_READ, HKEY_CURRENT_USER};
        use windows::core::HSTRING;
        for sub in HOST_SUBKEYS {
            let mut hkey = Default::default();
            let ok = unsafe {
                RegOpenKeyExW(
                    HKEY_CURRENT_USER,
                    &HSTRING::from(sub),
                    None,
                    KEY_READ,
                    &mut hkey,
                )
            };
            let found = ok.0 == 0;
            if found {
                unsafe {
                    let _ = RegCloseKey(hkey);
                }
            } else {
                return false;
            }
        }
        true
    }

    fn registry_value() -> Option<String> {
        use windows::Win32::System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegQueryValueExW, KEY_READ, HKEY_CURRENT_USER, REG_SZ,
        };
        use windows::core::HSTRING;
        let mut hkey = Default::default();
        let ok = unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(HOST_SUBKEYS[0]),
                None,
                KEY_READ,
                &mut hkey,
            )
        };
        if ok.0 != 0 {
            return None;
        }
        let mut ty = REG_SZ;
        let mut buf = [0u16; 1024];
        let mut len = (buf.len() * 2) as u32;
        let res = unsafe {
            RegQueryValueExW(
                hkey,
                None,
                None,
                Some(&mut ty as *mut _),
                Some(buf.as_mut_ptr() as *mut u8),
                Some(&mut len),
            )
        };
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        if res.0 != 0 {
            return None;
        }
        let n = (len as usize / 2).saturating_sub(1);
        Some(String::from_utf16_lossy(&buf[..n]))
    }

    pub(super) fn status(
        manifest_dir: &std::path::Path,
        host_exe: &std::path::Path,
    ) -> (bool, String, bool, bool, bool) {
        let manifest_path = manifest_dir.join("com.scrinova.host.json");

        // 注意：清单是 serde_json 序列化的，Windows 路径里的 `\` 会写成 `\\`，
        // 所以**不能**直接对文本做 contains —— 必须解析 JSON 后比较 path 字段。
        let manifest_ok = std::fs::read_to_string(&manifest_path)
            .ok()
            .and_then(|txt| serde_json::from_str::<serde_json::Value>(&txt).ok())
            .and_then(|v| v.get("path").and_then(|p| p.as_str()).map(|s| s.to_string()))
            .map(|p| p.replace('/', "\\").eq_ignore_ascii_case(&host_exe.to_string_lossy()))
            .unwrap_or(false);

        let registry_ok = registry_host_present()
            && registry_value()
                .map(|v| v.eq_ignore_ascii_case(&manifest_path.to_string_lossy()))
                .unwrap_or(false);

        let exe_ok = host_exe.exists();
        let installed = manifest_ok && registry_ok && exe_ok;
        (
            installed,
            manifest_path.to_string_lossy().to_string(),
            manifest_ok,
            registry_ok,
            exe_ok,
        )
    }
}

#[cfg(unix)]
mod host_install_unix {
    /// Chrome / Edge 的 NativeMessagingHosts 目录（相对家目录）
    const HOST_DIRS: [&str; 2] = [
        "Library/Application Support/Google/Chrome/NativeMessagingHosts",
        "Library/Application Support/Microsoft Edge/NativeMessagingHosts",
    ];

    fn home_dir() -> Option<std::path::PathBuf> {
        std::env::var_os("HOME").map(std::path::PathBuf::from)
    }

    pub(super) fn manifest_targets() -> Option<Vec<std::path::PathBuf>> {
        let home = home_dir()?;
        Some(HOST_DIRS.iter().map(|d| home.join(d).join("com.scrinova.host.json")).collect())
    }

    pub(super) fn apply(manifest_json: &str) -> Result<String, String> {
        let targets = manifest_targets()
            .ok_or_else(|| "无法定位用户主目录（$HOME）".to_string())?;
        let mut first = None;
        for t in &targets {
            let dir = t.parent().ok_or("清单目录路径异常")?;
            std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败 {}: {e}", dir.display()))?;
            std::fs::write(t, manifest_json)
                .map_err(|e| format!("写入清单失败 {}: {e}", t.display()))?;
            if first.is_none() {
                first = Some(t.clone());
            }
        }
        Ok(first
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default())
    }

    pub(super) fn status(host_exe: &std::path::Path) -> (bool, String, bool, bool, bool) {
        let targets = manifest_targets().unwrap_or_default();
        // 展示路径取 Chrome 的清单（前端设置界面显示用）
        let display_path = targets
            .first()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();

        // manifest_ok：任一清单存在且 path 字段指向当前宿主
        let check_manifest = |t: &std::path::Path| {
            std::fs::read_to_string(t)
                .ok()
                .and_then(|txt| serde_json::from_str::<serde_json::Value>(&txt).ok())
                .and_then(|v| v.get("path").and_then(|p| p.as_str()).map(|s| s.to_string()))
                .map(|p| p == host_exe.to_string_lossy())
                .unwrap_or(false)
        };
        let manifest_ok = targets.first().map(|t| check_manifest(t)).unwrap_or(false);

        // 注册状态：两个浏览器目录的清单都存在且 path 正确
        // （与 Windows 的 registry_ok 语义对齐：wire 协议字段名不变）
        let registered_ok = !targets.is_empty()
            && targets.iter().all(|t| {
                t.exists() && check_manifest(t)
            });

        let exe_ok = host_exe.exists();
        let installed = manifest_ok && registered_ok && exe_ok;
        (
            installed,
            display_path,
            manifest_ok,
            registered_ok,
            exe_ok,
        )
    }
}
