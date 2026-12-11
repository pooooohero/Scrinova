use crate::dto::*;
use crate::share;
use crate::vault::Vault;
use crate::AppState;
use tauri::{Manager, State};

fn with_vault<R>(
    state: &State<AppState>,
    f: impl FnOnce(&mut Vault) -> Result<R, String>,
) -> Result<R, String> {
    let mut guard = state.0.lock().map_err(|_| "应用状态锁已失效".to_string())?;
    f(&mut guard)
}

#[tauri::command]
pub async fn vault_status(state: State<'_, AppState>) -> Result<VaultStatus, String> {
    with_vault(&state, |v| Ok(v.status()))
}

#[tauri::command]
pub async fn vault_create(state: State<'_, AppState>, password: String) -> Result<(), String> {
    with_vault(&state, |v| v.create(&password))
}

#[tauri::command]
pub async fn vault_unlock(state: State<'_, AppState>, password: String) -> Result<(), String> {
    with_vault(&state, |v| v.unlock(&password))
}

#[tauri::command]
pub async fn vault_lock(state: State<'_, AppState>) -> Result<(), String> {
    with_vault(&state, |v| {
        v.lock();
        Ok(())
    })
}

// ---------- 账号 ----------

#[tauri::command]
pub async fn list_accounts(state: State<'_, AppState>) -> Result<Vec<AccountListItem>, String> {
    with_vault(&state, |v| v.list_accounts())
}

#[tauri::command]
pub async fn get_account(state: State<'_, AppState>, id: String) -> Result<AccountFull, String> {
    with_vault(&state, |v| v.get_account(&id))
}

#[tauri::command]
pub async fn save_account(state: State<'_, AppState>, account: AccountFull) -> Result<AccountListItem, String> {
    with_vault(&state, |v| v.save_account(&account))
}

#[tauri::command]
pub async fn delete_account(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_vault(&state, |v| v.delete_account(&id))
}

#[tauri::command]
pub async fn restore_account(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_vault(&state, |v| v.restore_account(&id))
}

#[tauri::command]
pub async fn purge_account(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_vault(&state, |v| v.purge_account(&id))
}

#[tauri::command]
pub async fn clone_account(state: State<'_, AppState>, id: String) -> Result<AccountListItem, String> {
    with_vault(&state, |v| v.clone_account(&id))
}

/// 手动排序：按传入 id 顺序持久化 sort_order
#[tauri::command]
pub async fn reorder_accounts(state: State<'_, AppState>, ids: Vec<String>) -> Result<(), String> {
    with_vault(&state, |v| v.reorder_accounts(&ids))
}

// ---------- 批量改名（侧栏右键菜单用） ----------

/// 标签改名：所有账号里 from 换成 to，返回受影响账号数
#[tauri::command]
pub async fn rename_tag(state: State<'_, AppState>, from: String, to: String) -> Result<usize, String> {
    with_vault(&state, |v| v.rename_tag(&from, &to))
}

/// 删除标签：从所有账号移除，返回受影响账号数
#[tauri::command]
pub async fn delete_tag(state: State<'_, AppState>, tag: String) -> Result<usize, String> {
    with_vault(&state, |v| v.delete_tag(&tag))
}

/// 应用改名：改该应用下所有账号的标题，返回受影响账号数
#[tauri::command]
pub async fn rename_app(state: State<'_, AppState>, from: String, to: String) -> Result<usize, String> {
    with_vault(&state, |v| v.rename_app(&from, &to))
}

// ---------- 私密保险库 ----------

/// 解锁门：仅校验主密码（成功后门态由前端会话持有）
#[tauri::command]
pub async fn verify_master_password(state: State<'_, AppState>, password: String) -> Result<(), String> {
    with_vault(&state, |v| v.verify_master_password(&password))
}

/// 修改主密码：校验旧密码后重包 DEK，保险库保持解锁状态
#[tauri::command]
pub async fn change_master_password(
    state: State<'_, AppState>,
    old_password: String,
    new_password: String,
) -> Result<(), String> {
    with_vault(&state, |v| v.change_master_password(&old_password, &new_password))
}

#[tauri::command]
pub async fn list_secrets(state: State<'_, AppState>) -> Result<Vec<SecretListItem>, String> {
    with_vault(&state, |v| v.list_secrets())
}

