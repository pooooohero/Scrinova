//! Scrinova MCP Server（stdio，JSON-RPC 2.0，一行一条消息）
//!
//! 架构参考 dbx-mcp（crates/dbx-mcp）：**独立于桌面应用的 MCP 二进制**，
//! 通过本地 IPC 代理到应用数据层——对 Scrinova 而言就是复用 scrinova-bridge
//! 管道（Windows 命名管道 / macOS UDS）。本进程**不碰 vault.db、不做任何加解密**：
//! 主程序持有 DEK，锁定时全部工具拒绝（ok:false, error:"locked"），
//! 未运行时报 "scrinova not running"——这是密码管理器应有的安全闸门。
//!
//! 工具（全部只读，按 dbx「Read only」模式的思路收敛）：
//!   vault_status     保险库是否已解锁（帮助 agent 解释失败原因）
//!   search_accounts  关键词搜索（标题/用户名/网址/标签，**不含密码**）
//!   get_credential   按 id 取完整凭证（含密码；SCRINOVA_MCP_ALLOW_SECRETS=0 可关）
//!   get_totp         按 id 取当前动态码与剩余秒数（密钥本身永不出主程序）
//!
//! 配置示例（WorkBuddy / Claude / Cursor 的 mcp.json）：
//!   {"mcpServers":{"scrinova":{"command":"…\\scrinova-mcp.exe"}}}
//!
//! 日志一律写 %TEMP%/kn-mcp.log，stdout 只跑协议。

use std::io::{BufRead, Write};

// ---------- bridge 客户端（平台分支，接口同构 scrinova-host） ----------

#[cfg(windows)]
mod conn {
    use std::io::Write;
    use windows::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL,
        FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_NONE, OPEN_EXISTING,
    };
    use windows::core::PCWSTR;

    const PIPE_NAME: &str = r"\\.\pipe\scrinova-bridge";

    /// 诊断日志（临时目录 kn-mcp.log）：stdout 只跑 MCP 协议，日志绝不外溢
    pub(super) fn mlog(msg: &str) {
        let path = std::env::temp_dir().join("kn-mcp.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{msg}");
        }
    }

    pub(super) struct Conn(windows::Win32::Foundation::HANDLE);

    impl Conn {
        pub(super) fn connect() -> Option<Conn> {
            let name: Vec<u16> = PIPE_NAME.encode_utf16().chain(std::iter::once(0)).collect();
            let h = unsafe {
                CreateFileW(
                    PCWSTR(name.as_ptr()),
                    (FILE_GENERIC_READ | FILE_GENERIC_WRITE).0,
                    FILE_SHARE_NONE,
                    None,
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL,
                    None,
                )
            };
            match h {
                Ok(h) if h != INVALID_HANDLE_VALUE => Some(Conn(h)),
                _ => None,
            }
        }

        /// 发送一行请求（调用方已含换行）；失败返回 false
        pub(super) fn send(&mut self, line: &[u8]) -> bool {
            let mut written = 0u32;
            let ok = unsafe { WriteFile(self.0, Some(line), Some(&mut written), None) };
            if ok.is_err() {
                return false;
            }
            let _ = unsafe { FlushFileBuffers(self.0) };
            true
        }

        /// 读一条响应（消息模式管道一次 ReadFile 读完整条）；EOF/失败返回 None
        pub(super) fn recv(&mut self) -> Option<String> {
            let mut buf = [0u8; 64 * 1024];
            let mut read = 0u32;
            let ok = unsafe { ReadFile(self.0, Some(&mut buf), Some(&mut read), None) };
            match ok {
                Ok(()) if read > 0 => {
                    Some(String::from_utf8_lossy(&buf[..read as usize]).trim().to_string())
                }
                _ => None,
            }
        }
    }

    impl Drop for Conn {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(unix)]
mod conn {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;

    /// socket 路径与主程序 bridge.rs 约定一致（同一用户同一 $TMPDIR）
    fn socket_path() -> std::path::PathBuf {
        std::env::temp_dir().join("scrinova-bridge.sock")
    }

