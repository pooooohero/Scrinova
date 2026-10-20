//! Scrinova Native Messaging 宿主：浏览器扩展通过它和 Scrinova 主程序通信。
//! 协议：浏览器侧 4 字节小端长度前缀的 JSON（Native Messaging 标准）；
//! Scrinova 侧一行一条 JSON：
//! - Windows：命名管道 `\\.\pipe\scrinova-bridge`
//! - macOS  ：Unix Domain Socket `$TMPDIR/scrinova-bridge.sock`
//!
//! 由浏览器按清单自动启动，无需用户交互；Scrinova 未运行时返回错误。

use std::io::{Read, Write};
use std::thread;
use std::time::Duration;

// ---------- Scrinova 侧连接（平台分支，接口同构） ----------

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

    /// 诊断日志（临时目录 kn-host.log）：宿主由浏览器启动，不能往 stdout 打日志
    pub(super) fn hlog(msg: &str) {
        let path = std::env::temp_dir().join("kn-host.log");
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

        /// 发送一行请求（含换行）；失败返回 false（调用方会重连重试）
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

    /// 诊断日志（临时目录 kn-host.log）：宿主由浏览器启动，不能往 stdout 打日志
    pub(super) fn hlog(msg: &str) {
        let path = std::env::temp_dir().join("kn-host.log");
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

        /// 发送一行请求（line 已含换行符，由 try_forward 统一追加）；失败返回 false
        pub(super) fn send(&mut self, line: &[u8]) -> bool {
            self.writer.write_all(line).is_ok() && self.writer.flush().is_ok()
        }

        /// 读一条响应（一行 JSON）；EOF/失败返回 None
        pub(super) fn recv(&mut self) -> Option<String> {
            let mut line = String::new();
            match self.reader.read_line(&mut line) {
                Ok(0) | Err(_) => None,
                Ok(_) => Some(line.trim().to_string()),
            }
        }
    }
}

use conn::Conn;

// ---------- Native Messaging stdio 协议层（跨平台） ----------

/// 读一条 Native Messaging 消息（4 字节长度前缀）；EOF 返回 None
fn read_native_message() -> Option<Vec<u8>> {
    let mut len_buf = [0u8; 4];
    if std::io::stdin().read_exact(&mut len_buf).is_err() {
        return None;
    }
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > 1024 * 1024 {
        return None;
    }
    let mut buf = vec![0u8; len];
    if std::io::stdin().read_exact(&mut buf).is_err() {
        return None;
    }
    Some(buf)
}

fn write_native_message(bytes: &[u8]) {
    let len = bytes.len() as u32;
    let mut out = std::io::stdout();
    let _ = out.write_all(&len.to_le_bytes());
    let _ = out.write_all(bytes);
    let _ = out.flush();
}

// ---------- 转发逻辑（跨平台） ----------

/// 经 IPC 转发一条请求；失败返回 None（调用方会重连重试）
fn try_forward(conn: &mut Option<Conn>, payload: &[u8]) -> Option<String> {
    ensure_conn(conn);
    let c = conn.as_mut()?;
    let mut line = payload.to_vec();
    line.push(b'\n');
    if !c.send(&line) {
        conn::hlog("try_forward: send failed");
        *conn = None;
        return None;
    }
    match c.recv() {
        Some(resp) => {
            conn::hlog(&format!("try_forward ok resp_len={}", resp.len()));
            Some(resp)
        }
        None => {
            conn::hlog("try_forward: recv failed");
            *conn = None;
            None
        }
    }
}

fn ensure_conn(conn: &mut Option<Conn>) {
    if conn.is_some() {
        return;
    }
    // Scrinova 可能刚启动：重试 3 次
    for _ in 0..3 {
        if let Some(c) = Conn::connect() {
            *conn = Some(c);
            return;
        }
        thread::sleep(Duration::from_millis(400));
    }
}

fn main() {
    conn::hlog(&format!("host start pid={}", std::process::id()));
    let mut conn: Option<Conn> = None;
    while let Some(msg) = read_native_message() {
        conn::hlog(&format!("native msg len={}", msg.len()));
        // 首次尝试；连接失效（应用重启等）则重连后重试一次
        let mut resp = try_forward(&mut conn, &msg);
        if resp.is_none() {
            resp = try_forward(&mut conn, &msg);
        }
        let out = resp
            .unwrap_or_else(|| r#"{"ok":false,"error":"scrinova not running"}"#.to_string());
        conn::hlog(&format!("reply len={}", out.len()));
        write_native_message(out.as_bytes());
    }
    conn::hlog("host exit (stdin closed)");
    // 连接随 conn 离开作用域自动 Drop 关闭
}
