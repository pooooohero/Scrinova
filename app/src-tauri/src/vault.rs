use crate::crypto::{self, KdfParams, KEY_LEN};
use crate::dto::*;
use crate::totp::{self, TotpParams};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use zeroize::Zeroize;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

/// v2 结构：分组 → 账号（多命名地址 + 标签）。
/// 旧表 folders / endpoints / entries 迁移后保留在库中不删除（零丢失、可回滚），
/// 新代码不再读取它们。
const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id                TEXT PRIMARY KEY,
  title_enc         BLOB NOT NULL,
  username_enc      BLOB,
  password_enc      BLOB,
  totp_enc          BLOB,
  urls_enc          BLOB,
  tags_enc          BLOB,
  notes_enc         BLOB,
  custom_fields_enc BLOB,
  dev               INTEGER NOT NULL DEFAULT 0,
  favorite          INTEGER NOT NULL DEFAULT 0,
  pw_history_enc    BLOB,
  clone_src         TEXT,
  -- 手动排序位：按列表顺序 1..N；0 = 未排序（老数据，回退按 created_at）
  sort_order        INTEGER NOT NULL DEFAULT 0,
  is_deleted        INTEGER NOT NULL DEFAULT 0,
  deleted_at        INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_deleted ON accounts(is_deleted);
