// Scrinova 独立保险库核心（background 与 popup 共用）
// 加密设计（对齐桌面「敏感字段密文存储」）：
//   PBKDF2-SHA256(150k) 双派生：verify_hash（盐异或 0xFF 再派生）验证主密码，encKey 加解密字段
//   字段级 AES-256-GCM，每字段独立 IV；label / urls / tags / favorite 明文（本地匹配与聚合必需）
//   解锁会话密钥存 chrome.storage.session（内存级，浏览器退出即清）；SW 被回收可无感恢复

const K = {
  ACC: 'scr_accounts_v1',
  META: 'scr_meta_v1',
  SET: 'scr_settings_v1',
  SES: 'scr_session',
  PENDING: 'scr_pending_fill',
  CACHE: 'scr_plain_cache', // 解锁期间的明文账号缓存（session 级，加速 popup 打开）
}

const KDF = { name: 'PBKDF2', hash: 'SHA-256', iterations: 150000 }

export const DEFAULT_SETTINGS = {
  autoLockMinutes: 10, // 0 = 从不
  clipboardClearSeconds: 30, // 0 = 不清
  appearance: 'auto', // light | dark | auto
  favicon: true, // 联网抓取站点图标（false = 首字母色块，零网络通信）
  autoFill: false, // 自动填充登录框（默认关 = 与桌面程序一致；镜像顶层键供 content.js 快读）
  sidebarCollapsed: false,
  tagsCollapsed: false,
}

// ---------- 存储/编码小工具 ----------

const storeGet = (keys) => chrome.storage.local.get(keys)
const storeSet = (obj) => chrome.storage.local.set(obj)
const storeRemove = (k) => chrome.storage.local.remove(k)
const sessGet = (k) => chrome.storage.session.get(k)
const sessSet = (obj) => chrome.storage.session.set(obj)
const sessRemove = (k) => chrome.storage.session.remove(k)

function b64(bytes) {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}
function unb64(s) {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
function rand(n) {
  return crypto.getRandomValues(new Uint8Array(n))
}
function xorFF(bytes) {
  const out = new Uint8Array(bytes)
  for (let i = 0; i < out.length; i++) out[i] ^= 0xff
  return out
}

async function pbkdf2(password, saltBytes) {
  const base = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: KDF.iterations, hash: 'SHA-256' },
    base, 256,
  )
  return new Uint8Array(bits)
}

const importAesKey = async function (rawBytes) {
  return crypto.subtle.importKey('raw', rawBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

// ---------- 字段加解密 ----------

async function encField(key, text) {
  if (text === undefined || text === null || text === '') return null
  const iv = rand(12)
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(text),
  )
  return { iv: b64(iv), ct: b64(new Uint8Array(ct)) }
}

async function decField(key, field) {
  if (!field || !field.iv || !field.ct) return ''
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(field.iv) }, key, unb64(field.ct),
    )
    return new TextDecoder().decode(pt)
  } catch {
    return ''
  }
}

// ---------- 账号形态 ----------

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2)
}

/** 加密形态 → 明文形态（各字段独立密文，并行解密） */
async function decAccount(key, enc) {
  const [username, password, notes] = await Promise.all([
    decField(key, enc.username),
    decField(key, enc.password),
    decField(key, enc.notes),
  ])
  const totp = enc.totp
    ? {
        secret: await decField(key, enc.totp.secret),
        digits: enc.totp.digits || 6,
        period: enc.totp.period || 30,
        algorithm: enc.totp.algorithm || 'SHA1',
      }
    : null
  return {
    id: enc.id,
    label: enc.label || '',
    username,
    password,
    urls: Array.isArray(enc.urls) ? enc.urls : [],
    totp,
    notes,
    tags: Array.isArray(enc.tags) ? enc.tags : [],
    favorite: !!enc.favorite,
    dev: !!enc.dev,
    sort_order: enc.sort_order || 0,
    deleted_at: enc.deleted_at || 0,
    updated_at: enc.updated_at || 0,
  }
}

/** 明文形态 → 加密形态 */
async function encAccount(key, acc) {
  const out = {
    id: acc.id,
    label: acc.label || '',
    username: await encField(key, acc.username || ''),
    password: await encField(key, acc.password || ''),
    urls: Array.isArray(acc.urls) ? acc.urls.filter((u) => u && u.url) : [],
    notes: await encField(key, acc.notes || ''),
    tags: Array.isArray(acc.tags) ? acc.tags.slice() : [],
    favorite: !!acc.favorite,
    dev: !!acc.dev,
    sort_order: acc.sort_order || 0,
    deleted_at: acc.deleted_at || 0,
    updated_at: acc.updated_at || Date.now(),
  }
  if (acc.totp && acc.totp.secret) {
    out.totp = {
      secret: await encField(key, acc.totp.secret),
      digits: acc.totp.digits || 6,
      period: acc.totp.period || 30,
      algorithm: acc.totp.algorithm || 'SHA1',
    }
  }
  return out
}

