//! WebDAV 同步：把加密快照 PUT 到远端 / 从远端 GET。
//! 只用 ureq + 手写 http::Request（PROPFIND/MKCOL 等非标准方法）。
//! 同步内容 = vault.export_bytes(None)，即用主密码解密的同一种加密快照。

use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(30);

fn agent() -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        // 4xx/5xx 必须以 Response 返回。ureq 3 默认 http_status_as_error=true，
        // 会把 401/404/409 当传输错误抛出（错误文本形如 "http status: 401"），
        // 下面的状态码匹配分支将全部失效——用户看到裸错误而非友好提示，
        // 上传 409 自动建目录的重试也永远不会触发。
        .http_status_as_error(false)
        // 放行 MKCOL/PROPFIND 等 WebDAV 扩展方法。ureq-proto 硬编码了标准方法
        // 白名单（GET/HEAD/POST/PUT/DELETE/CONNECT/OPTIONS/TRACE/PATCH），
        // 非标准方法一律报 MethodVersionMismatch("MKCOL not valid for HTTP version")，
        // 上传 409 自动建目录的 MKCOL 就发不出去。
        .allow_non_standard_methods(true)
        .build();
    ureq::Agent::new_with_config(config)
}

/// Basic 认证头
fn auth_header(user: &str, pass: &str) -> String {
    use base64::Engine;
    let raw = format!("{user}:{pass}");
    format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(raw))
}

