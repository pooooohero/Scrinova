# Scrinova 自动填充扩展

浏览器扩展 + Native Messaging 宿主，实现网页登录框自动填充 Scrinova 凭证。

## 文件结构

- `manifest.json` — MV3 清单（nativeMessaging / storage / activeTab / 全站内容脚本）
- `background.js` — service worker：维护与 `scrinova-host.exe` 的长连接，转发请求
- `content.js` — 内容脚本：检测登录表单、请求凭证、填充/多账号选择/保存提示
- `popup.html` + `popup.js` — 工具栏弹窗：连接状态、手动填充当前页

## 安装步骤

1. **启动 Scrinova 并解锁**（宿主经命名管道 `\\.\pipe\scrinova-bridge` 连接主程序）
2. Chrome / Edge 打开 `chrome://extensions`，右上角开启**开发者模式**
3. 点「加载已解压的扩展程序」，选择本目录（`Scrinova\extension`）
4. 安装后卡片上会出现**扩展 ID**（一串小写字母），复制
5. 打开 Scrinova → 设置 → 自动填充 → 粘贴扩展 ID → 点「安装 / 更新宿主」
   （写注册表：Chrome 与 Edge 的 NativeMessagingHosts 各一份）
6. 打开任意带登录框的网页（且该网址已存进 Scrinova）→ 自动填充

## 行为说明

- 匹配规则：账号任一地址的主机名 == 当前页主机名（忽略 www. 前缀、大小写）
- **多账号一律用字段锚定下拉**（账号框/密码框正下方）：页面加载时自动弹出，聚焦空登录框时也会弹出；
  支持 ↑↓ + Enter、Esc、点击外部、开始输入即收起（无居中弹层）
- **字段级填充入口**：聚焦账号/密码框且字段为空时，字段下方弹出账号下拉（Esc/点击外部/开始输入即收起）
- **快捷键 `Ctrl+Shift+L`**：填充当前页（等同 popup 里的「填充当前页」）
- 保存/更新提示覆盖三种提交方式：form submit、登录类按钮点击、输入框回车（适配 SPA 登录）
- 已存账号的更新提示：按用户名精确匹配；匹配不上时列出同站候选账号让用户选择
- **站点规则**：保存/更新提示里可点「此站点不再询问」；popup 里可切换
  允许 / 不再询问保存 / 不再自动填充（按主机名记忆，忽略 www.）
- **TOTP 过期重填**：30 秒动态码填充后超过 20 秒，再次聚焦验证码框会自动取当前码刷新
- 提交未保存的新凭证时询问是否存入 Scrinova
- Scrinova 锁定时拒绝一切请求（页面提示先解锁）
- popup 可手动触发当前页重新检测填充

## 排障

| 现象 | 处理 |
|---|---|
| popup 显示「无法连接」 | 宿主未安装或 Scrinova 未运行；重跑设置里的「安装宿主」，确认 scrinova-host.exe 与 scrinova.exe 同目录 |
| 扩展装了但页面不填充 | 检查扩展 ID 是否已填进设置并重新安装（allowed_origins 不匹配时浏览器会静默拒绝） |
| 网站有登录框但没填 | 该网址未存进 Scrinova，或账号地址主机名不一致；在 Scrinova 里补一条地址 |