#[tauri::command]
pub async fn get_secret(state: State<'_, AppState>, id: String) -> Result<SecretFull, String> {
    with_vault(&state, |v| v.get_secret(&id))
}

#[tauri::command]
pub async fn save_secret(state: State<'_, AppState>, secret: SecretFull) -> Result<SecretListItem, String> {
    with_vault(&state, |v| v.save_secret(&secret))
}

#[tauri::command]
pub async fn delete_secret(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_vault(&state, |v| v.delete_secret(&id))
}

#[tauri::command]
pub async fn restore_secret(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_vault(&state, |v| v.restore_secret(&id))
}

#[tauri::command]
pub async fn purge_secret(state: State<'_, AppState>, id: String) -> Result<(), String> {
    with_vault(&state, |v| v.purge_secret(&id))
}

#[tauri::command]
pub async fn list_secret_trash(state: State<'_, AppState>) -> Result<Vec<SecretTrashItem>, String> {
    with_vault(&state, |v| v.list_secret_trash())
}

#[tauri::command]
pub async fn empty_secret_trash(state: State<'_, AppState>) -> Result<(), String> {
    with_vault(&state, |v| v.empty_secret_trash())
}

// ---------- 回收站 ----------

#[tauri::command]
pub async fn list_trash(state: State<'_, AppState>) -> Result<Vec<TrashItem>, String> {
    with_vault(&state, |v| v.list_trash())
}

#[tauri::command]
pub async fn empty_trash(state: State<'_, AppState>) -> Result<(), String> {
    with_vault(&state, |v| v.empty_trash())
}

// ---------- 搜索 / TOTP ----------

#[tauri::command]
pub async fn search(state: State<'_, AppState>, query: String) -> Result<Vec<SearchHit>, String> {
    with_vault(&state, |v| v.search(&query))
}

#[tauri::command]
pub async fn totp_now(state: State<'_, AppState>, account_id: String) -> Result<TotpNowResult, String> {
    with_vault(&state, |v| v.totp_now(&account_id))
}

// ---------- Native Messaging 宿主安装 ----------

/// 安装/更新 Native Messaging 宿主：写清单并注册到 Chrome/Edge（平台各论），并记住扩展 ID。
#[tauri::command]
pub async fn install_native_host(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    extension_id: Option<String>,
) -> Result<String, String> {
    let host = crate::bridge::host_path().ok_or_else(|| {
        "未找到 scrinova-host 宿主程序（Windows：应与 scrinova.exe 同目录；macOS：.app 的 Contents/Resources/ 下）".to_string()
    })?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录: {e}"))?;
    let id = extension_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if let Some(ref id) = id {
        with_vault(&state, |v| v.set_native_ext_id(id))?;
    }
    crate::bridge::apply_native_host(id.as_deref(), &dir, &host)
}

/// 查询宿主安装状态（供设置界面显示「已安装 / 未安装」）
#[tauri::command]
pub async fn native_host_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<NativeHostStatus, String> {
    // 找不到宿主时也要能报状态：退回主程序同目录的预期路径（host_exists = false）
    let expected = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .with_file_name(if cfg!(windows) { "scrinova-host.exe" } else { "scrinova-host" });
    let host = crate::bridge::host_path().unwrap_or(expected);
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录: {e}"))?;
    let (installed, manifest_path, manifest_ok, registry_ok, host_exists) =
        crate::bridge::host_status(&dir, &host);
    let mut ext_id = with_vault(&state, |v| Ok(v.native_ext_id()))?;
    // 兼容旧版本装过但没记住 ID 的情况：从既有清单的 allowed_origins 回填
    if ext_id.is_none() {
        if let Ok(txt) = std::fs::read_to_string(&manifest_path) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                if let Some(origin) = v["allowed_origins"].as_array().and_then(|a| a.first()) {
                    if let Some(rest) = origin.as_str().and_then(|s| s.strip_prefix("chrome-extension://")) {
                        let id = rest.trim_end_matches('/').to_string();
                        if !id.is_empty() {
                            let _ = with_vault(&state, |v| v.set_native_ext_id(&id));
                            ext_id = Some(id);
                        }
                    }
                }
            }
        }
    }
    Ok(NativeHostStatus {
        installed,
        ext_id,
        manifest_path,
        host_path: host.to_string_lossy().to_string(),
        host_exists,
        manifest_ok,
        registry_ok,
    })
}

// ---------- 开机自启（Windows：HKCU Run / macOS：launchd LaunchAgent） ----------

