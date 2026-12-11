//! WebDAV 客户端自检：起一个进程内 mini HTTP 服务器，验证状态码语义与错误文案。
//! 跑法（在 app/src-tauri 下）：
//!   cargo run --example webdav_selftest
//! （cargo test --lib 在 Windows-GNU 下有既有环境问题 0xc0000139，故用 example）
//!
//! 覆盖点（对齐 2026-12-03 坚果云 401 排查发现的缺陷）：
//! ① 正确凭据 OPTIONS → 成功
//! ② 错误凭据 → 友好「认证失败」文案，而非 ureq 裸错误 "http status: 401"
//!    （回归：agent 必须 http_status_as_error=false，否则 4xx 分支全是死代码）
//! ③ 用户名/密码带尾部空白 → trim 后成功（粘贴加固）
//! ④ 上传 PUT 409 → MKCOL 逐级建目录 → 重试 201（回归：409 分支此前永不触发）
//! ⑤ 下载 404 → 友好「远端不存在」文案
//! ⑥ 上传/下载往返字节一致

use base64::Engine;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::thread;

const USER: &str = "user@example.com";
const PASS: &str = "app-password-16";
const SNAPSHOT_PATH: &str = "Scrinova/vault-snapshot.json";
const SNAPSHOT_BODY: &[u8] = br#"{"format":"scrinova-vault","v":3}"#;

fn expected_basic() -> String {
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{USER}:{PASS}"))
    )
}

fn respond(s: &mut TcpStream, status: &str, extra: &[&str], body: &[u8]) {
    let mut out = format!("HTTP/1.1 {status}\r\n");
    out.push_str(&format!("Content-Length: {}\r\n", body.len()));
    for h in extra {
        out.push_str(h);
        out.push_str("\r\n");
    }
    out.push_str("Connection: close\r\n\r\n");
    let _ = s.write_all(out.as_bytes());
    let _ = s.write_all(body);
    let _ = s.flush();
}

/// 单连接处理：读请求 → 按 (授权, 方法, 路径) 应答
fn handle(mut s: TcpStream, state: &std::sync::Mutex<ServerState>) {
    let mut buf = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match s.read(&mut byte) {
            Ok(1) => buf.push(byte[0]),
            _ => return,
        }
        if buf.ends_with(b"\r\n\r\n") {
            break;
        }
        if buf.len() > 32 * 1024 {
            return;
        }
    }
    let head = String::from_utf8_lossy(&buf).to_string();
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or("").to_string();
    let mut parts = request_line.split(' ');
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let path = parts.next().unwrap_or("").to_string();

    let mut content_length = 0usize;
    let mut auth = String::new();
    for l in lines {
        let lower = l.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("content-length:") {
            content_length = v.trim().parse().unwrap_or(0);
        }
        if let Some(v) = lower.strip_prefix("authorization:") {
            auth = v.trim().to_string();
        }
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 && s.read_exact(&mut body).is_err() {
        return;
    }

    let ok = auth == expected_basic();
    if !ok {
        respond(
            &mut s,
            "401 Unauthorized",
            &[r#"WWW-Authenticate: Basic realm="nutstore""#],
            b"",
        );
        return;
    }

    let mut st = state.lock().unwrap();
    match method.as_str() {
        "OPTIONS" => respond(&mut s, "200 OK", &["DAV: 1, 2"], b""),
        "MKCOL" => {
            st.have_dir = true;
            respond(&mut s, "201 Created", &[], b"")
        }
        "PUT" => {
            if !st.have_dir {
                respond(&mut s, "409 Conflict", &[], b"")
            } else {
                st.objects.insert(path, body.clone());
                respond(&mut s, "201 Created", &[], b"")
            }
        }
        "GET" => match st.objects.get(&path) {
            Some(b) => respond(&mut s, "200 OK", &[r#"Content-Type: application/json"#], b),
            None => respond(&mut s, "404 Not Found", &[], b""),
        },
        _ => respond(&mut s, "405 Method Not Allowed", &[], b""),
    }
}

#[derive(Default)]
struct ServerState {
    have_dir: bool,
    objects: std::collections::HashMap<String, Vec<u8>>,
}

fn main() -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let state = std::sync::Arc::new(std::sync::Mutex::new(ServerState::default()));
    let worker_state = state.clone();
    thread::spawn(move || {
        for stream in listener.incoming() {
            if let Ok(s) = stream {
                handle(s, &worker_state);
            }
        }
    });
    let base = format!("http://{addr}/dav/");
    println!("mini dav server on {base}");

    // ① 正确凭据：OPTIONS → 成功
    scrinova_lib::webdav::test_connection(&base, USER, PASS)
        .map_err(|e| format!("① 正确凭据应成功，实际：{e}"))?;
    println!("① 正确凭据 OPTIONS -> Ok");

    // ② 错误凭据：401 → 必须给出友好文案（回归 http_status_as_error 回退）
    let err = scrinova_lib::webdav::test_connection(&base, USER, "wrong-password").unwrap_err();
    if !err.contains("认证失败") {
        return Err(format!("② 错误凭据应得到「认证失败」文案，实际：{err}"));
    }
    println!("② 错误凭据 -> 「{err}」");

    // ③ 尾部空白：trim 后应成功（粘贴加固）
    scrinova_lib::webdav::test_connection(&base, &format!("  {USER} "), &format!("{PASS}\r\n"))
        .map_err(|e| format!("③ 尾部空白应被 trim，实际：{e}"))?;
    println!("③ 尾部空白凭据 trim -> Ok");

    // ④ 上传：PUT 409 → MKCOL 建目录 → 重试 201（回归 409 分支）
    scrinova_lib::webdav::upload(&base, USER, PASS, SNAPSHOT_PATH, SNAPSHOT_BODY)
        .map_err(|e| format!("④ 上传（409->MKCOL->201）应成功，实际：{e}"))?;
    println!("④ 上传 PUT 409 -> MKCOL -> 201 -> Ok");

    // ⑤ 下载不存在的快照：404 → 友好文案
    let err =
        scrinova_lib::webdav::download(&base, USER, PASS, "Scrinova/missing.json").unwrap_err();
    if !err.contains("远端不存在") {
        return Err(format!("⑤ 下载 404 应得到「远端不存在」文案，实际：{err}"));
    }
    println!("⑤ 下载 404 -> 「{err}」");

    // ⑥ 往返一致
    let got = scrinova_lib::webdav::download(&base, USER, PASS, SNAPSHOT_PATH)
        .map_err(|e| format!("⑥ 下载已上传快照应成功，实际：{e}"))?;
    if got != SNAPSHOT_BODY {
        return Err(format!("⑥ 往返字节不一致：{} vs {}", got.len(), SNAPSHOT_BODY.len()));
    }
    println!("⑥ 上传/下载往返字节一致 -> Ok");

    println!("\nwebdav_selftest 全部通过");
    Ok(())
}
