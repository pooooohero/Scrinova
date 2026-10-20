# Scrinova macOS 构建与兼容性指南

本文档面向需要在 macOS 上构建 Scrinova 的开发者。代码库已完成为跨平台改造  
（2026-10-16），Windows 行为零变化，macOS 全功能等价落地（个别平台专属增强除外，见文末矩阵）。

## 1. 前置要求

| 依赖                       | 说明                                                 |
| ------------------------ | -------------------------------------------------- |
| macOS 10.15+             | `tauri.macos.conf.json` 声明的最低系统版本                  |
| Xcode Command Line Tools | `xcode-select --install`（提供 clang，ring / objc2 需要） |
| Node.js 18+              | 前端构建                                               |
| Rust stable              | `rustup`（`cargo`、`rustc`，默认 target 即可）             |

## 2. 一键构建

```bash
cd app
bash scripts/build-macos.sh
```

脚本做三件事：

1. `npm run build` 构建前端；
2. `cargo build --release --features custom-protocol` 编译 Rust（**关键**：连同 `scrinova-host`  
   一起编译，并复制到 `src-tauri/macos-resources/`——Tauri 的 .app 只放主二进制，  
   Native Messaging 宿主必须显式随包携带）；
3. `npm run tauri build` 打出 `.app` 与 `.dmg`。

产物位置：`app/src-tauri/target/release/bundle/dmg/Scrinova_<version>_x64.dmg`  
（Apple Silicon 上为 `aarch64.dmg`）。

> `macos-resources/scrinova-host` 在仓库里是一个自报错的占位脚本（仅为通过 tauri-build  
> 的 resources 校验）；构建脚本会用真实二进制覆盖它。**不要直接跑 `npm run tauri build`  
> 跳过第 2 步**，否则打进 .app 的是占位文件，浏览器扩展会连不上并得到明确的占位错误。

## 3. 平台行为矩阵

| 能力                               | Windows                      | macOS                                            | 说明                                                                                                                       |
| -------------------------------- | ---------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 核心功能（保险库/CRUD/TOTP/回收站/导入导出/私密库） | ✅                            | ✅                                                | 纯 Rust + 前端，天然跨平台                                                                                                        |
| 数据目录                             | `%APPDATA%\com.scrinova.app` | `~/Library/Application Support/com.scrinova.app` | Tauri 自动映射                                                                                                               |
| 浏览器扩展自动填充                        | ✅ 命名管道                       | ✅ Unix Domain Socket                             | `$TMPDIR/scrinova-bridge.sock`，协议一致                                                                                      |
| Native Messaging 安装              | manifest + HKCU 注册表          | manifest 直放浏览器目录                                 | macOS 无需注册表，`~/Library/Application Support/{Google/Chrome, Microsoft Edge}/NativeMessagingHosts/`                        |
| 开机自启                             | HKCU Run                     | launchd                                          | `~/Library/LaunchAgents/com.scrinova.app.plist`（RunAtLoad）                                                               |
| 全局呼出快捷键 / 剪贴板清空 / WebDAV / HIBP  | ✅                            | ✅                                                | 插件与纯 Rust 实现均跨平台                                                                                                         |
| 单实例守护                            | 命名互斥体 + 唤起                   | —（不部署）                                           | macOS 上 Finder/LaunchServices 双击 .app 默认激活已有实例；仅 `open -n` / 命令行直跑二进制会多开（开发场景）。需要严格防重时可引入 `tauri-plugin-single-instance` |
| 锁屏即锁                             | WTS 会话通知                     | —（暂缺）                                            | 后续可监听 `NSDistributedNotificationCenter` 的 `com.apple.screenIsLocked`；空闲超时自动锁定不受影响                                        |
| 隐藏到托盘时挂起 WebView / 修剪工作集         | ✅                            | —（不需要）                                           | WKWebView 无对应机制，macOS 统一内存管理会自动回收                                                                                        |
| 打包                               | NSIS 安装器 + 绿色版               | .app + .dmg                                      | `tauri.windows.conf.json` / `tauri.macos.conf.json` 分别声明                                                                 |

## 4. 代码组织（给后续维护者）

平台分支集中在四个文件，共享协议层完全复用：

- `src/bridge.rs` —— IPC 服务端与 Native Messaging 安装。  
  顶层 `handle_message` / `dispatch` 是共享协议层；`ipc_windows` / `ipc_unix`  
  各自实现 `spawn_bridge`；`host_install_windows`（注册表）/ `host_install_unix`  
  （浏览器目录直放）实现 `apply_native_host` / `host_status`。  
  `host_path()` 统一定位宿主二进制（同目录 → .app/Contents/Resources/）。
