import { computed, reactive } from 'vue'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import {
  api,
  type AccountFull,
  type AccountListItem,
  type SecretFull,
  type SecretListItem,
  type Settings,
} from './api'
import { clearFaviconCache } from './favicon'
import { blankSecret } from './secrets'

export type Phase = 'loading' | 'setup' | 'locked' | 'ready'

export interface AccountEditorState {
  mode: 'new' | 'edit'
  account: AccountFull
}

export interface SecretEditorState {
  mode: 'new' | 'edit'
  secret: SecretFull
}

export const store = reactive({
  phase: 'loading' as Phase,
  accounts: [] as AccountListItem[],
  settings: {
    auto_lock_minutes: 5,
    clipboard_clear: true,
    clipboard_seconds: 30,
    theme: 'system',
    favicon: true,
    webdav_url: '',
    webdav_username: '',
    webdav_password: '',
    webdav_remember: false,
    webdav_path: 'Scrinova/vault-snapshot.json',
    webdav_auto_enabled: false,
    webdav_interval_min: 30,
    hibp_enabled: false,
    private_lock_minutes: 10,
    webdav_include_secrets: false,
    auto_update_check: true,
  } as Settings,

  // 导航：view 决定主列表作用域
  view: 'all' as 'all' | 'app' | 'security' | 'tag' | 'trash' | 'private',
  selectedApp: null as string | null,
  selectedTag: null as string | null,
  sidebarCollapsed: localStorage.getItem('kn.sidebarCollapsed') === '1',
  /** 侧栏「标签」分区是否收起（默认展开，按用户操作记忆） */
  tagsCollapsed: localStorage.getItem('kn.tagsCollapsed') === '1',
  /** 应用视图是否按标签分组展示（开关在列表头部，localStorage 记忆） */
  appGroupByTag: localStorage.getItem('kn.appGroupByTag') === '1',
  searchText: '',
  /** 打开设置时直接定位到哪个分区（右键菜单「关于/检查更新」用），消费后清空 */
  settingsPane: '',

  /** 后台/手动检查发现的新版本号（'' = 未知）；标题栏可更新胶囊 + 设置软件更新页共用 */
  updFound: '',

  detail: null as AccountFull | null,
  paletteOpen: false,
  settingsOpen: false,
  accountEditor: null as AccountEditorState | null,
  transfer: null as 'export' | 'import' | null,

  // ---------- 账号分享 ----------
  /** 分享弹窗：正被分享的账号（快照，关闭即丢弃） */
  shareAccount: null as AccountFull | null,
  shareImportOpen: false,
  /** 命令面板粘贴载荷带过来的预填内容 */
  shareImportPayload: '',

  // ---------- 私密保险库 ----------
  /** 门态：仅本会话内存持有，主库锁定 / 超时联动上锁 */
  privateUnlocked: false,
  secrets: [] as SecretListItem[],
  secretDetail: null as SecretFull | null,
  secretEditor: null as SecretEditorState | null,
  privateGateOpen: false,
  privateLastActivity: Date.now(),

  toast: '',
  toastTimer: 0,
  lastActivity: Date.now(),
  /** 窗口已隐藏到托盘：所有轮询类定时器停摆（后端 app-hidden/app-shown 驱动） */
  windowHidden: false,
})

/** 全部项目的展示顺序：收藏置顶，其余保持后端顺序（= 用户手动排序） */
function orderedAccounts(): AccountListItem[] {
  return [...store.accounts].sort((a, b) => Number(b.favorite) - Number(a.favorite))
}

/** 应用聚合：应用名（账号标题）→ 账号数（侧栏应用区数据源） */
export const allApps = computed(() => {
  const map = new Map<string, number>()
  // 应用名 → 该应用下第一个可用地址（侧栏抓 favicon 用）
  const urls = new Map<string, string>()
  // 应用名 → 是否纯开发账号（只要含一个应用账号就算应用账号）
  const devOnly = new Map<string, boolean>()
  for (const a of orderedAccounts()) {
    const name = a.title.trim() || '未命名'
    map.set(name, (map.get(name) ?? 0) + 1)
    if (!urls.has(name) && a.url_hint) urls.set(name, a.url_hint)
    devOnly.set(name, (devOnly.get(name) ?? true) && a.dev)
  }
  // 开发账号应用默认排在应用账号后面（各自组内保持出现顺序）
  const all = [...map.entries()].map(([name, count]) => ({
    name,
    count,
    url_hint: urls.get(name) ?? null,
    dev: devOnly.get(name) ?? false,
  }))
  return [...all.filter((a) => !a.dev), ...all.filter((a) => a.dev)]
})