// ---------- 初始化 / 会话 ----------

export async function isInitialized() {
  const o = await storeGet(K.META)
  return !!(o[K.META] && o[K.META].verify_hash)
}

export async function initialize(password) {
  if (!password) throw new Error('主密码不能为空')
  const salt = rand(16)
  const verifyBytes = await pbkdf2(password, xorFF(salt))
  const keyBytes = await pbkdf2(password, salt)
  const meta = {
    format: 'scrinova-ext',
    v: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF.iterations },
    salt: b64(salt),
    verify_hash: b64(verifyBytes),
    created_at: Date.now(),
  }
  await storeSet({ [K.META]: meta, [K.ACC]: [] })
  await sessSet({
    [K.SES]: { k: b64(keyBytes), unlockedAt: Date.now(), lastActivity: Date.now() },
  })
  return meta
}

/** 设置（含默认值合并）。popup 生命周期内内存缓存 3 秒：boot 链路连读 3~4 次，命中即零 IPC */
let _settingsCache = null
let _settingsCacheAt = 0

export async function getSettings() {
  if (_settingsCache && Date.now() - _settingsCacheAt < 3000) return _settingsCache
  const o = await storeGet(K.SET)
  const merged = { ...DEFAULT_SETTINGS, ...(o[K.SET] || {}) }
  _settingsCache = merged
  _settingsCacheAt = Date.now()
  return merged
}

/** 保存设置；autoSubmit 镜像为顶层键（content.js 直接读 chrome.storage.local.autoSubmit） */
export async function setSettings(patch) {
  const cur = await getSettings()
  const next = { ...cur, ...patch }
  await storeSet({ [K.SET]: next })
  _settingsCache = next
  _settingsCacheAt = Date.now()
  if (patch && 'autoSubmit' in patch) {
    await storeSet({ autoSubmit: !!patch.autoSubmit })
  } else if (!('autoSubmit' in cur)) {
    await storeSet({ autoSubmit: true })
  }
  // autoFill 同样镜像为顶层键（content.js 探针经 getSetting 直读，省一次 settings 解析）
  if (patch && 'autoFill' in patch) {
    await storeSet({ autoFill: !!patch.autoFill })
  }
  return next
}

/**
 * 取当前解锁会话（校验自动锁定）。默认访问会刷新 lastActivity（= 一次活动）；
 * 传 {touch:false} 可做纯检查（popup 的定时巡检用它，避免把锁「喂活」）。
 */
export async function getSession(opts = {}) {
  const o = await storeGet(K.META)
  const meta = o[K.META]
  if (!meta || !meta.salt) return null
  const s = await sessGet(K.SES)
  const ses = s[K.SES]
  if (!ses || !ses.k) return null
  const settings = await getSettings()
  const alm = Number(settings.autoLockMinutes) || 0
  if (alm > 0 && Date.now() - (ses.lastActivity || 0) > alm * 60000) {
    await lock()
    return null
  }
  if (opts.touch !== false && Date.now() - (ses.lastActivity || 0) > 10000) {
    ses.lastActivity = Date.now()
    await sessSet({ [K.SES]: ses })
  }
  return importAesKey(unb64(ses.k))
}

/** 记录一次用户活动（刷新自动锁定计时；未解锁时无操作） */
export async function touchSession() {
  const s = await sessGet(K.SES)
  const ses = s[K.SES]
  if (!ses) return
  ses.lastActivity = Date.now()
  await sessSet({ [K.SES]: ses })
}

export async function lock() {
  await sessRemove(K.SES)
  await sessRemove(K.CACHE)
}

export async function isUnlocked() {
  return !!(await getSession())
}

/** 解锁。成功返回 true；密码错误抛 Error('密码错误')；未初始化抛 Error */
export async function unlock(password) {
  const o = await storeGet(K.META)
  const meta = o[K.META]
  if (!meta || !meta.salt || !meta.verify_hash) throw new Error('保险库未初始化')
  const salt = unb64(meta.salt)
  const verifyBytes = await pbkdf2(password, xorFF(salt))
  if (b64(verifyBytes) !== meta.verify_hash) throw new Error('密码错误')
  const keyBytes = await pbkdf2(password, salt)
  await sessSet({
    [K.SES]: { k: b64(keyBytes), unlockedAt: Date.now(), lastActivity: Date.now() },
  })
  return true
}

