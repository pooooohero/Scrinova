//! 联网抓取站点图标，返回 data URL 供前端 <img> 直接使用。
//!
//! 抓取阶段（每段独立限时，避免被「连不上的协议」把预算吃光）：
//!   1. 主协议下：**用户地址所在目录**的固定路径 → 站点根的固定路径
//!      （favicon.ico / .png / .svg / apple-touch-icon ×2）
//!   2. 解析 HTML 找 `<link rel="icon">`：先抓**用户填的那个页面**，再抓站点根
//!   3. 最后才试备选协议（很多内网只开 443，http 会一直挂到超时）
//!
//! 关键教训：
//!   - **必须保留端口和路径前缀**。`https://host:8443/app/login` 的图标通常在
//!     `/app/favicon.ico`，只探根路径必然 404（内网系统大多挂在子路径下）。
//!   - **HTML 解析必须排在备选协议之前**。`http://` 在只开 443 的内网站点上会挂满
//!     超时；若把它插在中间，登录页 / 路由器页（301 到 /cgi-bin/luci/）永远解析不到。
//!   - **跳转只允许留在同一主机**。实测 www.chinagdn.com 会 301 到别的域名，
//!     跟随就会抓到「别人家的图标」，比抓不到更糟。
//!
//! 刻意不使用第三方图标服务（Google / DuckDuckGo）：未知域名会返回通用地球图标。
//!
//! 缓存：内存 + 磁盘（`<数据目录>/favicons/<host[:port]>.txt`）
//!   - 抓到：永久缓存
//!   - 没抓到：缓存 24 小时

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 单个请求超时
const TIMEOUT: Duration = Duration::from_secs(4);
/// 阶段 1（主协议固定路径）
const PHASE1: Duration = Duration::from_secs(6);
/// 阶段 2 截止（相对开始时间）：给 HTML 解析留约 5 秒
const HTML_END: Duration = Duration::from_secs(11);
/// 阶段 3（备选协议）单段上限
const PHASE3: Duration = Duration::from_secs(4);
/// 整体上限
const TOTAL: Duration = Duration::from_secs(15);

const MIN_BYTES: usize = 40;
const MAX_BYTES: usize = 200 * 1024;
const MAX_HTML_BYTES: usize = 512 * 1024;
/// 「没抓到」的磁盘缓存有效期
const MISS_TTL_SECS: u64 = 24 * 60 * 60;
/// HTML 里解析出的图标最多再试几个
const MAX_HTML_ICONS: usize = 3;

const UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Scrinova/0.1";

const PATHS: [&str; 5] = [
    "favicon.ico",
    "favicon.png",
    "favicon.svg",
    "apple-touch-icon.png",
    "apple-touch-icon-precomposed.png",
];

/// 诊断开关：设置环境变量 KN_FAVICON_DEBUG=1 后，抓取过程会打到 stderr
/// （配合 `cargo run --bin favtest` 定位「为什么这个站点抓不到」）
fn dbg(msg: &str) {
    if std::env::var_os("KN_FAVICON_DEBUG").is_some() {
        eprintln!("[favicon] {msg}");
    }
}

fn mem() -> &'static Mutex<HashMap<String, Option<String>>> {
    static C: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_dir() -> &'static OnceLock<PathBuf> {
    static D: OnceLock<PathBuf> = OnceLock::new();
    &D
}