    pub(super) fn mlog(msg: &str) {
        let path = std::env::temp_dir().join("kn-mcp.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{msg}");
        }
    }

    pub(super) struct Conn {
        reader: BufReader<UnixStream>,
        writer: UnixStream,
    }

    impl Conn {
        pub(super) fn connect() -> Option<Conn> {
            let stream = UnixStream::connect(socket_path()).ok()?;
            let reader = BufReader::new(stream.try_clone().ok()?);
            Some(Conn { reader, writer: stream })
        }

        pub(super) fn send(&mut self, line: &[u8]) -> bool {
            self.writer.write_all(line).is_ok() && self.writer.flush().is_ok()
        }

        pub(super) fn recv(&mut self) -> Option<String> {
            let mut line = String::new();
            match self.reader.read_line(&mut line) {
                Ok(0) | Err(_) => None,
                Ok(_) => Some(line.trim().to_string()),
            }
        }
    }
}

use conn::mlog;

// ---------- bridge 抽象（真实走 IPC；测试注入 mock） ----------

/// 一条 bridge 请求 → bridge 应答（原样 JSON）。
/// Err 只表示「连不上主程序」；应用层错误（locked 等）在应答 JSON 里。
trait Bridge: Send + Sync {
    fn call(&self, msg: serde_json::Value) -> Result<serde_json::Value, String>;
}

/// 每次调用独立建连：bridge 服务端每连接一线程、无限实例，
/// 独立连接天然避免「一条连接上串行应答」的锁步问题，也天然抗主程序重启。
struct PipeBridge;

impl PipeBridge {
    /// 建连（Scrinova 可能刚启动：重试 3 次）
    fn connect_with_retry() -> Option<conn::Conn> {
        for _ in 0..3 {
            if let Some(c) = conn::Conn::connect() {
                return Some(c);
            }
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
        None
    }
}

impl Bridge for PipeBridge {
    fn call(&self, msg: serde_json::Value) -> Result<serde_json::Value, String> {
        let mut line = serde_json::to_string(&msg).map_err(|e| e.to_string())?;
        line.push('\n');
        // 首次失败（连接失效等）重连后整体重试一次
        for attempt in 0..2 {
            if attempt > 0 {
                mlog("retry after failed attempt");
            }
            let Some(mut c) = Self::connect_with_retry() else {
                return Err("scrinova not running".to_string());
            };
            if !c.send(line.as_bytes()) {
                mlog("send failed");
                continue;
            }
            match c.recv() {
                Some(resp) => {
                    let v: serde_json::Value = serde_json::from_str(&resp)
                        .map_err(|_| "bad bridge response".to_string())?;
                    return Ok(v);
                }
                None => {
                    mlog("recv failed");
                    continue;
                }
            }
        }
        Err("scrinova not running".to_string())
    }
}

/// 统一把 bridge 应答压成 (ok, payload) / 错误文本
fn bridge_ok(resp: Result<serde_json::Value, String>) -> Result<serde_json::Value, String> {
    match resp {
        Ok(v) if v.get("ok").and_then(|b| b.as_bool()) == Some(true) => Ok(v),
        Ok(v) => Err(v
            .get("error")
            .and_then(|e| e.as_str())
            .unwrap_or("unknown bridge error")
            .to_string()),
        Err(e) => Err(e),
    }
}

/// 面向 agent 的错误提示（带解决动作，与扩展 content.js 的文案口径一致）
fn friendly_error(e: &str) -> String {
    match e {
        "locked" => "Scrinova 已锁定：请打开应用输入主密码解锁后重试".to_string(),
        "scrinova not running" => "Scrinova 未运行：请先启动 Scrinova 桌面程序".to_string(),
        _ => format!("Scrinova 错误：{e}"),
    }
}

// ---------- 工具实现（与传输无关，便于单测） ----------

const TOOL_NAMES: [&str; 4] = ["vault_status", "search_accounts", "get_credential", "get_totp"];

fn tool_definitions() -> serde_json::Value {
    serde_json::json!({
        "tools": [
            {
                "name": "vault_status",
                "description": "查询 Scrinova 保险库状态（是否解锁）。调用其他工具前可用它判断可用性。",
                "inputSchema": { "type": "object", "properties": {}, "required": [] }
            },
            {
                "name": "search_accounts",
                "description": "按关键词搜索 Scrinova 保险库账号。支持多词（空格分隔，AND 匹配，如 \"V6 sit\"）。匹配应用名/用户名/网址/端点名/标签，返回 id、标题、用户名、端点列表（label+url，可区分客户端/服务端）、标签与是否启用动态码——不含密码。需要 Scrinova 已解锁。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "关键词，支持空格分隔多词（AND），如应用名、用户名、域名片段、环境标签" },
                        "limit": { "type": "integer", "description": "最多返回条数（默认 20，上限 50）" }
                    },
                    "required": ["query"]
                }
            },
            {
                "name": "get_credential",
                "description": "按账号 id 读取完整凭证（用户名/密码/网址列表）。需要 Scrinova 已解锁；可用环境变量 SCRINOVA_MCP_ALLOW_SECRETS=0 禁用。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "account_id": { "type": "string", "description": "search_accounts 返回的账号 id" }
                    },
                    "required": ["account_id"]
                }
            },
            {
                "name": "get_totp",
                "description": "按账号 id 获取 TOTP 动态验证码。策略：提交前最后一步调用本工具；默认 min_remaining=5，当前码剩余不足时自动等到下一窗口返回保证新鲜的码（最多等一个周期，同步阻塞）。返回 code、remaining_seconds 与 expires_at（Unix 秒，过期时刻）。TOTP 密钥本身永不出主程序。",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "account_id": { "type": "string", "description": "search_accounts 返回的账号 id" },
                        "min_remaining": { "type": "integer", "description": "最少剩余秒数（默认 5，0 = 立即返回当前码不等待，上限为一个周期）。剩余不足时本工具会等到下一窗口再返回" }
                    },
                    "required": ["account_id"]
                }
            }
        ]
    })
}

