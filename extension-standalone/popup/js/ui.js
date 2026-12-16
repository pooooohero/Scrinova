// Scrinova 独立扩展 popup - DOM 工具 / 图标 / Toast / 通用模态 / 复制

import { store } from './state.js'

// ---------- DOM 构建助手 ----------
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null) continue
    if (k === 'class') el.className = v
    else if (k === 'dataset') Object.assign(el.dataset, v)
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v)
    else if (k === 'html') el.innerHTML = v
    else if (v === true) el.setAttribute(k, '')
    else if (v === false) continue
    else el.setAttribute(k, String(v))
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
  }
  return el
}

// ---------- 图标（SF 风格，1.6 描边） ----------
const P = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  list: '<path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M3.8 6h.01M3.8 12h.01M3.8 18h.01" stroke-width="2.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  star: '<path d="M12 2.8l2.9 5.9 6.5.9-4.7 4.6 1.1 6.4L12 17.6l-5.8 3-1.1-6.4L.4 9.6l6.5-.9z" transform="translate(0 .8)"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  key: '<rect x="7" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M10 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  pwd: '<rect x="4.5" y="10.5" width="15" height="9" rx="2.5"/><path d="M8 10.5V8.5a4 4 0 0 1 8 0v2"/>',
  open: '<path d="M7 17L17 7"/><path d="M9 7h8v8"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A2 2 0 0 1 12 4.5c1.1 0 2 .9 2 2v2h2.5a2 2 0 0 1 2 2v.3"/><path d="M5.5 10.5a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h6.3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.04.04a2 2 0 1 1-2.83 2.83l-.04-.04a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.04 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.04-1.56 1.7 1.7 0 0 0-1.87.34l-.04.04a2 2 0 1 1-2.83-2.83l.04-.04a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.04H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.04 1.7 1.7 0 0 0-.34-1.87l-.04-.04a2 2 0 1 1 2.83-2.83l.04.04a1.7 1.7 0 0 0 1.87.34h.09A1.7 1.7 0 0 0 10.14 4.6V4.5a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.04 1.56h.09a1.7 1.7 0 0 0 1.87-.34l.04-.04a2 2 0 1 1 2.83 2.83l-.04.04a1.7 1.7 0 0 0-.34 1.87v.09c.26.63.86 1.04 1.56 1.04H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.9z"/>',
  trash: '<path d="M4 7h16"/><path d="M9.5 7V5.5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5.5V7"/><path d="M6.5 7l.8 12a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9l.8-12"/>',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  chevR: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
  chevD: '<path d="M6 9.5l6 6 6-6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><circle cx="12" cy="15.2" r="1.4" fill="currentColor" stroke="none"/>',
  pencil: '<path d="M4 20h4.5L20 8.5a2.1 2.1 0 0 0-3-3L5.5 17 4 20z"/><path d="M14.5 7l3 3"/>',
  panelClose: '<rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="M9.5 5v14"/>',
  panelOpen: '<rect x="4" y="5" width="16" height="14" rx="2.5"/><path d="M14.5 5v14"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v4h-4"/>',
  restore: '<path d="M4 12a8 8 0 1 0 2.34-5.66"/><path d="M4 4v4h4"/>',
  tag: '<path d="M4 4h7l9 9-7 7-9-9V4z"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/>',
  alert: '<path d="M12 4.2L21.2 19.5H2.8L12 4.2z"/><path d="M12 10v4"/><path d="M12 16.4h.01"/>',
  shield: '<path d="M12 3.5l7 2.6v5.3c0 4.5-2.9 7.6-7 9.1-4.1-1.5-7-4.6-7-9.1V6.1L12 3.5z"/>',
  layers: '<path d="M12 3.5l8.5 4.5L12 12.5 3.5 8 12 3.5z"/><path d="M20.5 12L12 16.5 3.5 12"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11.2v5"/><path d="M12 7.8h.01"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  share: '<path d="M12 3.2v11.3"/><path d="M8 6.7L12 3l4 3.7"/><path d="M5.5 11v7.5a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V11"/>',
  download: '<path d="M12 3.5v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
}

