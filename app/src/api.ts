import { invoke } from '@tauri-apps/api/core'

export interface VaultStatus {
  initialized: boolean
  unlocked: boolean
}

export interface NamedUrl {
  label: string
  url: string
}

export interface AccountListItem {
  id: string
  title: string
  username: string
  favorite: boolean
  totp_enabled: boolean
  /** TOTP 周期秒数（列表剩秒倒计时徽章用；未启用时为 null） */
  totp_period: number | null
  /** 开发账号：多地址 + 标签形态 */
  dev: boolean
  tags: string[]
  updated_at: number
  /** 首个地址（列表抓 favicon 用） */
  url_hint: string | null
}

export interface TotpParams {
  secret: string
  digits: number
  period: number
  algorithm: string
}

export interface CustomField {
  k: string
  v: string
}

export interface PwHistoryItem {
  password: string
  changed_at: number
}

export interface AccountFull {
  id: string | null
  title: string
  username: string
  password: string
  urls: NamedUrl[]
  totp: TotpParams | null
  notes: string
  custom_fields: CustomField[]
  tags: string[]
  /** 开发账号：开启后表单提供多条地址与标签 */
  dev: boolean
  favorite: boolean
  clone_src: string | null
  pw_history: PwHistoryItem[]
  updated_at: number | null
}

export interface TrashItem {
  account_id: string
  title: string
  username: string
  deleted_at: number
}

// ---------- 私密保险库 ----------

/** 机密条目字段：secret = true 时默认打码、复制走剪贴板自动清空 */
export interface SecretField {
  k: string
  v: string
  secret: boolean
}

export interface SecretListItem {
  id: string
  title: string
  category: string
  /** 首个非敏感字段摘要（全部敏感时为空） */
  subtitle: string
  favorite: boolean
  updated_at: number
}

export interface SecretFull {
  id: string | null
  title: string
  category: string
  fields: SecretField[]
  notes: string
  favorite: boolean
  updated_at: number | null
}

export interface SecretTrashItem {
  id: string
  title: string
  category: string
  deleted_at: number
}

export interface SearchHit {
  account_id: string
  title: string
  username: string
  totp_enabled: boolean
  /** TOTP 周期秒数（剩秒徽章用；未启用时为 null） */
  totp_period: number | null
  tags: string[]
}

export interface TotpNowResult {
  code: string
  remaining: number
}

export interface SecurityItem {
  account_id: string
  title: string
  username: string
  detail: string
}

export interface SecurityReport {
  total: number
  weak: SecurityItem[]
  reused: SecurityItem[]
  old: SecurityItem[]
  empty: SecurityItem[]
  score: number
}

export interface NativeHostStatus {
  installed: boolean
  ext_id: string | null
  manifest_path: string
  host_path: string
  host_exists: boolean
  manifest_ok: boolean
  registry_ok: boolean
}

export interface UpdateInfo {
  /** 当前运行的版本 */
  current: string
  /** 是否有更新 */
  available: boolean
  /** 远端最新版本号（未配置 / 检查失败时为 null） */
  latest: string | null
  /** Releases 下载页 */
  url: string | null
  /** 面向用户的一句话说明（未配置 / 网络失败原因） */
  note: string
  /** 是否已配置 GitHub Token（私有仓库访问用） */
  token_set: boolean
}

export interface Settings {
  auto_lock_minutes: number
  clipboard_clear: boolean
  clipboard_seconds: number
  theme: 'light' | 'dark' | 'system'
  favicon: boolean
  // WebDAV 同步
  webdav_url: string
  webdav_username: string
  /** 运行时字段：保存时由后端单独加密存储，不持久化到 settings */
  webdav_password: string
  webdav_remember: boolean
  webdav_path: string
  webdav_auto_enabled: boolean
  webdav_interval_min: number
  /** 启用 HIBP 泄露检查（联网） */
  hibp_enabled: boolean
  /** 私密保险库自动上锁分钟数；0 = 不自动上锁 */
  private_lock_minutes: number
  /** WebDAV 快照是否包含私密保险库（默认不含） */
  webdav_include_secrets: boolean
  /** 全局呼出快捷键（如 Ctrl+Shift+K）；空 = 禁用 */
  hotkey: string
}

/** 单份本地备份快照 */
export interface BackupEntry {
  name: string
  created_at: number
  size_bytes: number
}

/** 同步 / 备份状态（侧栏状态指示用） */
export interface BackupStatus {
  last_sync_at: number
  last_backup_at: number
  backup_dir: string
  backup_count: number
  backups: BackupEntry[]
}

// ---------- 账号分享（scrinova-share v1） ----------

/** 要包含的字段（名称提示跟随网址；排列 = 网址/账号/密码/验证码密钥/标签/备注） */
export interface ShareOptions {
  url: boolean
  username: boolean
  password: boolean
  totp: boolean
  tags: boolean
  note: boolean
}