/// 执行一个工具调用：Ok(结果 JSON) / Err(已本地化的错误文本)
fn run_tool(
    bridge: &dyn Bridge,
    allow_secrets: bool,
    name: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    match name {
        "vault_status" => {
            let resp = bridge_ok(bridge.call(serde_json::json!({"type": "status"})))?;
            let unlocked = resp.get("unlocked").and_then(|b| b.as_bool()).unwrap_or(false);
            Ok(serde_json::json!({
                "unlocked": unlocked,
                "hint": if unlocked { None } else { Some("保险库已锁定：请打开 Scrinova 应用输入主密码解锁后重试") },
            }))
        }
        "search_accounts" => {
            let query = args
                .get("query")
                .and_then(|q| q.as_str())
                .map(str::trim)
                .filter(|q| !q.is_empty())
                .ok_or("query 不能为空：请给出应用名 / 用户名 / 网址 / 标签关键词")?;
            let limit = args
                .get("limit")
                .and_then(|l| l.as_u64())
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let resp = bridge_ok(bridge.call(serde_json::json!({"type": "search", "query": query})))?;
            let mut hits: Vec<serde_json::Value> = resp
                .get("hits")
                .and_then(|h| h.as_array())
                .cloned()
                .unwrap_or_default();
            let total = hits.len();
            hits.truncate(limit);
            Ok(serde_json::json!({
                "total": total,
                "returned": hits.len(),
                "hits": hits,
                "hint": if hits.is_empty() { Some("没有匹配的账号：可换个关键词，或确认账号的「网址」字段包含该站点") } else { None },
            }))
        }
        "get_credential" => {
            if !allow_secrets {
                return Err("已在 MCP 配置中禁用密码读取（SCRINOVA_MCP_ALLOW_SECRETS=0）；如需开启请修改 MCP 配置的环境变量".to_string());
            }
            let aid = args
                .get("account_id")
                .and_then(|a| a.as_str())
                .filter(|s| !s.is_empty())
                .ok_or("account_id 不能为空（先用 search_accounts 查询）")?;
            let resp = bridge_ok(bridge.call(serde_json::json!({"type": "credential", "account_id": aid})))?;
            let acc = resp.get("account").cloned().unwrap_or(serde_json::Value::Null);
            Ok(serde_json::json!({
                "account": acc,
                "hint": if acc.get("totp_enabled") == Some(&serde_json::json!(true)) {
                    Some("该账号启用了动态验证码：提交登录前用 get_totp 取当前验证码")
                } else { None },
            }))
        }
        "get_totp" => {
            let aid = args
                .get("account_id")
                .and_then(|a| a.as_str())
                .filter(|s| !s.is_empty())
                .ok_or("account_id 不能为空（先用 search_accounts 查询）")?;
            // 工具级保证：默认要求剩余 ≥5 秒，不足时主程序等到下一窗口返回新码
            let min_remaining = args
                .get("min_remaining")
                .and_then(|m| m.as_u64())
                .unwrap_or(5)
                .min(60);
            let resp = bridge_ok(bridge.call(
                serde_json::json!({"type": "totp", "account_id": aid, "min_remaining": min_remaining}),
            ))?;
            Ok(serde_json::json!({
                "code": resp.get("code").cloned().unwrap_or_default(),
                "remaining_seconds": resp.get("remaining").cloned().unwrap_or_default(),
                "expires_at": resp.get("expires_at").cloned().unwrap_or_default(),
                "hint": "动态码随周期滚动：请在 expires_at 前提交；若流程延迟导致过期，重新调用本工具即可（剩余不足时自动等到下一窗口返回新码）",
            }))
        }
        other => Err(format!("未知工具：{other}（可用工具：{}）", TOOL_NAMES.join(" / "))),
    }
}