export function icon(name, size = 16) {
  const d = P[name] || ''
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', size)
  svg.setAttribute('height', size)
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.innerHTML = d
  return svg
}

/** 品牌标识（与桌面 Logo.vue 同一几何：「密层」规范 v2，环 18/300·41% → 白缝 →
    实心方 140/300 → 芯点；底板/描边走 CSS 变量适配明暗主题。≤24px 环加粗加深补偿） */
export function logoMark(size = 20) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', size)
  svg.setAttribute('height', size)
  svg.setAttribute('fill', 'none')
  const small = size <= 24
  svg.innerHTML =
    `<rect x="0.5" y="0.5" width="23" height="23" rx="5.4" fill="var(--card-bg)" stroke="var(--hairline)" stroke-width="1"/>` +
    `<rect x="3.52" y="3.52" width="16.96" height="16.96" rx="4.48" stroke="var(--accent)" stroke-width="${small ? 1.6 : 1.44}" stroke-opacity="${small ? 0.5 : 0.41}"/>` +
    `<rect x="6.4" y="6.4" width="11.2" height="11.2" rx="3.2" fill="var(--accent)"/>` +
    `<circle cx="12" cy="12" r="1.6" fill="var(--card-bg)"/>`
  return svg
}

// ---------- 磁贴配色 / 首字母 ----------
const PALETTE = ['c-green', 'c-blue', 'c-orange', 'c-purple', 'c-teal', 'c-slate']
export function colorOf(seed) {
  let hash = 0
  const s = String(seed || '')
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0
  return PALETTE[Math.abs(hash) % PALETTE.length]
}
export function tileOf(seed, size = 28, radius = 8, fontSize = 13) {
  const ch = String(seed || '?').trim().charAt(0).toUpperCase() || '?'
  return h('div', {
    class: `tile ${colorOf(seed)}`,
    style: `width:${size}px;height:${size}px;border-radius:${radius}px;font-size:${fontSize}px`,
  }, ch)
}

