# Scrinova MCP Server

Scrinova 内置一个 **MCP（Model Context Protocol）Server**（`scrinova-mcp`），让
WorkBuddy、Claude、Cursor 等 AI 客户端以工具调用（tool call）的方式查询保险库：
搜索账号、读取凭证、获取动态验证码。

架构对齐 [dbx](https://github.com/t8y2/dbx) 的 `dbx-mcp`：**独立于桌面应用的
Rust MCP 二进制，经本地 IPC 代理到应用数据层**。`scrinova-mcp` 本身不接触
`vault.db`、不做任何加解密——所有数据经 `scrinova-bridge` 管道
（Windows 命名管道 `\\.\pipe\scrinova-bridge` / macOS UDS `$TMPDIR/scrinova-bridge.sock`）
来自运行中的 Scrinova 主程序，主程序锁定时全部工具拒绝。

```
AI 客户端 ──(MCP stdio，一行一条 JSON-RPC)──> scrinova-mcp
                                                  │ 逐请求建连
                                                  ▼
                                     Scrinova 主程序（bridge 管道服务）
                                                  │ DEK 解密
                                                  ▼
                                            vault.db（AES-256-GCM 密文）
```

## 工具

| 工具 | 说明 | 密码 |
| --- | --- | --- |
| `vault_status` | 保险库是否解锁（未解锁时附修复提示） | 无 |
| `search_accounts` | 关键词搜索（应用名/用户名/网址/端点名/标签）。支持空格分隔多词 AND 匹配（如 `V6 sit`）。返回 id、标题、用户名、端点列表（label+url）、标签与 TOTP 标记，参数 `query`、`limit`（默认 20，上限 50） | 无 |
| `get_credential` | 按 `account_id` 读完整凭证（用户名/密码/网址/TOTP 标记） | 含 |
| `get_totp` | 按 `account_id` 取当前动态码、剩余秒数与过期时刻 `expires_at`（Unix 秒）。可选参数 `min_remaining`（默认 5，0 = 不等待）：剩余不足时自动等到下一窗口返回保证新鲜的码（最多等一个周期）。请在提交前最后一步调用；密钥本身永不出主程序 | 无 |

全部只读——没有保存/更新/删除工具。

## 接入配置

`command` 指向 `scrinova-mcp` 可执行文件：

- **安装版（Windows）**：安装目录下（NSIS 自动捆绑，与 `scrinova.exe`、`scrinova-host.exe` 同目录），
  如 `C:\Program Files\Scrinova\scrinova-mcp.exe`
- **安装版（macOS）**：`Scrinova.app/Contents/Resources/scrinova-mcp`
- **绿色版 / 开发**：`app/src-tauri/target/release/scrinova-mcp.exe`

### WorkBuddy

`~/.workbuddy/mcp.json`（自定义 MCP）：

```json
{
  "mcpServers": {
    "scrinova": {
      "command": "C:\\Program Files\\Scrinova\\scrinova-mcp.exe"
    }
  }
}
```

### Claude Desktop / Cursor 等（通用 .mcp.json）

```json
{
  "mcpServers": {
    "scrinova": {
      "command": "C:\\Program Files\\Scrinova\\scrinova-mcp.exe"
    }
  }
}
```

macOS 写法：`"command": "/Applications/Scrinova.app/Contents/Resources/scrinova-mcp"`。

### 可选环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `SCRINOVA_MCP_ALLOW_SECRETS` | `1` | 设为 `0`/`false` 时 `get_credential` 拒绝读取密码（`search_accounts`/`get_totp` 不受影响） |

```json
"env": { "SCRINOVA_MCP_ALLOW_SECRETS": "0" }
```

## 安全模型

1. **密钥不出主程序**：TOTP 密钥、加解密全部留在 Scrinova 进程内；MCP 二进制只转发
   请求与结果（`credential` 应答是投影，不含 TOTP 参数）。
2. **解锁即闸门**：主程序锁定时所有工具返回明确的「已锁定」提示；未运行返回「未运行」。
   AI 拿不到锁着的保险库里的任何内容。
3. **只读**：没有写入类工具，AI 无法增删改账号。
4. **本地通道**：管道/UDS 位于用户临时目录，与 scrinova-host 同级安全模型。

## 排错

- 日志：`%TEMP%\kn-mcp.log`（stdout 只跑 MCP 协议，日志不进协议通道）。
- 「Scrinova 未运行」：先启动桌面程序（托盘常驻）。
- 「Scrinova 已锁定」：打开应用输入主密码解锁。
- 工具列表为空 / 握手失败：确认 `command` 路径存在；MCP 客户端日志里应有
  `initialize` → `serverInfo.name = "scrinova"`。
