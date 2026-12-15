// Scrinova 独立扩展 popup - 入口：状态装载 / 主题 / 锁屏 / 视图编排

import * as vault from '../../core/vault.js'
import { store, emit, on } from './state.js'
import { toast, h, icon, closeCtxMenu, closeAllModals, logoMark, primeFavCache } from './ui.js'
import { renderSidebar, updateStatusLine } from './sidebar.js'
import { renderMain } from './list.js'
import { refreshMatchBar } from './matchbar.js'

// ---------- 主题（浅色 / 深色 / 跟随系统） ----------
const mq = window.matchMedia('(prefers-color-scheme: dark)')
export function applyAppearance() {
  const a = store.settings.appearance || 'auto'
  document.documentElement.dataset.appearance = a === 'auto' ? (mq.matches ? 'dark' : 'light') : a
}
mq.addEventListener('change', () => {
  if ((store.settings.appearance || 'auto') === 'auto') applyAppearance()
})

// ---------- 数据装载 ----------
export async function loadData() {
  // 三路并行（此前串行 await，是 popup 打开延迟的一部分）
  const [settings, initialized, key] = await Promise.all([
    vault.getSettings(),
    vault.isInitialized(),
    vault.getSession({ touch: false }), // boot 时无需 touch（活动由交互事件驱动）
  ])
  store.settings = settings
  store.initialized = initialized
  store.unlocked = !!key
  if (key) {
    const all = await vault.getAllDecrypted({ includeDeleted: true }).catch(() => [])
    store.accounts = all.filter((a) => !a.deleted_at)
    store.trash = all.filter((a) => a.deleted_at)
  } else {
    store.accounts = []
    store.trash = []
  }
}

export async function refreshAll() {
  await loadData()
  renderSidebar()
  renderMain()
  updateStatusLine()
  refreshMatchBar()
}

export async function refreshData() {
  await loadData()
  emit('renderAll')
  updateStatusLine()
}

// ---------- 锁屏视图 ----------
export async function renderLockView(mode) {
  const root = document.getElementById('lockRoot')
  root.innerHTML = ''
  if (mode === 'hide') return

  // 锁屏接管：清掉被遮挡的残留交互层（详情面板 / 弹窗 / 右键菜单），
  // 否则解锁后旧面板还挂着、引用的也是过期数据
  document.querySelectorAll('.detail').forEach((d) => d.dispatchEvent(new CustomEvent('scr-close')))
  closeAllModals()
  closeCtxMenu()

  const isSetup = !store.initialized
  const err = h('div', { class: 'lock-err' })
  const input = h('input', { type: 'password', placeholder: isSetup ? '设置主密码（至少 4 位）' : '主密码', spellcheck: 'false' })
  const inputWrap = h('div', { class: 'lock-input' }, input)
  const confirm = h('input', { type: 'password', placeholder: '再输入一次确认', spellcheck: 'false' })
  const confirmWrap = h('div', { class: 'lock-input', style: 'margin-top:10px' }, confirm)

  const submit = async () => {
    err.textContent = ''
    try {
      if (isSetup) {
        if (input.value.length < 4) throw new Error('主密码至少 4 位')
        if (input.value !== confirm.value) throw new Error('两次输入不一致')
        await vault.initialize(input.value)
        await loadData()
        hideLock()
        await refreshAll()
        toast('保险库已创建')
      } else {
        await vault.unlock(input.value)
        await loadData()
        hideLock()
        await refreshAll()
      }
    } catch (e) {
      err.textContent = e && e.message ? e.message : '操作失败'
      inputWrap.classList.remove('shake')
      void inputWrap.offsetWidth
      inputWrap.classList.add('shake')
    }
  }
  // 回车提交：解锁模式主密码框直接解锁；创建模式主密码框跳到确认框、确认框提交
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    if (isSetup) { confirm.focus(); return }
    submit()
  })
  confirm.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit() })

  const badge = h('div', { class: 'lock-badge' }, logoMark(44))
  root.appendChild(
    h('div', { class: 'lock-view' },
      // 白卡对齐桌面 unlock__card：渐变光晕背景 + 卡片浮起（lock-foot 在卡外底部）
      h('div', { class: 'lock-card' },
        badge,
        h('div', { class: 'lock-title' }, 'Scrinova'),
        h('div', { class: 'lock-sub' }, isSetup ? '创建本机保险库 · 主密码用于加密全部字段' : '输入主密码解锁保险库'),
        inputWrap,
        isSetup ? confirmWrap : null,
        h('button', { class: 'lock-btn', onclick: submit }, isSetup ? '创建保险库' : '解锁'),
        err,
        h('div', { class: 'lock-hint' }, isSetup ? '数据仅存本机浏览器，不上传任何服务器' : '离开浏览器自动锁定 · 当前策略见设置'),
      ),
      h('div', { class: 'lock-foot' }, 'Scrinova 独立版 v' + (chrome.runtime.getManifest().version)),
    ),
  )
  setTimeout(() => input.focus(), 40)
}
function hideLock() {
  document.getElementById('lockRoot').innerHTML = ''
}

// ---------- 启动 ----------
async function ensureUiState() {
  if (!store.initialized || !store.unlocked) {
    renderLockView()
    return false
  }
  return true
}

/** 预载图标持久缓存到内存（popup 启动拉全量）→ 列表首帧同步出图标 */
function primeFavCacheAsync() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'kn-fav-cache' }, (r) => {
        if (chrome.runtime.lastError || !r || !r.ok) return resolve()
        primeFavCache(r)
        resolve()
      })
    } catch { resolve() }
  })
}

async function boot() {
  store.settings = await vault.getSettings()
  applyAppearance()
  await loadData()
  await primeFavCacheAsync()

  const ok = await ensureUiState()
  renderSidebar()
  renderMain()
  if (ok) {
    updateStatusLine()
    refreshMatchBar()
  }

  on('renderAll', () => {
    renderSidebar()
    renderMain()
    refreshMatchBar()
  })
  on('renderList', () => {
    renderMain()
  })
  on('lockChanged', async () => {
    await loadData()
    if (!store.unlocked && store.initialized) renderLockView()
    else emit('renderAll')
  })

  // 自动锁巡检（popup 打开期间）：纯检查不刷新活动时间；
  // 用户交互（点击/按键）才算活动
  const markActive = () => { vault.touchSession().catch(() => {}) }
  document.addEventListener('click', markActive)
  document.addEventListener('keydown', markActive)
  setInterval(async () => {
    const key = await vault.getSession({ touch: false }).catch(() => null)
    if (!key && store.unlocked) {
      store.unlocked = false
      renderLockView()
    }
  }, 15000)

  // 快捷键：Ctrl+F 聚焦搜索；Esc 关闭面板
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      const inp = document.querySelector('.sn-search input')
      if (inp && inp.offsetParent) inp.focus()
    }
    if (e.key === 'Escape') {
      const detail = document.querySelector('.detail')
      if (detail) detail.dispatchEvent(new CustomEvent('scr-close'))
    }
  })
}

boot()