#[cfg(windows)]
const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_VALUE: &str = "Scrinova";

#[cfg(windows)]
fn reg_set_string(subkey: &str, name: &str, value: &str) -> Result<(), String> {
    use windows::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
    use windows::core::HSTRING;
    let data: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = unsafe { std::slice::from_raw_parts(data.as_ptr() as *const u8, data.len() * 2) };
    let r = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(subkey),
            &HSTRING::from(name),
            REG_SZ.0,
            Some(bytes.as_ptr() as *const _),
            bytes.len() as u32,
        )
    };
    if r.0 != 0 {
        return Err(format!("注册表写入失败（错误码 {}）", r.0));
    }
    Ok(())
}

#[cfg(windows)]
fn reg_delete_value(subkey: &str, name: &str) -> Result<(), String> {
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegDeleteValueW, KEY_ALL_ACCESS, HKEY_CURRENT_USER,
    };
    use windows::core::HSTRING;
    let mut hkey = Default::default();
    let ok = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(subkey),
            None,
            KEY_ALL_ACCESS,
            &mut hkey,
        )
    };
    if ok.0 != 0 {
        return Ok(()); // 键不存在视为已删除
    }
    let r = unsafe { RegDeleteValueW(hkey, &HSTRING::from(name)) };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    let _ = r;
    Ok(())
}

#[cfg(windows)]
fn reg_get_string(subkey: &str, name: &str) -> Option<String> {
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, KEY_READ, HKEY_CURRENT_USER, REG_SZ,
    };
    use windows::core::HSTRING;
    let mut hkey = Default::default();
    let ok = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            &HSTRING::from(subkey),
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
            &HSTRING::from(name),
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

#[tauri::command]
pub async fn get_autostart() -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let out = {
        let want = format!("\"{}\"", exe.to_string_lossy());
        reg_get_string(RUN_SUBKEY, RUN_VALUE).map(|v| v.eq_ignore_ascii_case(&want)).unwrap_or(false)
    };
    #[cfg(unix)]
    let out = autostart_unix::get(&exe);
    Ok(out)
}

#[tauri::command]
pub async fn set_autostart(enabled: bool) -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let out = if enabled {
        reg_set_string(RUN_SUBKEY, RUN_VALUE, &format!("\"{}\"", exe.to_string_lossy()))
    } else {
        reg_delete_value(RUN_SUBKEY, RUN_VALUE)
    };
    #[cfg(unix)]
    let out = autostart_unix::set(enabled, &exe);
    out?;
    get_autostart().await
}

/// macOS 开机自启：~/Library/LaunchAgents/com.scrinova.app.plist（launchd）。
/// 登录时 launchd 自动扫描 LaunchAgents 目录并按 RunAtLoad 启动，无需 launchctl。
#[cfg(unix)]
mod autostart_unix {
    fn plist_path() -> Option<std::path::PathBuf> {
        std::env::var_os("HOME").map(|h| {
            std::path::Path::new(&h)
                .join("Library/LaunchAgents")
                .join("com.scrinova.app.plist")
        })
    }

    fn xml_escape(s: &str) -> String {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    }

    /// 自启是否已启用：plist 存在且 ProgramArguments 指向当前可执行文件
    pub(super) fn get(exe: &std::path::Path) -> bool {
        let Some(path) = plist_path() else {
            return false;
        };
        let Ok(txt) = std::fs::read_to_string(path) else {
            return false;
        };
        // 只需判断 <string>exe路径</string> 是否出现在 plist 里
        // （Label 固定为 com.scrinova.app，目录本身就是命名空间）
        txt.contains(&format!("<string>{}</string>", xml_escape(&exe.to_string_lossy())))
    }

    pub(super) fn set(enabled: bool, exe: &std::path::Path) -> Result<(), String> {
        let Some(path) = plist_path() else {
            return Err("无法定位用户主目录（$HOME）".to_string());
        };
        if !enabled {
            // 不存在视为已禁用
            let _ = std::fs::remove_file(&path);
            return Ok(());
        }
        let dir = path.parent().ok_or("LaunchAgents 路径异常")?;
        std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {e}"))?;
        let xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
             <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
             <plist version=\"1.0\">\n\
             <dict>\n\
             \t<key>Label</key>\n\
             \t<string>com.scrinova.app</string>\n\
             \t<key>ProgramArguments</key>\n\
             \t<array>\n\
             \t\t<string>{exe}</string>\n\
             \t</array>\n\
             \t<key>RunAtLoad</key>\n\
             \t<true/>\n\
             </dict>\n\
             </plist>\n",
            exe = xml_escape(&exe.to_string_lossy())
        );
        std::fs::write(&path, xml).map_err(|e| format!("写入自启配置失败: {e}"))?;
        Ok(())
    }
}
// ---------- 安全体检 ----------

