//! 账号分享（scrinova-share v1）——离线、口令加密的自包含载荷。
//!
//! 密钥层级（与主库 DEK 完全无关，用后即弃、绝不落盘）：
//!   一次性口令 --Argon2id(id)--> 共享 KEK --AES-256-GCM wrap--> 一次性随机 DEK
//!   一次性随机 DEK --AES-256-GCM--> 字段明文 JSON
//!
//! 载荷为自包含 JSON 文本（fmt=scrinova-share），任意通道可传；
//! 口令必须走独立通道交付（双通道模型）。无服务端 ⇒ 无远程撤销，
//! 唯一真过期 = 分享结束后轮换凭证（见设计文档 §2.3）。

use crate::crypto::{self, KdfParams};
use crate::dto::{AccountFull, NamedUrl};
use crate::totp::TotpParams;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};

pub const SHARE_FMT: &str = "scrinova-share";
pub const SHARE_VERSION: u8 = 1;

/// 口令：20 位无歧义 base32（≈100 位熵），机器生成、只展示一次
const PASS_LEN: usize = 20;
/// Crockford 风格：去掉 I/L/O/U，避免手抄歧义
const PASS_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// 分享 KDF 参数：口令本就是 ~100 位熵的随机串，Argon2id 只需把
/// 「弱口令暴力」抬到不可行，19MiB/t2/p1（OWASP 推荐档）远超需要，
/// 接收方（含浏览器解密页）派生耗时 1 秒内。
const SHARE_M_KIB: u32 = 19456;
const SHARE_T: u32 = 2;
const SHARE_P: u32 = 1;

/// 要包含的字段（名称提示跟随网址：含地址即附带账号名称；
/// 排列口径 = 网址 / 账号 / 密码 / 验证码密钥 / 标签 / 备注）
#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct ShareOptions {
    #[serde(default = "yes")]
    pub url: bool,
    #[serde(default = "yes")]
    pub username: bool,
    #[serde(default = "yes")]
    pub password: bool,
    #[serde(default)]
    pub totp: bool,
    #[serde(default)]
    pub tags: bool,
    #[serde(default)]
    pub note: bool,
}

impl Default for ShareOptions {
    fn default() -> Self {
        ShareOptions { url: true, username: true, password: true, totp: false, tags: false, note: false }
    }
}

fn yes() -> bool {
    true
}

/// 加密的字段明文（urls 整组分享，开发账号多条地址全部带上）
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct ShareContent {
    #[serde(default)]
    pub urls: Vec<NamedUrl>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub totp: Option<TotpParams>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub note: String,
}

/// share_create 的返回：载荷文本 + 一次性口令 + SHA-256 前 8 位校验指纹
#[derive(Serialize)]
pub struct ShareDraft {
    pub payload: String,
    pub passphrase: String,
    pub fingerprint: String,
}

/// share_open 的返回：解密出的字段 + 明文提示
#[derive(Serialize)]
pub struct ShareOpened {
    pub content: ShareContent,
    pub title_hint: Option<String>,
    pub expires_hint: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct SharePayload {
    fmt: String,
    v: u8,
    kdf: ShareKdf,
    cipher: String,
    title_hint: Option<String>,
    expires_hint: Option<String>,
    /// base64(nonce || ct)：AES-256-GCM(KEK, DEK)
    wrapped_dek: String,
    /// base64(nonce || ct)：AES-256-GCM(DEK, ShareContent JSON)
    ct: String,
}

#[derive(Serialize, Deserialize)]
struct ShareKdf {
    alg: String,
    m: u32,
    t: u32,
    p: u32,
    /// base64
    salt: String,
}

fn gen_passphrase() -> String {
    let mut buf = vec![0u8; PASS_LEN];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|&b| PASS_ALPHABET[(b % 32) as usize] as char).collect()
}

/// 载荷校验指纹：SHA-256 前 4 字节的 hex（8 位），双通道口头核对防篡改
pub fn fingerprint(data: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(data.as_bytes());
    digest.iter().take(4).map(|b| format!("{b:02x}")).collect()
}