// ---------- MCP / JSON-RPC 协议层（跨平台，可单测） ----------

const PROTOCOL_FALLBACK: &str = "2024-11-05";

/// 处理一行 MCP 请求，返回应答行（None = 通知/无应答）。
/// line 已去除首尾空白。
fn handle_rpc(
    line: &str,
    bridge: &dyn Bridge,
    allow_secrets: bool,
) -> Option<String> {
    let v: serde_json::Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => {
            return Some(jsonrpc_error(serde_json::Value::Null, -32700, "Parse error"));
        }
    };
    // JSON-RPC 批量（数组）不在 MCP stdio 的用法内
    if !v.is_object() {
        return Some(jsonrpc_error(serde_json::Value::Null, -32600, "Invalid Request"));
    }
    let id = v.get("id").cloned().unwrap_or(serde_json::Value::Null);
    let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
    // 通知（无 id 字段）不应答；JSON-RPC 规定通知请求没有 id
    if v.get("id").is_none() || method.starts_with("notifications/") {
        mlog(&format!("notify {method} (no reply)"));
        return None;
    }
    let result: Result<serde_json::Value, (i64, String)> = match method {
        "initialize" => {
            let client_ver = v
                .pointer("/params/protocolVersion")
                .and_then(|p| p.as_str())
                .unwrap_or(PROTOCOL_FALLBACK);
            // 所有实现的工具在不同协议版本间形状一致：原样回显客户端版本，
            // 保证新旧客户端（2024-11-05 …）都能握手成功
            let ver = if client_ver.is_empty() { PROTOCOL_FALLBACK } else { client_ver };
            Ok(serde_json::json!({
                "protocolVersion": ver,
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "scrinova",
                    "title": "Scrinova 密码管理器",
                    "version": env!("CARGO_PKG_VERSION"),
                },
                "instructions": "Scrinova 保险库只读工具。先 search_accounts 找账号（无密码），再用 get_credential / get_totp 取凭证。主程序未运行或锁定时工具会明确报错。",
            }))
        }
        "ping" => Ok(serde_json::json!({})),
        "tools/list" => Ok(tool_definitions()),
        "resources/list" => Ok(serde_json::json!({ "resources": [] })),
        "prompts/list" => Ok(serde_json::json!({ "prompts": [] })),
        "tools/call" => {
            let params = v.get("params").cloned().unwrap_or(serde_json::Value::Null);
            let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(serde_json::json!({}));
            mlog(&format!("tools/call {name}"));
            match run_tool(bridge, allow_secrets, name, &args) {
                Ok(payload) => {
                    let text = serde_json::to_string_pretty(&payload)
                        .unwrap_or_else(|_| format!("{payload}"));
                    Ok(serde_json::json!({
                        "content": [ { "type": "text", "text": text } ],
                        "isError": false,
                    }))
                }
                Err(e) => {
                    let msg = friendly_error(&e);
                    Ok(serde_json::json!({
                        "content": [ { "type": "text", "text": msg } ],
                        "isError": true,
                    }))
                }
            }
        }
        other => Err((-32601, format!("Method not found: {other}"))),
    };
    Some(match result {
        Ok(res) => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": res }).to_string(),
        Err((code, message)) => jsonrpc_error(id, code, &message),
    })
}

