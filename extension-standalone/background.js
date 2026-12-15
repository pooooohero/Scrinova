// Scrinova 独立版扩展 - background service worker
// 填充数据面 = 本机加密保险库（core/localapi.js），**不做任何常规 Native
// Messaging 探测**。唯一桥接时机：桌面端「打开并填充」——桌面把账号 + 一次性
// token 登记到 bridge 并打开带 ?scrfill=<token> 的网页，content.js 读到 token 后
// get 带 fill_token 才经 NM 取桌面数据（bridge 校验 token 一致才返回 fill:true
// 收敛单账号）；该账号后续 totp（payload.desktop 标记）也走桌面端（本机无该 id）。
// popup「打开并填充」交接（pending fill）永远走本机金库消费。

import { handleLocal } from './core/localapi.js'
import * as vault from './core/vault.js'

// ---------- Native Messaging 客户端（照搬正式扩展 background.js 的连接管理层） ----------

const HOST = 'com.scrinova.host'

let nmPort = null
const nmPending = new Map()
let nmSeq = 0

function nmAttach(p) {
  p.onMessage.addListener((msg) => {
    const id = msg && msg.id
    let resolve = id !== undefined ? nmPending.get(id) : undefined
    if (!resolve) {
      const first = nmPending.keys().next()
      if (!first.done) {
        resolve = nmPending.get(first.value)
        if (resolve) nmPending.delete(first.value)
      }
    } else {
      nmPending.delete(id)
    }
    if (resolve) resolve(msg)
  })
  p.onDisconnect.addListener(() => {
    const err = (chrome.runtime.lastError && chrome.runtime.lastError.message) || ''
    if (nmPort === p) nmPort = null
    for (const [id, resolve] of nmPending) {
      nmPending.delete(id)
      resolve({ ok: false, error: err || 'host disconnected', fatal: true })
    }
  })
}

function nmGetPort() {
  if (nmPort) return nmPort
  nmPort = chrome.runtime.connectNative(HOST)
  nmAttach(nmPort)
  return nmPort
}

function nmOnce(payload) {
  return new Promise((resolve) => {
    const id = String(++nmSeq)
    nmPending.set(id, resolve)
    try {
      nmGetPort().postMessage({ ...payload, id })
    } catch (e) {
      nmPending.delete(id)
      resolve({ ok: false, error: String(e && e.message ? e.message : e), fatal: true })
      return
    }
    setTimeout(() => {
      if (nmPending.has(id)) {
        nmPending.delete(id)
        resolve({ ok: false, error: 'timeout', fatal: true })
      }
    }, 6000)
  })
}

/** 丢弃当前 native 连接（下次请求会重新建立） */
function nmDropPort() {
  const p = nmPort
  nmPort = null
  if (p) {
    try {
      p.disconnect()
    } catch {
      /* 已断开 */
    }
  }
}

async function nmRequest(payload) {
  let res = await nmOnce(payload)
  if (res && res.ok === false && res.fatal) {
    nmDropPort()
    res = await nmOnce(payload)
  }
  return res
}

// 浏览器启动 / 扩展更新后，丢弃可能残留的连接
chrome.runtime.onStartup.addListener(nmDropPort)
chrome.runtime.onInstalled.addListener(nmDropPort)

/**
 * 请求路由（数据源规则，用户定稿 2026-12-15）：
 * - 独立版**零常规 NM 探测**：常规自动填充 / 手动填充 / save / update / status
 *   一律本机金库，数据语义不与桌面混用
 * - 唯一桥接时机 = 桌面端「打开并填充」：桌面登记账号 + 一次性 token 到 bridge
 *   并打开带 ?scrfill=<token> 的页面，content.js 读到 token 后 get 带 fill_token
 *   才走 NM（bridge 校验 token 一致才返回 fill:true 收敛单账号，src=desktop）
 * - 交接账号的后续 totp（payload.desktop 标记）也走桌面端（本机无该账号 id）
 * - popup「打开并填充」交接（pending fill）永远走本机金库消费
 */