/// 口令归一：去掉分隔符（-、空格等）、统一大写——展示带连字符，输入可带可不带
fn normalize_passphrase(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub fn create(
    account: &AccountFull,
    opts: &ShareOptions,
    expires_hint: Option<String>,
) -> Result<ShareDraft, String> {
    let content = ShareContent {
        urls: if opts.url { account.urls.clone() } else { Vec::new() },
        username: if opts.username { account.username.clone() } else { String::new() },
        password: if opts.password { account.password.clone() } else { String::new() },
        totp: if opts.totp { account.totp.clone() } else { None },
        tags: if opts.tags { account.tags.clone() } else { Vec::new() },
        note: if opts.note { account.notes.clone() } else { String::new() },
    };
    if content.urls.is_empty()
        && content.username.is_empty()
        && content.password.is_empty()
        && content.totp.is_none()
        && content.tags.is_empty()
        && content.note.is_empty()
    {
        return Err("至少要包含一个字段".into());
    }

    let passphrase = gen_passphrase();
    let mut salt = vec![0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let kdf = KdfParams { m_kib: SHARE_M_KIB, t: SHARE_T, p: SHARE_P, salt };

    let kek = crypto::derive_kek(&passphrase, &kdf)?;
    let dek = crypto::random_key();
    let wrapped = crypto::seal(&kek, &dek)?;
    let plain = serde_json::to_vec(&content).map_err(|e| e.to_string())?;
    let ct = crypto::seal(&dek, &plain)?;

    let payload = SharePayload {
        fmt: SHARE_FMT.into(),
        v: SHARE_VERSION,
        kdf: ShareKdf {
            alg: "argon2id".into(),
            m: kdf.m_kib,
            t: kdf.t,
            p: kdf.p,
            salt: B64.encode(&kdf.salt),
        },
        cipher: "aes-256-gcm".into(),
        // 名称提示跟随网址：勾了地址就附带账号名称，帮助接收方命名
        title_hint: if opts.url { Some(account.title.clone()) } else { None },
        expires_hint,
        wrapped_dek: B64.encode(&wrapped),
        ct: B64.encode(&ct),
    };
    let payload_str = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let fingerprint = fingerprint(&payload_str);
    Ok(ShareDraft { payload: payload_str, passphrase, fingerprint })
}

pub fn open(payload: &str, passphrase: &str) -> Result<ShareOpened, String> {
    let p: SharePayload = serde_json::from_str(payload.trim())
        .map_err(|_| "不是有效的 scrinova-share 载荷".to_string())?;
    if p.fmt != SHARE_FMT {
        return Err(format!("不支持的分享格式: {}", p.fmt));
    }
    if p.v != SHARE_VERSION {
        return Err(format!("不支持的分享版本: v{}", p.v));
    }
    if p.kdf.alg != "argon2id" || p.cipher != "aes-256-gcm" {
        return Err("不支持的加密算法（载荷可能来自其他应用）".into());
    }
    let salt = B64.decode(&p.kdf.salt).map_err(|_| "载荷损坏（盐无效）".to_string())?;
    let kdf = KdfParams { m_kib: p.kdf.m, t: p.kdf.t, p: p.kdf.p, salt };
    let kek = crypto::derive_kek(&normalize_passphrase(passphrase), &kdf)?;
    let wrapped = B64.decode(&p.wrapped_dek).map_err(|_| "载荷损坏".to_string())?;
    // unseal 失败 = 口令错误或 wrapped_dek 被篡改（GCM 认证标签校验）
    let dek_vec = crypto::unseal(&kek, &wrapped).map_err(|_| "口令错误或载荷被篡改".to_string())?;
    let dek: [u8; 32] = dek_vec.try_into().map_err(|_| "载荷损坏".to_string())?;
    let ct = B64.decode(&p.ct).map_err(|_| "载荷损坏".to_string())?;
    let plain = crypto::unseal(&dek, &ct).map_err(|_| "载荷损坏".to_string())?;
    let content: ShareContent = serde_json::from_slice(&plain).map_err(|_| "载荷损坏".to_string())?;
    Ok(ShareOpened { content, title_hint: p.title_hint, expires_hint: p.expires_hint })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dto::NamedUrl;

    fn sample() -> AccountFull {
        AccountFull {
            id: Some("a1".into()),
            title: "GitHub".into(),
            username: "octo".into(),
            password: "s3cret!".into(),
            urls: vec![NamedUrl { label: "官网".into(), url: "https://github.com".into() }],
            totp: Some(TotpParams {
                secret: "JBSWY3DPEHPK3PXP".into(),
                digits: 6,
                period: 30,
                algorithm: "SHA1".into(),
            }),
            notes: "机备注".into(),
            ..Default::default()
        }
    }

    #[test]
    fn roundtrip() {
        let draft = create(&sample(), &ShareOptions::default(), Some("2026-10-27".into())).unwrap();
        assert_eq!(draft.passphrase.len(), PASS_LEN);
        // 错误口令必须失败（GCM 认证）
        assert!(open(&draft.payload, "00000000000000000000").is_err());
        // 带连字符/小写输入也能通过归一化
        let chunked: String = draft.passphrase.chars().enumerate().map(|(i, c)| {
            if i > 0 && i % 5 == 0 { format!("-{c}") } else { c.to_string() }
        }).collect();
        let opened = open(&draft.payload, &chunked).unwrap();
        assert_eq!(opened.content.password, "s3cret!");
        assert_eq!(
            opened.content.urls.first().map(|u| u.url.as_str()),
            Some("https://github.com")
        );
        assert_eq!(opened.title_hint.as_deref(), Some("GitHub"));
        assert_eq!(opened.expires_hint.as_deref(), Some("2026-10-27"));
    }

    #[test]
    fn empty_selection_rejected() {
        // 一个字段都不选（url/username/password/totp/tags/note 全 false）→ 应拒绝
        let opts = ShareOptions {
            url: false,
            username: false,
            password: false,
            totp: false,
            tags: false,
            note: false,
        };
        assert!(create(&sample(), &opts, None).is_err());
    }
}
