use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct VaultStatus {
    pub initialized: bool,
    pub unlocked: bool,
}

// ---------- 账号 ----------

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct NamedUrl {
    pub label: String,
    pub url: String,
}

#[derive(Serialize)]
pub struct AccountListItem {
    pub id: String,
    pub title: String,
    pub username: String,
    pub favorite: bool,
    pub totp_enabled: bool,
    /// TOTP 周期秒数（列表剩秒倒计时徽章用；未启用 TOTP 时为 None）
    pub totp_period: Option<u64>,
    /// 开发账号：多地址 + 标签形态
    pub dev: bool,
    pub tags: Vec<String>,
    pub updated_at: i64,
    /// 首个地址（列表抓 favicon 用）
    pub url_hint: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct CustomField {
    pub k: String,
    pub v: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct PwHistoryItem {
    pub password: String,
    pub changed_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct AccountFull {
    pub id: Option<String>,
    pub title: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub urls: Vec<NamedUrl>,
    pub totp: Option<crate::totp::TotpParams>,
    pub notes: String,
    pub custom_fields: Vec<CustomField>,
    pub tags: Vec<String>,
    /// 开发账号：开启后表单提供多条地址与标签
    #[serde(default)]
    pub dev: bool,
    pub favorite: bool,
    #[serde(default)]
    pub clone_src: Option<String>,
    #[serde(default)]
    pub pw_history: Vec<PwHistoryItem>,
    #[serde(default)]
    pub updated_at: Option<i64>,
}

// ---------- 私密保险库 ----------

/// 机密条目字段：secret = 真时前端默认打码、复制走剪贴板自动清空
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct SecretField {
    pub k: String,
    pub v: String,
    #[serde(default)]
    pub secret: bool,
}

#[derive(Serialize)]
pub struct SecretListItem {
    pub id: String,
    pub title: String,
    pub category: String,
    /// 首个非敏感字段摘要（全部敏感时为空，前端只显示分类）
    pub subtitle: String,
    pub favorite: bool,
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct SecretFull {
    pub id: Option<String>,
    pub title: String,
    pub category: String,
    pub fields: Vec<SecretField>,
    pub notes: String,
    pub favorite: bool,
    #[serde(default)]
    pub updated_at: Option<i64>,
}

#[derive(Serialize)]
pub struct SecretTrashItem {
    pub id: String,
    pub title: String,
    pub category: String,
    pub deleted_at: i64,
}

// ---------- 回收站 / 搜索 / TOTP ----------

#[derive(Serialize)]
pub struct TrashItem {
    pub account_id: String,
    pub title: String,
    pub username: String,
    pub deleted_at: i64,
}

#[derive(Serialize)]
pub struct SearchHit {
    pub account_id: String,
    pub title: String,
    pub username: String,
    pub totp_enabled: bool,
    /// TOTP 周期秒数（搜索结果剩秒徽章用；未启用时为 None）
    pub totp_period: Option<u64>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// 端点列表投影（label+url，不含密码；MCP 侧用它区分客户端/服务端等入口）
    #[serde(default)]
    pub urls: Vec<NamedUrl>,
}

#[derive(Serialize)]
pub struct TotpNowResult {
    pub code: String,
    pub remaining: u64,
    /// 码过期时刻（Unix 秒）。AI 客户端跨多轮调用判断用绝对时间比相对秒数更稳
    #[serde(default)]
    pub expires_at: Option<i64>,
}

// ---------- 安全体检 ----------

#[derive(Serialize, Clone)]
pub struct SecurityItem {
    pub account_id: String,
    pub title: String,
    pub username: String,
    /// 附加信息：弱=强度描述；重复=共用账号数；长期未改=距今天数
    pub detail: String,
}

#[derive(Serialize)]
pub struct SecurityReport {
    pub total: i64,
    pub weak: Vec<SecurityItem>,
    pub reused: Vec<SecurityItem>,
    pub old: Vec<SecurityItem>,
    pub empty: Vec<SecurityItem>,
    /// 0-100 健康分
    pub score: i64,
}

// ---------- Native Messaging 宿主 ----------

#[derive(Serialize)]
pub struct NativeHostStatus {
    /// 注册表 + 清单 + host exe 全部就绪
    pub installed: bool,
    /// 已记住的扩展 ID
    pub ext_id: Option<String>,
    pub manifest_path: String,
    pub host_path: String,
    pub host_exists: bool,
    /// 清单里的路径与当前 scrinova-host.exe 一致
    pub manifest_ok: bool,
    /// 浏览器注册表已指向本清单
    pub registry_ok: bool,
}

// ---------- 设置 ----------

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Settings {
    /// 自动锁定分钟数；0 = 不自动锁定
    pub auto_lock_minutes: i64,
    /// 复制凭证后自动清空剪贴板
    pub clipboard_clear: bool,
    /// 剪贴板清空延迟（秒）
    pub clipboard_seconds: i64,
    /// light / dark / system
    pub theme: String,
    /// 联网抓取 favicon
    pub favicon: bool,
    // ---------- WebDAV 同步 ----------
    /// WebDAV 服务器地址，如 https://example.com/remote.php/dav/files/user/
    pub webdav_url: String,
    pub webdav_username: String,
    /// 运行时字段：get_settings 返回解密后的密码；不持久化到 settings meta，
    /// 由 save_settings 单独加密存储（webdav_remember 控制是否保留）
    pub webdav_password: String,
    /// 是否记住 WebDAV 密码（加密存储）
    pub webdav_remember: bool,
    /// 远端快照路径，如 Scrinova/vault-snapshot.json
    pub webdav_path: String,
    /// 自动上传快照
    pub webdav_auto_enabled: bool,
    /// 自动上传间隔（分钟）
    pub webdav_interval_min: i64,
    /// 启用 HIBP 泄露检查（联网，k-anonymity 隐私模型）
    pub hibp_enabled: bool,
    /// 私密保险库自动上锁分钟数；0 = 不自动上锁
    pub private_lock_minutes: i64,
    /// WebDAV 快照是否包含私密保险库（默认不含，避免机密自动上云）
    pub webdav_include_secrets: bool,
    /// 全局呼出快捷键（如 Ctrl+Shift+K）；空 = 禁用
    pub hotkey: String,
    /// 自动检查更新：启动后及每 8 小时联网检查，发现新版本仅提示（不自动下载）
    pub auto_update_check: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            auto_lock_minutes: 5,
            clipboard_clear: true,
            clipboard_seconds: 30,
            theme: "system".into(),
            favicon: true,
            webdav_url: String::new(),
            webdav_username: String::new(),
            webdav_password: String::new(),
            webdav_remember: false,
            webdav_path: "Scrinova/vault-snapshot.json".into(),
            webdav_auto_enabled: false,
            webdav_interval_min: 30,
            hibp_enabled: false,
            private_lock_minutes: 10,
            webdav_include_secrets: false,
            hotkey: "Ctrl+Shift+K".into(),
            auto_update_check: true,
        }
    }
}

/// 单份本地备份快照信息
#[derive(Serialize)]
pub struct BackupEntry {
    /// 备份文件名（vault-<毫秒时间戳>.db）
    pub name: String,
    /// 备份时间（毫秒时间戳）
    pub created_at: i64,
    /// 文件大小（字节）
    pub size_bytes: u64,
}

/// 同步 / 备份状态（侧栏状态指示用）
#[derive(Serialize)]
pub struct BackupStatus {
    /// 上次 WebDAV 同步成功时间（毫秒时间戳；0 = 从未）
    pub last_sync_at: i64,
    /// 上次本地备份时间（毫秒时间戳；0 = 从未）
    pub last_backup_at: i64,
    /// 备份目录绝对路径
    pub backup_dir: String,
    /// 现有备份份数
    pub backup_count: usize,
    /// 各份备份明细（新 → 旧）
    pub backups: Vec<BackupEntry>,
}