/** 修改主密码：解密全部 → 新盐重派生 → 重加密 */
export async function changePassword(oldPassword, newPassword) {
  if (!newPassword) throw new Error('新密码不能为空')
  await unlock(oldPassword)
  const accs = await getAllDecrypted({ includeDeleted: true })
  const salt = rand(16)
  const verifyBytes = await pbkdf2(newPassword, xorFF(salt))
  const keyBytes = await pbkdf2(newPassword, salt)
  const newKey = await importAesKey(keyBytes)
  const encList = await Promise.all(accs.map((a) => encAccount(newKey, a)))
  const meta = {
    format: 'scrinova-ext',
    v: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF.iterations },
    salt: b64(salt),
    verify_hash: b64(verifyBytes),
    created_at: Date.now(),
  }
  await storeSet({ [K.META]: meta, [K.ACC]: encList })
  await sessSet({
    [K.SES]: { k: b64(keyBytes), unlockedAt: Date.now(), lastActivity: Date.now() },
  })
  return true
}

// ---------- 账号 CRUD ----------

export async function loadEncAccounts() {
  const o = await storeGet(K.ACC)
  return Array.isArray(o[K.ACC]) ? o[K.ACC] : []
}

/**
 * 全部账号（明文）。opts.includeDeleted 默认 false。
 * 性能：解锁期间的明文列表缓存在 storage.session（uid = 本次解锁的 unlockedAt，
 * 换会话自动失配），popup 每次打开都是新 context，命中缓存可跳过全量解密——
 * 这是「点开扩展慢」的主因。缓存与会话密钥同级（session = 内存生命周期）。
 */
async function readCache(uid) {
  const c = (await sessGet(K.CACHE))[K.CACHE]
  return c && c.uid === uid && Array.isArray(c.accounts) ? c.accounts : null
}

async function writeCache(uid, accounts) {
  try { await sessSet({ [K.CACHE]: { uid, accounts, ts: Date.now() } }) } catch { /* 配额/异常不影响主流程 */ }
}

export async function getAllDecrypted(opts = {}) {
  const key = await getSession()
  if (!key) throw new Error('locked')
  const uid = (await sessGet(K.SES))[K.SES]?.unlockedAt || 0
  if (!opts.fresh) {
    const cached = await readCache(uid)
    if (cached) return opts.includeDeleted ? cached : cached.filter((a) => !a.deleted_at)
  }
  const encList = await loadEncAccounts()
  const all = await Promise.all(encList.map((enc) => decAccount(key, enc)))
  await writeCache(uid, all)
  return opts.includeDeleted ? all : all.filter((a) => !a.deleted_at)
}

/** 新增 / 更新（按 id）。返回明文形态 */
export async function saveAccount(acc) {
  const key = await getSession()
  if (!key) throw new Error('locked')
  const encList = await loadEncAccounts()
  const now = Date.now()
  const withMeta = {
    ...acc,
    id: acc.id || newId(),
    updated_at: now,
  }
  if (!withMeta.sort_order) {
    withMeta.sort_order = encList.reduce((m, e) => Math.max(m, e.sort_order || 0), 0) + 1
  }
  const enc = await encAccount(key, withMeta)
  const i = encList.findIndex((e) => e.id === enc.id)
  if (i >= 0) encList[i] = enc
  else encList.push(enc)
  await storeSet({ [K.ACC]: encList })
  await sessRemove(K.CACHE) // 明文缓存失效，下次打开按需重建
  return withMeta
}

/** 批量保存（导入 / 排序用）。plain 数组整体替换写回 */
export async function saveAllPlain(plainList) {
  const key = await getSession()
  if (!key) throw new Error('locked')
  const encList = []
  for (const a of plainList) encList.push(await encAccount(key, a))
  await storeSet({ [K.ACC]: encList })
  await sessRemove(K.CACHE)
}

export async function getAccount(id) {
  const key = await getSession()
  if (!key) throw new Error('locked')
  const encList = await loadEncAccounts()
  const enc = encList.find((e) => e.id === id)
  return enc ? decAccount(key, enc) : null
}

export async function deleteAccountSoft(id) {
  const acc = await getAccount(id)
  if (!acc) return false
  acc.deleted_at = Date.now()
  await saveAccount(acc)
  return true
}

export async function restoreAccount(id) {
  const acc = await getAccount(id)
  if (!acc) return false
  acc.deleted_at = 0
  await saveAccount(acc)
  return true
}

export async function purgeAccount(id) {
  const encList = await loadEncAccounts()
  const next = encList.filter((e) => e.id !== id)
  await storeSet({ [K.ACC]: next })
  await sessRemove(K.CACHE)
}

