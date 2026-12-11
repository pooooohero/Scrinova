mod bridge;
mod commands;
mod crypto;
pub mod dto;
mod favicon;
pub mod share;
pub mod totp;
mod pwned;
mod vault;
pub mod webdav;

use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};
use vault::Vault;

#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_19;
#[cfg(windows)]
use webview2_com::TrySuspendCompletedHandler;
#[cfg(windows)]
use windows_core::Interface;

pub struct AppState(pub Mutex<Vault>);

/// WebView2 挂起状态标记（防止重复挂起/唤醒）
#[cfg(windows)]
static WEBVIEW_SUSPENDED: AtomicBool = AtomicBool::new(false);

/// 挂起 / 唤醒 WebView2：隐藏到托盘时挂起渲染进程可释放绝大部分内存，
/// 显示前唤醒。挂起失败（如正在播放音频）会静默跳过，不影响功能。
#[cfg(windows)]
fn set_webview_suspended<R: tauri::Runtime>(app: &tauri::AppHandle<R>, suspend: bool) {
    if WEBVIEW_SUSPENDED.load(Ordering::SeqCst) == suspend {
        return;
    }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let _ = win.with_webview(move |webview| unsafe {
        let controller = webview.controller();
        let Ok(wv) = controller.CoreWebView2() else {
            return;
        };
        let Some(wv19) = wv.cast::<ICoreWebView2_19>().ok() else {
            return;
        };
        let ok = if suspend {
            let handler =
                TrySuspendCompletedHandler::create(Box::new(|_error_code, _is_suspended| Ok(())));
            wv19.TrySuspend(&handler).is_ok()
        } else {
            wv19.Resume().is_ok()
        };
        if ok {
            WEBVIEW_SUSPENDED.store(suspend, Ordering::SeqCst);
        }
    });
}

#[cfg(not(windows))]
fn set_webview_suspended<R: tauri::Runtime>(_app: &tauri::AppHandle<R>, _suspend: bool) {}

/// 修剪本进程及全部 WebView2 子进程的工作集：把不活跃页面从工作集挤到待命列表，
/// 任务管理器内存占用立即下降，页面仍被缓存、按需秒级回填，无功能影响。
#[cfg(windows)]
fn trim_working_set_tree<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {
    use std::collections::HashMap;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA,
    };

    let self_pid = std::process::id();
    unsafe {
        // 1) 快照全部进程，建立 pid -> (ppid, exe) 映射
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return;
        };
        let mut procs: HashMap<u32, (u32, String)> = HashMap::new();
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                procs.insert(
                    entry.th32ProcessID,
                    (
                        entry.th32ParentProcessID,
                        String::from_utf16_lossy(&entry.szExeFile),
                    ),
                );
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);

        // 2) 找出祖先链上挂在本进程下的 msedgewebview2 子进程
        let targets: Vec<u32> = procs
            .iter()
            .filter(|(pid, (ppid, exe))| {
                **pid != self_pid
                    && exe.starts_with("msedgewebview2")
                    && {
                        let mut cur = *ppid;
                        let mut ok = false;
                        for _ in 0..6 {
                            if cur == self_pid {
                                ok = true;
                                break;
                            }
                            match procs.get(&cur) {
                                Some(&(next_ppid, _)) => cur = next_ppid,
                                None => break,
                            }
                        }
                        ok
                    }
            })
            .map(|(pid, _)| *pid)
            .collect();

        // 3) 逐个修剪工作集
        for pid in targets {
            if let Ok(h) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION, false, pid) {
                let _ = EmptyWorkingSet(h);
                let _ = CloseHandle(h);
            }
        }
        let _ = EmptyWorkingSet(GetCurrentProcess());
    }
}

#[cfg(not(windows))]
fn trim_working_set_tree<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {}

