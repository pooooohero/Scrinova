/**
 * 全局更新流程状态机（WorkBuddy 式更新卡片与设置「软件更新」页共用）。
 * 流程：check（后台定时 / 标题栏菜单 / 设置页手动）→ available（卡片自动弹出）
 * → 下载并安装（进度条 → 安装脉冲）→ ready 停在「立即重启」，由用户手动点击才重启生效。
 * 三个入口共享同一份状态与同一个 Update 对象，避免重复下载。
 */

import { computed, reactive } from 'vue'
import { check, relaunch, type Update } from './updater'
import { actions, store } from './store'

export type UpdState =
  | 'idle' // 尚未检查
  | 'checking' // 正在联网检查
  | 'uptodate' // 已是最新
  | 'available' // 发现新版本，待下载
  | 'downloading' // 下载中（有进度事件）
  | 'installing' // 字节收满，NSIS 安装器运行中（无进度事件）
  | 'ready' // 安装完成，等用户手动重启
  | 'error' // 检查失败

export const updCenter = reactive({
  /** 更新卡片是否展开（标题栏胶囊 / 后台发现自动弹出） */
  open: false,
  state: 'idle' as UpdState,
  version: '',
  notes: '',
  error: '',
  got: 0,
  total: 0,
})

/** 下载进度百分比；installing / ready 恒 100 */
export const updPct = computed(() => {
  if (updCenter.state === 'installing' || updCenter.state === 'ready') return 100
  if (updCenter.total > 0) return Math.min(99, Math.round((updCenter.got / updCenter.total) * 100))
  return 0
})

/** 「a / b MB」进度文案；未知总长时为空 */
export const updBytes = computed(() =>
  updCenter.total > 0
    ? `${(updCenter.got / 1048576).toFixed(1)} / ${(updCenter.total / 1048576).toFixed(1)} MB`
    : '',
)

/** 进度条下的状态文案（更新卡片与设置软件更新页共用） */
export const updProgressText = computed(() => {
  if (updCenter.state === 'ready') return '更新完成，重启后生效'
  if (updCenter.state === 'installing') return '正在安装新版本…'
  return updPct.value > 0
    ? `下载中 ${updPct.value}%${updBytes.value ? ` · ${updBytes.value}` : ''}`
    : '准备下载…'
})

let update: Update | null = null
/** 本次会话已自动弹出过卡片的版本号（防重复打扰） */
let autoOpened = ''
/** 用户主动 ✕ 关闭卡片时的版本号：后台重查同版本不再自动弹出（胶囊仍常驻） */
let dismissed = ''

/**
 * 检查更新。
 * - auto：后台定时检查，发现新版本自动弹出卡片（同版本/被 ✕ 过不弹）
 * - menu：标题栏右键菜单「检查更新」，结果用卡片/toast 反馈
 * - pane：设置软件更新页手动检查，只在页内显示，不弹卡片
 */
export async function updCheck(mode: 'auto' | 'menu' | 'pane' = 'menu') {
  updCenter.error = ''
  updCenter.state = 'checking'
  try {
    const u = await check()
    if (u) {
      update = u
      updCenter.version = u.version
      updCenter.notes = (u.body ?? '').trim()
      updCenter.state = 'available'
      store.updFound = u.version
      if (mode === 'menu') {
        updCenter.open = true
      } else if (mode === 'auto' && u.version !== autoOpened && u.version !== dismissed) {
        autoOpened = u.version
        updCenter.open = true
      }
    } else {
      update = null
      updCenter.state = 'uptodate'
      store.updFound = ''
      if (mode === 'menu') actions.toast('已是最新版本')
    }
  } catch {
    updCenter.state = 'error'
    updCenter.error = '无法连接更新源，请稍后重试'
    if (mode === 'menu') actions.toast('检查更新失败，请检查网络')
  }
}

/** 下载并静默安装；完成后停在 ready 态，等用户点「立即重启」 */
export async function updDownload() {
  const u = update
  if (!u || (updCenter.state !== 'available' && updCenter.state !== 'error')) return
  updCenter.state = 'downloading'
  updCenter.error = ''
  updCenter.got = 0
  updCenter.total = 0
  let received = 0
  try {
    await u.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        updCenter.total = event.data.contentLength ?? 0
        updCenter.got = 0
      } else if (event.event === 'Progress') {
        received += event.data.chunkLength
        updCenter.got = received
        // 字节收满即进入安装阶段（NSIS 安装期间没有进度事件，满格脉冲示意）
        if (updCenter.total > 0 && received >= updCenter.total) {
          updCenter.state = 'installing'
        }
      } else if (event.event === 'Finished') {
        updCenter.state = 'ready'
        updCenter.open = true
      }
    })
  } catch {
    updCenter.state = 'available'
    updCenter.error = '下载或安装失败，请重试'
  }
}

/** 手动重启进新版本（重启用用户点击触发，不自动） */
export function updRestart() {
  void relaunch().catch(() => undefined)
}

/** 关闭卡片：available 态记住版本，后台重查同版本不再自动弹出 */
export function updDismiss() {
  updCenter.open = false
  if (updCenter.state === 'available') dismissed = updCenter.version
}