// ---------- 标签 / 头像稳定取色（对齐桌面 api.ts：同 hash 同色板，跨端颜色一致） ----------
const TAG_COLORS = [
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

export function tagColorOf(tag) {
  let hs = 0
  for (const ch of String(tag || '')) hs = (hs * 31 + ch.charCodeAt(0)) >>> 0
  return TAG_COLORS[hs % TAG_COLORS.length]
}

const AVA_COLORS = ['#228BE6', '#E64980', '#7950F2', '#12B886', '#FF7A45', '#FF4D4F', '#FAAD14', '#52C41A']

export function avatarColorOf(seed) {
  let hs = 0
  for (const ch of String(seed || '')) hs = (hs * 31 + ch.charCodeAt(0)) >>> 0
  return AVA_COLORS[hs % AVA_COLORS.length]
}

// ---------- favicon 内存缓存（popup 会话内同步命中 → 零闪烁零重复请求） ----------
// key = hostPort（与 background 持久缓存同键）；值 = dataUrl 或 img 直连可用 URL，
// 两者都能直接作 img.src。primeFavCache 在 popup 启动时由 app.js 拉全量灌入。
const favMemCache = new Map()
// img 节点池：key = memKey，值 = 已设置 src 的 img 元素。列表/侧栏重建时把池中
// 节点直接搬进新 DOM（appendChild 移动节点 = 不重发请求、不重解码，图标零闪烁）。
// 消费式取用（命中即删），load 成功归还；同 key 新建时 load 完成后覆盖旧引用。
const favNodePool = new Map()

export function primeFavCache(payload) {
  if (!payload || typeof payload !== 'object') return
  for (const [hostPort, v] of Object.entries(payload.cache || {})) {
    if (v && v.d) favMemCache.set(hostPort, v.d)
  }
  for (const [host, favUrl] of Object.entries(payload.urls || {})) {
    if (favUrl) favMemCache.set(host, favUrl)
  }
}

/** 站点头像（对齐桌面 Favicon：开启「联网抓取图标」且地址可达时显示 favicon，
    否则回退首字母色块；img 失败自动回退）。
    抖动修复：img 绝对定位**预挂**在字母块上，未解码时透明（露出 hash 底色）——
    切换菜单重绘时不再出现「字母块→图」的一帧闪变；解码成功才去底色藏字母，
    失败移除 img 回字母块。 */
export function faviconTile(seed, url, size = 26) {
  const radius = Math.round(size * 0.3)
  const box = h('span', {
    class: 'kn-fav',
    style: `width:${size}px;height:${size}px;border-radius:${radius}px;background:${avatarColorOf(seed || '?')};font-size:${Math.round(size * 0.46)}px`,
  })
  const letter = String(seed || '?').trim().charAt(0).toUpperCase() || '?'
  box.appendChild(h('span', { class: 'kn-fav__letter' }, letter))
  // 隐私开关（桌面同款设置项）：关闭后不发任何网络请求
  if (url && store.settings.favicon !== false) {
    let origin = ''
    let memKey = ''
    try {
      const u2 = new URL(url.includes('://') ? url : 'https://' + url)
      origin = u2.origin
      memKey = u2.host
    } catch { origin = '' }
    if (origin) {
      // 节点池命中：cloneNode 复用已解码 img——同 URL 不重发请求，浏览器解码
      // 缓存命中近乎同帧绘制 → 重建列表时图标零闪烁。池节点永驻（不消费），
      // 同 key 多行同屏各自 clone；入池条件 = load 成功（complete 保证），
      // 故 clone 无需挂监听器
      const pooled = memKey ? favNodePool.get(memKey) : null
      if (pooled && pooled.complete && pooled.naturalWidth > 0) {
        const reuse = pooled.cloneNode(false)
        box.appendChild(reuse)
        box.style.background = 'transparent'
        const l = box.firstChild
        if (l && l !== reuse) l.style.visibility = 'hidden'
        return box
      }
      // 与桌面 fetchFavicon 同构：background 抓取（含路径前缀 / HTML link 解析 /
      // 备选协议）转 data URL，img 零网络加载——绕开 popup 直连的证书/Referer 等问题
      const img = h('img', { alt: '', class: 'kn-fav__img' })
      box.appendChild(img)
      let candidates = []
      let ci = 0
      img.addEventListener('load', () => {
        box.style.background = 'transparent'
        const l = box.firstChild
        if (l && l !== img) l.style.visibility = 'hidden'
        // 记入内存缓存（下次同会话渲染同步命中）；img 直连探测成功
        //（src 是网络 URL 而非 SW 的 dataUrl）→ 上报 SW 记住可用地址
        if (memKey) favMemCache.set(memKey, img.src)
        if (memKey) favNodePool.set(memKey, img)
        if (!img.src.startsWith('data:')) {
          try { chrome.runtime.sendMessage({ type: 'kn-favicon-ok', payload: { url, favUrl: img.src } }) } catch { /* 忽略 */ }
        }
      })
      img.addEventListener('error', () => {
        // 直连回退链：候选逐个下探；全部失败移除 img 回字母块
        if (ci < candidates.length) { img.src = candidates[ci++]; return }
        img.remove()
        if (memKey) favNodePool.delete(memKey)
        if (memKey && !img.src.startsWith('data:') && favMemCache.get(memKey) === img.src) {
          favMemCache.delete(memKey) // 失效地址清缓存，下次重新探测
        }
      })
      // 内存缓存同步命中（popup 启动已从持久缓存灌入）→ 立即上 src：解码前一帧
      // 透明（同底色），解码后直接覆盖——无字母块闪变
      const hit = memKey ? favMemCache.get(memKey) : null
      if (hit) {
        img.src = hit
      } else {
        try {
          chrome.runtime.sendMessage({ type: 'kn-favicon', payload: { url } }, (r) => {
            if (chrome.runtime.lastError || !r || !r.ok) { img.remove(); return } // 保留字母块
            // SW fetch 失败（常见：内网自签证书，SW 无法关证书校验）→ img 直连回退链：
            // 浏览器 img 子资源会应用用户已建立的证书会话例外；候选为固定路径
            // （地址目录 → 站点根两级），onerror 逐个下探，全部失败保留字母块
            candidates = r.candidates || []
            if (r.dataUrl) img.src = r.dataUrl
            else if (candidates.length) img.src = candidates[ci++]
            else img.remove()
          })
        } catch { /* SW 未就绪等：保留字母块 */ }
      }
    }
  }
  return box
}

// ---------- Toast ----------
export function toast(msg, kind, opts = {}) {
  const host = document.getElementById('toastHost')
  const t = h('div', { class: `toast ${kind || ''}` }, h('span', {}, msg))
  if (opts.label && typeof opts.onClick === 'function') {
    t.appendChild(h('button', { class: 'toast-btn', onclick: opts.onClick }, opts.label))
  }
  host.appendChild(t)
  setTimeout(() => t.remove(), opts.ttl || (opts.label ? 8000 : 2600))
}

// ---------- 通用模态（confirm / prompt / 自定义，栈式叠加） ----------
const modalRoot = () => document.getElementById('modalRoot')

/** 弹窗栈：后开的在上层；Escape / 关闭只作用于栈顶，不会波及下层弹窗 */
const modalStack = []
let keyHandler = null

function ensureKeyHandler() {
  if (keyHandler) return
  keyHandler = (e) => {
    if (e.key !== 'Escape') return
    const top = modalStack[modalStack.length - 1]
    if (top) {
      e.stopPropagation()
      top.close(null)
    }
  }
  document.addEventListener('keydown', keyHandler, true)
}

function releaseKeyHandler() {
  if (keyHandler && !modalStack.length) {
    document.removeEventListener('keydown', keyHandler, true)
    keyHandler = null
  }
}

/** 关闭当前全部弹窗（锁屏接管时调用，避免被遮挡的弹窗残留交互） */
export function closeAllModals() {
  for (const m of [...modalStack]) m.close(null)
}

/** 打开一个模态（可叠加），返回 {close, body}；自定义内容由调用方构建 */
export function openModal({ title, small, onClose, dismissible = true }) {
  const root = modalRoot()
  let closed = false
  const entry = { close: null }
  const close = (val) => {
    if (closed) return
    closed = true
    const i = modalStack.indexOf(entry)
    if (i >= 0) modalStack.splice(i, 1)
    mask.remove()
    releaseKeyHandler()
    if (onClose) onClose(val)
  }
  entry.close = close
  const mask = h('div', { class: 'mask' })
  const modal = h('div', { class: `modal ${small ? 'modal-sm' : ''}` })
  modal.appendChild(
    h('div', { class: 'modal-head' },
      h('div', { class: 't' }, title),
      h('button', { class: 'icon-btn', onclick: () => close(null) }, icon('x', 15)),
    ),
  )
  const body = h('div', { class: 'modal-body' })
  modal.appendChild(body)
  mask.appendChild(modal)
  root.appendChild(mask)
  modalStack.push(entry)
  ensureKeyHandler()
  // 点遮罩关闭（对齐桌面终版：表单/分享类弹窗禁遮罩关闭防误触丢输入，
  // 调用方传 dismissible:false；确认/提示/设置类默认可关）
  if (dismissible) {
    mask.addEventListener('mousedown', (e) => {
      if (e.target === mask) close(null)
    })
  }
  return { close, body }
}

export function confirmModal({ title, message, confirmLabel = '确定', danger }) {
  return new Promise((resolve) => {
    const { close, body } = openModal({
      title,
      small: true,
      onClose: () => resolve(false),
    })
    body.appendChild(h('div', { class: `modal-msg ${danger ? 'danger' : ''}` }, message))
    body.appendChild(h('div', { style: 'flex:1' }))
    body.appendChild(
      h('div', { class: 'modal-foot', style: 'margin:8px -18px -8px' },
        h('button', { class: 'btn-ghost', onclick: () => { resolve(false); close() } }, '取消'),
        h('button', {
          class: danger ? 'btn-danger-solid' : 'btn-solid',
          // 必须先 resolve 再 close：close 会触发 onClose → resolve(false)，
          // Promise 已落定后后调的 resolve(true) 会被吞掉（确认永远 false 的根因）
          onclick: () => { resolve(true); close() },
        }, confirmLabel),
      ),
    )
  })
}

export function promptModal({ title, label, value = '', placeholder = '', message, confirmLabel = '确定', password, hint }) {
  return new Promise((resolve) => {
    const { close, body } = openModal({ title, small: true, onClose: () => resolve(null) })
    if (message) body.appendChild(h('div', { class: 'modal-msg' }, message))
    const input = h('input', {
      class: 'field__input',
      type: password ? 'password' : 'text',
      value,
      placeholder,
      spellcheck: 'false',
    })
    body.appendChild(h('div', { class: 'field' }, input))
    const err = h('div', { class: 'modal-msg danger', style: 'min-height:14px' }, hint || '')
    body.appendChild(err)
    const submit = () => {
      const v = input.value
      if (!v && !password) { close(); resolve(null); return }
      resolve(v)
      close()
    }
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit() })
    body.appendChild(h('div', { style: 'flex:1' }))
    body.appendChild(
      h('div', { class: 'modal-foot', style: 'margin:8px -18px -8px' },
        h('button', { class: 'btn-ghost', onclick: () => { close(); resolve(null) } }, '取消'),
        h('button', { class: 'btn-solid', onclick: submit }, confirmLabel),
      ),
    )
    setTimeout(() => input.focus(), 30)
  })
}