async function routeRequest(payload) {
  const type = payload && payload.type
  if (type === 'get' && payload.fill_token) {
    const res = await nmRequest(payload)
    if (res && res.ok && res.fill) {
      normalizeDesktopAccounts(res)
      res.src = 'desktop'
      return res
    }
    // token 带了但未命中（过期 / token 不符 / 账号不匹配）：回退本机金库
    return local(payload)
  }
  if (type === 'totp' && payload.desktop) {
    // 「打开并填充」桌面交接账号的动态码：本机金库没有该账号，走桌面端现算
    const res = await nmRequest(payload)
    if (res && res.ok) return res
    return local(payload)
  }
  return local(payload)
}

/** 本机金库应答（异常兜底成结构化错误，防止 sendResponse 丢失） */
async function local(payload) {
  try {
    return withSrc(await handleLocal(payload), 'local')
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) }
  }
}

/** 桌面端账号形态（title/url/match）与扩展本地形态（label/urls[]）互补归一：
    content.js 以 title 为主，本地路径返回 label 形态 → 补齐两侧字段防 undefined */
function normalizeDesktopAccounts(res) {
  for (const a of res.accounts || []) {
    a.title = a.title || a.label || ''
    a.label = a.label || a.title || ''
  }
}

function withSrc(res, src) {
  if (res && typeof res === 'object') res.src = src
  return res
}

const formKey = (tabId) => 'scr_form_' + tabId

// ---------- 站点图标抓取（逐点对齐桌面 favicon.rs，返回 data URL） ----------
// 桌面端关键教训（照搬）：
//   1. 必须保留端口与路径前缀 —— https://host:8443/app/login 的图标通常在
//      /app/favicon.ico，只探根路径必然 404（内网系统大多挂在子路径下）
//   2. HTML 解析排在备选协议之前（http 在只开 443 的内网站点会挂满超时）
//   3. **不要求 200**：登录页常常返回 401/403（实测 LuCI 返回 403 + 完整 HTML），
//      页面里照样有 <link rel="icon"> —— 只拒 5xx，按「内容像不像 HTML」判断
//   4. 图片用**魔数嗅探**判定，不依赖 content-type（Nginx 常把 ico 配成
//      application/octet-stream，按 content-type 过滤会把真图标拒掉）
//   5. 跳转只允许同主机（按 hostname，不含端口）；但 HTML 里显式声明的图标
//      允许跨主机（常挂在 CDN 上）
//   6. 刻意不用第三方图标服务（未知域名会返回通用图标）
// 缓存：storage.session（命中本会话直接用；未命中记 24h 负缓存防重复探测）
// 边界：内网自签证书站点，桌面靠「跳过证书校验重试」抓到（favicon.rs build_agent
//   insecure），浏览器 fetch 无法关闭证书校验 —— 若用户浏览器已建立证书例外
//   则能抓到，否则抓不到（字母块兜底）。

const FAV_PATHS = ['favicon.ico', 'favicon.png', 'favicon.svg', 'apple-touch-icon.png', 'apple-touch-icon-precomposed.png']
const FAV_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Scrinova/0.1'
const FAV_ACCEPT = 'image/*,text/html;q=0.9,*/*;q=0.8'
const FAV_TTL = 24 * 60 * 60 * 1000
const favMem = new Map() // hostPort -> Promise<dataUrl|null>，并发去重
// 图标缓存持久化（storage.local 聚合 key；此前用 storage.session，浏览器重启即丢——
// 用户每次开 popup 都重新探测，「图标未缓存」）。两把 key 都整对象读写，便于 popup 一次拉全量。
const FAV_STORE_KEY = 'scr_fav_cache' // hostPort -> { d: dataUrl|null, ts, candidates }
const FAVURL_KEY = 'scr_fav_urls' // hostPort -> img 直连探测成功的可用 URL

async function readFavStore() {
  const o = await chrome.storage.local.get([FAV_STORE_KEY, FAVURL_KEY])
  return { cache: o[FAV_STORE_KEY] || {}, urls: o[FAVURL_KEY] || {} }
}

async function readFavEntry(hostPort) {
  const o = await chrome.storage.local.get(FAV_STORE_KEY)
  return (o[FAV_STORE_KEY] || {})[hostPort] || null
}

async function writeFavEntry(hostPort, entry) {
  const o = await chrome.storage.local.get(FAV_STORE_KEY)
  const store = o[FAV_STORE_KEY] || {}
  store[hostPort] = entry
  try { await chrome.storage.local.set({ [FAV_STORE_KEY]: store }) } catch { /* 配额等异常忽略 */ }
}