/// 由 lib.rs 在启动时调用，指定磁盘缓存目录
pub fn init_cache_dir(data_dir: &Path) {
    let d = data_dir.join("favicons");
    let _ = std::fs::create_dir_all(&d);
    // 缓存格式版本：抓取策略升级后清掉旧结论，避免「以前抓不到」一直生效
    let marker = d.join(".v2");
    if !marker.exists() {
        if let Ok(rd) = std::fs::read_dir(&d) {
            for e in rd.flatten() {
                if e.path().extension().map(|x| x == "txt").unwrap_or(false) {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        let _ = std::fs::write(&marker, b"1");
    }
    let _ = cache_dir().set(d);
}

/// 与抓取一致的 host[:port] 解析（去凭证、小写、去尾点）；解析失败返回 None。
/// 导出扩展包时用它对齐账号 URL 与图标缓存键。
pub fn host_port_of(raw: &str) -> Option<String> {
    let s = raw.trim();
    let rest = match s.split_once("://") {
        Some((_, r)) => r,
        None => s,
    };
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?.trim();
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => (h, Some(p)),
        _ => (authority, None),
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    Some(match port {
        Some(p) => format!("{host}:{p}"),
        None => host,
    })
}

/// 已抓到的站点图标（hostPort → dataUrl）。导出扩展包时随行——浏览器扩展
/// 无法关闭证书校验，内网自签站点在扩展端永远抓不到，桌面中转是唯一通路。
pub fn cached_icon(host_port: &str) -> Option<String> {
    if let Ok(c) = mem().lock() {
        if let Some(Some(d)) = c.get(host_port) {
            return Some(d.clone());
        }
    }
    disk_get(host_port).and_then(|hit| hit)
}

/// 清空内存 + 磁盘缓存（设置里的「清除图标缓存」）
pub fn clear_cache() -> Result<usize, String> {
    let mut n = 0;
    if let Ok(mut c) = mem().lock() {
        n = c.len();
        c.clear();
    }
    if let Some(d) = cache_dir().get() {
        if let Ok(rd) = std::fs::read_dir(d) {
            for e in rd.flatten() {
                if e.path().extension().map(|x| x == "txt").unwrap_or(false)
                    && std::fs::remove_file(e.path()).is_ok()
                {
                    n += 1;
                }
            }
        }
    }
    Ok(n)
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn cache_file(key: &str) -> Option<PathBuf> {
    let d = cache_dir().get()?;
    let safe: String = key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    Some(d.join(format!("{safe}.txt")))
}

/// Some(Some(data)) 命中 / Some(None) 已缓存失败（未过期）/ None 需要重新抓
fn disk_get(key: &str) -> Option<Option<String>> {
    let txt = std::fs::read_to_string(cache_file(key)?).ok()?;
    let mut it = txt.splitn(2, '\n');
    let tag = it.next()?.trim();
    let rest = it.next().unwrap_or("").trim().to_string();
    match tag {
        "1" if rest.starts_with("data:") => Some(Some(rest)),
        "0" => {
            let t: u64 = rest.parse().ok()?;
            if now_secs().saturating_sub(t) < MISS_TTL_SECS {
                Some(None)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn disk_put(key: &str, val: &Option<String>) {
    if let Some(p) = cache_file(key) {
        let body = match val {
            Some(d) => format!("1\n{d}"),
            None => format!("0\n{}", now_secs()),
        };
        let _ = std::fs::write(p, body);
    }
}

fn agent() -> ureq::Agent {
    build_agent(false)
}

fn build_agent(insecure: bool) -> ureq::Agent {
    let mut cfg = ureq::Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        // 4xx/5xx 不要当错误抛：登录页/403 页面里照样有 <link rel="icon">
        // （ureq 默认 http_status_as_error = true，会把 403 的 HTML 直接丢掉）
        .http_status_as_error(false)
        // 自己处理跳转：必须限制在站点自己的主机内，否则会被跳到别的站点
        // （实测 www.chinagdn.com 会 301 到 www.jysecurity.cn）
        .max_redirects(0);
    if insecure {
        // 内网设备（路由器 / 内部系统）普遍使用自签证书，严格校验必然握手失败。
        // 只用于抓图标：请求不带任何凭证、响应只按图片校验并限制 200KB，
        // 被中间人也只能影响「显示哪个图标」这一个纯装饰结果。
        let tls = ureq::tls::TlsConfig::builder()
            .disable_verification(true)
            .build();
        cfg = cfg.tls_config(tls);
    }
    ureq::Agent::new_with_config(cfg.build())
}

/// 是否内网地址（决定要不要用「跳过证书校验」重试）
fn is_private_host(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    let is_ipv4 = parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok());
    if is_ipv4 {
        let o: Vec<u8> = parts.iter().map(|p| p.parse().unwrap_or(0)).collect();
        return o[0] == 10
            || o[0] == 127
            || (o[0] == 172 && (16..=31).contains(&o[1]))
            || (o[0] == 192 && o[1] == 168);
    }
    const SUFFIX: [&str; 6] = [".local", ".internal", ".lan", ".corp", ".home", ".intranet"];
    SUFFIX.iter().any(|s| host.ends_with(s))
}

// ---------- 目标地址解析 ----------

struct Target {
    /// 主机名（不含端口），同主机跳转判断用
    host: String,
    /// host[:port]，拼 URL 与做缓存键
    host_port: String,
    primary: &'static str,
    secondary: &'static str,
    /// 用户填写页面的路径部分（含前导 /）
    page_path: String,
    /// 路径目录（以 / 结尾）
    dir: String,
}

impl Target {
    fn origin(&self, scheme: &str) -> String {
        format!("{scheme}://{}", self.host_port)
    }
    fn page(&self, scheme: &str) -> String {
        format!("{scheme}://{}{}", self.host_port, self.page_path)
    }
}

fn target_of(raw: &str) -> Result<Target, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("地址为空".into());
    }
    let (raw_scheme, rest) = match s.split_once("://") {
        Some((sc, r)) => (sc.to_ascii_lowercase(), r.to_string()),
        None => ("https".to_string(), s.to_string()),
    };
    let primary: &'static str = if raw_scheme == "http" { "http" } else { "https" };
    let secondary: &'static str = if primary == "http" { "https" } else { "http" };

    let after = rest.trim_start_matches('/');
    let (authority, path) = match after.find('/') {
        Some(i) => (after[..i].to_string(), after[i..].to_string()),
        None => (after.to_string(), "/".to_string()),
    };
    let authority = authority.rsplit('@').next().unwrap_or("").to_string();
    let (host_raw, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => {
            (h.to_string(), Some(p.to_string()))
        }
        _ => (authority.clone(), None),
    };
    let host = host_raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host.contains(' ') || !host.contains('.') {
        return Err("无法从地址中解析出主机名".into());
    }
    let host_port = match &port {
        Some(p) => format!("{host}:{p}"),
        None => host.clone(),
    };

    let clean_path = path.split(['?', '#']).next().unwrap_or("/").to_string();
    let clean_path = if clean_path.starts_with('/') {
        clean_path
    } else {
        format!("/{clean_path}")
    };
    let dir = match clean_path.rfind('/') {
        Some(i) => clean_path[..=i].to_string(),
        None => "/".to_string(),
    };

    Ok(Target {
        host,
        host_port,
        primary,
        secondary,
        page_path: clean_path,
        dir,
    })
}

// ---------- 响应处理 ----------

fn host_part(s: &str) -> Option<String> {
    Some(
        s.split(['/', '?', '#'])
            .next()?
            .rsplit('@')
            .next()?
            .split(':')
            .next()?
            .trim()
            .to_ascii_lowercase(),
    )
}

/// 计算跳转目标；`allow_host` 为 Some 时，跳出去（换主机）就返回 None
fn redirect_target(origin: &str, allow_host: Option<&str>, loc: &str) -> Option<String> {
    let l = loc.trim();
    if l.is_empty() {
        return None;
    }
    if l.starts_with("http://") || l.starts_with("https://") {
        let h = host_part(l.split_once("://")?.1)?;
        if let Some(a) = allow_host {
            if h != a {
                return None;
            }
        }
        return Some(l.to_string());
    }
    if let Some(rest) = l.strip_prefix("//") {
        let h = host_part(rest)?;
        if let Some(a) = allow_host {
            if h != a {
                return None;
            }
        }
        let scheme = origin.split("://").next()?;
        return Some(format!("{scheme}://{rest}"));
    }
    if l.starts_with('/') {
        return Some(format!("{origin}{l}"));
    }
    Some(format!("{origin}/{l}"))
}

/// 带跳转控制的 GET，返回 (body, 最终 URL, 状态码)。
/// `allow_host = Some(站点主机)`：跳转必须停在同主机，否则判为失败。
/// `allow_host = None`：允许任意主机（HTML 里显式声明的图标常挂在 CDN 上）。
fn get_follow(
    agent: &ureq::Agent,
    url: &str,
    origin: &str,
    allow_host: Option<&str>,
    max: usize,
) -> Option<(Vec<u8>, String, u16)> {
    let mut cur = url.to_string();
    for _ in 0..4 {
        let resp = agent
            .get(&cur)
            .header("User-Agent", UA)
            .header("Accept", "image/*,text/html;q=0.9,*/*;q=0.8")
            .call()
            .ok()?;
        let status = resp.status().as_u16();
        if (300..400).contains(&status) {
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string())?;
            cur = redirect_target(origin, allow_host, &loc)?;
            continue;
        }
        let body = resp.into_body().read_to_vec().ok()?;
        if body.is_empty() || body.len() > max {
            return None;
        }
        return Some((body, cur, status));
    }
    None
}

/// 按魔数判断图片类型；返回 None 说明不是图片（例如服务器返回了 HTML）
fn sniff(b: &[u8]) -> Option<&'static str> {
    if b.len() < 8 {
        return None;
    }
    if b.starts_with(b"\x00\x00\x01\x00") {
        return Some("image/x-icon");
    }
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if b.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    let head = String::from_utf8_lossy(&b[..b.len().min(300)])
        .trim_start()
        .to_ascii_lowercase();
    if head.starts_with("<svg") || (head.starts_with("<?xml") && head.contains("<svg")) {
        return Some("image/svg+xml");
    }
    None
}

fn to_data_url(bytes: &[u8], mime: &str) -> String {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("data:{mime};base64,{b64}")
}

fn get_image(
    agent: &ureq::Agent,
    url: &str,
    origin: &str,
    allow_host: Option<&str>,
) -> Option<(Vec<u8>, &'static str)> {
    let (body, _final, status) = get_follow(agent, url, origin, allow_host, MAX_BYTES)?;
    if !(200..300).contains(&status) {
        return None;
    }
    if body.len() < MIN_BYTES {
        return None;
    }
    let mime = sniff(&body)?;
    Some((body, mime))
}

/// 依次尝试「用户路径目录 → 站点根」下的固定图标路径
fn try_fixed_paths(
    agent: &ureq::Agent,
    origin: &str,
    dir: &str,
    host: &str,
    deadline: Instant,
) -> Option<(Vec<u8>, &'static str)> {
    // 用户地址的目录优先：内网系统常挂在子路径下（/app/、/cgi-bin/luci/ 等）
    let mut bases = vec![format!("{origin}{dir}")];
    if dir != "/" {
        bases.push(format!("{origin}/"));
    }
    for base in bases {
        for p in PATHS {
            if Instant::now() >= deadline {
                dbg("阶段1：预算用尽");
                return None;
            }
            let url = format!("{base}{p}");
            match get_image(agent, &url, origin, Some(host)) {
                Some(r) => {
                    dbg(&format!("阶段1 命中 {url}"));
                    return Some(r);
                }
                None => dbg(&format!("阶段1 未命中 {url}")),
            }
        }
    }
    None
}

/// 取 HTML 里 `name=...` 的属性值（手写解析，避免引入 HTML 解析依赖）
fn attr_value(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_lowercase();
    let mut idx = 0;
    while let Some(p) = lower[idx..].find(name) {
        let i = idx + p;
        let prev = if i == 0 {
            ' '
        } else {
            lower.as_bytes()[i - 1] as char
        };
        if !(prev.is_ascii_alphanumeric() || prev == '-') {
            let rest = tag[i + name.len()..].trim_start();
            if let Some(r) = rest.strip_prefix('=') {
                let r = r.trim_start();
                let v = if let Some(inner) = r.strip_prefix('"') {
                    inner.split('"').next().unwrap_or("")
                } else if let Some(inner) = r.strip_prefix('\'') {
                    inner.split('\'').next().unwrap_or("")
                } else {
                    r.split_whitespace().next().unwrap_or("")
                };
                if !v.is_empty() {
                    return Some(v.to_string());
                }
            }
        }
        idx = i + name.len();
    }
    None
}

/// 把 href 解析成绝对地址（base 为**取到该 HTML 的页面地址**）
fn resolve(base: &str, href: &str) -> Option<String> {
    let h = href.trim();
    if h.is_empty() || h.starts_with("data:") {
        return None;
    }
    if h.starts_with("http://") || h.starts_with("https://") {
        return Some(h.to_string());
    }
    let scheme = base.split("://").next()?;
    let after = base.split_once("://")?.1;
    let host_end = after.find('/').unwrap_or(after.len());
    let origin = &base[..base.len() - after.len() + host_end];
    if let Some(rest) = h.strip_prefix("//") {
        return Some(format!("{scheme}://{rest}"));
    }
    if h.starts_with('/') {
        return Some(format!("{origin}{h}"));
    }
    // 相对路径：以 base 页面的目录为基准
    let dir = match base.rfind('/') {
        Some(i) if i > origin.len() => base[..=i].to_string(),
        _ => format!("{origin}/"),
    };
    Some(format!("{dir}{h}"))
}

/// 从 HTML 里找出所有 icon link 的绝对地址
fn icons_from_html(html: &str, base_page: &str) -> Vec<String> {
    let lower = html.to_lowercase();
    let mut out = Vec::new();
    let mut idx = 0;
    while let Some(p) = lower[idx..].find("<link") {
        let start = idx + p;
        let end = match lower[start..].find('>') {
            Some(e) => start + e,
            None => break,
        };
        let tag = &html[start..end];
        let tag_l = &lower[start..end];
        idx = end + 1;

        let is_icon = tag_l.contains("rel=\"icon")
            || tag_l.contains("rel='icon")
            || tag_l.contains("rel=icon")
            || tag_l.contains("shortcut icon")
            || tag_l.contains("apple-touch-icon")
            || tag_l.contains("mask-icon")
            || tag_l.contains("fluid-icon");
        if !is_icon {
            continue;
        }
        if let Some(href) = attr_value(tag, "href") {
            if let Some(u) = resolve(base_page, &href) {
                if !out.contains(&u) {
                    out.push(u);
                }
            }
        }
        if out.len() >= MAX_HTML_ICONS {
            break;
        }
    }
    out
}

/// 抓取并解析一个页面，返回 (HTML, 最终地址)。
/// **不要求 200**：登录页常常返回 401/403（实测 LuCI 路由器返回 403 + 完整 HTML），
/// 但页面里照样有 `<link rel="icon">`，所以只按「内容像不像 HTML」判断。
fn fetch_html(agent: &ureq::Agent, url: &str, origin: &str, host: &str) -> Option<(String, String)> {
    let (bytes, final_url, status) = get_follow(agent, url, origin, Some(host), MAX_HTML_BYTES)?;
    if status >= 500 {
        return None;
    }
    let html = String::from_utf8_lossy(&bytes).to_string();
    let head = html[..html.len().min(400)].to_ascii_lowercase();
    if !head.contains("<html") && !head.contains("<!doctype") && !head.contains("<head") {
        return None;
    }
    Some((html, final_url))
}

/// 抓取站点图标。`Ok(None)` = 没有可用图标（已缓存，短期内不再重试）。
pub fn fetch(raw_url: &str) -> Result<Option<String>, String> {
    let start = Instant::now();
    let t = target_of(raw_url)?;
    dbg(&format!(
        "目标 raw={raw_url} host_port={} primary={} dir={} page={}",
        t.host_port,
        t.primary,
        t.dir,
        t.page(t.primary)
    ));

    // 1) 内存缓存
    if let Ok(c) = mem().lock() {
        if let Some(hit) = c.get(&t.host_port) {
            return Ok(hit.clone());
        }
    }
    // 2) 磁盘缓存
    if let Some(hit) = disk_get(&t.host_port) {
        if let Some(d) = &hit {
            if let Ok(mut c) = mem().lock() {
                c.insert(t.host_port.clone(), Some(d.clone()));
            }
        }
        return Ok(hit);
    }

    // 3) 严格校验先试一遍
    let mut result = attempt(&agent(), &t);

    // 4) 内网地址失败后再用「跳过证书校验」试一遍（自签证书是内网常态）
    if result.is_none() && is_private_host(&t.host) {
        dbg("严格校验失败，改用跳过证书校验重试（内网自签证书）");
        result = attempt(&build_agent(true), &t);
    }
    let _ = start;

    if let Ok(mut c) = mem().lock() {
        c.insert(t.host_port.clone(), result.clone());
    }
    disk_put(&t.host_port, &result);
    Ok(result)
}

/// 一轮完整抓取（阶段 1 → 2 → 3），自带时间预算
fn attempt(agent: &ureq::Agent, t: &Target) -> Option<String> {
    let start = Instant::now();
    let mut result: Option<String> = None;

    // 阶段 1：主协议 + 用户目录/站点根的固定路径
    let o1 = t.origin(t.primary);
    if let Some((b, mime)) = try_fixed_paths(agent, &o1, &t.dir, &t.host, start + PHASE1) {
        result = Some(to_data_url(&b, mime));
    }

    // 阶段 2：解析 HTML 的 <link rel="icon">（先用户填的页面，再站点根）
    if result.is_none() && start.elapsed() < TOTAL {
        let deadline = start + HTML_END;
        'pages: for page_url in [t.page(t.primary), format!("{o1}/")] {
            if Instant::now() >= deadline {
                dbg("阶段2：预算用尽");
                break;
            }
            let Some((html, final_url)) = fetch_html(agent, &page_url, &o1, &t.host) else {
                dbg(&format!("阶段2 取不到 HTML：{page_url}"));
                continue;
            };
            let icons = icons_from_html(&html, &final_url);
            dbg(&format!(
                "阶段2 {page_url} → {} 字节 HTML，解析出 {} 个图标",
                html.len(),
                icons.len()
            ));
            for icon_url in icons {
                if Instant::now() >= deadline {
                    dbg("阶段2：解析图标时预算用尽");
                    break 'pages;
                }
                // 站点自己声明的图标地址允许跨主机（常挂在 CDN 上）
                match get_image(agent, &icon_url, &o1, None) {
                    Some((b, mime)) => {
                        dbg(&format!("阶段2 命中 {icon_url}"));
                        result = Some(to_data_url(&b, mime));
                        break 'pages;
                    }
                    None => dbg(&format!("阶段2 图标取不到 {icon_url}")),
                }
            }
        }
    }

    // 阶段 3：备选协议兜底（很多内网只开 443，放最后免得拖死前面的阶段）
    if result.is_none() && start.elapsed() < TOTAL {
        let o2 = t.origin(t.secondary);
        let deadline = Instant::now() + PHASE3;
        if let Some((b, mime)) = try_fixed_paths(agent, &o2, &t.dir, &t.host, deadline) {
            result = Some(to_data_url(&b, mime));
        }
    }

    result
}