export async function emptyTrash() {
  const encList = await loadEncAccounts()
  const next = encList.filter((e) => !e.deleted_at)
  await storeSet({ [K.ACC]: next })
  await sessRemove(K.CACHE)
}

// ---------- 跳转填充交接（独立模式专用） ----------

export async function setPendingFill(accountId) {
  await sessSet({ [K.PENDING]: { account_id: accountId, ts: Date.now() } })
}

/** 取出待填充账号（120 秒内有效；仅当命中时消费） */
export async function takePendingFillIf(matchedIds) {
  const s = await sessGet(K.PENDING)
  const p = s[K.PENDING]
  if (!p) return null
  if (Date.now() - (p.ts || 0) > 120000) {
    await sessRemove(K.PENDING)
    return null
  }
  if (matchedIds && matchedIds.includes(p.account_id)) {
    await sessRemove(K.PENDING)
    return p.account_id
  }
  return null
}

/** 探测「打开并填充」交接是否在场（不消费）。content.js 据此把本次
    页面加载视为用户显式动作：跳过自动填充开关直接填充并按设置自动登录 */
export async function hasPendingFill() {
  const s = await sessGet(K.PENDING)
  const p = s[K.PENDING]
  return !!(p && Date.now() - (p.ts || 0) <= 120000)
}

// ---------- 扩展包导入 / 导出（与桌面端「导出扩展导入包」同构） ----------

export async function exportBundle(password) {
  const key = await getSession()
  if (!key) throw new Error('locked')
  const plain = await getAllDecrypted({ includeDeleted: true })
  const salt = rand(16)
  const keyBytes = await pbkdf2(password, salt)
  const verifyBytes = await pbkdf2(password, xorFF(salt))
  const encKey = await importAesKey(keyBytes)
  const accounts = []
  for (const a of plain) accounts.push(await encAccount(encKey, a))
  return JSON.stringify({
    format: 'scrinova-ext',
    v: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF.iterations },
    salt: b64(salt),
    verify_hash: b64(verifyBytes),
    exported_at: Date.now(),
    accounts,
  })
}

/**
 * 导入扩展包：解密 → 合并进本仓（同 id 时 updated_at 较新者胜）。
 * 需先解锁本仓。返回 { added, updated }
 */
export async function importBundle(jsonText, password) {
  let data
  try {
    data = JSON.parse(jsonText)
  } catch {
    throw new Error('文件不是合法 JSON')
  }
  if (!data || data.format !== 'scrinova-ext' || !Array.isArray(data.accounts)) {
    throw new Error('不是 Scrinova 扩展包（format 不符）')
  }
  const salt = unb64(data.salt)
  const verifyBytes = await pbkdf2(password, xorFF(salt))
  if (b64(verifyBytes) !== data.verify_hash) throw new Error('扩展包密码错误')
  const keyBytes = await pbkdf2(password, salt)
  const aesKey = await importAesKey(keyBytes)
  const incoming = []
  for (const enc of data.accounts) incoming.push(await decAccount(aesKey, enc))

  const key = await getSession()
  if (!key) throw new Error('locked')
  const local = await getAllDecrypted({ includeDeleted: true })
  const byId = new Map(local.map((a) => [a.id, a]))
  let added = 0
  let updated = 0
  for (const inc of incoming) {
    if (!inc.id) inc.id = newId()
    const cur = byId.get(inc.id)
    if (!cur) {
      byId.set(inc.id, inc)
      added++
    } else if ((inc.updated_at || 0) > (cur.updated_at || 0)) {
      byId.set(inc.id, inc)
      updated++
    }
  }
  await saveAllPlain([...byId.values()])

  // 随行图标（桌面端已抓好的 dataUrl，scrinova-ext v1 favicons 字段）→ 写入
  // background 同款持久缓存（scr_fav_cache）→ popup primeFavCache 启动即灌入。
  // 浏览器扩展无法关证书校验，内网自签站点本地永远抓不到，这是唯一通路。
  // 只补缺不覆盖：扩展自己抓到的（有 d）优先保留。
  if (data.favicons && typeof data.favicons === 'object') {
    try {
      const o = await chrome.storage.local.get('scr_fav_cache')
      const store = o['scr_fav_cache'] || {}
      const now = Date.now()
      for (const [hp, d] of Object.entries(data.favicons)) {
        if (typeof d === 'string' && d.startsWith('data:')) {
          const cur = store[hp]
          if (!cur || !cur.d) store[hp] = { d, ts: now, candidates: [] }
        }
      }
      await chrome.storage.local.set({ 'scr_fav_cache': store })
    } catch { /* 存储异常不影响导入本身 */ }
  }

  return { added, updated }
}