/** img 直连探测成功后记住可用地址（popup 上报；持久，SW 重启不丢）。
    下次候选置顶，popup 第一发即命中（浏览器 HTTP 缓存加持，秒出图标） */
async function getFavUrl(hostPort) {
  const o = await chrome.storage.local.get(FAVURL_KEY)
  return (o[FAVURL_KEY] || {})[hostPort] || null
}

async function setFavUrl(hostPort, favUrl) {
  const o = await chrome.storage.local.get(FAVURL_KEY)
  const store = o[FAVURL_KEY] || {}
  if (store[hostPort] === favUrl) return
  store[hostPort] = favUrl
  try { await chrome.storage.local.set({ [FAVURL_KEY]: store }) } catch { /* 忽略 */ }
}

function b64encode(u8) {
  let bin = ''
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** 魔数嗅探（桌面 sniff 同款）：返回 mime 或 null（例如服务器返回了 HTML） */
function sniffMime(u8) {
  if (u8.length < 8) return null
  const eq = (s, off = 0) => {
    for (let i = 0; i < s.length; i++) if (u8[off + i] !== s.charCodeAt(i)) return false
    return true
  }
  if (u8[0] === 0 && u8[1] === 0 && u8[2] === 1 && u8[3] === 0) return 'image/x-icon'
  if (eq('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (eq('GIF87a') || eq('GIF89a')) return 'image/gif'
  if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'image/jpeg'
  if (eq('BM')) return 'image/bmp'
  if (u8.length > 12 && eq('RIFF') && eq('WEBP', 8)) return 'image/webp'
  const head = new TextDecoder().decode(u8.subarray(0, 300)).trimStart().toLowerCase()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
  return null
}

/** 抓图片（魔数判定）。allowOtherHost：HTML 里声明的图标常挂在 CDN 上 */
async function fetchImage(u, deadline, allowOtherHost) {
  if (Date.now() > deadline) return null
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 4000)
  try {
    const res = await fetch(u, {
      signal: ctl.signal,
      credentials: 'omit',
      redirect: 'follow',
      headers: { 'User-Agent': FAV_UA, Accept: FAV_ACCEPT },
    })
    if (!allowOtherHost && new URL(res.url).hostname !== new URL(u).hostname) return null
    if (!(res.status >= 200 && res.status < 300)) return null
    const u8 = new Uint8Array(await res.arrayBuffer())
    if (u8.length < 40 || u8.length > 200 * 1024) return null
    const mime = sniffMime(u8)
    if (!mime) return null
    return 'data:' + mime + ';base64,' + b64encode(u8)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 抓 HTML（**不要求 200**：401/403 登录页里照样有 link icon；只拒 5xx，
    按「内容像不像 HTML」判断——桌面 fetch_html 同款）。返回 {html, finalUrl} */
async function fetchHtml(u, deadline) {
  if (Date.now() > deadline) return null
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 4000)
  try {
    const res = await fetch(u, {
      signal: ctl.signal,
      credentials: 'omit',
      redirect: 'follow',
      headers: { 'User-Agent': FAV_UA, Accept: FAV_ACCEPT },
    })
    if (res.status >= 500) return null
    const u8 = new Uint8Array(await res.arrayBuffer())
    if (!u8.length || u8.length > 512 * 1024) return null
    const html = new TextDecoder().decode(u8)
    const head = html.slice(0, 400).toLowerCase()
    if (!head.includes('<html') && !head.includes('<!doctype') && !head.includes('<head')) return null
    return { html, finalUrl: res.url }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 取 HTML 里 name 属性值（桌面 attr_value 同款手写解析，支持无引号值） */
function attrValue(tag, name) {
  const lower = tag.toLowerCase()
  let idx = 0
  for (;;) {
    const p = lower.indexOf(name, idx)
    if (p < 0) return null
    const i = p
    const prev = i === 0 ? ' ' : lower[i - 1]
    if (!/[a-z0-9-]/.test(prev)) {
      const rest = tag.slice(i + name.length).replace(/^\s+/, '')
      if (rest.startsWith('=')) {
        const r = rest.slice(1).replace(/^\s+/, '')
        let v = ''
        if (r.startsWith('"')) v = r.slice(1).split('"')[0]
        else if (r.startsWith("'")) v = r.slice(1).split("'")[0]
        else v = (r.split(/\s+/)[0] || '')
        if (v) return v
      }
    }
    idx = i + name.length
  }
}

/** 把 href 解析成绝对地址（base 为**取到该 HTML 的最终页面地址**——跳转后
    的登录页/路由页里的相对路径以它为基准；data: 内联跳过——桌面 resolve 同款） */
function resolveIconUrl(basePage, href) {
  const h = (href || '').trim()
  if (!h || h.startsWith('data:')) return null
  try { return new URL(h, basePage).href } catch { return null }
}

/** 从 HTML 里找出所有 icon link 的绝对地址（≤3 个；rel 判断含无引号写法与
    shortcut/apple-touch/mask/fluid 变体——桌面 icons_from_html 同款） */
function iconsFromHtml(html, basePage) {
  const lower = html.toLowerCase()
  const out = []
  let idx = 0
  for (;;) {
    const p = lower.indexOf('<link', idx)
    if (p < 0) break
    const e = lower.indexOf('>', p)
    if (e < 0) break
    const tagL = lower.slice(p, e)
    idx = e + 1
    const isIcon =
      tagL.includes('rel="icon') || tagL.includes("rel='icon") || tagL.includes('rel=icon') ||
      tagL.includes('shortcut icon') || tagL.includes('apple-touch-icon') ||
      tagL.includes('mask-icon') || tagL.includes('fluid-icon')
    if (!isIcon) continue
    const href = attrValue(html.slice(p, e), 'href')
    if (href) {
      const abs = resolveIconUrl(basePage, href)
      if (abs && !out.includes(abs)) out.push(abs)
    }
    if (out.length >= 3) break
  }
  return out
}

/** 一轮抓取（固定路径 → HTML 解析），base 结构对齐桌面 attempt。
    返回 { dataUrl, candidates }：candidates = 固定路径候选（img 直连回退用，
    浏览器 img 子资源会应用用户已建立的证书会话例外——SW fetch 不一定） */
async function attemptFetch(origin, dir, pageUrl, deadlineEnd) {
  const candidates = []
  // 阶段 1：固定路径（用户地址目录优先 → 站点根）
  const d1 = Math.min(deadlineEnd, Date.now() + 6000)
  const bases = dir && dir !== '/' ? [origin + dir, origin] : [origin]
  for (const base of bases) {
    for (const p of FAV_PATHS) {
      candidates.push(base + p)
      const got = await fetchImage(base + p, d1, false)
      if (got) return { dataUrl: got, candidates }
    }
  }
  // 阶段 2：解析 HTML 的 <link rel=icon>（先用户填的页面，再站点根）
  const d2 = Math.min(deadlineEnd, Date.now() + 5000)
  for (const page of [pageUrl, origin + '/']) {
    if (Date.now() > d2) break
    const got = await fetchHtml(page, d2)
    if (!got) continue
    for (const iu of iconsFromHtml(got.html, got.finalUrl)) {
      const img = await fetchImage(iu, d2, true) // HTML 声明的地址允许跨主机（CDN）
      if (img) return { dataUrl: img, candidates }
    }
  }
  return { dataUrl: null, candidates }
}

async function fetchFaviconData(rawUrl) {
  let u
  try { u = new URL(rawUrl && rawUrl.includes('://') ? rawUrl : 'https://' + (rawUrl || '')) } catch { return { dataUrl: null, candidates: [] } }
  if (!/^https?:$/.test(u.protocol)) return { dataUrl: null, candidates: [] }
  const hostPort = u.host
  // img 直连已验证可用的 URL 置顶候选（此前负缓存漏存 candidates，导致
  // 「偶尔出现、重开 popup 就没了」：首次探测成功、负缓存命中后无候选可探）
  const knownFav = await getFavUrl(hostPort)
  const prepend = (list) => (knownFav ? [knownFav, ...(list || []).filter((c) => c !== knownFav)] : (list || []))
  const stored = await readFavEntry(hostPort)
  if (stored) {
    if (stored.d || Date.now() - (stored.ts || 0) < FAV_TTL) {
      return { dataUrl: stored.d || null, ts: stored.ts, candidates: prepend(stored.candidates) }
    }
  }
  if (favMem.has(hostPort)) return favMem.get(hostPort)
  const job = (async () => {
    const dir = u.pathname.replace(/[^/]*$/, '') // 去文件名留目录前缀（/app/login → /app/）
    const pageUrl = u.origin + u.pathname // 用户填的完整页面（含文件名）
    const deadline = Date.now() + 15000
    // 主协议一轮
    let r = await attemptFetch(u.origin, dir, pageUrl, deadline)
    // 备选协议（http↔https）单段限时——很多内网只开 443，另一协议会挂满超时
    if (!r.dataUrl && Date.now() < deadline) {
      const altOrigin = u.origin.replace(/^https:/, 'x').replace(/^http:/, 'https:').replace(/^x/, 'http:')
      const alt = await attemptFetch(altOrigin, dir, pageUrl, Math.min(deadline, Date.now() + 4000))
      r = { dataUrl: alt.dataUrl, candidates: r.candidates.concat(alt.candidates) }
    }
    if (!r.dataUrl) console.warn('[favicon] 未抓到', hostPort, '（候选已带回，popup 走 img 直连回退；自签证书站点若浏览器无例外则抓不到）')
    // 负缓存也必须带上 candidates——popup 的 img 直连回退靠它
    await writeFavEntry(hostPort, { d: r.dataUrl, ts: Date.now(), candidates: r.candidates })
    return r
  })()
  favMem.set(hostPort, job)
  try {
    return await job
  } finally {
    favMem.delete(hostPort)
  }
}

// 消息入口（content.js / popup 共用 kn-request；kn-form-* 为登录框在场标记）
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'kn-request') {
    routeRequest(msg.payload).then(sendResponse)
    return true // 异步响应
  }
  if (msg && msg.type === 'kn-favicon') {
    fetchFaviconData(msg.payload && msg.payload.url)
      .then((r) => sendResponse({ ok: true, dataUrl: r.dataUrl, candidates: r.candidates || [] }))
      .catch(() => sendResponse({ ok: true, dataUrl: null, candidates: [] }))
    return true
  }
  if (msg && msg.type === 'kn-favicon-ok') {
    // popup img 直连探测成功：SW fetch 过不去的站点（常见自签证书）由
    // img 应用证书会话例外拿到图；记住可用地址供下次置顶候选
    const p = msg.payload || {}
    if (p.url && p.favUrl) {
      try {
        const u2 = new URL(p.url.includes('://') ? p.url : 'https://' + p.url)
        setFavUrl(u2.host, p.favUrl)
      } catch { /* 忽略 */ }
    }
    return // 无需异步响应
  }
  if (msg && msg.type === 'kn-fav-cache') {
    // popup 启动拉全量图标缓存（持久存储 → popup 内存 Map）：
    // 列表首帧同步出图标，杜绝「字母块→图标」替换抖动，也省重复探测请求
    readFavStore().then((s) => sendResponse({ ok: true, cache: s.cache, urls: s.urls }))
    return true
  }
  if (msg && msg.type === 'kn-form-seen') {
    // content script 报告「本页有登录框」：按 tab 记在 session（90s 内有效，
    // 由读取方校验时间与 URL；tab 导航后靠 host 比对兜底）
    const tabId = sender && sender.tab && sender.tab.id
    if (tabId != null) {
      chrome.storage.session.set({ [formKey(tabId)]: { url: msg.url || '', ts: Date.now() } })
    }
    sendResponse({ ok: true })
    return
  }
  if (msg && msg.type === 'kn-form-check') {
    const tabId = msg.payload && msg.payload.tabId
    if (tabId == null) {
      sendResponse({ ok: true, seen: false })
      return
    }
    chrome.storage.session.get(formKey(tabId), (o) => {
      const v = o[formKey(tabId)]
      const fresh = !!(v && Date.now() - v.ts < 90000)
      sendResponse({ ok: true, seen: fresh })
    })
    return true // 异步响应
  }
  if (msg && msg.type === 'kn-pending-check') {
    // 「打开并填充」交接探测（不消费）：命中 = 本次页面加载是用户显式动作
    vault.hasPendingFill().then((pending) => sendResponse({ ok: true, pending }))
    return true
  }
})

// 快捷键 Ctrl+Shift+L：填充当前页（popup 打不开也要能响应，必须挂在 background）
chrome.commands.onCommand.addListener((command) => {
  if (command !== 'fill-current') return
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'kn-fill-now' }, () => {
        void chrome.runtime.lastError // 目标页可能没有 content script
      })
    }
  })
})