#[tauri::command]
pub async fn security_report(state: State<'_, AppState>) -> Result<SecurityReport, String> {
    with_vault(&state, |v| v.security_report())
}

/// 联网抓取站点图标，返回 data URL（无图标时返回 null）。
/// 走 spawn_blocking：抓取可能耗时数秒，不占用异步执行器线程。
#[tauri::command]
pub async fn fetch_favicon(url: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::favicon::fetch(&url))
        .await
        .map_err(|e| format!("抓取图标失败: {e}"))?
}

/// 清除图标缓存（内存 + 磁盘），返回清除的条目数
#[tauri::command]
pub async fn clear_favicon_cache() -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(crate::favicon::clear_cache)
        .await
        .map_err(|e| format!("清除失败: {e}"))?
}

/// HIBP 单密码检查（详情页用）
#[tauri::command]
pub async fn pwned_check(password: String) -> Result<u64, String> {
    crate::pwned::check_password(&password)
}

/// HIBP 全库扫描；返回 [(account_id, 泄露次数)]
#[tauri::command]
pub async fn pwned_scan_all(state: State<'_, AppState>) -> Result<Vec<(String, u64)>, String> {
    with_vault(&state, |v| v.pwned_scan())
}

// ---------- 设置 ----------

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    with_vault(&state, |v| v.get_settings())
}

#[tauri::command]
pub async fn save_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<(), String> {
    with_vault(&state, |v| v.save_settings(&settings))?;
    // 快捷键可能被修改：按新配置重注册（失败仅记录，不打断保存）
    crate::apply_hotkey(&app, &settings.hotkey);
    Ok(())
}

// ---------- 导出 / 导入 ----------

/// 浏览器 CSV 导入（Chrome/Edge/Firefox 导出），返回导入条数
#[tauri::command]
pub async fn import_browser_csv(
    state: State<'_, AppState>,
    path: String,
) -> Result<u64, String> {
    with_vault(&state, |v| v.import_browser_csv(&path))
}

#[tauri::command]
pub async fn export_vault(
    state: State<'_, AppState>,
    path: String,
    password: Option<String>,
    include_secrets: bool,
) -> Result<(), String> {
    with_vault(&state, |v| v.export(&path, password, include_secrets))
}

/// 导出「扩展导入包」（scrinova-ext v1 JSON）：供独立版扩展设置 → 数据 → 导入
#[tauri::command]
pub async fn export_extension_bundle(
    state: State<'_, AppState>,
    path: String,
    password: String,
) -> Result<u32, String> {
    with_vault(&state, |v| v.export_extension_bundle(&path, &password))
}

/// 「打开并填充」交接：记录账号（120s 内扩展首次匹配即只返回该账号并消费）
#[tauri::command]
pub fn set_desktop_pending_fill(account_id: String) {
    crate::bridge::set_desktop_pending_fill(account_id)
}

#[tauri::command]
pub async fn import_vault(
    state: State<'_, AppState>,
    path: String,
    password: String,
) -> Result<(), String> {
    with_vault(&state, |v| v.import(&path, &password))
}

// ---------- WebDAV 同步 ----------

/// 测试 WebDAV 连接（保存前用，密码不入库）
#[tauri::command]
pub async fn webdav_test(
    url: String,
    username: String,
    password: String,
) -> Result<(), String> {
    crate::webdav::test_connection(&url, &username, &password)
}

/// 上传加密快照到 WebDAV（用已保存的设置；需已解锁）。
/// 快照默认不含私密保险库（webdav_include_secrets 控制），避免机密自动上云。
#[tauri::command]
pub async fn webdav_upload(state: State<'_, AppState>) -> Result<String, String> {
    let (settings, bytes, pw) = with_vault(&state, |v| {
        let s = v.get_settings()?;
        let pw = v.webdav_password()?;
        let bytes = v.export_bytes(None, s.webdav_include_secrets)?;
        Ok((s, bytes, pw))
    })?;
    crate::webdav::upload(
        &settings.webdav_url,
        &settings.webdav_username,
        &pw,
        &settings.webdav_path,
        &bytes,
    )?;
    // 记录同步成功时间（侧栏状态指示用）
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let _ = with_vault(&state, |v| v.set_meta_str("last_sync_at", &now.to_string()));
    Ok(settings.webdav_path)
}

