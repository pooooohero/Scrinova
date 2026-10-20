//! share 模块往返验证：构造 → share_create → share_open → 字段一致。
//! 跑法（在 app/src-tauri 下）：
//!   cargo run --example share_roundtrip
//! （cargo test --lib 在 Windows-GNU 下有既有环境问题 0xc0000139，故用 example）

use scrinova_lib::dto::{AccountFull, NamedUrl};
use scrinova_lib::share::{self, ShareOptions};
use scrinova_lib::totp::TotpParams;

fn sample() -> AccountFull {
    AccountFull {
        id: Some("a1".into()),
        title: "GitHub".into(),
        username: "octo".into(),
        password: "s3cret-密-码!".into(),
        urls: vec![NamedUrl { label: "官网".into(), url: "https://github.com".into() }],
        totp: Some(TotpParams {
            secret: "JBSWY3DPEHPK3PXP".into(),
            digits: 6,
            period: 30,
            algorithm: "SHA1".into(),
        }),
        notes: "备注一段".into(),
        ..Default::default()
    }
}

fn main() {
    let account = sample();

    // 1. 全字段分享
    let opts = ShareOptions { totp: true, note: true, ..Default::default() };
    let draft = share::create(&account, &opts, Some("2026-10-27T00:00:00Z".into()))
        .expect("create 失败");
    println!("载荷 {} 字节；口令 {}；指纹 {}", draft.payload.len(), draft.passphrase, draft.fingerprint);
    assert_eq!(draft.passphrase.len(), 20, "口令长度应为 20");
    assert_eq!(draft.fingerprint.len(), 8, "指纹应为 8 位 hex");

    // 2. 错误口令必须失败（GCM 认证）
    assert!(
        share::open(&draft.payload, "00000000000000000000").is_err(),
        "错误口令不应解密成功"
    );

    // 3. 被篡改的载荷必须失败
    let mut tampered = draft.payload.clone();
    tampered.replace_range(20..24, "XXXX");
    assert!(share::open(&tampered, &draft.passphrase).is_err(), "篡改载荷不应解密成功");

    // 4. 带连字符 + 小写的口令也能通过归一化
    let chunked: String = draft
        .passphrase
        .chars()
        .enumerate()
        .map(|(i, c)| if i > 0 && i % 5 == 0 { format!("-{c}") } else { c.to_string() })
        .collect();
    let opened = share::open(&draft.payload, &chunked).expect("带连字符口令应能解密");
    assert_eq!(opened.content.password, account.password);
    assert_eq!(opened.content.url, "https://github.com");
    assert_eq!(opened.content.totp.as_ref().unwrap().secret, account.totp.as_ref().unwrap().secret);
    assert_eq!(opened.content.note, account.notes);
    assert_eq!(opened.title_hint.as_deref(), Some("GitHub"));
    assert_eq!(opened.expires_hint.as_deref(), Some("2026-10-27T00:00:00Z"));
    println!("全字段往返 OK（含连字符归一化）");

    // 5. 最小分享：只含密码
    let minimal = ShareOptions {
        title: false,
        url: false,
        username: false,
        password: true,
        totp: false,
        note: false,
    };
    let d2 = share::create(&account, &minimal, None).expect("minimal create 失败");
    let o2 = share::open(&d2.payload, &d2.passphrase).expect("minimal open 失败");
    assert_eq!(o2.content.password, account.password);
    assert!(o2.content.username.is_empty());
    assert!(o2.content.url.is_empty());
    assert!(o2.content.totp.is_none());
    assert!(o2.title_hint.is_none());
    println!("最小分享（仅密码）OK");

    // 6. 空选择必须拒绝
    let none = ShareOptions { title: true, url: false, username: false, password: false, totp: false, note: false };
    assert!(share::create(&account, &none, None).is_err(), "空选择应被拒绝");
    println!("空选择拒绝 OK");

    println!("\n全部断言通过 ✓");
}