/// URL 路径段编码（保留 /，其余按 RFC3986 非保留字符集编码）
fn encode_segment(seg: &str) -> String {
    let mut out = String::new();
    for b in seg.bytes() {
        let c = b as char;
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~') {
            out.push(c);
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

/// base + path 拼成完整 URL；path 逐段编码
fn join_url(base: &str, path: &str) -> Result<String, String> {
    let base = base.trim().trim_end_matches('/');
    let path = path.trim().trim_matches('/');
    if base.is_empty() {
        return Err("WebDAV 地址不能为空".into());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("WebDAV 地址必须以 http:// 或 https:// 开头".into());
    }
    if path.is_empty() {
        return Err("远端快照路径不能为空".into());
    }
    let encoded: Vec<String> = path.split('/').map(encode_segment).collect();
    Ok(format!("{}/{}", base, encoded.join("/")))
}

/// 构造任意方法的请求（WebDAV 的 PROPFIND / MKCOL 不在 ureq 快捷函数里）
fn request(method: &str, url: &str, user: &str, pass: &str) -> Result<ureq::http::Request<Vec<u8>>, String> {
    let m = ureq::http::Method::from_bytes(method.as_bytes())
        .map_err(|_| format!("不支持的 HTTP 方法: {method}"))?;
    ureq::http::Request::builder()
        .method(m)
        .uri(url)
        .header("Authorization", auth_header(user, pass))
        .body(Vec::new())
        .map_err(|e| format!("构造请求失败: {e}"))
}

fn send(req: ureq::http::Request<Vec<u8>>) -> Result<ureq::http::Response<ureq::Body>, String> {
    agent().run(req).map_err(|e| format!("网络请求失败: {e}"))
}

/// 测试连接：对 base URL 发 OPTIONS，WebDAV 服务应返回 2xx
pub fn test_connection(url: &str, user: &str, pass: &str) -> Result<(), String> {
    // 剪贴板粘贴常见尾部空白/换行；应用密码类凭据不含首尾空格，统一去掉
    let user = user.trim();
    let pass = pass.trim();
    let base = url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("WebDAV 地址不能为空".into());
    }
    if !base.starts_with("http://") && !base.starts_with("https://") {
        return Err("WebDAV 地址必须以 http:// 或 https:// 开头".into());
    }
    if base.starts_with("http://") {
        // 不硬性禁止，但提示风险
        eprintln!("[webdav] 警告：使用未加密的 http 连接");
    }
    let resp = send(request("OPTIONS", base, user, pass)?)?;
    let status = resp.status().as_u16();
    match status {
        200..=299 => Ok(()),
        401 | 403 => Err("认证失败：请检查用户名和密码".into()),
        s => Err(format!("连接失败：服务器返回 HTTP {s}")),
    }
}

/// 上传快照：PUT；父目录缺失（409）时自动 MKCOL 逐级创建后重试
pub fn upload(
    url: &str,
    user: &str,
    pass: &str,
    remote_path: &str,
    data: &[u8],
) -> Result<(), String> {
    // 同 test_connection：粘贴带入的空白统一 trim
    let user = user.trim();
    let pass = pass.trim();
    let full = join_url(url, remote_path)?;
    let status = put_once(&full, user, pass, data)?;
    if status == 409 {
        // 父目录不存在：从 base 开始逐级 MKCOL
        let base = url.trim().trim_end_matches('/');
        let rel: Vec<&str> = remote_path.trim().trim_matches('/').split('/').collect();
        let mut acc = String::new();
        for seg in &rel[..rel.len().saturating_sub(1)] {
            acc.push('/');
            acc.push_str(seg);
            let dir_url = format!("{}{}", base, encode_segment_path(&acc));
            let req = request("MKCOL", &dir_url, user, pass)?;
            // 405 = 已存在，忽略；其余失败也先继续，最后靠 PUT 结果判断，
            // 但失败原因要留在诊断输出里（吞错会让人查不到为什么目录没建成）
            match send(req) {
                Ok(resp) => {
                    let s = resp.status().as_u16();
                    if s >= 300 && s != 405 {
                        eprintln!("[webdav] MKCOL {dir_url} -> HTTP {s}");
                    }
                }
                Err(e) => eprintln!("[webdav] MKCOL {dir_url} 发送失败: {e}"),
            }
        }
        let status = put_once(&full, user, pass, data)?;
        return map_put_status(status);
    }
    map_put_status(status)
}

/// 把已编码好的相对路径拼上（acc 形如 "/a/b"）
fn encode_segment_path(acc: &str) -> String {
    let encoded: Vec<String> = acc.trim_matches('/').split('/').map(encode_segment).collect();
    format!("/{}", encoded.join("/"))
}

fn put_once(full_url: &str, user: &str, pass: &str, data: &[u8]) -> Result<u16, String> {
    let mut req = request("PUT", full_url, user, pass)?;
    req.headers_mut().insert(
        "Content-Type",
        ureq::http::HeaderValue::from_static("application/json"),
    );
    *req.body_mut() = data.to_vec();
    let resp = send(req)?;
    Ok(resp.status().as_u16())
}

fn map_put_status(status: u16) -> Result<(), String> {
    match status {
        200..=299 => Ok(()),
        401 | 403 => Err("认证失败：请检查用户名和密码".into()),
        407 => Err("WebDAV 服务器要求代理认证".into()),
        413 => Err("快照文件超出服务器大小限制".into()),
        s => Err(format!("上传失败：服务器返回 HTTP {s}")),
    }
}

/// 下载快照字节
pub fn download(url: &str, user: &str, pass: &str, remote_path: &str) -> Result<Vec<u8>, String> {
    // 同 test_connection：粘贴带入的空白统一 trim
    let user = user.trim();
    let pass = pass.trim();
    let full = join_url(url, remote_path)?;
    let mut resp = send(request("GET", &full, user, pass)?)?;
    let status = resp.status().as_u16();
    match status {
        200..=299 => {
            let buf = resp
                .body_mut()
                .read_to_vec()
                .map_err(|e| format!("读取响应失败: {e}"))?;
            if buf.is_empty() {
                return Err("远端快照内容为空".into());
            }
            Ok(buf)
        }
        401 | 403 => Err("认证失败：请检查用户名和密码".into()),
        404 | 410 => Err("远端不存在该快照，请先上传".into()),
        s => Err(format!("下载失败：服务器返回 HTTP {s}")),
    }
}
