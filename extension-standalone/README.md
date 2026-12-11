# Scrinova 独立版扩展（extension-standalone）

本机加密保险库的密码填充，**完全独立、不依赖 Scrinova 桌面程序**：

- 数据存 `chrome.storage.local`：PBKDF2-SHA256 150k 双派生 + 字段级 AES-256-GCM，
  解锁密钥存 `chrome.storage.session`（内存级，浏览器退出即清）
- UI 复刻桌面端：SideNav 侧栏（224/76 折叠、应用聚合、标签色条、右键菜单）+
  主区列表 + 覆盖详情 + 表单弹窗 + 分区导航设置页（通用/安全/自动填充/数据/关于）。
  桌面专属的「私密保险库」「安全中心」「软件更新」不随行；回收站纳入（软删除）
- 与桌面程序的数据互通 = **桌面「导出扩展导入包」→ 扩展「导入」**（合并语义：
  同 id 账号 updated_at 新者胜）。平时不互通、不实时联动

> 与 `extension/`（联动版，数据全在桌面程序、经 NM 实时联动）是两个独立扩展，
> 按需二选一安装。

## 安装

1. Chrome / Edge 打开 `chrome://extensions`，右上角开启**开发者模式**
2. 点「加载已解压的扩展程序」，选择本目录（`extension-standalone/`）
3. 点工具栏图标 → 创建主密码 → 开始使用

## 目录结构

```
├─ manifest.json          MV3（storage/activeTab/clipboardWrite）
├─ content.js             填充引擎（自联动版分叉：+ 登录框在场报告 + 自动填充开关门控）
├─ background.js          消息路由：kn-request → 本地保险库 + fill-current 快捷键
├─ core/
│  ├─ vault.js            加密保险库（派生/加解密/CRUD/会话/扩展包导入导出）
│  ├─ match.js            站点匹配（从 bridge.rs 逐条移植：端口敏感/共享后缀黑名单）
│  ├─ totp.js             WebCrypto TOTP（SHA1/SHA256，otpauth:// 解析）
│  ├─ share.js            账号分享 scrinova-share v1（与桌面互导：生成/解析/自解密 HTML）
│  ├─ vendor/argon2.umd.min.js  hash-wasm Argon2id（分享 KEK 派生，popup 全局加载）
│  └─ localapi.js         协议实现（status/get/save/totp/update，与宿主同词汇）
└─ popup/                 桌面同构 UI（侧栏/列表/详情/表单/分区设置）
```

## 行为要点

- **填充协议**：background 实现与宿主同词汇的 5 条协议（`kn-request`：
  status / get / save / totp / update），错误词汇一致（`locked`）；另有
  `kn-form-seen` / `kn-form-check` 两条登录框在场标记消息（popup 匹配栏显示前提）。
- **填充交互（与桌面程序一致：默认不自动填）**：
  - content.js 先三重检查（never-fill / looksLoggedIn / 登录上下文），确认是
    未登录的登录场景才上报在场标记并（在「自动填充」开启时）自动填充；
    设置项「自动填充」默认**关**，非登录页不弹账号信息
  - 三个显式填充入口：① 聚焦登录输入框弹账号下拉；② popup 匹配栏
    「填充当前页」；③ 快捷键 Ctrl+Shift+L
  - 与桌面程序同时打开互不干扰：填充全为显式动作，桌面剪贴板链路与扩展注入
    不再抢框；精确指定账号的通道（localhost 服务，与后期 MCP 共用）为规划项
- **程序也能借助本扩展填充**：桌面程序打开网址后，content.js 按本地仓 URL
  自动匹配填充（无需任何通道）；精确指定待填充账号的通道（localhost 服务，
  与后期 MCP 共用）为规划项。
- **跳转填充**：详情面板「打开并填充」= 预设 `scr_pending_fill` → 打开新标签页 →
  content.js 的 `get` 命中时只返回该账号（视为单匹配直接填充）。
- **update 防误覆盖**：同域不同端口是另一服务，覆盖校验与宿主同语义。
- **账号分享（scrinova-share v1，与桌面互通）**：详情「分享」/ 行右键「分享账号」→
  勾选字段 + 建议有效期 → 一次性口令（只显示一次）+ 加密载荷（复制/下载自解密 HTML，
  接收方浏览器打开输口令即看，无需 Scrinova）；列表空白右键「导入分享」→ 粘贴载荷 +
  口令 → 预览 → 存为新账号。桌面与扩展的载荷可互相导入。
- **站点规则 / 自动提交设置**：沿用顶层键 `siteRules` / `autoSubmit`，与 content.js 兼容。
- **自动锁定**：默认 10 分钟（1/5/10/30/从不），SW 被回收后会话无感恢复。

## 匹配规则（与桌面端一致）

精确主机+端口优先；一个都没有才放宽到同主域（端口必须一致）；
共享托管后缀（github.io / vercel.app / aliyuncs.com…）绝不放宽；
`:443` / `:80` 视作默认端口；忽略 `www.` 与大小写。

## 已知边界（v1）

- 剪贴板自动清除仅在弹窗打开期间生效
- 联网抓取图标：默认开启（设置 > 通用可关闭），仅请求 `站点/favicon.ico`；关闭后头像为首字母色块，零网络通信
- 桌面端「导出扩展导入包」落地前，导入侧只能吃扩展互导的备份文件