/// 后台工作集修剪循环：隐藏到托盘后每隔 90 秒修剪一次，直到窗口重新可见。
///
/// 为什么需要它：隐藏后 WebView2 即便挂起，Chromium 的合成器 / 缓存仍会缓慢
/// 触碰新页面，工作集只涨不落（任务管理器里就是「后台一直涨」）。
/// 定期 EmptyWorkingSet 把冷页挤到待命列表，占用回落到低位，页面仍在内存池里、
/// 展开时照旧秒开。只允许一个循环实例。
#[cfg(windows)]
static TRIM_LOOP_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
fn spawn_background_trimmer<R: tauri::Runtime + 'static>(app: tauri::AppHandle<R>) {
    if TRIM_LOOP_ACTIVE.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_secs(90));
            let visible = app
                .get_webview_window("main")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(true);
            if visible {
                break;
            }
            trim_working_set_tree(&app);
        }
        TRIM_LOOP_ACTIVE.store(false, Ordering::SeqCst);
    });
}

#[cfg(not(windows))]
fn spawn_background_trimmer<R: tauri::Runtime + 'static>(_app: tauri::AppHandle<R>) {}

// ---------- 单实例守护 ----------

/// 单实例守护（仅 Windows）：启动时创建命名互斥体，已存在则说明有实例在运行，
/// 把已有主窗口拉到前台后本进程退出，避免重复启动开出多个窗口。
///
/// 细节：
/// - 互斥体 HANDLE 必须刻意泄漏（mem::forget）——关掉最后一个句柄会释放互斥体，
///   局部变量在函数返回时 drop 会让守护完全失效；进程退出时由系统统一回收
/// - 判重依据 GetLastError() == ERROR_ALREADY_EXISTS（CreateMutexW 成功返回但互斥体已存在）
/// - 前台唤起用 FindWindowW 按标题「Scrinova」找窗口（tray tooltip 同名但不是顶层窗口，不冲突）
#[cfg(windows)]
fn enforce_single_instance() {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, SetForegroundWindow, ShowWindow, SW_RESTORE,
    };

    unsafe {
        let mutex = CreateMutexW(None, false, w!("Scrinova.SingleInstance.Mutex"));
        match mutex {
            Ok(handle) => {
                if GetLastError() == ERROR_ALREADY_EXISTS {
                    // 已有实例在跑：唤起它的主窗口后退出
                    let title = windows::core::HSTRING::from("Scrinova");
                    if let Ok(hwnd) = FindWindowW(PCWSTR::null(), &title) {
                        if !hwnd.is_invalid() {
                            let _ = ShowWindow(hwnd, SW_RESTORE);
                            let _ = SetForegroundWindow(hwnd);
                        }
                    }
                    std::process::exit(0);
                }
                // 首个实例：HANDLE 是 Copy 类型（不会 Drop 关闭句柄），
                // 绑定后忽略即可，句柄随进程存活到退出
                let _ = handle;
            }
            Err(_) => {
                // 创建互斥体失败（理论上不该发生）：保守放行，不影响正常启动
            }
        }
    }
}

/// macOS 不需要应用级单实例守护：Finder/LaunchServices 双击 .app 默认激活已有实例，
/// 只有 `open -n` 或命令行直跑二进制（开发场景）才会多开。
/// 需要严格防重时可后续引入 tauri-plugin-single-instance。
#[cfg(not(windows))]
fn enforce_single_instance() {}

// ---------- 锁屏即锁 ----------