- `src/bin/scrinova-host.rs` —— 扩展宿主。`conn` 模块按平台提供同构的  
  `Conn { connect / send / recv }`；stdio 的 4 字节长度前缀协议层共享。
- `src/commands.rs` —— 自启动：`reg_*`（Windows，cfg 门控）与 `autostart_unix`（launchd plist）。
- `src/lib.rs` —— WebView 挂起 / 工作集修剪 / 单实例 / 锁屏监听均为 `#[cfg(windows)]`
  - 非 Windows 空 stub。

依赖门控（`Cargo.toml`）：`webview2-com` / `windows` / `windows-core` 只在  
`[target."cfg(windows)".dependencies]`；`ureq` / `base64` 是通用依赖（rustls 跨平台）。

## 5. 在 Windows 上交叉验证 macOS 代码（可选技巧）

没有 Mac 也能对 darwin 目标做 `cargo check`（验证全部 Rust 代码类型正确性）：

1. 安装 darwin target 的 rust-std（版本须与工具链一致，示例 1.98.1）：
   ```bash
   curl -sL -o rust-std-darwin.tar.gz \
     https://static.rust-lang.org/dist/rust-std-1.98.1-x86_64-apple-darwin.tar.gz
   tar -xzf rust-std-darwin.tar.gz
   cp -r rust-std-1.98.1-x86_64-apple-darwin/rust-std-x86_64-apple-darwin/lib/rustlib/x86_64-apple-darwin \
     <toolchain>/lib/rustlib/
   ```
2. build script 里的 C 编译（objc2 / ring）没有 macOS SDK 会挂——用一个「假编译器」  
   骗过 cc-rs（cargo check 只产 rmeta 不链接，.o 内容无所谓）。一个小 Rust 工具：
   ```rust
   // fakecc.rs：吞掉参数，-o <path> 或 -Fo<path>（cc-rs 探测失败时按 MSVC 风格）时产出空文件
   fn main() {
       let args: Vec<String> = std::env::args().collect();
       let mut out = None;
       for i in 0..args.len() {
           if args[i] == "-o" { out = args.get(i + 1).cloned(); }
           if let Some(p) = args[i].strip_prefix("-Fo") { if !p.is_empty() { out = Some(p.into()); } }
       }
       if let Some(p) = out { let _ = std::fs::File::create(&p); }
   }
   ```
3. 跑交叉 check（注意带连字符的环境变量名 bash 不能 export，用 `env` 前缀）：
   ```bash
   env "CC_x86_64-apple-darwin=/path/to/fakecc.exe" \
       "CC_x86_64_apple_darwin=/path/to/fakecc.exe" \
       cargo check --target x86_64-apple-darwin
   ```
   前提：`macos-resources/scrinova-host` 占位文件存在（tauri-build 校验 resources）。

> 该技巧只能验证**编译期正确性**（cfg 分支、API 使用、类型），产物不可运行。  
> 真正的构建与运行必须在 macOS 上完成。

## 6. 已知差异与后续增强建议

- **锁屏即锁**：macOS 暂缺（空闲自动锁定仍生效）。增强路径：objc2 监听  
  `NSDistributedNotificationCenter` 的 `com.apple.screenIsLocked`，复用现有 `tray-lock` 事件链路。
- **单实例守护**：依赖 LaunchServices 的默认单开行为。增强路径：`tauri-plugin-single-instance`  
  （仅 macOS 注册，避免与 Windows 手写互斥体重复）。
- **应用签名/公证**：未签名 .dmg 首次打开需右键 → 打开（Gatekeeper）。  
  分发前建议配置 Apple Developer ID 签名 + `tauri.conf.json` 的 `bundle.macOS.signingIdentity`。
- **更新检查**：`update.rs` 只做版本比较 + 打开 Release 页面，macOS 可直接复用；  
  发布时需在 Release 里同时挂 Windows/macOS 双平台资产。
- **测试**：`cargo test --lib` 在 Windows-GNU 工具链下存在既有的启动期 DLL 问题  
  （`STATUS_ENTRYPOINT_NOT_FOUND`，与跨平台改造无关，改造前代码同样复现）；  
  在 macOS / MSVC 工具链上不受影响。
