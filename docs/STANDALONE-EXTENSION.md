# Scrinova 扩展形态：联动版 + 独立版（定稿）

> 2026-12-03 定稿：放弃「单扩展双模式」，回到两个独立扩展、各司其职。
> 历史评审中的「合并双模式」（2026-12-01 决策表）与「双仓自动同步（B 架构）」均被此定稿取代。

## 分工

| | 联动版（`extension/`） | 独立版（`extension-standalone/`） |
|---|---|---|
| 定位 | 与桌面程序实时联动的填充器 | 不开程序即可完整使用的填充器 |
| 数据 | 全在桌面 vault.db，扩展**零存储**（省备份/内存） | 本机加密保险库（chrome.storage.local） |
| 互通 | NM 5 条协议（status/get/save/totp/update）实时双向 | 平时不互通；桌面「导出扩展导入包」→ 扩展「导入」（LWW 合并） |
| 权限 | nativeMessaging + storage… | storage/activeTab/clipboardWrite（**无 nativeMessaging**） |
| UI | 旧版简单弹窗 | 复刻桌面：SideNav / 列表 / 详情 / 表单 / 分区设置页 |
| 安装 | 二选一，不要同时启用填充（两个都会注入 content.js） | 同左 |

## 独立版要点

- background 一律走 `core/localapi.js`（5 条协议与宿主同词汇）；content.js 从联动版分叉：
  联动版是纯填充引擎，独立版额外带「登录框在场报告 + 自动填充开关门控」（见下节）
- 加密：PBKDF2-SHA256 150k 双派生（verify 盐异或 0xFF）+ 字段级 AES-256-GCM；
  会话密钥存 storage.session（内存级）
- 导入导出：`scrinova-ext` v1 JSON（格式见 core/vault.js exportBundle）；桌面端 T05
  「导出扩展导入包」落地后与桌面主仓打通；反向（扩展→程序）需桌面端补「导入扩展备份」入口
- 程序借助独立版填充：桌面打开网址 → content.js 按 URL 自动匹配本地仓填充（v1 天然支持）；
  精确指定账号的通道 = localhost 服务（与后期 MCP 共用地基），规划项
- 设置页：分区导航（通用/安全/自动填充/数据/关于），样式复刻桌面 SettingsModal
  （左 nav 168px + rail-bg 面板 + set-card 白卡 + Apple 开关 38×22）
- 账号分享（2026-12-03）：与桌面 **scrinova-share v1 跨端互通**——core/share.js 按
  share.rs / share-html-selftest.mjs 严格同构实现（Crockford 20 位口令 + Argon2id
  m=19456,t=2,p=1 → KEK → AES-256-GCM wrap 随机 DEK → 内容 JSON）。Argon2id 走
  hash-wasm UMD（`core/vendor/argon2.umd.min.js`，popup.html 先于 module 加载挂
  window.hashwasm）。生成弹窗 = 选字段 + 建议有效期 → 口令（只显示一次）+ 载荷 +
  自解密 HTML 下载（模板与桌面 share-decrypter.ts 同一）;导入分享 = 列表空白右键 →
  粘贴载荷 + 口令 → 预览 → 存为新账号。载荷任意通道传输、桌面/扩展互导
- 详情底部对齐桌面：四按钮等宽（打开并填充/编辑/分享/删除两段式）+「更新于」时间戳

## 填充交互（2026-12-03 重构，与桌面程序体验对齐）

核心原则：**默认不自动填，所有填充都是显式动作**。与桌面程序一致——程序也从不
未经确认就往网页里灌账号。

- **登录框在场标记**：content.js 确认页面处于「未登录的登录场景」（通过 never-fill /
  looksLoggedIn / 上下文三重检查后）才向 background 上报 `kn-form-seen`（按 tabId 记
  storage.session，30s 节流，90s 内有效）。popup 匹配栏刷新时先 `kn-form-check` 前置
  校验，没有标记就不显示匹配栏 —— 非登录页（浏览页 / 已登录页）不再出现账号信息横幅。
- **默认填充行为**：设置项「自动填充」默认**关**（与桌面程序一致）。关闭时页面加载
  只定位不填充；开启后才恢复旧的自动填充。
- **三个显式填充入口**：
  1. 聚焦登录输入框 → 弹锚定账号下拉（openAnchorFor，点击选择即填）
  2. popup 匹配栏「填充当前页」按钮（`kn-fill-now`，force 跳过开关）
  3. 快捷键 Ctrl+Shift+L（fill-current）
- **与桌面程序同时打开**：默认不自动填后，填充全为显式动作，桌面程序（剪贴板 /
  手动粘贴）与扩展注入不再互相抢框，错位消失。规划中的 v2 方案 = 桌面 localhost
  本地服务：程序「打开并填充」可精确指定账号（与 MCP 工具面共用地基），
  落地前同开以显式入口互斥即可。

## 后期路线

1. 桌面 T05 导出扩展导入包（crypto.rs 封包 + 设置页按钮）
2. 桌面「导入扩展备份」入口（互通闭环）
3. localhost 本地服务：程序「打开并填充」精确指定 + MCP 工具面（search_accounts /
   get_credential / get_totp，桌面端审批开关默认关）共用同一服务

## 验证工具

- `.workbuddy/designs/dev-harness.html`（锁屏+侧栏）/ `dev-harness-seed.html`（真实加密建库+主 UI）/
  `dev-harness-settings.html`（设置分区页）——本地静态服务（`$TEMP/scr-static-server.mjs`，根=工程目录，
  端口 8397）+ chrome mock 实载验证；无头 Edge 实载加载扩展本体不可用（品牌版禁 --load-extension），
  无头下 WebCrypto 时序不可控（seed 页可能卡 running），最终视觉以用户实测为准
- 静态检查：`$TEMP/scr-check-imports.mjs`（用了导出名但没 import）；全部 JS node --check