/// 给会话锁定窗口过程用的 AppHandle（wndproc 是裸函数无法捕获，走全局槽）
#[cfg(windows)]
static SESSION_LOCK_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// 会话锁定窗口过程：收到 WTS_SESSION_LOCK（Windows 锁屏）时，
/// 复用托盘「锁定保险库」链路——唤醒 WebView2 后通知前端走统一锁定流程（含界面重置）。
/// 保险库已上锁时前端重复锁定无副作用（vault_lock 幂等）。
#[cfg(windows)]
unsafe extern "system" fn session_lock_wndproc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::DefWindowProcW;
    // windows crate 未覆盖这两个常量，按 Win32 头文件手动定义
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
    const WTS_SESSION_LOCK: usize = 7;
    if msg == WM_WTSSESSION_CHANGE && wparam.0 == WTS_SESSION_LOCK {
        if let Some(app) = SESSION_LOCK_APP.get() {
            set_webview_suspended(app, false);
            let _ = app.emit("tray-lock", ());
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

/// 锁屏即锁（仅 Windows，设计依据早期设计文档表 3-1「空闲计时 + 锁屏即锁」）：
/// 专用线程里建一个隐藏窗口并 WTSRegisterSessionNotification，收到会话锁定消息即上锁。
/// 线程常驻整个进程生命周期（消息循环无退出路径），随进程回收。
#[cfg(windows)]
fn spawn_session_lock_watcher(app: tauri::AppHandle) {
    use windows::core::w;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DispatchMessageW, GetMessageW, RegisterClassW, TranslateMessage,
        MSG, WNDCLASSW, WINDOW_EX_STYLE, WS_OVERLAPPED,
    };

    if SESSION_LOCK_APP.set(app).is_err() {
        return; // 已启动过（理论上不会发生）
    }
    std::thread::spawn(|| unsafe {
        let Ok(hinstance) = GetModuleHandleW(None) else { return };
        let class_name = w!("ScrinovaSessionLockWnd");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(session_lock_wndproc),
            hInstance: hinstance.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        if RegisterClassW(&wc) == 0 {
            return;
        }
        // 隐藏的普通顶层窗口（不调 ShowWindow，永不可见，不进 Alt-Tab）
        let Ok(hwnd) = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            class_name,
            w!("ScrinovaSessionLock"),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinstance.into()),
            None,
        ) else {
            return;
        };
        // 注册本会话的锁定/解锁通知；失败则本线程空转消息循环，不影响主功能
        let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
        let mut msg = MSG::default();
        loop {
            let ret = GetMessageW(&mut msg, Some(HWND::default()), 0, 0);
            if ret.0 <= 0 {
                break; // 0 = WM_QUIT；-1 = 错误
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}

/// macOS 暂不做锁屏即锁（后续可监听 NSDistributedNotificationCenter 的
/// com.apple.screenIsLocked 通知实现等价功能）；
/// 空闲超时自动锁定仍然生效（前端计时 + vault_lock），基础安全性不受影响。
#[cfg(not(windows))]
fn spawn_session_lock_watcher(_app: tauri::AppHandle) {}

/// 显示并聚焦主窗口（托盘左键 / 菜单「显示」共用）
fn show_main<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    set_webview_suspended(app, false); // 先唤醒再显示
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    // 通知前端恢复轮询（验证码倒计时 / 锁屏倒计时等）
    let _ = app.emit("app-shown", ());
}

/// 按配置注册全局呼出快捷键（呼出 = 显示主窗 + 通知前端聚焦搜索）；空串 = 禁用。
/// 启动时按设置注册一次，设置保存后由 save_settings 重调。
pub fn apply_hotkey<R: tauri::Runtime>(app: &tauri::AppHandle<R>, hotkey: &str) {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let hk = hotkey.trim();
    if hk.is_empty() {
        return; // 显式禁用
    }
    match hk.parse::<Shortcut>() {
        Ok(sc) => {
            if let Err(e) = gs.register(sc) {
                eprintln!("注册全局快捷键失败({hk}): {e}");
            }
        }
        Err(e) => eprintln!("无效的全局快捷键({hk}): {e}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    enforce_single_instance();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    // 按下即呼出：显示主窗并通知前端聚焦搜索框
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        show_main(app);
                        let _ = app.emit("hotkey-summon", ());
                    }
                })
                .build(),
        )
        .setup(|app| {
            let dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("无法定位数据目录: {e}"))?;
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("无法创建数据目录: {e}"))?;
            // favicon 磁盘缓存目录（抓到的站点图标持久化，重启不必重新联网）
            favicon::init_cache_dir(&dir);
            let vault = Vault::open(&dir.join("vault.db"))
                .map_err(|e| format!("打开数据库失败: {e}"))?;
            // 启动自愈：若之前装过浏览器扩展宿主，按当前 exe 路径刷新清单与注册
            // （Windows=注册表；macOS=浏览器 NativeMessagingHosts 目录。
            //  exe 换目录/重装后不必手动重装；失败不影响启动）
            if let Some(ext_id) = vault.native_ext_id() {
                if let Some(host) = bridge::host_path() {
                    let _ = bridge::apply_native_host(Some(&ext_id), &dir, &host);
                }
            }
            app.manage(AppState(Mutex::new(vault)));

            // IPC 桥（浏览器扩展自动填充用，后台常驻；Windows 命名管道 / macOS UDS）
            bridge::spawn_bridge(app.handle().clone());

            // 锁屏即锁（Windows 会话锁定 → 统一锁定流程）
            spawn_session_lock_watcher(app.handle().clone());

            // 全局呼出快捷键（按已保存设置注册；失败仅打日志，不影响启动）
            {
                let hotkey = {
                    let state = app.state::<AppState>();
                    state
                        .0
                        .lock()
                        .ok()
                        .and_then(|v| v.get_settings().ok())
                        .map(|s| s.hotkey)
                        .unwrap_or_default()
                };
                apply_hotkey(app.handle(), &hotkey);
            }

            // ---------- 托盘常驻 ----------
            let show = MenuItem::with_id(app, "show", "显示 Scrinova", true, None::<&str>)?;
            let lock = MenuItem::with_id(app, "lock", "锁定保险库", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出 Scrinova", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &lock, &quit])?;

            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or("缺少应用图标")?;

            TrayIconBuilder::with_id("scrinova-tray")
                .icon(icon)
                .tooltip("Scrinova")
                .menu(&menu)
                // 左键点托盘 = 显示窗口；右键才弹菜单
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "lock" => {
                        // 唤醒 webview 以处理事件，再通知前端走统一锁定流程（含界面重置）
                        set_webview_suspended(app, false);
                        let _ = app.emit("tray-lock", ());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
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
        // 关闭窗口 = 隐藏到托盘（后台常驻），只有托盘菜单「退出」才真正结束进程；
        // 隐藏后延迟挂起 WebView2 释放内存（延迟避免和快速重开竞态）
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                let app = window.app_handle().clone();
                // 先通知前端停掉所有轮询（验证码倒计时 / TOTP IPC 等），再挂起 WebView2。
                // 顺序很重要：挂起后 JS 不再执行，事件只能等下次唤醒才被处理。
                let _ = app.emit("app-hidden", ());
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(800));
                    let visible = app
                        .get_webview_window("main")
                        .and_then(|w| w.is_visible().ok())
                        .unwrap_or(false);
                    if !visible {
                        set_webview_suspended(&app, true);
                        // 再等 Chromium 自己释放 renderer/GPU，然后修剪 browser 主进程工作集
                        std::thread::sleep(std::time::Duration::from_millis(2500));
                        trim_working_set_tree(&app);
                        // 之后每 90 秒修剪一次，压住「后台只涨不落」的工作集
                        spawn_background_trimmer(app);
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::vault_status,
            commands::vault_create,
            commands::vault_unlock,
            commands::vault_lock,
            commands::list_accounts,
            commands::get_account,
            commands::save_account,
            commands::delete_account,
            commands::restore_account,
            commands::purge_account,
            commands::clone_account,
            commands::reorder_accounts,
            commands::rename_tag,
            commands::delete_tag,
            commands::rename_app,
            commands::list_trash,
            commands::empty_trash,
            commands::verify_master_password,
            commands::change_master_password,
            commands::list_secrets,
            commands::get_secret,
            commands::save_secret,
            commands::delete_secret,
            commands::restore_secret,
            commands::purge_secret,
            commands::list_secret_trash,
            commands::empty_secret_trash,
            commands::search,
            commands::totp_now,
            commands::security_report,
            commands::fetch_favicon,
            commands::clear_favicon_cache,
            commands::get_autostart,
            commands::set_autostart,
            commands::pwned_check,
            commands::pwned_scan_all,
            commands::get_settings,
            commands::save_settings,
            commands::import_browser_csv,
            commands::install_native_host,
            commands::native_host_status,
            commands::export_vault,
            commands::export_extension_bundle,
            commands::set_desktop_pending_fill,
            commands::import_vault,
            commands::webdav_test,
            commands::webdav_upload,
            commands::webdav_download,
            commands::backup_status,
            commands::run_local_backup,
            commands::restore_local_backup,
            commands::share_create,
            commands::share_open,
            commands::save_text_file,
        ])
        .build(tauri::generate_context!())
        .expect("Scrinova 启动失败")
        .run(|_app, _event| {});
}