export interface ShareDraft {
  /** scrinova-share JSON 文本 */
  payload: string
  /** 一次性口令，只展示一次 */
  passphrase: string
  /** 载荷 SHA-256 前 8 位，双通道口头核对用 */
  fingerprint: string
}

export interface ShareContent {
  /** 整组地址（开发账号多条全带） */
  urls: NamedUrl[]
  username: string
  password: string
  totp: TotpParams | null
  tags: string[]
  note: string
}

export interface ShareOpened {
  content: ShareContent
  title_hint: string | null
  expires_hint: string | null
}

export const api = {
  vaultStatus: () => invoke<VaultStatus>('vault_status'),
  vaultCreate: (password: string) => invoke<void>('vault_create', { password }),
  vaultUnlock: (password: string) => invoke<void>('vault_unlock', { password }),
  vaultLock: () => invoke<void>('vault_lock'),

  listAccounts: () => invoke<AccountListItem[]>('list_accounts'),
  getAccount: (id: string) => invoke<AccountFull>('get_account', { id }),
  saveAccount: (account: AccountFull) => invoke<AccountListItem>('save_account', { account }),
  deleteAccount: (id: string) => invoke<void>('delete_account', { id }),
  restoreAccount: (id: string) => invoke<void>('restore_account', { id }),
  purgeAccount: (id: string) => invoke<void>('purge_account', { id }),
  cloneAccount: (id: string) => invoke<AccountListItem>('clone_account', { id }),
  /** 手动排序：按传入 id 顺序持久化 */
  reorderAccounts: (ids: string[]) => invoke<void>('reorder_accounts', { ids }),

  // 批量改名（侧栏右键菜单）
  /** 标签改名：所有账号里 from 换成 to，返回受影响账号数 */
  renameTag: (from: string, to: string) => invoke<number>('rename_tag', { from, to }),
  /** 从所有账号移除该标签，返回受影响账号数 */
  deleteTag: (tag: string) => invoke<number>('delete_tag', { tag }),
  /** 应用改名：改该应用下所有账号的标题，返回受影响账号数 */
  renameApp: (from: string, to: string) => invoke<number>('rename_app', { from, to }),

  listTrash: () => invoke<TrashItem[]>('list_trash'),
  emptyTrash: () => invoke<void>('empty_trash'),

  // 私密保险库
  verifyMasterPassword: (password: string) => invoke<void>('verify_master_password', { password }),
  changeMasterPassword: (oldPassword: string, newPassword: string) =>
    invoke<void>('change_master_password', { oldPassword, newPassword }),
  listSecrets: () => invoke<SecretListItem[]>('list_secrets'),
  getSecret: (id: string) => invoke<SecretFull>('get_secret', { id }),
  saveSecret: (secret: SecretFull) => invoke<SecretListItem>('save_secret', { secret }),
  deleteSecret: (id: string) => invoke<void>('delete_secret', { id }),
  restoreSecret: (id: string) => invoke<void>('restore_secret', { id }),
  purgeSecret: (id: string) => invoke<void>('purge_secret', { id }),
  listSecretTrash: () => invoke<SecretTrashItem[]>('list_secret_trash'),
  emptySecretTrash: () => invoke<void>('empty_secret_trash'),

  totpNow: (accountId: string) => invoke<TotpNowResult>('totp_now', { accountId }),
  search: (query: string) => invoke<SearchHit[]>('search', { query }),

  securityReport: () => invoke<SecurityReport>('security_report'),
  /** 联网抓取站点图标（data URL）；无图标返回 null */
  fetchFavicon: (url: string) => invoke<string | null>('fetch_favicon', { url }),
  /** 清除图标缓存（内存 + 磁盘） */
  clearFaviconCache: () => invoke<number>('clear_favicon_cache'),
  pwnedCheck: (password: string) => invoke<number>('pwned_check', { password }),
  pwnedScanAll: () => invoke<[string, number][]>('pwned_scan_all'),

  getSettings: () => invoke<Settings>('get_settings'),
  saveSettings: (settings: Settings) => invoke<void>('save_settings', { settings }),

  exportVault: (path: string, password: string | null, includeSecrets: boolean) =>
    invoke<void>('export_vault', { path, password, includeSecrets }),
  importVault: (path: string, password: string) => invoke<void>('import_vault', { path, password }),
  exportExtensionBundle: (path: string, password: string) =>
    invoke<number>('export_extension_bundle', { path, password }),
  setDesktopPendingFill: (accountId: string) =>
    invoke<void>('set_desktop_pending_fill', { accountId }),

  webdavTest: (url: string, username: string, password: string) =>
    invoke<void>('webdav_test', { url, username, password }),
  webdavUpload: () => invoke<string>('webdav_upload'),
  webdavDownload: (password: string) => invoke<void>('webdav_download', { password }),

  /** 同步/备份状态（侧栏指示） */
  backupStatus: () => invoke<BackupStatus>('backup_status'),
  /** 立即执行一次本地滚动备份 */
  runLocalBackup: () => invoke<void>('run_local_backup'),
  /** 从指定本地快照恢复（要求锁定态，恢复后回到锁定屏） */
  restoreLocalBackup: (name: string) => invoke<void>('restore_local_backup', { fileName: name }),

  installNativeHost: (extensionId?: string) =>
    invoke<string>('install_native_host', { extensionId: extensionId ?? null }),
  nativeHostStatus: () => invoke<NativeHostStatus>('native_host_status'),

  getAutostart: () => invoke<boolean>('get_autostart'),
  setAutostart: (enabled: boolean) => invoke<boolean>('set_autostart', { enabled }),

  /** 检查更新：与 GitHub Releases 最新版本比较（未配置更新源时 available=false + note 说明） */
  checkUpdate: () => invoke<UpdateInfo>('check_update'),
  /** 保存 GitHub Token（私有仓库检查更新用，DEK 加密存储）；传空串清除 */
  setGithubToken: (token: string) => invoke<void>('set_github_token', { token }),

  // 账号分享
  shareCreate: (account: AccountFull, options: ShareOptions, expiresHint: string | null) =>
    invoke<ShareDraft>('share_create', { account, options, expiresHint }),
  /** 解析分享载荷；口令错误/载荷被篡改都会抛错。口令可带连字符与空格（后端归一化） */
  shareOpen: (payload: string, passphrase: string) =>
    invoke<ShareOpened>('share_open', { payload, passphrase }),
  /** 前端生成的自解密 HTML 落盘（路径来自系统保存对话框） */
  saveTextFile: (path: string, content: string) => invoke<void>('save_text_file', { path, content }),
}

