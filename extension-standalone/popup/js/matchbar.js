// Scrinova 独立扩展 popup - 当前页匹配横幅
// 经 background kn-request 查询当前 tab 在本地保险库中的匹配结果；
// 「填充当前页」= 通知 content.js 重新检测（数据来源由当前模式决定）。

import { h, icon } from './ui.js'

let lastTabUrl = ''
// 匹配栏缓存：popup 存续期间 tab 固定，切菜单重建 DOM 后同步回填（防高度跳变抖动）
let cachedBar = null // { url, el }

/** renderMain 全量重建后同步回放缓存栏（无动画，URL 一致才回填） */
export function restoreMatchBar() {
  const host = document.getElementById('matchBarHost')
  if (!host || !cachedBar || cachedBar.url !== lastTabUrl) return
  const el = cachedBar.el
  el.style.animation = 'none' // 重新挂载不重播进场动画
  host.innerHTML = ''
  host.appendChild(el)
}

export async function refreshMatchBar() {
  const host = document.getElementById('matchBarHost')
  if (!host) return
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const url = tab && tab.url ? tab.url : ''
  lastTabUrl = url
  if (!/^https?:/i.test(url)) { cachedBar = null; return } // 内置页 / 扩展页不适用

  // 非登录页不显示匹配栏：content.js 在该 tab 检测到登录框时才会上报标记，
  // 90s 内有效；没有标记说明当前页没有登录场景（浏览页 / 已登录页），
  // 与桌面程序「打开网页不弹账号信息」的行为一致。
  const form = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'kn-form-check', payload: { tabId: tab && tab.id } }, (r) => {
      if (chrome.runtime.lastError || !r) resolve({ seen: false })
      else resolve(r)
    })
  })
  if (!form.seen) {
    cachedBar = null
    host.innerHTML = ''
    return
  }

  const res = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'kn-request', payload: { type: 'get', url } }, (r) => {
      if (chrome.runtime.lastError || !r) resolve({ ok: false, error: chrome.runtime.lastError ? chrome.runtime.lastError.message : 'no response' })
      else resolve(r)
    })
  })
  if (!res.ok) return // 锁定 / 未连接：横幅不出现（状态行已提示原因）
  const accounts = (res.accounts || []).filter((a) => a.username || a.password)
  if (!accounts.length) {
    cachedBar = null
    host.innerHTML = ''
    return
  }

  let hostName = ''
  try { hostName = new URL(url).hostname } catch { hostName = url }

  const fill = h('button', { class: 'fill-btn' }, icon('open', 12), '填充当前页')
  fill.addEventListener('click', async () => {
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'kn-fill-now' }, () => {
        void chrome.runtime.lastError // 页面可能没有 content script
      })
    }
    window.close()
  })

  const names = accounts.slice(0, 3).map((a) => a.title).join('、')
  const bar = h('div', { class: 'match-bar' },
    h('span', { class: 'dot' }),
    h('div', { class: 'multi' },
      h('span', {},
        h('span', { class: 'host mono' }, hostName),
        h('span', { class: 'sub' }, accounts.length === 1 ? ' · 匹配到 1 个账号' : ` · 匹配到 ${accounts.length} 个账号`),
      ),
      h('span', { class: 'sub', style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, names),
    ),
    fill,
  )
  host.innerHTML = ''
  // 同一 URL 的数据刷新（renderAll 等）不重播进场动画，避免重查时闪动
  if (cachedBar && cachedBar.url === url) bar.style.animation = 'none'
  host.appendChild(bar)
  cachedBar = { url, el: bar }
}