fn jsonrpc_error(id: serde_json::Value, code: i64, message: &str) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message },
    })
    .to_string()
}

fn allow_secrets_enabled() -> bool {
    match std::env::var("SCRINOVA_MCP_ALLOW_SECRETS") {
        Ok(v) => !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no" | "off"),
        Err(_) => true,
    }
}

fn main() {
    let allow_secrets = allow_secrets_enabled();
    mlog(&format!(
        "scrinova-mcp start pid={} allow_secrets={allow_secrets}",
        std::process::id()
    ));
    let bridge = PipeBridge;
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        mlog(&format!("req len={} type={}", trimmed.len(), {
            serde_json::from_str::<serde_json::Value>(&trimmed)
                .ok()
                .and_then(|v| v.get("method").and_then(|m| m.as_str()).map(|s| s.to_string()))
                .unwrap_or_default()
        }));
        if let Some(resp) = handle_rpc(&trimmed, &bridge, allow_secrets) {
            if out.write_all(resp.as_bytes()).is_err() || out.write_all(b"\n").is_err() {
                mlog("stdout write failed -> exit");
                break;
            }
            let _ = out.flush();
        }
    }
    mlog("scrinova-mcp exit (stdin closed)");
}

// ---------- 单测（MockBridge，不走 IPC） ----------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct MockBridge {
        /// 工具名 → 固定应答；None = 模拟「未运行」
        replies: Mutex<std::collections::HashMap<String, serde_json::Value>>,
        fail_all: bool,
    }

    impl MockBridge {
        fn new() -> Self {
            let mut replies = std::collections::HashMap::new();
            replies.insert(
                "status".to_string(),
                serde_json::json!({ "ok": true, "unlocked": true }),
            );
            replies.insert(
                "search".to_string(),
                serde_json::json!({ "ok": true, "hits": [
                    { "account_id": "a1", "title": "示例站", "username": "u1", "totp_enabled": true, "totp_period": 30, "tags": [] },
                    { "account_id": "a2", "title": "另一站", "username": "u2", "totp_enabled": false, "totp_period": null, "tags": [] },
                ]}),
            );
            replies.insert(
                "credential".to_string(),
                serde_json::json!({ "ok": true, "account": {
                    "id": "a1", "title": "示例站", "username": "u1", "password": "p@ss",
                    "urls": [{ "label": "网址", "url": "https://demo.example.com" }],
                    "totp_enabled": true, "tags": [], "notes": ""
                }}),
            );
            replies.insert(
                "totp".to_string(),
                serde_json::json!({ "ok": true, "code": "123456", "remaining": 21 }),
            );
            Self { replies: Mutex::new(replies), fail_all: false }
        }

        fn locked() -> Self {
            let s = Self::new();
            // 全部应答改成 locked
            let mut map = s.replies.lock().unwrap();
            for (_, v) in map.iter_mut() {
                *v = serde_json::json!({ "ok": false, "error": "locked" });
            }
            drop(map);
            s
        }
    }

    impl Bridge for MockBridge {
        fn call(&self, msg: serde_json::Value) -> Result<serde_json::Value, String> {
            if self.fail_all {
                return Err("scrinova not running".to_string());
            }
            let kind = msg.get("type").and_then(|t| t.as_str()).unwrap_or("").to_string();
            let map = self.replies.lock().unwrap();
            map.get(&kind).cloned().ok_or_else(|| "no mock".to_string())
        }
    }

    fn call_tool(
        bridge: &dyn Bridge,
        allow_secrets: bool,
        name: &str,
        args: serde_json::Value,
    ) -> (bool, String) {
        let resp = handle_rpc(
            &serde_json::json!({
                "jsonrpc": "2.0", "id": 1,
                "method": "tools/call",
                "params": { "name": name, "arguments": args },
            })
            .to_string(),
            bridge,
            allow_secrets,
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
        (
            v.pointer("/result/isError").and_then(|b| b.as_bool()) != Some(true),
            v.pointer("/result/content/0/text").unwrap().as_str().unwrap().to_string(),
        )
    }

    #[test]
    fn initialize_echoes_client_version() {
        let b = MockBridge::new();
        let resp = handle_rpc(
            &serde_json::json!({
                "jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "t" } },
            })
            .to_string(),
            &b,
            true,
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
        assert_eq!(v.pointer("/result/protocolVersion").unwrap(), "2025-03-26");
        assert_eq!(v.pointer("/result/serverInfo/name").unwrap(), "scrinova");
    }

    #[test]
    fn tools_list_contains_four_tools() {
        let b = MockBridge::new();
        let resp = handle_rpc(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }).to_string(),
            &b,
            true,
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&resp).unwrap();
        let names: Vec<&str> = v
            .pointer("/result/tools")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t.get("name").unwrap().as_str().unwrap())
            .collect();
        assert_eq!(names, TOOL_NAMES.to_vec());
    }

    #[test]
    fn notification_gets_no_reply() {
        let b = MockBridge::new();
        assert!(handle_rpc(
            &serde_json::json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })
                .to_string(),
            &b,
            true,
        )
        .is_none());
    }

    #[test]
    fn parse_error_is_32700() {
        let b = MockBridge::new();
        let resp = handle_rpc("not-json", &b, true).unwrap();
        assert!(resp.contains("-32700"));
    }

    #[test]
    fn unknown_method_is_32601() {
        let b = MockBridge::new();
        let resp = handle_rpc(
            &serde_json::json!({ "jsonrpc": "2.0", "id": 9, "method": "nope/x" }).to_string(),
            &b,
            true,
        )
        .unwrap();
        assert!(resp.contains("-32601"));
    }

    #[test]
    fn search_returns_hits_without_password() {
        let b = MockBridge::new();
        let (ok, text) = call_tool(&b, true, "search_accounts", serde_json::json!({ "query": "示例" }));
        assert!(ok, "{text}");
        assert!(text.contains("a1"));
        assert!(!text.contains("password"), "搜索结果不得含密码字段");
    }

    #[test]
    fn search_limit_clamps() {
        let b = MockBridge::new();
        let (ok, text) = call_tool(&b, true, "search_accounts", serde_json::json!({ "query": "x", "limit": 1 }));
        assert!(ok);
        assert!(text.contains("\"returned\": 1"));
    }

    #[test]
    fn credential_gated_by_allow_secrets() {
        let b = MockBridge::new();
        let (ok, text) = call_tool(&b, false, "get_credential", serde_json::json!({ "account_id": "a1" }));
        assert!(!ok);
        assert!(text.contains("SCRINOVA_MCP_ALLOW_SECRETS"));
        let (ok, text) = call_tool(&b, true, "get_credential", serde_json::json!({ "account_id": "a1" }));
        assert!(ok, "{text}");
        assert!(text.contains("p@ss"));
    }

    #[test]
    fn totp_returns_code_and_remaining() {
        let b = MockBridge::new();
        let (ok, text) = call_tool(&b, true, "get_totp", serde_json::json!({ "account_id": "a1" }));
        assert!(ok, "{text}");
        assert!(text.contains("123456"));
        assert!(text.contains("21"));
    }

    #[test]
    fn locked_error_is_friendly() {
        let b = MockBridge::locked();
        let (ok, text) = call_tool(&b, true, "vault_status", serde_json::json!({}));
        assert!(!ok);
        assert!(text.contains("已锁定"));
        let (ok, text) = call_tool(&b, true, "search_accounts", serde_json::json!({ "query": "x" }));
        assert!(!ok);
        assert!(text.contains("已锁定"));
    }

    #[test]
    fn not_running_error_is_friendly() {
        let b = MockBridge { replies: Mutex::new(std::collections::HashMap::new()), fail_all: true };
        let (ok, text) = call_tool(&b, true, "get_totp", serde_json::json!({ "account_id": "a1" }));
        assert!(!ok);
        assert!(text.contains("未运行"));
    }

    #[test]
    fn unknown_tool_is_error() {
        let b = MockBridge::new();
        let (ok, text) = call_tool(&b, true, "nope", serde_json::json!({}));
        assert!(!ok);
        assert!(text.contains("未知工具"));
    }
}