/** 标签聚合：标签名 → 数量（侧栏标签区数据源） */
export const allTags = computed(() => {
  const map = new Map<string, number>()
  for (const a of store.accounts) {
    for (const t of a.tags) map.set(t, (map.get(t) ?? 0) + 1)
  }
  return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
})

/** 当前作用域 + 搜索框过滤后的账号（收藏置顶，其余按后端顺序 = 用户手动排序） */
export const visibleAccounts = computed(() => {
  let list = store.accounts
  if (store.view === 'app' && store.selectedApp) {
    list = list.filter((a) => (a.title.trim() || '未命名') === store.selectedApp)
  } else if (store.view === 'tag' && store.selectedTag) {
    list = list.filter((a) => a.tags.includes(store.selectedTag!))
  }
  const q = store.searchText.trim().toLowerCase()
  if (q) {
    list = list.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.username.toLowerCase().includes(q) ||
        a.tags.some((t) => t.toLowerCase().includes(q)),
    )
  }
  return [...list].sort((a, b) => Number(b.favorite) - Number(a.favorite))
})

/** 私密条目：搜索框过滤 + 收藏置顶（仅门内可见时调用） */
export const visibleSecrets = computed(() => {
  let list = store.secrets
  const q = store.searchText.trim().toLowerCase()
  if (q) {
    list = list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.subtitle.toLowerCase().includes(q),
    )
  }
  return [...list].sort((a, b) => Number(b.favorite) - Number(a.favorite))
})

let clipboardClearTimer: number | undefined

function showToast(msg: string) {
  store.toast = msg
  window.clearTimeout(store.toastTimer)
  store.toastTimer = window.setTimeout(() => (store.toast = ''), 2600)
}

async function reloadCore() {
  store.accounts = await api.listAccounts()
}

function resetUi() {
  store.view = 'all'
  store.selectedApp = null
  store.selectedTag = null
  store.searchText = ''
  store.detail = null
  store.paletteOpen = false
  store.settingsOpen = false
  store.accountEditor = null
  store.transfer = null
  store.shareAccount = null
  store.shareImportOpen = false
  store.shareImportPayload = ''
  lockPrivateState()
}

/** 私密保险库上锁：清空门态与全部内存中的机密数据 */
function lockPrivateState() {
  store.privateUnlocked = false
  store.secrets = []
  store.secretDetail = null
  store.secretEditor = null
  store.privateGateOpen = false
  store.privateLastActivity = Date.now()
}

function err(e: unknown): string {
  return typeof e === 'string' ? e : String(e)
}

export function applyTheme(theme: Settings['theme']) {
  const root = document.documentElement
  root.classList.toggle('theme-dark', theme === 'dark')
  root.classList.toggle('theme-light', theme === 'light')
}