/// 从 WebDAV 下载快照并覆盖本地库（password = 主密码，用于解密快照）
#[tauri::command]
pub async fn webdav_download(
    state: State<'_, AppState>,
    password: String,
) -> Result<(), String> {
    let (settings, pw) = with_vault(&state, |v| {
        let s = v.get_settings()?;
        let pw = v.webdav_password()?;
        Ok((s, pw))
    })?;
    let bytes = crate::webdav::download(
        &settings.webdav_url,
        &settings.webdav_username,
        &pw,
        &settings.webdav_path,
    )?;
    with_vault(&state, |v| v.import_bytes(&bytes, &password))?;
    // 下载也算一次成功同步
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let _ = with_vault(&state, |v| v.set_meta_str("last_sync_at", &now.to_string()));
    Ok(())
}

/// 检查更新：与 GitHub Releases 最新版本比较（仓库未配置时返回提示，不报错）。
/// 私有仓库：已配置 GitHub Token 时随请求携带（库锁定时视为未配置）。
/// 网络请求走 spawn_blocking，不占用异步执行器线程。
#[tauri::command]
pub async fn check_update(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<crate::update::UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    let token = with_vault(&state, |v| v.github_token()).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || Ok(crate::update::check(&current, &token)))
        .await
        .map_err(|e| format!("任务中断: {e}"))?
}

/// 保存 GitHub Token（私有仓库检查更新用，DEK 加密存储）；传空串清除
#[tauri::command]
pub async fn set_github_token(state: State<'_, AppState>, token: String) -> Result<(), String> {
    with_vault(&state, |v| v.set_github_token(token.trim()))
}

// ---------- 账号分享（scrinova-share v1，纯函数无状态） ----------

/// 生成分享载荷：口令/载荷/指纹一并返回；口令只展示一次，由前端负责提示
#[tauri::command]
pub async fn share_create(
    account: AccountFull,
    options: share::ShareOptions,
    expires_hint: Option<String>,
) -> Result<share::ShareDraft, String> {
    share::create(&account, &options, expires_hint)
}

/// 解析分享载荷：口令错误 / 载荷被篡改都会在 GCM 认证处失败
#[tauri::command]
pub async fn share_open(payload: String, passphrase: String) -> Result<share::ShareOpened, String> {
    share::open(&payload, &passphrase)
}

/// 前端生成的自解密 HTML 落盘（路径来自系统保存对话框）
#[tauri::command]
pub async fn save_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content.as_bytes()).map_err(|e| format!("写入失败: {e}"))
}

// ---------- 本地滚动备份 ----------

/// 保留的备份份数
const BACKUP_KEEP: usize = 5;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 执行一次本地备份：VACUUM INTO 一致性快照 + 记录时间 + 滚动清理。
/// 仅供设置页手动「立即备份」触发（原退出自动备份已移除）。
pub fn do_local_backup(app: &tauri::AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录: {e}"))?;
    let bdir = dir.join("backup");
    std::fs::create_dir_all(&bdir).map_err(|e| e.to_string())?;
    let dest = bdir.join(format!("vault-{}.db", now_ms()));
    {
        let state = app.state::<AppState>();
        with_vault(&state, |v| v.backup_to(&dest))?;
        with_vault(&state, |v| {
            v.set_meta_str("last_backup_at", &now_ms().to_string())
        })?;
    }
    // 滚动清理：文件名含毫秒时间戳（等长定宽），按文件名排序即按时间排序
    let mut snaps: Vec<std::path::PathBuf> = std::fs::read_dir(&bdir)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("vault-") && n.ends_with(".db"))
                .unwrap_or(false)
        })
        .collect();
    snaps.sort();
    while snaps.len() > BACKUP_KEEP {
        let oldest = snaps.remove(0);
        let _ = std::fs::remove_file(oldest);
    }
    Ok(())
}

#[tauri::command]
pub async fn run_local_backup(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || do_local_backup(&app))
        .await
        .map_err(|e| format!("任务中断: {e}"))?
}

