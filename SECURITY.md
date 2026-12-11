# 安全策略 / Security Policy

## 报告漏洞 / Reporting a Vulnerability

如果你发现了安全漏洞，请**不要**在公开 Issue 中披露细节。

请使用 GitHub 的私密安全报告功能：仓库 **Security** 标签页 → **Report a vulnerability**（或通过 Issue 先与维护者取得联系约定私密渠道）。

- 我们会在 72 小时内确认收到
- 修复发布后会在 Release Notes 中致谢（如你愿意）

## 支持的版本 / Supported Versions

| 版本 | 支持状态 |
| ---- | -------- |
| 1.x  | ✅ 支持  |

## 安全设计说明

- 主密码经 **Argon2id** 派生密钥加密数据密钥（DEK），信封式加解密
- 敏感字段以 **AES-256-GCM** 密文存于本地 `vault.db`，明文不出加密层
- 导出与 WebDAV 同步载荷均为全密文 JSON，密钥不出本机
- 浏览器扩展与桌面端通过本机 IPC 管道通信，数据不经过网络
- 应用内更新包经 **Ed25519 签名校验**（tauri-plugin-updater），防中间人篡改