export const actions = {
  async init() {
    try {
      const status = await api.vaultStatus()
      try {
        store.settings = await api.getSettings()
      } catch {
        /* 设置读取失败用默认值 */
      }
      applyTheme(store.settings.theme)
      if (!status.initialized) {
        store.phase = 'setup'
      } else if (!status.unlocked) {
        store.phase = 'locked'
      } else {
        await reloadCore()
        store.phase = 'ready'
      }
    } catch (e) {
      store.phase = 'setup'
      showToast(err(e))
    }
  },

  async createVault(password: string) {
    await api.vaultCreate(password)
    await reloadCore()
    store.phase = 'ready'
  },

  async unlock(password: string) {
    await api.vaultUnlock(password)
    await reloadCore()
    store.phase = 'ready'
    store.lastActivity = Date.now()
  },

  async lock() {
    await api.vaultLock()
    resetUi()
    clearFaviconCache()
    store.phase = 'locked'
  },

  // ---------- 导航 ----------

  showAll() {
    store.view = 'all'
    store.selectedApp = null
    store.selectedTag = null
    store.searchText = ''
    actions.closeDetail()
    actions.closeSecret()
  },

  selectApp(app: string) {
    store.view = 'app'
    store.selectedApp = app
    store.selectedTag = null
    store.searchText = ''
    actions.closeDetail()
    actions.closeSecret()
  },

  showSecurity() {
    store.view = 'security'
    store.selectedApp = null
    store.selectedTag = null
    store.searchText = ''
    actions.closeDetail()
    actions.closeSecret()
  },

  selectTag(tag: string) {
    store.view = 'tag'
    store.selectedTag = tag
    store.searchText = ''
    actions.closeDetail()
    actions.closeSecret()
  },

  showTrash() {
    store.view = 'trash'
    store.searchText = ''
    actions.closeDetail()
    actions.closeSecret()
  },

  toggleSidebar() {
    store.sidebarCollapsed = !store.sidebarCollapsed
    localStorage.setItem('kn.sidebarCollapsed', store.sidebarCollapsed ? '1' : '0')
  },

  /** 折叠 / 展开侧栏的「标签」分区 */
  toggleTags() {
    store.tagsCollapsed = !store.tagsCollapsed
    localStorage.setItem('kn.tagsCollapsed', store.tagsCollapsed ? '1' : '0')
  },

  /** 应用视图按标签分组 开/关 */
  toggleAppGroupByTag() {
    store.appGroupByTag = !store.appGroupByTag
    localStorage.setItem('kn.appGroupByTag', store.appGroupByTag ? '1' : '0')
  },

  // ---------- 私密保险库 ----------

  /** 点侧栏入口：已解锁直接进入；未解锁弹解锁门（停留原视图，关掉门后可再唤起） */
  requestPrivate() {
    actions.closeDetail()
    if (store.privateUnlocked) {
      store.view = 'private'
      store.searchText = ''
      actions.reloadSecrets().catch(() => undefined)
    } else {
      store.privateGateOpen = true
    }
  },

  openSecretEditor(secret: SecretFull, mode: 'new' | 'edit') {
    store.secretEditor = { mode, secret }
  },

  newSecret() {
    actions.openSecretEditor(blankSecret('通用机密'), 'new')
  },

  closePrivateGate() {
    store.privateGateOpen = false
  },

  async unlockPrivate(password: string) {
    await api.verifyMasterPassword(password)
    store.privateUnlocked = true
    store.privateGateOpen = false
    store.privateLastActivity = Date.now()
    store.view = 'private'
    store.searchText = ''
    await actions.reloadSecrets()
  },

  /** 超时 / 主库锁定联动上锁（清内存数据，后端无需调用——数据本就密文落盘） */
  lockPrivate() {
    lockPrivateState()
    if (store.view === 'private') {
      store.view = 'all'
    }
  },

  touchPrivate() {
    if (store.privateUnlocked) store.privateLastActivity = Date.now()
  },

  async reloadSecrets() {
    if (!store.privateUnlocked) return
    store.secrets = await api.listSecrets()
  },

  async openSecret(id: string) {
    store.secretDetail = await api.getSecret(id)
  },

  closeSecret() {
    store.secretDetail = null
  },

  async refreshSecret() {
    if (store.secretDetail?.id) store.secretDetail = await api.getSecret(store.secretDetail.id)
  },

  async saveSecret(secret: SecretFull): Promise<SecretListItem> {
    const item = await api.saveSecret(secret)
    await actions.reloadSecrets()
    return item
  },

  async deleteSecret(id: string) {
    await api.deleteSecret(id)
    if (store.secretDetail?.id === id) store.secretDetail = null
    await actions.reloadSecrets()
  },

  async restoreSecret(id: string) {
    await api.restoreSecret(id)
    await actions.reloadSecrets()
  },

  async purgeSecret(id: string) {
    await api.purgeSecret(id)
    await actions.reloadSecrets()
  },

  async emptySecretTrash() {
    await api.emptySecretTrash()
    await actions.reloadSecrets()
  },

  // ---------- 详情 ----------

  async openAccount(accountId: string) {
    store.detail = await api.getAccount(accountId)
  },

  closeDetail() {
    store.detail = null
  },

  async refreshDetail() {
    if (store.detail?.id) store.detail = await api.getAccount(store.detail.id)
  },

  // ---------- 账号 CRUD ----------

  /** 打开「新增账号」表单；可选预置应用名 / 标签（侧栏右键与列表按钮共用） */
  newAccount(preset?: { app?: string; tag?: string }) {
    store.accountEditor = {
      mode: 'new',
      account: {
        id: null,
        title: preset?.app ?? '',
        username: '',
        password: '',
        urls: [],
        totp: null,
        notes: '',
        custom_fields: [],
        tags: preset?.tag ? [preset.tag] : [],
        dev: false,
        favorite: false,
        clone_src: null,
        pw_history: [],
        updated_at: null,
      },
    }
  },

  async saveAccount(account: AccountFull): Promise<AccountListItem> {
    const item = await api.saveAccount(account)
    await reloadCore()
    return item
  },

  async deleteAccount(accountId: string) {
    await api.deleteAccount(accountId)
    if (store.detail?.id === accountId) store.detail = null
    await reloadCore()
  },

  async restoreAccount(accountId: string) {
    await api.restoreAccount(accountId)
    await reloadCore()
  },

  async cloneAccount(accountId: string) {
    const item = await api.cloneAccount(accountId)
    await reloadCore()
    showToast('已克隆账号')
    return item
  },

  /** 手动排序：本地立即重排（拖拽不闪动），后台持久化；失败时回读后端顺序 */
  async reorderAccounts(orderedIds: string[]) {
    const pos = new Map(orderedIds.map((id, i) => [id, i]))
    store.accounts = [...store.accounts].sort(
      (a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity),
    )
    try {
      await api.reorderAccounts(orderedIds)
    } catch (e) {
      showToast(typeof e === 'string' ? e : '保存排序失败')
      await reloadCore()
    }
  },

  // ---------- 批量维护（侧栏右键：应用 / 标签改名与删除） ----------

  async renameApp(from: string, to: string) {
    const n = await api.renameApp(from, to)
    await reloadCore()
    if (store.selectedApp === from) store.selectedApp = to.trim()
    showToast(n ? `已重命名 ${n} 个账号` : '没有需要重命名的账号')
    return n
  },

  async renameTag(from: string, to: string) {
    const n = await api.renameTag(from, to)
    await reloadCore()
    if (store.selectedTag === from) store.selectedTag = to.trim()
    showToast(n ? `已更新 ${n} 个账号的标签` : '没有账号使用该标签')
    return n
  },

  async deleteTag(tag: string) {
    const n = await api.deleteTag(tag)
    await reloadCore()
    if (store.view === 'tag' && store.selectedTag === tag) {
      store.view = 'all'
      store.selectedTag = null
    }
    showToast(n ? `已从 ${n} 个账号移除标签` : '没有账号使用该标签')
    return n
  },

  // ---------- 设置 ----------

  async saveSettings(settings: Settings) {
    store.settings = settings
    await api.saveSettings(settings)
    applyTheme(settings.theme)
  },

  touchActivity() {
    store.lastActivity = Date.now()
  },

  async reload() {
    await reloadCore()
  },

  toast: showToast,

  async copySecret(text: string, label: string) {
    await writeText(text)
    const s = store.settings
    if (s.clipboard_clear) {
      showToast(`${label}已复制，${s.clipboard_seconds} 秒后自动清空剪贴板`)
      window.clearTimeout(clipboardClearTimer)
      clipboardClearTimer = window.setTimeout(() => writeText(''), Math.max(5, s.clipboard_seconds) * 1000)
    } else {
      showToast(`${label}已复制`)
    }
  },

  async copyPlain(text: string, label: string) {
    await writeText(text)
    showToast(`${label}已复制`)
  },
}