/// 校验备份文件名并解析毫秒时间戳（vault-<纯数字>.db，防路径穿越）
fn parse_backup_name(name: &str) -> Result<i64, String> {
    let stem = name
        .strip_prefix("vault-")
        .and_then(|s| s.strip_suffix(".db"))
        .ok_or_else(|| "非法的备份文件名".to_string())?;
    if stem.is_empty() || !stem.bytes().all(|b| b.is_ascii_digit()) {
        return Err("非法的备份文件名".into());
    }
    stem.parse::<i64>().map_err(|_| "非法的备份文件名".into())
}

/// 侧栏状态指示用的同步/备份概况
#[tauri::command]
pub async fn backup_status(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<BackupStatus, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录: {e}"))?;
    let bdir = dir.join("backup");
    let (last_sync_at, last_backup_at) = with_vault(&state, |v| {
        let s = v.get_meta_str("last_sync_at")?;
        let b = v.get_meta_str("last_backup_at")?;
        Ok((
            s.and_then(|x| x.parse::<i64>().ok()).unwrap_or(0),
            b.and_then(|x| x.parse::<i64>().ok()).unwrap_or(0),
        ))
    })?;
    // 收集快照明细（新 → 旧；文件名定宽毫秒时间戳，按名倒序即按时间倒序）
    let mut backups: Vec<BackupEntry> = std::fs::read_dir(&bdir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if parse_backup_name(&name).is_err() {
                        return None;
                    }
                    let size_bytes = e.metadata().ok()?.len();
                    Some(BackupEntry {
                        created_at: parse_backup_name(&name).ok()?,
                        name,
                        size_bytes,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    backups.sort_by(|a, b| b.name.cmp(&a.name));
    let backup_count = backups.len();
    Ok(BackupStatus {
        last_sync_at,
        last_backup_at,
        backup_dir: bdir.to_string_lossy().into_owned(),
        backup_count,
        backups,
    })
}

/// 从本地备份恢复：用选定快照整体覆盖主库后重开连接。
/// 要求保险库处于锁定态（避免覆盖一个持有打开连接/WAL 的活跃库）。
#[tauri::command]
pub async fn restore_local_backup(app: tauri::AppHandle, file_name: String) -> Result<(), String> {
    parse_backup_name(&file_name)?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法定位数据目录: {e}"))?;
        let src = dir.join("backup").join(&file_name);
        if !src.is_file() {
            return Err("备份文件不存在".into());
        }
        let dst = dir.join("vault.db");
        let state = app.state::<AppState>();
        let mut guard = state.0.lock().map_err(|_| "应用状态锁已失效".to_string())?;
        if guard.status().unlocked {
            return Err("恢复前请先锁定保险库".into());
        }
        // 换掉当前连接（释放文件句柄与 WAL 锁），用内存库占位
        let placeholder = Vault::open(std::path::Path::new(":memory:"))?;
        drop(std::mem::replace(&mut *guard, placeholder));
        // 清掉可能残留的 WAL 侧文件，避免与覆盖后的主库错配
        let _ = std::fs::remove_file(dir.join("vault.db-wal"));
        let _ = std::fs::remove_file(dir.join("vault.db-shm"));
        // 主库先挪开做兜底，拷贝或重开失败时还原回去
        let bak = dir.join("vault.db.restore-bak");
        let had_old = dst.exists();
        if had_old {
            std::fs::rename(&dst, &bak).map_err(|e| format!("无法挪开当前主库: {e}"))?;
        }
        let reopen = |g: &mut Vault, path: &std::path::Path| -> Result<(), String> {
            *g = Vault::open(path)?;
            Ok(())
        };
        match std::fs::copy(&src, &dst) {
            Ok(_) => match reopen(&mut guard, &dst) {
                Ok(()) => {
                    let _ = std::fs::remove_file(&bak);
                    Ok(())
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&dst);
                    if had_old {
                        let _ = std::fs::rename(&bak, &dst);
                    }
                    let _ = reopen(&mut guard, &dst);
                    Err(format!("恢复失败（已还原当前主库）: {e}"))
                }
            },
            Err(e) => {
                if had_old {
                    let _ = std::fs::rename(&bak, &dst);
                }
                let _ = reopen(&mut guard, &dst);
                Err(format!("恢复失败: {e}"))
            }
        }
    })
    .await
    .map_err(|e| format!("任务中断: {e}"))?
}