// ---------- 复制（含剪贴板自动清除，popup 打开期间生效） ----------
let clearTimer = 0
export async function copyText(text, label = '已复制') {
  try {
    await navigator.clipboard.writeText(text)
    toast(label)
  } catch {
    toast('复制失败（浏览器未授权剪贴板）', 'error')
    return
  }
  try {
    const sec = Number(store.settings.clipboardClearSeconds) || 0
    if (sec > 0) {
      clearTimeout(clearTimer)
      clearTimer = setTimeout(async () => {
        try {
          const cur = await navigator.clipboard.readText()
          // 只有剪贴板还是我们复制的内容时才清，避免冲掉用户后来复制的东西
          if (cur === text) await navigator.clipboard.writeText('')
        } catch { /* 焦点丢失等场景静默 */ }
      }, sec * 1000)
    }
  } catch { /* 忽略 */ }
}

// ---------- 右键菜单 ----------
const ctxRoot = () => document.getElementById('ctxRoot')
export function closeCtxMenu() {
  ctxRoot().innerHTML = ''
  document.removeEventListener('mousedown', onCtxOutside, true)
}
function onCtxOutside(e) {
  if (!ctxRoot().contains(e.target)) closeCtxMenu()
}
export function openCtxMenu(x, y, items) {
  closeCtxMenu()
  const root = ctxRoot()
  const menu = h('div', { class: 'ctx-menu' })
  for (const it of items) {
    if (it === 'divider') {
      menu.appendChild(h('div', { class: 'ctx-divider' }))
      continue
    }
    menu.appendChild(
      h('button', {
        class: `ctx-item ${it.danger ? 'danger' : ''}`,
        onclick: () => { closeCtxMenu(); it.onClick && it.onClick() },
      }, it.icon ? icon(it.icon, 14) : null, h('span', {}, it.label)),
    )
  }
  root.appendChild(menu)
  const r = menu.getBoundingClientRect()
  const maxX = window.innerWidth - r.width - 6
  const maxY = window.innerHeight - r.height - 6
  menu.style.left = Math.min(x, maxX) + 'px'
  menu.style.top = Math.min(y, maxY) + 'px'
  setTimeout(() => document.addEventListener('mousedown', onCtxOutside, true), 0)
}
