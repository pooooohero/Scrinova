//! HIBP Pwned Passwords 泄露检查（k-anonymity 模型）：
//! 密码 → SHA-1 → 只把前 5 位发给 api.pwnedpasswords.com → 本地比对完整哈希。
//! 密码不离开本机，服务器无法得知查询对象。

use sha1::{Digest, Sha1};
use std::thread::sleep;
use std::time::Duration;

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn agent() -> ureq::Agent {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .build();
    ureq::Agent::new_with_config(config)
}

/// 检查单个密码；返回在泄露库中出现的次数（0 = 未泄露）
pub fn check_password(pw: &str) -> Result<u64, String> {
    let mut hasher = Sha1::new();
    hasher.update(pw.as_bytes());
    let hash = hex_encode(&hasher.finalize());
    let (prefix, suffix) = hash.split_at(5);
    let url = format!("https://api.pwnedpasswords.com/range/{prefix}");
    let resp = agent()
        .get(&url)
        .call()
        .map_err(|e| format!("无法连接 HIBP：{e}"))?;
    if resp.status() != 200 {
        return Err(format!("HIBP 返回 HTTP {}", resp.status()));
    }
    let body = resp
        .into_body()
        .read_to_string()
        .map_err(|e| format!("读取响应失败：{e}"))?;
    for line in body.lines() {
        let mut parts = line.split(':');
        if let (Some(s), Some(c)) = (parts.next(), parts.next()) {
            if s.eq_ignore_ascii_case(suffix) {
                return Ok(c.trim().parse().unwrap_or(1));
            }
        }
    }
    Ok(0)
}

/// 批量检查之间的礼貌间隔（HIBP 免费 API 限流）
const BATCH_DELAY: Duration = Duration::from_millis(400);

pub fn batch_delay() {
    sleep(BATCH_DELAY);
}