/** 与后端 totp.rs::parse_otpauth 保持一致的 otpauth 解析 */
export function parseOtpauth(input: string): TotpParams | null {
  const uri = input.trim()
  if (!uri) return null
  if (!uri.toLowerCase().startsWith('otpauth://')) {
    return { secret: uri, digits: 6, period: 30, algorithm: 'SHA1' }
  }
  const query = uri.split('?')[1] ?? ''
  const p = new URLSearchParams(query)
  const secret = p.get('secret') ?? ''
  if (!secret) return null
  return {
    secret,
    digits: Number(p.get('digits') ?? 6) || 6,
    period: Number(p.get('period') ?? 30) || 30,
    algorithm: (p.get('algorithm') ?? 'SHA1').toUpperCase(),
  }
}

const GEN_SETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!@#$%^&*()-_=+[]{}',
}

export interface GenOptions {
  lower: boolean
  upper: boolean
  digits: boolean
  symbols: boolean
}

export function generatePassword(length = 16, opts: GenOptions = { lower: true, upper: true, digits: true, symbols: true }): string {
  let pool = ''
  for (const [k, chars] of Object.entries(GEN_SETS)) {
    if (opts[k as keyof GenOptions]) pool += chars
  }
  if (!pool) pool = GEN_SETS.lower
  const bytes = new Uint32Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < length; i++) out += pool[bytes[i] % pool.length]
  return out
}

export function passwordStrength(pw: string): 0 | 1 | 2 | 3 {
  if (pw.length < 8) return 0
  let classes = 0
  if (/[a-z]/.test(pw)) classes++
  if (/[A-Z]/.test(pw)) classes++
  if (/\d/.test(pw)) classes++
  if (/[^a-zA-Z0-9]/.test(pw)) classes++
  if (pw.length >= 14 && classes >= 3) return 3
  if (pw.length >= 10 && classes >= 2) return 2
  return 1
}

export function formatDate(unix: number | null | undefined): string {
  if (!unix) return ''
  const d = new Date(unix * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 账号首字母头像的稳定取色（替代原分组八色） */
const AVA_COLORS = [
  '#228BE6', '#E64980', '#7950F2', '#12B886',
  '#FF7A45', '#FF4D4F', '#FAAD14', '#52C41A',
]

export function avatarColor(id: string): string {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return AVA_COLORS[h % AVA_COLORS.length]
}

/** 标签稳定取色：Apple 系统色板（iOS Settings > 标签的九色系），
    按标签名哈希取色，同一标签在任何列表里颜色一致 */
export const TAG_COLORS = [
  '#007AFF', // 蓝
  '#5856D6', // 靛
  '#AF52DE', // 紫
  '#FF2D55', // 粉
  '#FF3B30', // 红
  '#FF9500', // 橙
  '#FFCC00', // 黄
  '#34C759', // 绿
  '#30B0C7', // 青
  '#8E8E93', // 灰
]

export function tagColor(tag: string): string {
  let h = 0
  for (const ch of tag) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TAG_COLORS[h % TAG_COLORS.length]
}

export function domainOf(url: string): string | null {
  try {
    const u = url.startsWith('http') ? url : `https://${url}`
    return new URL(u).hostname
  } catch {
    return null
  }
}

/** 规整地址：补协议后用于打开 */
export function normalizeUrl(url: string): string {
  const t = url.trim()
  if (!t) return ''
  return /^https?:\/\//i.test(t) ? t : `https://${t}`
}