CREATE TABLE IF NOT EXISTS secrets (
  id            TEXT PRIMARY KEY,
  title_enc     BLOB NOT NULL,
  category_enc  BLOB,
  fields_enc    BLOB,
  notes_enc     BLOB,
  favorite      INTEGER NOT NULL DEFAULT 0,
  is_deleted    INTEGER NOT NULL DEFAULT 0,
  deleted_at    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_secrets_deleted ON secrets(is_deleted);
"#;

struct RawAccountListItem {
    id: String,
    title_enc: Vec<u8>,
    username_enc: Option<Vec<u8>>,
    favorite: i64,
    dev: i64,
    totp_enabled: i64,
    tags_enc: Option<Vec<u8>>,
    updated_at: i64,
    urls_enc: Option<Vec<u8>>,
    totp_enc: Option<Vec<u8>>,
}

// ---------- 导出文件 ----------

#[derive(Serialize, Deserialize)]
struct VaultFile {
    format: String,
    version: u32,
    kdf: KdfParams,
    wrapped_dek: String,
    #[serde(default)]
    groups: Vec<GroupRow>,
    #[serde(default)]
    accounts: Vec<AccountRow>,
    // v1 备份兼容字段（导入时读取）
    #[serde(default)]
    folders: Vec<V1FolderRow>,
    #[serde(default)]
    endpoints: Vec<V1EndpointRow>,
    #[serde(default)]
    entries: Vec<V1EntryRow>,
    // v3：私密保险库条目（旧版本快照无此字段，导入时按空处理）
    #[serde(default)]
    secrets: Vec<SecretRow>,
}

#[derive(Serialize, Deserialize)]
struct GroupRow {
    id: String,
    name_enc: String,
    favicon: Option<String>,
    color: i64,
    order_index: i64,
    is_deleted: i64,
    deleted_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
struct AccountRow {
    id: String,
    /// 旧版导出兼容：读取时用于把分组名折叠为标签；新导出不再写该字段
    #[serde(default)]
    group_id: String,
    title_enc: String,
    username_enc: Option<String>,
    password_enc: Option<String>,
    totp_enc: Option<String>,
    urls_enc: Option<String>,
    tags_enc: Option<String>,
    notes_enc: Option<String>,
    custom_fields_enc: Option<String>,
    #[serde(default)]
    dev: i64,
    favorite: i64,
    pw_history_enc: Option<String>,
    clone_src: Option<String>,
    is_deleted: i64,
    deleted_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
struct SecretRow {
    id: String,
    title_enc: String,
    category_enc: Option<String>,
    fields_enc: Option<String>,
    notes_enc: Option<String>,
    favorite: i64,
    is_deleted: i64,
    deleted_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
struct V1FolderRow {
    id: String,
    #[serde(default)]
    parent_id: Option<String>,
    name_enc: String,
    order_index: i64,
}

#[derive(Serialize, Deserialize)]
struct V1EndpointRow {
    id: String,
    #[serde(default)]
    folder_id: Option<String>,
    name_enc: String,
    #[serde(default)]
    url_enc: String,
    #[serde(default)]
    favicon: Option<String>,
    color: i64,
    order_index: i64,
    is_deleted: i64,
    deleted_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Serialize, Deserialize)]
struct V1EntryRow {
    id: String,
    endpoint_id: String,
    title_enc: String,
    username_enc: Option<String>,
    password_enc: Option<String>,
    url_enc: Option<String>,
    totp_enc: Option<String>,
    notes_enc: Option<String>,
    custom_fields_enc: Option<String>,
    tags_enc: Option<String>,
    favorite: i64,
    pw_history_enc: Option<String>,
    #[serde(default)]
    clone_src: Option<String>,
    is_deleted: i64,
    deleted_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

fn hex_encode(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn hex_decode(s: &str) -> Result<Vec<u8>, String> {
    if s.len() % 2 != 0 {
        return Err("十六进制长度非法".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| "十六进制解码失败".to_string()))
        .collect()
}

/// 引号感知的 CSV 解析（支持字段内逗号、换行、"" 转义）
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                '"' => in_quotes = true,
                ',' => {
                    row.push(std::mem::take(&mut field));
                }
                '\r' => {}
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    rows.push(std::mem::take(&mut row));
                }
                _ => field.push(c),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// 从 URL 提取主机名（失败返回 None）
fn host_of(url: &str) -> Option<String> {
    let with_scheme = if url.starts_with("http") {
        url.to_string()
    } else {
        format!("https://{url}")
    };
    let after_scheme = with_scheme.split_once("://")?.1;
    let host = after_scheme.split('/').next()?;
    let host = host.split('@').next_back().unwrap_or(host);
    let host = host.split(':').next()?;
    if host.is_empty() {
        None
    } else {
        Some(host.to_string())
    }
}

pub struct Vault {
    conn: Connection,
    dek: Option<[u8; KEY_LEN]>,
}

impl Vault {
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        Ok(Vault { conn, dek: None })
    }

    fn dek(&self) -> Result<[u8; KEY_LEN], String> {
        self.dek.ok_or_else(|| "保险库未解锁".to_string())
    }

    fn get_meta(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let mut stmt = self.conn.prepare("SELECT value FROM meta WHERE key = ?1").map_err(|e| e.to_string())?;
        match stmt.query_row(params![key], |r| r.get::<_, Vec<u8>>(0)) {
            Ok(v) => Ok(Some(v)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn set_meta(&self, key: &str, value: &[u8]) -> Result<(), String> {
        self.conn
            .execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)", params![key, value])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn seal_str(&self, s: &str) -> Result<Vec<u8>, String> {
        crypto::seal(&self.dek()?, s.as_bytes())
    }

    fn unseal_str(&self, blob: &[u8]) -> Result<String, String> {
        String::from_utf8(crypto::unseal(&self.dek()?, blob)?)
            .map_err(|_| "解密结果不是 UTF-8 文本".into())
    }

    fn seal_opt_str(&self, s: &Option<String>) -> Result<Option<Vec<u8>>, String> {
        match s {
            None => Ok(None),
            Some(v) => Ok(Some(self.seal_str(v)?)),
        }
    }

    fn unseal_opt_str(&self, blob: &Option<Vec<u8>>) -> Result<Option<String>, String> {
        match blob {
            None => Ok(None),
            Some(b) => Ok(Some(self.unseal_str(b)?)),
        }
    }

    fn seal_json<T: Serialize>(&self, v: &T) -> Result<Vec<u8>, String> {
        let json = serde_json::to_vec(v).map_err(|e| e.to_string())?;
        crypto::seal(&self.dek()?, &json)
    }

    fn unseal_json<T: for<'de> Deserialize<'de>>(&self, blob: &[u8]) -> Result<T, String> {
        let plain = crypto::unseal(&self.dek()?, blob)?;
        serde_json::from_slice(&plain).map_err(|_| "结构化字段解密失败".into())
    }

    pub fn status(&self) -> VaultStatus {
        let initialized = matches!(self.get_meta("wrapped_dek"), Ok(Some(_)));
        VaultStatus { initialized, unlocked: self.dek.is_some() }
    }

    /// 浏览器扩展 ID（明文 meta，非敏感；锁定时也可读取，供启动时自愈宿主注册）
    pub fn native_ext_id(&self) -> Option<String> {
        self.get_meta("native_ext")
            .ok()
            .flatten()
            .and_then(|b| String::from_utf8(b).ok())
            .filter(|s| !s.trim().is_empty())
    }

    pub fn set_native_ext_id(&self, id: &str) -> Result<(), String> {
        self.set_meta("native_ext", id.trim().as_bytes())
    }

    pub fn create(&mut self, password: &str) -> Result<(), String> {
        if matches!(self.get_meta("wrapped_dek"), Ok(Some(_))) {
            return Err("保险库已初始化，请直接解锁".into());
        }
        let kdf = KdfParams::generate();
        let kek = crypto::derive_kek(password, &kdf)?;
        let dek = crypto::random_key();
        let wrapped = crypto::seal(&kek, &dek)?;
        self.set_meta("format_version", b"2")?;
        self.set_meta("kdf", &serde_json::to_vec(&kdf).map_err(|e| e.to_string())?)?;
        self.set_meta("wrapped_dek", &wrapped)?;
        self.set_meta("v2_migrated", b"1")?;
        self.set_meta("v3_migrated", b"1")?; // 新库直接是无分组 schema
        self.dek = Some(dek);
        Ok(())
    }

    pub fn unlock(&mut self, password: &str) -> Result<(), String> {
        let kdf_b = self.get_meta("kdf")?.ok_or("保险库尚未初始化")?;
        let wrapped = self.get_meta("wrapped_dek")?.ok_or("保险库尚未初始化")?;
        let kdf: KdfParams = serde_json::from_slice(&kdf_b).map_err(|_| "KDF 参数损坏".to_string())?;
        let kek = crypto::derive_kek(password, &kdf)?;
        let dek = crypto::unseal(&kek, &wrapped)?;
        let mut key = [0u8; KEY_LEN];
        key.copy_from_slice(&dek);
        self.dek = Some(key);
        // 解锁后 DEK 可用，此时执行数据迁移（幂等）
        self.migrate_v1_if_needed()?;
        self.migrate_v3_if_needed()?;
        self.migrate_v4_if_needed()?;
        Ok(())
    }

    pub fn lock(&mut self) {
        if let Some(ref mut k) = self.dek {
            k.zeroize();
        }
        self.dek = None;
    }

    /// 私密保险库解锁门：仅校验主密码，不派生会话、不返回任何密钥材料
    pub fn verify_master_password(&self, password: &str) -> Result<(), String> {
        let kdf_b = self.get_meta("kdf")?.ok_or("保险库尚未初始化")?;
        let wrapped = self.get_meta("wrapped_dek")?.ok_or("保险库尚未初始化")?;
        let kdf: KdfParams = serde_json::from_slice(&kdf_b).map_err(|_| "KDF 参数损坏".to_string())?;
        let kek = crypto::derive_kek(password, &kdf)?;
        crypto::unseal(&kek, &wrapped)
            .map(|_| ())
            .map_err(|_| "主密码不正确".to_string())
    }

    /// 修改主密码：旧密码校验 → 新盐派生新 KEK → 重包同一把 DEK。
    /// DEK 本身不变，已解锁会话与全部数据不受影响；
    /// kdf 与 wrapped_dek 必须同事务写，否则中途失败会留下互相不匹配的 meta（库打不开）。
    pub fn change_master_password(&self, old_password: &str, new_password: &str) -> Result<(), String> {
        let kdf_b = self.get_meta("kdf")?.ok_or("保险库尚未初始化")?;
        let wrapped = self.get_meta("wrapped_dek")?.ok_or("保险库尚未初始化")?;
        let kdf: KdfParams = serde_json::from_slice(&kdf_b).map_err(|_| "KDF 参数损坏".to_string())?;
        // 旧密码校验（顺便解出 DEK）
        let old_kek = crypto::derive_kek(old_password, &kdf)?;
        let dek = crypto::unseal(&old_kek, &wrapped).map_err(|_| "主密码不正确".to_string())?;
        if new_password.is_empty() {
            return Err("新密码不能为空".into());
        }
        let new_kdf = KdfParams::generate();
        let new_kek = crypto::derive_kek(new_password, &new_kdf)?;
        let new_wrapped = crypto::seal(&new_kek, &dek)?;
        let kdf_bytes = serde_json::to_vec(&new_kdf).map_err(|e| e.to_string())?;
        let tx = self.conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            params!["kdf", kdf_bytes],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
            params!["wrapped_dek", new_wrapped],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- v1 → v2 迁移 ----------

    fn legacy_table_exists(&self, table: &str) -> Result<bool, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1")
            .map_err(|e| e.to_string())?;
        let n: i64 = stmt.query_row(params![table], |r| r.get(0)).map_err(|e| e.to_string())?;
        Ok(n > 0)
    }

    /// 旧库迁移：端点 → 分组、条目 → 账号（url 平移为 urls[0]）。
    /// 端点名含「 · 」时按首段聚合为分组、其余段成为该端点下所有账号的标签。
    fn migrate_v1_if_needed(&self) -> Result<(), String> {
        if matches!(self.get_meta("v2_migrated"), Ok(Some(_))) {
            return Ok(());
        }
        if !self.legacy_table_exists("endpoints")? || !self.legacy_table_exists("entries")? {
            self.set_meta("v2_migrated", b"1")?;
            return Ok(());
        }
        let ts = now();

        // 新 schema 的 accounts 没有 group_id 列：确保 groups 表存在，并为暂存建旧结构账号表
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS groups (
                   id TEXT PRIMARY KEY, name_enc BLOB NOT NULL, favicon TEXT,
                   color INTEGER NOT NULL DEFAULT 0, order_index INTEGER NOT NULL DEFAULT 0,
                   is_deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER,
                   created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);",
            )
            .map_err(|e| e.to_string())?;
        let accounts_has_group = self.table_has_column("accounts", "group_id")?;
        let target = if accounts_has_group {
            "accounts"
        } else {
            self.conn
                .execute_batch(
                    "CREATE TABLE accounts_legacy (
                       id TEXT PRIMARY KEY, group_id TEXT NOT NULL, title_enc BLOB NOT NULL,
                       username_enc BLOB, password_enc BLOB, totp_enc BLOB, urls_enc BLOB,
                       tags_enc BLOB, notes_enc BLOB, custom_fields_enc BLOB,
                       favorite INTEGER NOT NULL DEFAULT 0, pw_history_enc BLOB, clone_src TEXT,
                       is_deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER,
                       created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);",
                )
                .map_err(|e| e.to_string())?;
            "accounts_legacy"
        };

        // 读取全部端点
        let endpoints: Vec<(String, Vec<u8>, Vec<u8>, Option<String>, i64, i64, i64)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, name_enc, url_enc, favicon, color, order_index, is_deleted FROM endpoints ORDER BY order_index, created_at")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };

        // name -> (group_id, extra_tags)；同首段端点聚合到同一分组
        let mut group_by_key: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        let mut ep_tags: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
        let mut ep_group: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        let mut order = 0i64;
        for (id, name_enc, _url_enc, favicon, color, _order, _deleted) in &endpoints {
            let name = self.unseal_str(name_enc)?;
            let (key, extra_tags): (String, Vec<String>) = if name.contains('·') {
                let parts: Vec<String> = name.split('·').map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect();
                if parts.len() >= 2 {
                    (parts[0].clone(), parts[1..].to_vec())
                } else {
                    (name.clone(), Vec::new())
                }
            } else {
                (name.clone(), Vec::new())
            };
            let gid = match group_by_key.get(&key) {
                Some(g) => g.clone(),
                None => {
                    let g = Uuid::new_v4().to_string();
                    let name_enc = self.seal_str(&key)?;
                    self.conn
                        .execute(
                            "INSERT INTO groups (id, name_enc, favicon, color, order_index, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                            params![g, name_enc, favicon, color, order, ts],
                        )
                        .map_err(|e| e.to_string())?;
                    order += 1;
                    group_by_key.insert(key.clone(), g.clone());
                    g
                }
            };
            ep_group.insert(id.clone(), gid);
            ep_tags.insert(id.clone(), extra_tags);
        }

        // 读取全部条目并转成账号
        let entries: Vec<(String, String, Vec<u8>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, Option<Vec<u8>>, i64, Option<String>, i64, Option<i64>, i64, i64)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, endpoint_id, title_enc, username_enc, password_enc, url_enc, totp_enc, notes_enc, custom_fields_enc, tags_enc, pw_history_enc, url_enc, favorite, clone_src, is_deleted, deleted_at, created_at, updated_at FROM entries")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?, r.get(11)?, r.get(12)?, r.get(13)?, r.get(14)?, r.get(15)?, r.get(16)?, r.get(17)?))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        let ep_url: std::collections::HashMap<String, String> = endpoints
            .iter()
            .filter_map(|(id, _n, url_enc, _f, _c, _o, _d)| {
                match self.unseal_str(url_enc) {
                    Ok(u) => Some((id.clone(), u)),
                    Err(_) => None,
                }
            })
            .collect();

        for (id, endpoint_id, title_enc, username_enc, password_enc, url_enc, totp_enc, notes_enc, cf_enc, tags_enc, hist_enc, _dup_url, favorite, clone_src, is_deleted, deleted_at, created_at, updated_at) in entries {
            let gid = match ep_group.get(&endpoint_id) {
                Some(g) => g.clone(),
                None => continue, // 悬空条目（端点已被彻底删除）跳过
            };
            // urls[0] = 条目自身 url，否则退回端点 url
            let own_url = self.unseal_opt_str(&url_enc)?.unwrap_or_default();
            let fallback = ep_url.get(&endpoint_id).cloned().unwrap_or_default();
            let mut urls: Vec<NamedUrl> = Vec::new();
            let first = if !own_url.trim().is_empty() { own_url } else { fallback };
            if !first.trim().is_empty() {
                urls.push(NamedUrl { label: "网址".into(), url: first.trim().to_string() });
            }
            // 标签 = 端点拆分出的标签 + 条目原有标签
            let mut tags: Vec<String> = ep_tags.get(&endpoint_id).cloned().unwrap_or_default();
            if let Some(b) = &tags_enc {
                for t in self.unseal_json::<Vec<String>>(b)? {
                    if !tags.contains(&t) {
                        tags.push(t);
                    }
                }
            }
            let urls_enc = if urls.is_empty() { None } else { Some(self.seal_json(&urls)?) };
            let tags_enc_new = if tags.is_empty() { None } else { Some(self.seal_json(&tags)?) };
            let insert_sql = format!(
                "INSERT OR REPLACE INTO {target} (id, group_id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)"
            );
            self.conn
                .execute(
                    &insert_sql,
                    params![id, gid, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc_new, notes_enc, cf_enc, favorite, hist_enc, clone_src, is_deleted, deleted_at, created_at, updated_at],
                )
                .map_err(|e| e.to_string())?;
        }

        // 暂存表 → 正式表（分组名折叠为标签、dev 推断）
        if target != "accounts" {
            self.fold_accounts_into(target, "accounts")?;
            self.conn
                .execute_batch(&format!("DROP TABLE {target};"))
                .map_err(|e| e.to_string())?;
        }

        self.set_meta("v2_migrated", b"1")?;
        Ok(())
    }

    /// accounts 表是否含某列
    fn table_has_column(&self, table: &str, column: &str) -> Result<bool, String> {
        let mut stmt = self
            .conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| e.to_string())?;
        Ok(rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
            .iter()
            .any(|c| c == column))
    }

    /// 把带 group_id 的旧账号表折叠进新结构账号表：
    /// 分组名 → 账号标签（不丢信息），dev 按「多地址或有标签」推断。
    /// dst 必须已是无 group_id 的新 schema。
    fn fold_accounts_into(&self, src: &str, dst: &str) -> Result<(), String> {
        // 分组 id -> 名称
        let group_names: std::collections::HashMap<String, String> = {
            let mut map = std::collections::HashMap::new();
            if self.legacy_table_exists("groups")? {
                let mut stmt = self
                    .conn
                    .prepare("SELECT id, name_enc FROM groups")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)))
                    .map_err(|e| e.to_string())?;
                for row in rows {
                    let (id, enc) = row.map_err(|e| e.to_string())?;
                    if let Ok(name) = self.unseal_str(&enc) {
                        if !name.trim().is_empty() {
                            map.insert(id, name);
                        }
                    }
                }
            }
            map
        };

        struct SrcRow {
            id: String,
            group_id: String,
            title_enc: Vec<u8>,
            username_enc: Option<Vec<u8>>,
            password_enc: Option<Vec<u8>>,
            totp_enc: Option<Vec<u8>>,
            urls_enc: Option<Vec<u8>>,
            tags_enc: Option<Vec<u8>>,
            notes_enc: Option<Vec<u8>>,
            cf_enc: Option<Vec<u8>>,
            favorite: i64,
            hist_enc: Option<Vec<u8>>,
            clone_src: Option<String>,
            is_deleted: i64,
            deleted_at: Option<i64>,
            created_at: i64,
            updated_at: i64,
        }
        let rows: Vec<SrcRow> = {
            let sql = format!(
                "SELECT id, group_id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at FROM {src}"
            );
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut r = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = r.next().map_err(|e| e.to_string())? {
                out.push(SrcRow {
                    id: row.get(0).map_err(|e| e.to_string())?,
                    group_id: row.get(1).map_err(|e| e.to_string())?,
                    title_enc: row.get(2).map_err(|e| e.to_string())?,
                    username_enc: row.get(3).map_err(|e| e.to_string())?,
                    password_enc: row.get(4).map_err(|e| e.to_string())?,
                    totp_enc: row.get(5).map_err(|e| e.to_string())?,
                    urls_enc: row.get(6).map_err(|e| e.to_string())?,
                    tags_enc: row.get(7).map_err(|e| e.to_string())?,
                    notes_enc: row.get(8).map_err(|e| e.to_string())?,
                    cf_enc: row.get(9).map_err(|e| e.to_string())?,
                    favorite: row.get(10).map_err(|e| e.to_string())?,
                    hist_enc: row.get(11).map_err(|e| e.to_string())?,
                    clone_src: row.get(12).map_err(|e| e.to_string())?,
                    is_deleted: row.get(13).map_err(|e| e.to_string())?,
                    deleted_at: row.get(14).map_err(|e| e.to_string())?,
                    created_at: row.get(15).map_err(|e| e.to_string())?,
                    updated_at: row.get(16).map_err(|e| e.to_string())?,
                });
            }
            out
        };

        let insert_sql = format!(
            "INSERT OR REPLACE INTO {dst} (id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)"
        );
        for row in &rows {
            let mut tags: Vec<String> = match &row.tags_enc {
                None => Vec::new(),
                Some(b) => self.unseal_json(b)?,
            };
            if let Some(gname) = group_names.get(&row.group_id) {
                if !tags.iter().any(|t| t == gname) {
                    tags.push(gname.clone());
                }
            }
            let url_count: usize = match &row.urls_enc {
                None => 0,
                Some(b) => self.unseal_json::<Vec<crate::dto::NamedUrl>>(b)?.len(),
            };
            let dev = url_count > 1 || !tags.is_empty();
            let tags_enc = if tags.is_empty() {
                None
            } else {
                Some(self.seal_json(&tags)?)
            };
            self.conn
                .execute(
                    &insert_sql,
                    params![
                        row.id, row.title_enc, row.username_enc, row.password_enc, row.totp_enc,
                        row.urls_enc, tags_enc, row.notes_enc, row.cf_enc, i64::from(dev),
                        row.favorite, row.hist_enc, row.clone_src, row.is_deleted, row.deleted_at,
                        row.created_at, row.updated_at
                    ],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    // ---------- 设置 ----------

    /// 读写运行时标记（同步/备份时间戳等，明文 KV）
    pub fn set_meta_str(&self, key: &str, value: &str) -> Result<(), String> {
        self.set_meta(key, value.as_bytes())
    }

    pub fn get_meta_str(&self, key: &str) -> Result<Option<String>, String> {
        Ok(self
            .get_meta(key)?
            .and_then(|b| String::from_utf8(b).ok()))
    }

    /// 本地滚动备份：用 VACUUM INTO 生成一致性快照（库内字段已应用层加密，快照可安全落盘）
    pub fn backup_to(&self, path: &Path) -> Result<(), String> {
        self.conn
            .execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])
            .map_err(|e| format!("备份失败: {e}"))?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<Settings, String> {
        let mut s = match self.get_meta("settings")? {
            None => Settings::default(),
            Some(b) => serde_json::from_slice(&b).map_err(|_| "设置数据损坏".to_string())?,
        };
        // WebDAV 密码单独加密存放，这里解密后作为运行时字段返回
        s.webdav_password = self.webdav_password()?;
        Ok(s)
    }

    pub fn save_settings(&self, s: &Settings) -> Result<(), String> {
        if !["light", "dark", "system"].contains(&s.theme.as_str()) {
            return Err("不支持的主题".into());
        }
        // 密码走加密 meta，不随 settings 明文持久化
        self.set_webdav_password(&s.webdav_password)?;
        let mut persist = s.clone();
        persist.webdav_password = String::new();
        let json = serde_json::to_vec(&persist).map_err(|e| e.to_string())?;
        self.set_meta("settings", &json)
    }

    /// WebDAV 密码（DEK 加密后存 meta）；未设置时返回空串
    pub fn webdav_password(&self) -> Result<String, String> {
        match self.get_meta("webdav_pw")? {
            None => Ok(String::new()),
            Some(b) => self.unseal_str(&b),
        }
    }

    pub fn set_webdav_password(&self, pw: &str) -> Result<(), String> {
        if pw.is_empty() {
            self.conn
                .execute("DELETE FROM meta WHERE key = 'webdav_pw'", [])
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
        let sealed = self.seal_str(pw)?;
        self.set_meta("webdav_pw", &sealed)
    }

    /// GitHub PAT（DEK 加密后存 meta）：私有仓库检查更新用；未设置时返回空串
    pub fn github_token(&self) -> Result<String, String> {
        match self.get_meta("github_token")? {
            None => Ok(String::new()),
            Some(b) => self.unseal_str(&b),
        }
    }

    pub fn set_github_token(&self, token: &str) -> Result<(), String> {
        if token.is_empty() {
            self.conn
                .execute("DELETE FROM meta WHERE key = 'github_token'", [])
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
        let sealed = self.seal_str(token)?;
        self.set_meta("github_token", &sealed)
    }

    // ---------- v3 迁移：取消分组，分组名折叠为标签 ----------

    /// 旧库（v2，accounts 带 group_id、有 groups 表）→ 新模型：
    /// 账号提升为顶层实体；分组名折叠为标签；dev 推断。幂等，需解锁后执行。
    fn migrate_v3_if_needed(&self) -> Result<(), String> {
        if matches!(self.get_meta("v3_migrated"), Ok(Some(_))) {
            return Ok(());
        }
        if !self.table_has_column("accounts", "group_id")? {
            self.set_meta("v3_migrated", b"1")?;
            return Ok(());
        }
        self.conn
            .execute_batch(
                "CREATE TABLE accounts_v3 (
                   id TEXT PRIMARY KEY, title_enc BLOB NOT NULL, username_enc BLOB, password_enc BLOB,
                   totp_enc BLOB, urls_enc BLOB, tags_enc BLOB, notes_enc BLOB, custom_fields_enc BLOB,
                   dev INTEGER NOT NULL DEFAULT 0, favorite INTEGER NOT NULL DEFAULT 0, pw_history_enc BLOB,
                   clone_src TEXT, is_deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER,
                   created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);",
            )
            .map_err(|e| e.to_string())?;
        self.fold_accounts_into("accounts", "accounts_v3")?;
        self.conn
            .execute_batch(
                "DROP TABLE accounts;
                 ALTER TABLE accounts_v3 RENAME TO accounts;
                 DROP TABLE IF EXISTS groups;
                 CREATE INDEX IF NOT EXISTS idx_accounts_deleted ON accounts(is_deleted);",
            )
            .map_err(|e| e.to_string())?;
        self.set_meta("v3_migrated", b"1")?;
        Ok(())
    }

    /// v4 迁移：accounts 补 sort_order 列（手动排序）。
    /// 老库存量数据用 created_at 初始化排序位（= 原创建顺序），幂等。
    fn migrate_v4_if_needed(&self) -> Result<(), String> {
        let has: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('accounts') WHERE name = 'sort_order'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if has == 0 {
            self.conn
                .execute_batch(
                    "ALTER TABLE accounts ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
                     UPDATE accounts SET sort_order = created_at;",
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    // ---------- 账号 ----------

    fn account_list_items(&self, where_clause: &str, param: Option<&str>) -> Result<Vec<AccountListItem>, String> {
        let sql = format!(
            "SELECT a.id, a.title_enc, a.username_enc, a.favorite, a.dev, (a.totp_enc IS NOT NULL), a.tags_enc, a.updated_at, a.urls_enc, a.totp_enc FROM accounts a {where_clause} ORDER BY a.sort_order, a.created_at"
        );
        let raws: Vec<RawAccountListItem> = {
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let map = |r: &rusqlite::Row| -> rusqlite::Result<RawAccountListItem> {
                Ok(RawAccountListItem {
                    id: r.get(0)?,
                    title_enc: r.get(1)?,
                    username_enc: r.get(2)?,
                    favorite: r.get(3)?,
                    dev: r.get(4)?,
                    totp_enabled: r.get(5)?,
                    tags_enc: r.get(6)?,
                    updated_at: r.get(7)?,
                    urls_enc: r.get(8)?,
                    totp_enc: r.get(9)?,
                })
            };
            let rows = if let Some(p) = param {
                stmt.query_map(params![p], map).map_err(|e| e.to_string())?
            } else {
                stmt.query_map([], map).map_err(|e| e.to_string())?
            };
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        raws
            .into_iter()
            .map(|r| {
                let username = match &r.username_enc {
                    None => String::new(),
                    Some(b) => self.unseal_str(b)?,
                };
                let tags = match &r.tags_enc {
                    None => Vec::new(),
                    Some(b) => self.unseal_json(b)?,
                };
                let urls: Vec<crate::dto::NamedUrl> = match &r.urls_enc {
                    None => Vec::new(),
                    Some(b) => self.unseal_json(b)?,
                };
                let url_hint = urls
                    .iter()
                    .map(|u| u.url.trim())
                    .find(|u| !u.is_empty())
                    .map(|u| u.to_string());
                // TOTP 周期（列表剩秒徽章用；只在启用 TOTP 时解密）
                let totp_period = match &r.totp_enc {
                    None => None,
                    Some(b) => Some(self.unseal_json::<TotpParams>(b)?.period),
                };
                Ok(AccountListItem {
                    id: r.id,
                    title: self.unseal_str(&r.title_enc)?,
                    username,
                    favorite: r.favorite != 0,
                    dev: r.dev != 0,
                    totp_enabled: r.totp_enabled != 0,
                    totp_period,
                    tags,
                    updated_at: r.updated_at,
                    url_hint,
                })
            })
            .collect()
    }

    pub fn list_accounts(&self) -> Result<Vec<AccountListItem>, String> {
        self.account_list_items("WHERE a.is_deleted = 0", None)
    }

    pub fn get_account(&self, id: &str) -> Result<AccountFull, String> {
        let raw = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, updated_at FROM accounts WHERE id = ?1 AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?;
            stmt.query_row(params![id], |r| {
                Ok((
                    r.get::<_, Vec<u8>>(0)?,
                    r.get::<_, Option<Vec<u8>>>(1)?,
                    r.get::<_, Option<Vec<u8>>>(2)?,
                    r.get::<_, Option<Vec<u8>>>(3)?,
                    r.get::<_, Option<Vec<u8>>>(4)?,
                    r.get::<_, Option<Vec<u8>>>(5)?,
                    r.get::<_, Option<Vec<u8>>>(6)?,
                    r.get::<_, Option<Vec<u8>>>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, Option<Vec<u8>>>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, i64>(12)?,
                ))
            })
            .map_err(|_| "账号不存在".to_string())?
        };
        let (title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, cf_enc, dev, favorite, hist_enc, clone_src, updated_at) = raw;
        Ok(AccountFull {
            id: Some(id.to_string()),
            title: self.unseal_str(&title_enc)?,
            username: self.unseal_opt_str(&username_enc)?.unwrap_or_default(),
            password: self.unseal_opt_str(&password_enc)?.unwrap_or_default(),
            urls: match urls_enc {
                None => Vec::new(),
                Some(b) => self.unseal_json(&b)?,
            },
            totp: match totp_enc {
                None => None,
                Some(b) => Some(self.unseal_json::<TotpParams>(&b)?),
            },
            notes: self.unseal_opt_str(&notes_enc)?.unwrap_or_default(),
            custom_fields: match cf_enc {
                None => Vec::new(),
                Some(b) => self.unseal_json(&b)?,
            },
            tags: match tags_enc {
                None => Vec::new(),
                Some(b) => self.unseal_json(&b)?,
            },
            dev: dev != 0,
            favorite: favorite != 0,
            clone_src,
            pw_history: match hist_enc {
                None => Vec::new(),
                Some(b) => self.unseal_json(&b)?,
            },
            updated_at: Some(updated_at),
        })
    }

    pub fn save_account(&self, e: &AccountFull) -> Result<AccountListItem, String> {
        let title = e.title.trim();
        if title.is_empty() {
            return Err("账号名不能为空".into());
        }
        let title_enc = self.seal_str(title)?;
        let username_enc = self.seal_opt_str(&Some(e.username.clone()))?;
        let password_enc = self.seal_opt_str(&Some(e.password.clone()))?;
        let totp_enc = match &e.totp {
            Some(t) => Some(self.seal_json(t)?),
            None => None,
        };
        let urls_enc = if e.urls.is_empty() { None } else { Some(self.seal_json(&e.urls)?) };
        let notes_enc = Some(self.seal_str(&e.notes)?);
        let cf_enc = Some(self.seal_json(&e.custom_fields)?);
        let tags_enc = Some(self.seal_json(&e.tags)?);
        let ts = now();

        let id = match &e.id {
            Some(id) => {
                let old_pw_enc: Option<Option<Vec<u8>>> = {
                    let mut stmt = self
                        .conn
                        .prepare("SELECT password_enc FROM accounts WHERE id = ?1")
                        .map_err(|err| err.to_string())?;
                    match stmt.query_row(params![id], |r| r.get::<_, Option<Vec<u8>>>(0)) {
                        Ok(v) => Ok(Some(v)),
                        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
                        Err(err) => Err(err.to_string()),
                    }?
                };
                let old_pw = match old_pw_enc.flatten() {
                    None => None,
                    Some(b) => Some(self.unseal_str(&b)?),
                };
                let mut pw_history = e.pw_history.clone();
                if let Some(old) = old_pw {
                    if !old.is_empty() && old != e.password {
                        pw_history.push(PwHistoryItem { password: old, changed_at: ts });
                    }
                }
                let hist_enc = Some(self.seal_json(&pw_history)?);
                let n = self
                    .conn
                    .execute(
                        "UPDATE accounts SET title_enc = ?1, username_enc = ?2, password_enc = ?3, totp_enc = ?4, urls_enc = ?5, tags_enc = ?6, notes_enc = ?7, custom_fields_enc = ?8, dev = ?9, favorite = ?10, pw_history_enc = ?11, updated_at = ?12 WHERE id = ?13 AND is_deleted = 0",
                        params![title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, cf_enc, e.dev, e.favorite, hist_enc, ts, id],
                    )
                    .map_err(|err| err.to_string())?;
                if n == 0 {
                    return Err("账号不存在".into());
                }
                id.clone()
            }
            None => {
                let id = Uuid::new_v4().to_string();
                let hist_enc = Some(self.seal_json(&e.pw_history)?);
                self.conn
                    .execute(
                        "INSERT INTO accounts (id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, (SELECT COALESCE(MAX(sort_order),0)+1 FROM accounts), ?14, ?14)",
                        params![id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, cf_enc, e.dev, e.favorite, hist_enc, e.clone_src, ts],
                    )
                    .map_err(|err| err.to_string())?;
                id
            }
        };
        let items = self.account_list_items("WHERE a.id = ?1", Some(&id))?;
        items.into_iter().next().ok_or_else(|| "保存后读取账号失败".to_string())
    }

    // ---------- 批量改名（侧栏右键：重命名应用 / 标签）----------
    //
    // 只更新对应的密文列，**不动 updated_at**：改标签/应用名不该让「密码长期未修改」
    // 安全评分被重置。标签与应用名都在 list_accounts 里已解密，无需逐条 get_account。

    /// 把所有账号里的标签 old 改为 new（保序、去重）；返回受影响账号数
    pub fn rename_tag(&self, old: &str, new: &str) -> Result<usize, String> {
        let old = old.trim();
        let new = new.trim();
        if old.is_empty() || new.is_empty() {
            return Err("标签名不能为空".into());
        }
        if old == new {
            return Ok(0);
        }
        let mut n = 0usize;
        for it in self.list_accounts()? {
            if !it.tags.iter().any(|t| t == old) {
                continue;
            }
            let mut tags: Vec<String> = Vec::with_capacity(it.tags.len());
            for t in &it.tags {
                let v = if t == old { new.to_string() } else { t.clone() };
                if !tags.contains(&v) {
                    tags.push(v);
                }
            }
            let enc = self.seal_json(&tags)?;
            self.conn
                .execute(
                    "UPDATE accounts SET tags_enc = ?1 WHERE id = ?2 AND is_deleted = 0",
                    params![enc, it.id],
                )
                .map_err(|e| e.to_string())?;
            n += 1;
        }
        Ok(n)
    }

    /// 从所有账号移除该标签；返回受影响账号数
    pub fn delete_tag(&self, tag: &str) -> Result<usize, String> {
        let tag = tag.trim();
        if tag.is_empty() {
            return Err("标签名不能为空".into());
        }
        let mut n = 0usize;
        for it in self.list_accounts()? {
            if !it.tags.iter().any(|t| t == tag) {
                continue;
            }
            let tags: Vec<String> = it.tags.iter().filter(|t| *t != tag).cloned().collect();
            let enc = self.seal_json(&tags)?;
            self.conn
                .execute(
                    "UPDATE accounts SET tags_enc = ?1 WHERE id = ?2 AND is_deleted = 0",
                    params![enc, it.id],
                )
                .map_err(|e| e.to_string())?;
            n += 1;
        }
        Ok(n)
    }

    /// 批量重命名应用（= 改该应用下所有账号的标题）；返回受影响账号数
    pub fn rename_app(&self, from: &str, to: &str) -> Result<usize, String> {
        let to = to.trim();
        if to.is_empty() {
            return Err("应用名称不能为空".into());
        }
        let from = from.trim();
        if from == to {
            return Ok(0);
        }
        // 侧栏把空标题显示为「未命名」，这里也要能对上
        let match_empty = from == "未命名";
        let enc = self.seal_str(to)?;
        let mut n = 0usize;
        for it in self.list_accounts()? {
            let cur = it.title.trim();
            let hit = if match_empty { cur.is_empty() } else { cur == from };
            if !hit {
                continue;
            }
            self.conn
                .execute(
                    "UPDATE accounts SET title_enc = ?1 WHERE id = ?2 AND is_deleted = 0",
                    params![enc, it.id],
                )
                .map_err(|e| e.to_string())?;
            n += 1;
        }
        Ok(n)
    }

    pub fn delete_account(&self, id: &str) -> Result<(), String> {
        let n = self
            .conn
            .execute("UPDATE accounts SET is_deleted = 1, deleted_at = ?1 WHERE id = ?2 AND is_deleted = 0", params![now(), id])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("账号不存在".into());
        }
        Ok(())
    }

    pub fn restore_account(&self, id: &str) -> Result<(), String> {
        let n = self
            .conn
            .execute("UPDATE accounts SET is_deleted = 0, deleted_at = NULL WHERE id = ?1 AND is_deleted = 1", params![id])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("账号不在回收站".into());
        }
        Ok(())
    }

    pub fn purge_account(&self, id: &str) -> Result<(), String> {
        self.conn.execute("DELETE FROM accounts WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 克隆账号（副本一并复制历史与 TOTP）
    pub fn clone_account(&self, id: &str) -> Result<AccountListItem, String> {
        let raw = {
            let mut stmt = self
                .conn
                .prepare("SELECT title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc FROM accounts WHERE id = ?1 AND is_deleted = 0")
                .map_err(|e| e.to_string())?;
            stmt.query_row(params![id], |r| {
                Ok((
                    r.get::<_, Vec<u8>>(0)?,
                    r.get::<_, Option<Vec<u8>>>(1)?,
                    r.get::<_, Option<Vec<u8>>>(2)?,
                    r.get::<_, Option<Vec<u8>>>(3)?,
                    r.get::<_, Option<Vec<u8>>>(4)?,
                    r.get::<_, Option<Vec<u8>>>(5)?,
                    r.get::<_, Option<Vec<u8>>>(6)?,
                    r.get::<_, Option<Vec<u8>>>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, Option<Vec<u8>>>(10)?,
                ))
            })
            .map_err(|_| "账号不存在".to_string())?
        };
        let (title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, cf_enc, dev, favorite, hist_enc) = raw;
        let title = self.unseal_str(&title_enc)?;
        let new_id = Uuid::new_v4().to_string();
        let ts = now();
        self.conn
            .execute(
                "INSERT INTO accounts (id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, (SELECT COALESCE(MAX(sort_order),0)+1 FROM accounts), ?14, ?14)",
                params![new_id, self.seal_str(&format!("{title}（副本）"))?, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, cf_enc, dev, favorite, hist_enc, id, ts],
            )
            .map_err(|e| e.to_string())?;
        let items = self.account_list_items("WHERE a.id = ?1", Some(&new_id))?;
        items.into_iter().next().ok_or_else(|| "克隆后读取账号失败".to_string())
    }

    /// 手动排序：按传入 id 顺序重写 sort_order（1..N，事务）。
    /// 未出现在列表里的账号（理论上前端总是传全量，这里兜底）依次追加到末尾。
    pub fn reorder_accounts(&self, ids: &[String]) -> Result<(), String> {
        self.conn.execute("BEGIN", []).map_err(|e| e.to_string())?;
        let result = (|| -> Result<(), String> {
            {
                let mut stmt = self
                    .conn
                    .prepare("UPDATE accounts SET sort_order = ?1 WHERE id = ?2")
                    .map_err(|e| e.to_string())?;
                for (i, id) in ids.iter().enumerate() {
                    stmt.execute(params![(i + 1) as i64, id])
                        .map_err(|e| e.to_string())?;
                }
            }
            // 兜底：不在列表中的未删除账号（如版本差异导致漏传）排到末尾；
            // 子查询逐行取当前 MAX，天然得到递增序号
            let ids_json = serde_json::to_string(ids).map_err(|e| e.to_string())?;
            self.conn
                .execute(
                    "UPDATE accounts SET sort_order = (SELECT COALESCE(MAX(sort_order),0) FROM accounts) + 1
                     WHERE is_deleted = 0 AND id NOT IN (SELECT value FROM json_each(?1))",
                    params![ids_json],
                )
                .map_err(|e| e.to_string())?;
            Ok(())
        })();
        match result {
            Ok(()) => self
                .conn
                .execute("COMMIT", [])
                .map(|_| ())
                .map_err(|e| e.to_string()),
            Err(e) => {
                let _ = self.conn.execute("ROLLBACK", []);
                Err(e)
            }
        }
    }

    // ---------- 回收站 ----------

    pub fn list_trash(&self) -> Result<Vec<TrashItem>, String> {
        let raws: Vec<(String, Vec<u8>, Option<Vec<u8>>, Option<i64>)> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT a.id, a.title_enc, a.username_enc, a.deleted_at FROM accounts a WHERE a.is_deleted = 1 ORDER BY a.deleted_at DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        raws
            .into_iter()
            .map(|(id, title_enc, username_enc, deleted_at)| {
                Ok(TrashItem {
                    account_id: id,
                    title: self.unseal_str(&title_enc)?,
                    username: match username_enc {
                        None => String::new(),
                        Some(b) => self.unseal_str(&b)?,
                    },
                    deleted_at: deleted_at.unwrap_or(0),
                })
            })
            .collect()
    }

    pub fn empty_trash(&self) -> Result<(), String> {
        self.conn.execute("DELETE FROM accounts WHERE is_deleted = 1", []).map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- 私密保险库 ----------

    fn secret_list_items(&self, where_clause: &str, param: Option<&str>) -> Result<Vec<SecretListItem>, String> {
        let sql = format!(
            "SELECT s.id, s.title_enc, s.category_enc, s.fields_enc, s.favorite, s.updated_at
             FROM secrets s {where_clause} ORDER BY s.created_at"
        );
        let raws: Vec<(String, Vec<u8>, Option<Vec<u8>>, Option<Vec<u8>>, i64, i64)> = {
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let map = |r: &rusqlite::Row| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            };
            let rows = if let Some(p) = param {
                stmt.query_map(params![p], map).map_err(|e| e.to_string())?
            } else {
                stmt.query_map([], map).map_err(|e| e.to_string())?
            };
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        raws.into_iter()
            .map(|(id, title_enc, category_enc, fields_enc, favorite, updated_at)| {
                let fields: Vec<SecretField> = match &fields_enc {
                    None => Vec::new(),
                    Some(b) => self.unseal_json(b)?,
                };
                // 副标 = 首个非敏感且非空的字段（全部敏感时为空 → 前端只显示分类）
                let subtitle = fields
                    .iter()
                    .find(|f| !f.secret && !f.v.trim().is_empty())
                    .map(|f| format!("{} {}", f.k.trim(), f.v.trim()))
                    .unwrap_or_default();
                Ok(SecretListItem {
                    id,
                    title: self.unseal_str(&title_enc)?,
                    category: self.unseal_opt_str(&category_enc)?.unwrap_or_default(),
                    subtitle,
                    favorite: favorite != 0,
                    updated_at,
                })
            })
            .collect()
    }

    pub fn list_secrets(&self) -> Result<Vec<SecretListItem>, String> {
        self.secret_list_items("WHERE s.is_deleted = 0", None)
    }

    pub fn get_secret(&self, id: &str) -> Result<SecretFull, String> {
        let raw = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT title_enc, category_enc, fields_enc, notes_enc, favorite, updated_at
                     FROM secrets WHERE id = ?1 AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?;
            stmt.query_row(params![id], |r| {
                Ok((
                    r.get::<_, Vec<u8>>(0)?,
                    r.get::<_, Option<Vec<u8>>>(1)?,
                    r.get::<_, Option<Vec<u8>>>(2)?,
                    r.get::<_, Option<Vec<u8>>>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            })
            .map_err(|_| "条目不存在".to_string())?
        };
        let (title_enc, category_enc, fields_enc, notes_enc, favorite, updated_at) = raw;
        Ok(SecretFull {
            id: Some(id.to_string()),
            title: self.unseal_str(&title_enc)?,
            category: self.unseal_opt_str(&category_enc)?.unwrap_or_default(),
            fields: match fields_enc {
                None => Vec::new(),
                Some(b) => self.unseal_json(&b)?,
            },
            notes: self.unseal_opt_str(&notes_enc)?.unwrap_or_default(),
            favorite: favorite != 0,
            updated_at: Some(updated_at),
        })
    }

    pub fn save_secret(&self, s: &SecretFull) -> Result<SecretListItem, String> {
        let title = s.title.trim();
        if title.is_empty() {
            return Err("标题不能为空".into());
        }
        let title_enc = self.seal_str(title)?;
        let category_enc = if s.category.trim().is_empty() {
            None
        } else {
            Some(self.seal_str(s.category.trim())?)
        };
        let fields: Vec<SecretField> = s
            .fields
            .iter()
            .filter(|f| !f.k.trim().is_empty() || !f.v.is_empty())
            .cloned()
            .collect();
        let fields_enc = if fields.is_empty() { None } else { Some(self.seal_json(&fields)?) };
        let notes_enc = if s.notes.is_empty() { None } else { Some(self.seal_str(&s.notes)?) };
        let ts = now();

        let id = match &s.id {
            Some(id) => {
                let n = self
                    .conn
                    .execute(
                        "UPDATE secrets SET title_enc = ?1, category_enc = ?2, fields_enc = ?3, notes_enc = ?4, favorite = ?5, updated_at = ?6 WHERE id = ?7 AND is_deleted = 0",
                        params![title_enc, category_enc, fields_enc, notes_enc, s.favorite, ts, id],
                    )
                    .map_err(|e| e.to_string())?;
                if n == 0 {
                    return Err("条目不存在".into());
                }
                id.clone()
            }
            None => {
                let id = Uuid::new_v4().to_string();
                self.conn
                    .execute(
                        "INSERT INTO secrets (id, title_enc, category_enc, fields_enc, notes_enc, favorite, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                        params![id, title_enc, category_enc, fields_enc, notes_enc, s.favorite, ts],
                    )
                    .map_err(|e| e.to_string())?;
                id
            }
        };
        let items = self.secret_list_items("WHERE s.id = ?1", Some(&id))?;
        items.into_iter().next().ok_or_else(|| "保存后读取条目失败".to_string())
    }

    pub fn delete_secret(&self, id: &str) -> Result<(), String> {
        let n = self
            .conn
            .execute(
                "UPDATE secrets SET is_deleted = 1, deleted_at = ?1 WHERE id = ?2 AND is_deleted = 0",
                params![now(), id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("条目不存在".into());
        }
        Ok(())
    }

    pub fn restore_secret(&self, id: &str) -> Result<(), String> {
        let n = self
            .conn
            .execute(
                "UPDATE secrets SET is_deleted = 0, deleted_at = NULL WHERE id = ?1 AND is_deleted = 1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("条目不在回收站".into());
        }
        Ok(())
    }

    pub fn purge_secret(&self, id: &str) -> Result<(), String> {
        self.conn.execute("DELETE FROM secrets WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_secret_trash(&self) -> Result<Vec<SecretTrashItem>, String> {
        let raws: Vec<(String, Vec<u8>, Option<Vec<u8>>, Option<i64>)> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, title_enc, category_enc, deleted_at FROM secrets WHERE is_deleted = 1 ORDER BY deleted_at DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        raws.into_iter()
            .map(|(id, title_enc, category_enc, deleted_at)| {
                Ok(SecretTrashItem {
                    id,
                    title: self.unseal_str(&title_enc)?,
                    category: self.unseal_opt_str(&category_enc)?.unwrap_or_default(),
                    deleted_at: deleted_at.unwrap_or(0),
                })
            })
            .collect()
    }

    pub fn empty_secret_trash(&self) -> Result<(), String> {
        self.conn.execute("DELETE FROM secrets WHERE is_deleted = 1", []).map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- 搜索 / TOTP ----------

    pub fn search(&self, query: &str) -> Result<Vec<SearchHit>, String> {
        let needles = split_query(query);
        if needles.is_empty() {
            return Ok(Vec::new());
        }
        let accounts = self.list_accounts()?;
        let mut hits = Vec::new();
        for item in accounts {
            let full = match self.get_account(&item.id) {
                Ok(f) => f,
                Err(_) => continue,
            };
            // 干草堆：标题 / 用户名 / 备注 / 端点(url+label) / 标签，全部小写折叠
            let mut haystacks = vec![
                item.title.to_lowercase(),
                item.username.to_lowercase(),
                full.notes.to_lowercase(),
            ];
            for u in &full.urls {
                haystacks.push(u.url.to_lowercase());
                haystacks.push(u.label.to_lowercase());
            }
            for t in &full.tags {
                haystacks.push(t.to_lowercase());
            }
            if query_matches(&needles, &haystacks) {
                hits.push(SearchHit {
                    account_id: item.id,
                    title: item.title,
                    username: item.username,
                    totp_enabled: item.totp_enabled,
                    totp_period: item.totp_period,
                    tags: item.tags,
                    urls: full.urls,
                });
            }
        }
        Ok(hits)
    }

    // ---------- 安全体检 ----------

    /// 密码强度 0-3（与前端 passwordStrength 同规则）
    fn pw_strength(pw: &str) -> u8 {
        if pw.len() < 8 {
            return 0;
        }
        let mut classes = 0;
        if pw.chars().any(|c| c.is_ascii_lowercase()) {
            classes += 1;
        }
        if pw.chars().any(|c| c.is_ascii_uppercase()) {
            classes += 1;
        }
        if pw.chars().any(|c| c.is_ascii_digit()) {
            classes += 1;
        }
        if pw.chars().any(|c| !c.is_ascii_alphanumeric()) {
            classes += 1;
        }
        if pw.len() >= 14 && classes >= 3 {
            return 3;
        }
        if pw.len() >= 10 && classes >= 2 {
            return 2;
        }
        1
    }

    /// 全库密码体检：弱 / 重复 / 长期未改 / 空。纯本地，不解锁不可用。
    pub fn security_report(&self) -> Result<SecurityReport, String> {
        struct Row {
            id: String,
            title_enc: Vec<u8>,
            username_enc: Option<Vec<u8>>,
            password_enc: Option<Vec<u8>>,
            created_at: i64,
            hist_enc: Option<Vec<u8>>,
        }
        let rows: Vec<Row> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, title_enc, username_enc, password_enc, created_at, pw_history_enc FROM accounts WHERE is_deleted = 0",
                )
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut r = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = r.next().map_err(|e| e.to_string())? {
                out.push(Row {
                    id: row.get(0).map_err(|e| e.to_string())?,
                    title_enc: row.get(1).map_err(|e| e.to_string())?,
                    username_enc: row.get(2).map_err(|e| e.to_string())?,
                    password_enc: row.get(3).map_err(|e| e.to_string())?,
                    created_at: row.get(4).map_err(|e| e.to_string())?,
                    hist_enc: row.get(5).map_err(|e| e.to_string())?,
                });
            }
            out
        };

        let now_ts = now();
        let old_days: i64 = 365;
        let mut total = 0i64;
        let mut weak = Vec::new();
        let mut old = Vec::new();
        let mut empty = Vec::new();
        // 密码明文 -> 账号（重复检测）
        let mut by_pw: std::collections::HashMap<String, Vec<SecurityItem>> =
            std::collections::HashMap::new();

        for row in &rows {
            total += 1;
            let title = self.unseal_str(&row.title_enc)?;
            let username = match &row.username_enc {
                None => String::new(),
                Some(b) => self.unseal_str(b)?,
            };
            let password = match &row.password_enc {
                None => String::new(),
                Some(b) => self.unseal_str(b)?,
            };
            let item = SecurityItem {
                account_id: row.id.clone(),
                title: title.clone(),
                username: username.clone(),
                detail: String::new(),
            };
            if password.is_empty() {
                empty.push(SecurityItem {
                    detail: "未设置密码".into(),
                    ..item.clone()
                });
                continue;
            }
            match Self::pw_strength(&password) {
                0 => weak.push(SecurityItem {
                    detail: "太短（少于 8 位）".into(),
                    ..item.clone()
                }),
                1 => weak.push(SecurityItem {
                    detail: "弱（长度或字符类型不足）".into(),
                    ..item.clone()
                }),
                _ => {}
            }
            // 最近修改时间：历史密码最后一条，否则创建时间
            let last_changed = match &row.hist_enc {
                None => row.created_at,
                Some(b) => {
                    let hist: Vec<crate::dto::PwHistoryItem> = self.unseal_json(b)?;
                    hist.last().map(|h| h.changed_at).unwrap_or(row.created_at)
                }
            };
            let days = (now_ts - last_changed).max(0) / 86_400;
            if days >= old_days {
                old.push(SecurityItem {
                    detail: format!("{days} 天未修改"),
                    ..item.clone()
                });
            }
            by_pw.entry(password).or_default().push(item);
        }

        let mut reused = Vec::new();
        for items in by_pw.values() {
            if items.len() >= 2 {
                for it in items {
                    reused.push(SecurityItem {
                        detail: format!("与另外 {} 个账号相同", items.len() - 1),
                        ..it.clone()
                    });
                }
            }
        }

        let penalty = weak.len() as i64 * 6
            + reused.len() as i64 * 4
            + old.len() as i64 * 2
            + empty.len() as i64 * 6;
        let score = (100 - penalty).max(0);

        Ok(SecurityReport {
            total,
            weak,
            reused,
            old,
            empty,
            score,
        })
    }

    /// HIBP 批量泄露检查：相同密码只查一次；仅返回命中（次数 > 0）的账号
    pub fn pwned_scan(&self) -> Result<Vec<(String, u64)>, String> {
        struct PwRow {
            id: String,
            password_enc: Option<Vec<u8>>,
        }
        let rows: Vec<PwRow> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, password_enc FROM accounts WHERE is_deleted = 0")
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut r = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = r.next().map_err(|e| e.to_string())? {
                out.push(PwRow {
                    id: row.get(0).map_err(|e| e.to_string())?,
                    password_enc: row.get(1).map_err(|e| e.to_string())?,
                });
            }
            out
        };
        // 密码 -> 账号 id 列表（去重，减少 API 调用）
        let mut by_pw: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
        for row in &rows {
            let pw = match &row.password_enc {
                None => String::new(),
                Some(b) => self.unseal_str(b)?,
            };
            if pw.is_empty() {
                continue;
            }
            by_pw.entry(pw).or_default().push(row.id.clone());
        }
        let mut hits: Vec<(String, u64)> = Vec::new();
        for (pw, ids) in &by_pw {
            let count = crate::pwned::check_password(pw)?;
            crate::pwned::batch_delay();
            if count > 0 {
                for id in ids {
                    hits.push((id.clone(), count));
                }
            }
        }
        Ok(hits)
    }

    /// 浏览器 CSV 导入（Chrome / Edge / Firefox / LastPass 导出）。
    /// 表头映射优先；无表头时按列内容启发式（http 开头判为地址列）。
    /// 导入为普通账号（单地址、无标签），不覆盖现有数据。返回导入条数。
    pub fn import_browser_csv(&self, path: &str) -> Result<u64, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("读取文件失败: {e}"))?;
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
        let rows = parse_csv(text);
        if rows.is_empty() {
            return Err("文件为空".into());
        }

        // 1) 表头映射
        let lower: Vec<String> = rows[0].iter().map(|h| h.trim().to_lowercase()).collect();
        let alias = |names: &[&str]| -> Option<usize> {
            lower.iter().position(|h| names.contains(&h.as_str()))
        };
        let header_map = (
            alias(&["name", "title", "website name", "条目", "名称"]),
            alias(&["url", "website", "origin_url", "login_uri", "login url", "uri", "href", "网址", "地址"]),
            alias(&["username", "user", "login", "email", "username_value", "login_name", "用户名", "账号"]),
            alias(&["password", "pass", "password_value", "密码"]),
        );
        let has_header = header_map.2.is_some() && header_map.3.is_some();

        // 2) 无表头：按列内容推断（地址列 = 多数取值以 http 开头）
        let data: &[Vec<String>] = if has_header { &rows[1..] } else { &rows[..] };
        let cols = data.first().map(|r| r.len()).unwrap_or(0);
        let url_col_guess = if !has_header && cols > 0 {
            (0..cols).max_by_key(|&i| {
                data.iter()
                    .filter(|r| r.get(i).map(|v| v.starts_with("http://") || v.starts_with("https://")).unwrap_or(false))
                    .count()
            })
        } else {
            None
        };
        let (name_c, url_c, user_c, pw_c) = if has_header {
            header_map
        } else {
            match (cols, url_col_guess) {
                // name,url,username,password（Chrome 旧版导出）
                (4, Some(1)) => (Some(0), Some(1), Some(2), Some(3)),
                // url,username,password
                (3, _) => (None, Some(0), Some(1), Some(2)),
                // url,name,username,password
                (4, _) => (Some(1), Some(0), Some(2), Some(3)),
                // 兜底：第 1 列名称、最后两列 用户名/密码
                (n, _) if n >= 3 => (Some(0), None, Some(n - 2), Some(n - 1)),
                _ => return Err("无法识别的 CSV 格式".into()),
            }
        };
        let user_c = user_c.ok_or("找不到用户名列")?;
        let pw_c = pw_c.ok_or("找不到密码列")?;

        // 3) 逐行导入
        let ts = now();
        let mut count = 0u64;
        for row in data {
            let get = |i: Option<usize>| -> String {
                i.and_then(|idx| row.get(idx))
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default()
            };
            let name = get(name_c);
            let url = get(url_c);
            let username = get(Some(user_c));
            let password = get(Some(pw_c));
            if username.is_empty() && password.is_empty() {
                continue;
            }
            let title = if !name.is_empty() {
                name
            } else {
                host_of(&url).unwrap_or_else(|| "未命名".into())
            };
            let urls: Vec<crate::dto::NamedUrl> = if url.is_empty() {
                Vec::new()
            } else {
                vec![crate::dto::NamedUrl {
                    label: "网址".into(),
                    url,
                }]
            };
            let id = Uuid::new_v4().to_string();
            let title_enc = self.seal_str(&title)?;
            let username_enc = if username.is_empty() { None } else { Some(self.seal_str(&username)?) };
            let password_enc = if password.is_empty() { None } else { Some(self.seal_str(&password)?) };
            let urls_enc = if urls.is_empty() { None } else { Some(self.seal_json(&urls)?) };
            let empty_tags: Vec<String> = Vec::new();
            self.conn
                .execute(
                    "INSERT INTO accounts (id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, '', NULL, 0, 0, NULL, NULL, 0, NULL, ?7, ?7)",
                    params![id, title_enc, username_enc, password_enc, urls_enc, self.seal_json(&empty_tags)?, ts],
                )
                .map_err(|e| e.to_string())?;
            count += 1;
        }
        Ok(count)
    }

    pub fn totp_now(&self, account_id: &str) -> Result<TotpNowResult, String> {
        self.totp_now_wait(account_id, 0)
    }

    /// 带最低剩余秒数保证的当前码：剩余不足 min_remaining 时等到下一窗口
    /// 边界再取新码（最多等一个周期），min_remaining=0 立即返回（旧行为）。
    /// 同步阻塞由调用方控制：bridge 的 MCP "totp" 命令显式传参，前端命令不传。
    pub fn totp_now_wait(&self, account_id: &str, min_remaining: u64) -> Result<TotpNowResult, String> {
        let totp_enc: Option<Vec<u8>> = {
            let mut stmt = self
                .conn
                .prepare("SELECT totp_enc FROM accounts WHERE id = ?1 AND is_deleted = 0")
                .map_err(|e| e.to_string())?;
            stmt.query_row(params![account_id], |r| r.get(0)).ok()
        };
        let blob = totp_enc.ok_or_else(|| "该账号未配置 TOTP".to_string())?;
        let p: TotpParams = self.unseal_json(&blob)?;
        let (code, remaining) = totp::generate_wait(&p, min_remaining)?;
        let expires_at = (now() + remaining as i64).into();
        Ok(TotpNowResult { code, remaining, expires_at })
    }

    // ---------- 导出 / 导入 ----------

    /// PBKDF2-HMAC-SHA256（RFC 2898）。与独立版扩展 WebCrypto 参数一致：
    /// SHA-256 / 150k / 256bit。hmac crate 无内置 pbkdf2，手写迭代（Mac 支持带中间态 Clone）。
    fn pbkdf2_sha256_ext(&self, password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
        use hmac::{Hmac, Mac};
        use sha2::Sha256;
        type HmacSha256 = Hmac<Sha256>;
        let base = HmacSha256::new_from_slice(password).expect("HMAC 接受任意长度密钥");
        let mut mac = base.clone();
        mac.update(salt);
        mac.update(&1u32.to_be_bytes());
        let mut u = mac.finalize().into_bytes();
        let mut acc = u;
        for _ in 1..iterations {
            let mut mac = base.clone();
            mac.update(&u);
            u = mac.finalize().into_bytes();
            for (a, b) in acc.iter_mut().zip(u.iter()) {
                *a ^= *b;
            }
        }
        let mut out = [0u8; 32];
        out.copy_from_slice(&acc);
        out
    }

    /// 单字段加密（扩展端形态：{iv: b64, ct: b64}；空字符串 → null）
    fn enc_field_ext(&self, key: &aes_gcm::Aes256Gcm, text: &str) -> Result<serde_json::Value, String> {
        use aes_gcm::aead::Aead;
        use base64::Engine as _;
        use base64::engine::general_purpose::STANDARD as B64;
        if text.is_empty() {
            return Ok(serde_json::Value::Null);
        }
        let mut iv = [0u8; crypto::NONCE_LEN];
        rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut iv);
        let ct = key
            .encrypt(aes_gcm::Nonce::from_slice(&iv), text.as_bytes())
            .map_err(|_| "字段加密失败".to_string())?;
        Ok(serde_json::json!({ "iv": B64.encode(iv), "ct": B64.encode(ct) }))
    }

    /// 导出「扩展导入包」（scrinova-ext v1）：全量账号（含回收站）以 PBKDF2-SHA256(150k)
    /// 派生密钥做字段级 AES-256-GCM。格式与独立版扩展 core/vault.js 的 importBundle
    /// 逐字段对齐（同 id 账号 updated_at 新者胜的合并语义由扩展端负责）。
    /// 返回导出的账号条数。
    pub fn export_extension_bundle(&self, path: &str, password: &str) -> Result<u32, String> {
        use aes_gcm::{Aes256Gcm, aead::KeyInit};
        use base64::Engine as _;
        use base64::engine::general_purpose::STANDARD as B64;

        if password.is_empty() {
            return Err("导入包密码不能为空".into());
        }
        const ITER: u32 = 150_000;

        // 1. 解密全量账号（含回收站）+ 行级 sort_order / deleted_at
        struct Plain {
            full: AccountFull,
            sort_order: i64,
            deleted_at: i64,
        }
        let mut plains: Vec<Plain> = Vec::new();
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, updated_at, sort_order, is_deleted, deleted_at FROM accounts",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Vec<u8>>(1)?,
                        r.get::<_, Option<Vec<u8>>>(2)?,
                        r.get::<_, Option<Vec<u8>>>(3)?,
                        r.get::<_, Option<Vec<u8>>>(4)?,
                        r.get::<_, Option<Vec<u8>>>(5)?,
                        r.get::<_, Option<Vec<u8>>>(6)?,
                        r.get::<_, Option<Vec<u8>>>(7)?,
                        r.get::<_, Option<Vec<u8>>>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, Option<Vec<u8>>>(11)?,
                        r.get::<_, Option<String>>(12)?,
                        r.get::<_, i64>(13)?,
                        r.get::<_, i64>(14)?,
                        r.get::<_, i64>(15)?,
                        r.get::<_, Option<i64>>(16)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, _cf_enc, dev, favorite, _hist_enc, clone_src, updated_at, sort_order, is_deleted, deleted_at) =
                    row.map_err(|e| e.to_string())?;
                let title = self.unseal_str(&title_enc)?;
                let username = self.unseal_opt_str(&username_enc)?.unwrap_or_default();
                let password = self.unseal_opt_str(&password_enc)?.unwrap_or_default();
                let urls = match urls_enc {
                    None => Vec::new(),
                    Some(b) => self.unseal_json(&b)?,
                };
                let totp = match totp_enc {
                    None => None,
                    Some(b) => Some(self.unseal_json::<TotpParams>(&b)?),
                };
                let notes = self.unseal_opt_str(&notes_enc)?.unwrap_or_default();
                let tags = match tags_enc {
                    None => Vec::new(),
                    Some(b) => self.unseal_json(&b)?,
                };
                let full = AccountFull {
                    id: Some(id),
                    title,
                    username,
                    password,
                    urls,
                    totp,
                    notes,
                    custom_fields: Vec::new(),
                    tags,
                    dev: dev != 0,
                    favorite: favorite != 0,
                    clone_src,
                    pw_history: Vec::new(),
                    updated_at: Some(updated_at),
                };
                let deleted_at = if is_deleted != 0 { deleted_at.unwrap_or(0) } else { 0 };
                plains.push(Plain { full, sort_order, deleted_at });
            }
        }

        // 2. PBKDF2 双派生（encKey + verify）+ 字段级加密
        let mut salt = [0u8; 16];
        rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut salt);
        let key_bytes = self.pbkdf2_sha256_ext(password.as_bytes(), &salt, ITER);
        let key = Aes256Gcm::new_from_slice(&key_bytes).map_err(|_| "密钥派生失败".to_string())?;
        let mut verify_salt = salt;
        for b in verify_salt.iter_mut() {
            *b ^= 0xff;
        }
        let verify = self.pbkdf2_sha256_ext(password.as_bytes(), &verify_salt, ITER);

        // 3. 组装 scrinova-ext v1 JSON（敏感字段密文，label/urls/tags/favorite/dev 明文）
        let mut count = 0u32;
        let mut accounts_json: Vec<serde_json::Value> = Vec::with_capacity(plains.len());
        for p in &plains {
            let a = &p.full;
            let username_enc = self.enc_field_ext(&key, &a.username)?;
            let password_enc = self.enc_field_ext(&key, &a.password)?;
            let notes_enc = self.enc_field_ext(&key, &a.notes)?;
            let totp_json = match &a.totp {
                Some(t) => {
                    let secret = self.enc_field_ext(&key, &t.secret)?;
                    serde_json::json!({
                        "secret": secret,
                        "digits": t.digits,
                        "period": t.period,
                        "algorithm": t.algorithm,
                    })
                }
                None => serde_json::Value::Null,
            };
            accounts_json.push(serde_json::json!({
                "id": a.id,
                "label": a.title,
                "username": username_enc,
                "password": password_enc,
                "urls": a.urls.iter().map(|u| serde_json::json!({ "label": u.label, "url": u.url })).collect::<Vec<_>>(),
                "notes": notes_enc,
                "tags": a.tags,
                "favorite": a.favorite,
                "dev": a.dev,
                "sort_order": p.sort_order,
                "deleted_at": p.deleted_at,
                "updated_at": a.updated_at.unwrap_or(0),
                "totp": totp_json,
            }));
            count += 1;
        }

        let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64;
        // 4. 随行已抓取的站点图标（桌面磁盘/内存缓存 → 扩展端显示对齐桌面）：
        //    浏览器扩展无法关闭证书校验，内网自签站点扩展端永远抓不到，
        //    导入包中转是唯一通路（favicon.rs cached_icon，键 = host[:port]）
        let mut favicons = serde_json::Map::new();
        let mut seen_hosts = std::collections::HashSet::new();
        for p in &plains {
            for u in &p.full.urls {
                if let Some(hp) = crate::favicon::host_port_of(&u.url) {
                    if seen_hosts.insert(hp.clone()) {
                        if let Some(d) = crate::favicon::cached_icon(&hp) {
                            favicons.insert(hp, serde_json::Value::String(d));
                        }
                    }
                }
            }
        }
        let payload = serde_json::json!({
            "format": "scrinova-ext",
            "v": 1,
            "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": ITER },
            "salt": B64.encode(salt),
            "verify_hash": B64.encode(verify),
            "exported_at": now_ms,
            "accounts": accounts_json,
            "favicons": favicons,
        });
        let text = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
        std::fs::write(path, text).map_err(|e| format!("写入导出文件失败: {e}"))?;
        Ok(count)
    }

    pub fn export(&self, path: &str, password: Option<String>, include_secrets: bool) -> Result<(), String> {
        let bytes = self.export_bytes(password, include_secrets)?;
        std::fs::write(path, bytes).map_err(|e| format!("写入导出文件失败: {e}"))
    }

    /// 生成加密快照字节（password = None 时沿用保险库自身的 KDF/wrapped_dek，
    /// 即用主密码可解——WebDAV 上传用的就是这一份）。
    /// include_secrets = 假时不携带私密保险库（WebDAV 自动快照默认不含，避免机密自动上云），
    /// 此时 version 保持 2（旧版可导入）。
    pub fn export_bytes(&self, password: Option<String>, include_secrets: bool) -> Result<Vec<u8>, String> {
        let dek = self.dek()?;
        let (kdf, wrapped) = match password {
            Some(pw) => {
                let kdf = KdfParams::generate();
                let kek = crypto::derive_kek(&pw, &kdf)?;
                (kdf, crypto::seal(&kek, &dek)?)
            }
            None => {
                let kdf: KdfParams = serde_json::from_slice(
                    &self.get_meta("kdf")?.ok_or("保险库尚未初始化")?,
                )
                .map_err(|_| "KDF 参数损坏".to_string())?;
                (kdf, self.get_meta("wrapped_dek")?.ok_or("保险库尚未初始化")?)
            }
        };
        // 分组已取消：导出不再携带 groups（旧版读取时按空处理）
        let accounts: Vec<AccountRow> = {
            let mut stmt = self.conn.prepare("SELECT id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at FROM accounts").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], |r| {
                let hexopt = |i: usize| -> rusqlite::Result<Option<String>> {
                    match r.get::<_, Option<Vec<u8>>>(i)? {
                        None => Ok(None),
                        Some(b) => Ok(Some(hex_encode(&b))),
                    }
                };
                Ok(AccountRow {
                    id: r.get(0)?, group_id: String::new(),
                    title_enc: hex_encode(&r.get::<_, Vec<u8>>(1)?),
                    username_enc: hexopt(2)?, password_enc: hexopt(3)?, totp_enc: hexopt(4)?,
                    urls_enc: hexopt(5)?, tags_enc: hexopt(6)?, notes_enc: hexopt(7)?,
                    custom_fields_enc: hexopt(8)?, dev: r.get(9)?, favorite: r.get(10)?, pw_history_enc: hexopt(11)?,
                    clone_src: r.get(12)?, is_deleted: r.get(13)?, deleted_at: r.get(14)?,
                    created_at: r.get(15)?, updated_at: r.get(16)?,
                })
            }).map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        let secrets: Vec<SecretRow> = if include_secrets {
            let mut stmt = self.conn.prepare("SELECT id, title_enc, category_enc, fields_enc, notes_enc, favorite, is_deleted, deleted_at, created_at, updated_at FROM secrets").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], |r| {
                let hexopt = |i: usize| -> rusqlite::Result<Option<String>> {
                    match r.get::<_, Option<Vec<u8>>>(i)? {
                        None => Ok(None),
                        Some(b) => Ok(Some(hex_encode(&b))),
                    }
                };
                Ok(SecretRow {
                    id: r.get(0)?,
                    title_enc: hex_encode(&r.get::<_, Vec<u8>>(1)?),
                    category_enc: hexopt(2)?,
                    fields_enc: hexopt(3)?,
                    notes_enc: hexopt(4)?,
                    favorite: r.get(5)?,
                    is_deleted: r.get(6)?,
                    deleted_at: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            }).map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        } else {
            Vec::new()
        };
        let file = VaultFile {
            format: "scrinova-vault".into(),
            version: if include_secrets { 3 } else { 2 },
            kdf,
            wrapped_dek: hex_encode(&wrapped),
            groups: Vec::new(),
            accounts,
            folders: Vec::new(),
            endpoints: Vec::new(),
            entries: Vec::new(),
            secrets,
        };
        let json = serde_json::to_vec_pretty(&file).map_err(|e| e.to_string())?;
        Ok(json)
    }

    pub fn import(&mut self, path: &str, password: &str) -> Result<(), String> {
        let bytes = std::fs::read(path).map_err(|e| format!("读取导入文件失败: {e}"))?;
        self.import_bytes(&bytes, password)
    }

    /// 从快照字节恢复（会整体覆盖本地数据，之后保持解锁状态）
    pub fn import_bytes(&mut self, bytes: &[u8], password: &str) -> Result<(), String> {
        let file: VaultFile = serde_json::from_slice(bytes).map_err(|_| "文件不是有效的 Scrinova 备份".to_string())?;
        if file.format != "scrinova-vault" || !(1..=3).contains(&file.version) {
            return Err("不支持的备份格式版本".into());
        }
        let kek = crypto::derive_kek(password, &file.kdf)?;
        let dek = crypto::unseal(&kek, &hex_decode(&file.wrapped_dek)?)?;
        let mut dek_arr = [0u8; KEY_LEN];
        dek_arr.copy_from_slice(&dek);
        self.dek = Some(dek_arr);

        let deopt = |s: &Option<String>| -> Result<Option<Vec<u8>>, String> {
            match s {
                None => Ok(None),
                Some(v) => hex_decode(v).map(Some),
            }
        };

        self.conn.execute("DELETE FROM accounts", []).map_err(|e| e.to_string())?;
        self.conn.execute("DELETE FROM secrets", []).map_err(|e| e.to_string())?;
        if self.legacy_table_exists("groups")? {
            self.conn.execute("DELETE FROM groups", []).map_err(|e| e.to_string())?;
        }
        self.conn.execute("DELETE FROM meta WHERE key != 'settings'", []).map_err(|e| e.to_string())?;

        if file.version >= 2 {
            self.set_meta("format_version", b"2")?;
            self.set_meta("kdf", &serde_json::to_vec(&file.kdf).map_err(|e| e.to_string())?)?;
            self.set_meta("wrapped_dek", &hex_decode(&file.wrapped_dek)?)?;
            self.set_meta("v2_migrated", b"1")?;
            // 旧版导出的分组名折叠为标签（新导出 groups 为空、group_id 为空，无操作）
            let group_names: std::collections::HashMap<String, String> = file
                .groups
                .iter()
                .filter_map(|g| {
                    hex_decode(&g.name_enc)
                        .ok()
                        .and_then(|b| self.unseal_str(&b).ok())
                        .map(|n| (g.id.clone(), n))
                })
                .filter(|(_, n)| !n.trim().is_empty())
                .collect();
            for a in &file.accounts {
                let mut tags: Vec<String> = match &a.tags_enc {
                    None => Vec::new(),
                    Some(h) => {
                        let b = hex_decode(h)?;
                        self.unseal_json(&b)?
                    }
                };
                if let Some(gname) = group_names.get(&a.group_id) {
                    if !tags.iter().any(|t| t == gname) {
                        tags.push(gname.clone());
                    }
                }
                let url_count: usize = match &a.urls_enc {
                    None => 0,
                    Some(h) => {
                        let b = hex_decode(h)?;
                        self.unseal_json::<Vec<crate::dto::NamedUrl>>(&b)?.len()
                    }
                };
                let dev = a.dev != 0 || url_count > 1 || !tags.is_empty();
                let tags_enc = if tags.is_empty() {
                    None
                } else {
                    Some(hex_encode(&self.seal_json(&tags)?))
                };
                self.conn
                    .execute(
                        "INSERT INTO accounts (id, title_enc, username_enc, password_enc, totp_enc, urls_enc, tags_enc, notes_enc, custom_fields_enc, dev, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                        params![
                            a.id, hex_decode(&a.title_enc)?, deopt(&a.username_enc)?, deopt(&a.password_enc)?,
                            deopt(&a.totp_enc)?, deopt(&a.urls_enc)?, tags_enc, deopt(&a.notes_enc)?,
                            deopt(&a.custom_fields_enc)?, i64::from(dev), a.favorite, deopt(&a.pw_history_enc)?, a.clone_src, a.is_deleted,
                            a.deleted_at, a.created_at, a.updated_at
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
            // v3：私密保险库条目（v2 快照无此字段，空 Vec 无操作）
            for s in &file.secrets {
                self.conn
                    .execute(
                        "INSERT INTO secrets (id, title_enc, category_enc, fields_enc, notes_enc, favorite, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            s.id, hex_decode(&s.title_enc)?, deopt(&s.category_enc)?,
                            deopt(&s.fields_enc)?, deopt(&s.notes_enc)?, s.favorite,
                            s.is_deleted, s.deleted_at, s.created_at, s.updated_at
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
        } else {
            // v1 备份：先落到旧表结构，再走同一套迁移逻辑
            self.set_meta("format_version", b"1")?;
            self.set_meta("kdf", &serde_json::to_vec(&file.kdf).map_err(|e| e.to_string())?)?;
            self.set_meta("wrapped_dek", &hex_decode(&file.wrapped_dek)?)?;
            self.conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, parent_id TEXT, name_enc BLOB NOT NULL, order_index INTEGER NOT NULL DEFAULT 0);
                 CREATE TABLE IF NOT EXISTS endpoints (id TEXT PRIMARY KEY, folder_id TEXT, name_enc BLOB NOT NULL, url_enc BLOB NOT NULL, favicon TEXT, color INTEGER NOT NULL DEFAULT 0, order_index INTEGER NOT NULL DEFAULT 0, is_deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, endpoint_id TEXT NOT NULL, title_enc BLOB NOT NULL, username_enc BLOB, password_enc BLOB, url_enc BLOB, totp_enc BLOB, notes_enc BLOB, custom_fields_enc BLOB, tags_enc BLOB, favorite INTEGER NOT NULL DEFAULT 0, pw_history_enc BLOB, clone_src TEXT, is_deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);",
            ).map_err(|e| e.to_string())?;
            self.conn.execute("DELETE FROM folders", []).map_err(|e| e.to_string())?;
            self.conn.execute("DELETE FROM endpoints", []).map_err(|e| e.to_string())?;
            self.conn.execute("DELETE FROM entries", []).map_err(|e| e.to_string())?;
            self.conn.execute("DELETE FROM meta WHERE key = 'v2_migrated'", []).map_err(|e| e.to_string())?;
            for f in &file.folders {
                self.conn
                    .execute("INSERT INTO folders (id, parent_id, name_enc, order_index) VALUES (?1, ?2, ?3, ?4)", params![f.id, f.parent_id, hex_decode(&f.name_enc)?, f.order_index])
                    .map_err(|e| e.to_string())?;
            }
            for e in &file.endpoints {
                self.conn
                    .execute(
                        "INSERT INTO endpoints (id, folder_id, name_enc, url_enc, favicon, color, order_index, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                        params![e.id, e.folder_id, hex_decode(&e.name_enc)?, hex_decode(&e.url_enc)?, e.favicon, e.color, e.order_index, e.is_deleted, e.deleted_at, e.created_at, e.updated_at],
                    )
                    .map_err(|e| e.to_string())?;
            }
            for t in &file.entries {
                self.conn
                    .execute(
                        "INSERT INTO entries (id, endpoint_id, title_enc, username_enc, password_enc, url_enc, totp_enc, notes_enc, custom_fields_enc, tags_enc, favorite, pw_history_enc, clone_src, is_deleted, deleted_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                        params![
                            t.id, t.endpoint_id, hex_decode(&t.title_enc)?, deopt(&t.username_enc)?, deopt(&t.password_enc)?,
                            deopt(&t.url_enc)?, deopt(&t.totp_enc)?, deopt(&t.notes_enc)?, deopt(&t.custom_fields_enc)?,
                            deopt(&t.tags_enc)?, t.favorite, deopt(&t.pw_history_enc)?, t.clone_src, t.is_deleted,
                            t.deleted_at, t.created_at, t.updated_at
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
            self.migrate_v1_if_needed()?;
        }
        // v1 数据可能落在带 group_id 的结构上，统一走 v3 折叠（幂等）
        self.conn
            .execute("DELETE FROM meta WHERE key = 'v3_migrated'", [])
            .map_err(|e| e.to_string())?;
        self.migrate_v3_if_needed()?;
        self.migrate_v4_if_needed()?;
        Ok(())
    }
}

// ---------- 搜索分词（纯函数，供 search 与单测复用） ----------

/// 查询分词：按空白切分 + 小写折叠。空查询返回空 Vec。
fn split_query(query: &str) -> Vec<String> {
    query.split_whitespace().map(|w| w.to_lowercase()).collect()
}

/// 多词 AND 判定：每个词至少命中一份干草堆，全部词命中才返回 true。
/// 空词组恒不命中（调用方已挡空查询）。
fn query_matches(needles: &[String], haystacks: &[String]) -> bool {
    !needles.is_empty()
        && needles
            .iter()
            .all(|n| haystacks.iter().any(|h| h.contains(n)))
}

#[cfg(test)]
mod search_query_tests {
    use super::*;

    #[test]
    fn split_query_trims_and_folds_case() {
        assert_eq!(
            split_query("  V6   SIT "),
            vec!["v6".to_string(), "sit".to_string()]
        );
        assert!(split_query("   ").is_empty());
        assert!(split_query("").is_empty());
    }

    #[test]
    fn multi_word_requires_all_terms_across_fields() {
        // "V6 sit"：v6 在标题、sit 在标签「SIT环境」（小写折叠后命中）→ AND 命中
        let haystacks = vec!["v6".into(), "xiongzp@chinagdn.com".into(), "sit环境".into()];
        assert!(query_matches(&split_query("V6 sit"), &haystacks));
        // 缺一个词即不命中
        assert!(!query_matches(&split_query("V6 prod"), &haystacks));
    }

    #[test]
    fn substring_and_single_word_behave_like_before() {
        let haystacks = vec!["v6".into(), "192.168.60.221".into()];
        assert!(query_matches(&split_query("60.221"), &haystacks));
        assert!(!query_matches(&split_query("v7"), &haystacks));
        assert!(!query_matches(&[], &haystacks));
    }
}
