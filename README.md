<div align="center">

# 🐝 Scrinova

**本地优先的开源桌面密码管理器**

简洁 · 安全 · 完全离线 · 数据永远在你自己手里

![Scrinova Banner](docs/images/banner.png)

</div>

---

## ✨ 特性

- 🔐 **本地加密存储** — AES-256-GCM + Argon2id 信封式分层加密，数据存于本地 SQLite，无任何云端
- 🗂 **应用 + 账号模型** — 以应用聚合账号，支持标签、收藏置顶、手动拖拽排序
- 🛠 **开发账号** — 一个条目保存多环境地址（dev / staging / prod），各自打标签
- ⏱ **TOTP 动态验证码** — 支持 `otpauth://`，实时显示当前验证码与倒计时
- 🕵️ **私密保险库** — 独立加密空间存放助记词、恢复码等极敏感信息，独立安全门与独立超时，对浏览器扩展完全不可见
- 🧩 **浏览器扩展自动填充** — Native Messaging 通信；按站点（主机 + 端口）精确匹配并支持同主域放宽，
  识别到滑块/图形验证码时只填不提交，动态码自动保鲜（跨周期换码）
- 🔌 **MCP Server** — 内置只读 MCP 工具（搜索账号 / 读取凭证 / 获取动态码），
  WorkBuddy、Claude、Cursor 等 AI 客户端可安全接入，详见 [docs/MCP.md](docs/MCP.md)
- ♻️ **回收站** — 删除条目可还原或彻底清除
- 📤 **加密导入导出** — `scrinova-vault` 全密文 JSON，支持浏览器 CSV 导入
- ⌨️ **命令面板** — 全局快速搜索
- 📋 **剪贴板保护** — 复制的敏感内容 30 秒自动清空
- 🖱 **右键菜单** — 账号、应用、标签、标题栏与列表空白处均可右键，操作集中收纳，行内不再挂悬浮按钮
- 🏷 **标签** — 3px 色条 + 文字的轻量形态；新增账号可直接复用已有标签（输入联想），侧栏标签分区可折叠
- 💾 **导出备份** — `.svault` 全密文文件（兼容旧版 `.knest` 备份导入）
- 🪶 **低内存占用** — 基于 Tauri 2 + 系统 WebView2，无 Electron 运行时；隐藏到托盘后停摆轮询并周期性修剪工作集
- 🖥 **托盘常驻** — 最小化到托盘，支持自动锁定

## 📦 下载安装

前往 [**Releases**](../../releases) 页面下载：

| 文件                             | 说明                             |
| ------------------------------ | ------------------------------ |
| `Scrinova_1.0.1_x64-setup.exe` | 安装版（推荐），自动处理 WebView2 依赖       |
| `Scrinova_1.0.1_x64.zip`       | 免安装版，解压即用（含 WebView2 运行库与扩展宿主） |
| `Scrinova_Extension_1.0.1.zip` | 浏览器扩展（自动填充），解压后在扩展管理页以开发者模式加载  |

> 浏览器扩展的安装与 `scrinova-host.exe`（本地通信宿主）配置说明见 [extension/README.md](extension/README.md)。

系统要求：Windows 10 / 11（64 位），macOS 构建见 [docs/BUILD-MACOS.md](docs/BUILD-MACOS.md)。

> **当前版本：v1.0.1**

## 🖼 界面预览

![Scrinova 主界面](docs/images/screenshot-main.png)

## 📖 使用帮助

完整使用说明见 [docs/HELP.md](docs/HELP.md)；MCP（AI 客户端接入）见 [docs/MCP.md](docs/MCP.md)。

## 🚀 从源码构建

技术栈：Tauri 2 + Rust + Vue 3 + TypeScript

```powershell
git clone https://github.com/pooooohero/Scrinova.git
cd Scrinova/app
npm install
npm run tauri dev      # 开发模式
npm run tauri build    # 打包（产出 exe + NSIS 安装包）
```

> ⚠️ 手动用 `cargo build --release` 打包时**必须**带 `--features custom-protocol`，否则前端资源不内嵌，窗口白屏。推荐直接使用 `npm run tauri build`。

## 🛡 安全设计

```
主密码 ──Argon2id──▶ KEK ──解包──▶ DEK ──AES-256-GCM──▶ 数据
```

- 所有敏感字段以 AES-256-GCM 密文落盘，数据库文件本身不含明文
- 主密码只用于本机密钥派生，**不存储、不上传**
- 导出文件为全密文 JSON，凭导出密码可在其他机器恢复
- 没有云端，没有账户系统，没有遥测——忘记主密码即意味着数据不可恢复

## 🗂 项目结构

```
Scrinova/
├─ app/                      主工程
│  ├─ src/                   Vue 3 前端
│  └─ src-tauri/             Rust 后端（vault / crypto / totp / bridge / favicon / mcp）
├─ extension/                浏览器扩展·联动版（Native Messaging 自动填充）
├─ extension-standalone/     浏览器扩展·独立版（本机保险库，可不装桌面端）
├─ docs/                     帮助文档（含 MCP.md、STANDALONE-EXTENSION.md）与图片
```

## 📄 许可证

[MIT](LICENSE)
