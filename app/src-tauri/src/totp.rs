use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::Sha256;

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct TotpParams {
    pub secret: String,
    #[serde(default = "default_digits")]
    pub digits: u32,
    #[serde(default = "default_period")]
    pub period: u64,
    #[serde(default = "default_algorithm")]
    pub algorithm: String,
}

fn default_digits() -> u32 {
    6
}
fn default_period() -> u64 {
    30
}
fn default_algorithm() -> String {
    "SHA1".into()
}

fn base32_decode(s: &str) -> Result<Vec<u8>, String> {
    let mut bits: u32 = 0;
    let mut nbits: u32 = 0;
    let mut out = Vec::new();
    for ch in s.chars() {
        if ch == '=' || ch == ' ' {
            continue;
        }
        let v = match ch {
            'A'..='Z' => ch as u8 - b'A',
            'a'..='z' => ch as u8 - b'a',
            '2'..='7' => ch as u8 - b'2' + 26,
            _ => return Err(format!("非法 Base32 字符: {ch}")),
        } as u32;
        bits = (bits << 5) | v;
        nbits += 5;
        if nbits >= 8 {
            nbits -= 8;
            out.push((bits >> nbits) as u8);
        }
    }
    Ok(out)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_otpauth(uri: &str) -> Result<TotpParams, String> {
    let uri = uri.trim();
    if let Some(rest) = uri.strip_prefix("otpauth://") {
        let query = rest.split_once('?').map(|(_, q)| q).unwrap_or("");
        let mut secret = String::new();
        let mut params = TotpParams::default();
        for kv in query.split('&') {
            if kv.is_empty() {
                continue;
            }
            let (k, v) = kv.split_once('=').ok_or("otpauth 参数格式错误")?;
            match k.to_ascii_lowercase().as_str() {
                "secret" => secret = percent_decode(v),
                "digits" => params.digits = v.parse().map_err(|_| "digits 参数无效")?,
                "period" => params.period = v.parse().map_err(|_| "period 参数无效")?,
                "algorithm" => params.algorithm = v.to_uppercase(),
                _ => {}
            }
        }
        if secret.is_empty() {
            return Err("otpauth URI 缺少 secret 参数".into());
        }
        params.secret = secret;
        if params.digits < 6 || params.digits > 8 {
            return Err("digits 仅支持 6-8".into());
        }
        if params.period == 0 {
            return Err("period 必须大于 0".into());
        }
        Ok(params)
    } else if uri.is_empty() {
        Err("请输入 otpauth URI 或密钥".into())
    } else {
        Ok(TotpParams {
            secret: uri.to_string(),
            ..TotpParams::default()
        })
    }
}

fn dynamic_truncate(tag: &[u8]) -> u32 {
    let offset = (tag[tag.len() - 1] & 0x0f) as usize;
    ((tag[offset] as u32 & 0x7f) << 24)
        | (tag[offset + 1] as u32) << 16
        | (tag[offset + 2] as u32) << 8
        | (tag[offset + 3] as u32)
}

pub fn generate(p: &TotpParams, now_unix: u64) -> Result<String, String> {
    let key = base32_decode(p.secret.trim())?;
    if key.is_empty() {
        return Err("TOTP 密钥为空".into());
    }
    let counter = now_unix / p.period;
    let msg = counter.to_be_bytes();
    let code = match p.algorithm.as_str() {
        "SHA256" => {
            let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("HMAC key");
            mac.update(&msg);
            dynamic_truncate(&mac.finalize().into_bytes())
        }
        _ => {
            let mut mac = Hmac::<Sha1>::new_from_slice(&key).expect("HMAC key");
            mac.update(&msg);
            dynamic_truncate(&mac.finalize().into_bytes())
        }
    };
    let otp = code % 10u32.pow(p.digits);
    Ok(format!("{:0width$}", otp, width = p.digits as usize))
}

/// 等待决策（纯函数，供 generate_wait 与单测复用）：
/// 剩余秒数不足 min_remaining 时返回应等待的毫秒数（到窗口边界 + 50ms 余量），
/// 否则 None（min_remaining=0 视为不等待；min_remaining clamp 到 period）。
fn wait_millis(remaining: u64, min_remaining: u64, period: u64) -> Option<u64> {
    let min = min_remaining.min(period);
    if min == 0 || remaining >= min {
        None
    } else {
        Some(remaining * 1000 + 50)
    }
}

/// 带最低剩余秒数保证的当前码：剩余不足 min_remaining 时等到下一窗口
/// 边界再取新码（最多等一个周期）。min_remaining=0 时立即返回当前码。
/// 返回 (code, remaining)。
pub fn generate_wait(p: &TotpParams, min_remaining: u64) -> Result<(String, u64), String> {
    loop {
        let now_unix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_secs();
        let remaining = p.period - now_unix % p.period;
        match wait_millis(remaining, min_remaining, p.period) {
            None => {
                let code = generate(p, now_unix)?;
                return Ok((code, remaining));
            }
            Some(ms) => std::thread::sleep(std::time::Duration::from_millis(ms)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6238_vector() {
        // RFC 6238 附录 B 测试向量（SHA1，8 位，T=59，密钥 "12345678901234567890"）
        let secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        let p = TotpParams {
            secret: secret.into(),
            digits: 8,
            period: 30,
            algorithm: "SHA1".into(),
        };
        assert_eq!(generate(&p, 59).unwrap(), "94287082");
    }

    #[test]
    fn wait_millis_decision() {
        // 剩余不足 → 等到窗口边界 + 50ms
        assert_eq!(wait_millis(3, 5, 30), Some(3050));
        assert_eq!(wait_millis(0, 5, 30), Some(50));
        // 剩余充足 → 不等
        assert_eq!(wait_millis(10, 5, 30), None);
        assert_eq!(wait_millis(30, 30, 30), None);
        // min_remaining=0 → 永不等（旧行为）
        assert_eq!(wait_millis(1, 0, 30), None);
        // clamp：min_remaining 超过 period 时按 period 判定
        assert_eq!(wait_millis(30, 60, 30), None);
        assert_eq!(wait_millis(10, 60, 30), Some(10050));
    }
}
