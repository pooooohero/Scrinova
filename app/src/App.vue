<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { api } from './api'
import { actions, store } from './store'
import { promptState } from './dialog'
import TitleBar from './components/TitleBar.vue'
import UnlockScreen from './components/UnlockScreen.vue'
import SideNav from './components/SideNav.vue'
import AccountList from './components/AccountList.vue'
import AccountDetail from './components/AccountDetail.vue'
import CommandPalette from './components/CommandPalette.vue'
import TrashView from './components/TrashView.vue'
import SecurityView from './components/SecurityView.vue'
import AccountEditor from './components/AccountEditor.vue'
import SettingsModal from './components/SettingsModal.vue'
import ImportExportModal from './components/ImportExportModal.vue'
import ShareModal from './components/ShareModal.vue'
import ShareImportModal from './components/ShareImportModal.vue'
import PrivateView from './components/PrivateView.vue'
import SecretDetail from './components/SecretDetail.vue'
import SecretEditor from './components/SecretEditor.vue'
import PrivateGate from './components/PrivateGate.vue'
import ContextMenu from './components/ContextMenu.vue'
import PromptDialog from './components/PromptDialog.vue'
import Icon from './components/Icon.vue'
import { updCheck } from './updateCenter'

function onKeydown(e: KeyboardEvent) {
  actions.touchActivity()
  actions.touchPrivate()
  if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
    if (store.phase === 'ready') {
      e.preventDefault()
      store.paletteOpen = true
    }
  } else if (e.key === 'Escape') {
    if (store.paletteOpen) store.paletteOpen = false
    else if (store.settingsOpen) store.settingsOpen = false
    else if (store.secretEditor) store.secretEditor = null
    else if (store.shareAccount) store.shareAccount = null
    else if (store.shareImportOpen) store.shareImportOpen = false
    else if (store.privateGateOpen) actions.closePrivateGate()
    else if (store.secretDetail) actions.closeSecret()
    else if (store.detail) actions.closeDetail()
  }
}

function onTouch() {
  actions.touchActivity()
  actions.touchPrivate()
}

/**
 * 隐藏态兜底：Tauri 的 app-hidden/app-shown 是主通道，
 * 但 WebView2 在窗口隐藏时也会发 visibilitychange，两者取并集更稳。
 */
function onVisibility() {
  if (document.visibilityState === 'hidden') {
    store.windowHidden = true
  } else {
    store.windowHidden = false
    actions.touchActivity()
  }
}

/**
 * 右键治理：屏蔽 WebView 自带的浏览器菜单（后退/刷新/另存为/检查…），
 * 只保留输入控件上的系统菜单（撤销/复制/粘贴 是用户真正需要的）。
 * 列表项 / 侧栏等位置的右键由各自组件 preventDefault 后弹我们自己的菜单。
 */
function onContextMenu(e: MouseEvent) {
  const t = e.target as HTMLElement | null
  const editable =
    !!t &&
    (t instanceof HTMLInputElement ||
      t instanceof HTMLTextAreaElement ||
      t.isContentEditable)
  if (!editable) e.preventDefault()
}

let idleTimer: number | undefined
let unlistenTrayLock: UnlistenFn | undefined
let unlistenHotkey: UnlistenFn | undefined
let unlistenHidden: UnlistenFn | undefined
let unlistenShown: UnlistenFn | undefined
let lastAutoSync = Date.now()

function checkAutoSync() {
  if (store.phase !== 'ready') return
  const s = store.settings
  if (!s.webdav_auto_enabled || !s.webdav_url.trim() || !s.webdav_path.trim()) return
  const min = Math.max(1, s.webdav_interval_min || 30)
  if (Date.now() - lastAutoSync < min * 60_000) return
  lastAutoSync = Date.now()
  api
    .webdavUpload()
    .then(() => actions.toast('已自动上传快照到 WebDAV'))
    .catch((e) =>
      actions.toast(
        typeof e === 'string' ? `自动上传失败：${e}` : '自动上传失败：网络异常',
      ),
    )
}

function checkIdle() {
  if (store.phase !== 'ready') return
  const idleMs = Date.now() - store.lastActivity
  const minutes = store.settings.auto_lock_minutes
  if (minutes > 0 && idleMs >= minutes * 60_000) {
    actions.lock().catch(() => undefined)
    return
  }
  // 私密保险库独立超时上锁（主库自动锁定更短时由上面的 lock 联动）
  if (store.privateUnlocked) {
    const pmin = store.settings.private_lock_minutes
    if (pmin > 0 && Date.now() - store.privateLastActivity >= pmin * 60_000) {
      actions.lockPrivate()
      actions.toast('私密保险库已自动上锁')
    }
  }
}

/** 自动检查更新：启动后首个轮询 tick（约 10s）查一次，此后每 8 小时一次；
 *  发现新版本由 updateCenter 自动弹出更新卡片（点更新 → 进度条 → 手动重启） */
const UPD_CHECK_INTERVAL = 8 * 3600_000
let lastUpdCheck = 0

function checkUpdAuto() {
  if (store.phase === 'loading') return // 设置尚未加载，避免用默认值误判开关
  if (!store.settings.auto_update_check) return
  if (Date.now() - lastUpdCheck < UPD_CHECK_INTERVAL) return
  lastUpdCheck = Date.now()
  void updCheck('auto')
}

onMounted(() => {
  actions.init()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('mousemove', onTouch, { passive: true })
  window.addEventListener('mousedown', onTouch, { passive: true })
  window.addEventListener('contextmenu', onContextMenu)
  document.addEventListener('visibilitychange', onVisibility)
  idleTimer = window.setInterval(() => {
    checkIdle()
    checkAutoSync()
    checkUpdAuto()
  }, 10_000)
  // 托盘菜单「锁定保险库」→ 走统一锁定流程
  listen('tray-lock', () => {
    actions.lock().catch(() => undefined)
  }).then((fn) => (unlistenTrayLock = fn))
  // 全局呼出快捷键：显示窗口后聚焦搜索（仅解锁态）
  listen('hotkey-summon', () => {
    if (store.phase === 'ready') store.paletteOpen = true
  }).then((fn) => (unlistenHotkey = fn))
  // 隐藏到托盘 / 重新显示：停摆或恢复所有轮询（后端在挂起 WebView 前发出）
  listen('app-hidden', () => {
    store.windowHidden = true
  }).then((fn) => (unlistenHidden = fn))
  listen('app-shown', () => {
    store.windowHidden = false
    actions.touchActivity()
  }).then((fn) => (unlistenShown = fn))
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('mousemove', onTouch)
  window.removeEventListener('mousedown', onTouch)
  window.removeEventListener('contextmenu', onContextMenu)
  document.removeEventListener('visibilitychange', onVisibility)
  window.clearInterval(idleTimer)
  unlistenTrayLock?.()
  unlistenHotkey?.()
  unlistenHidden?.()
  unlistenShown?.()
})
</script>

<template>
  <div class="app-frame">
    <TitleBar />

    <UnlockScreen v-if="store.phase === 'setup' || store.phase === 'locked'" />

    <div v-else-if="store.phase === 'ready'" class="app-body">
      <SideNav />
      <main class="list-area">
        <SecurityView v-if="store.view === 'security'" />
        <TrashView v-else-if="store.view === 'trash'" />
        <PrivateView v-else-if="store.view === 'private'" />
        <AccountList v-else />
      </main>
      <AccountDetail />
      <SecretDetail />
    </div>

    <div class="app-loading" v-else>
      <Icon name="key" :size="24" />
    </div>

    <CommandPalette v-if="store.paletteOpen" />
    <AccountEditor v-if="store.accountEditor" />
    <SettingsModal v-if="store.settingsOpen" />
    <ImportExportModal v-if="store.transfer" />
    <ShareModal v-if="store.shareAccount" />
    <ShareImportModal v-if="store.shareImportOpen" />
    <SecretEditor v-if="store.secretEditor" />
    <PrivateGate v-if="store.privateGateOpen" />

    <!-- 全局唯一右键菜单（列表 / 侧栏 / 详情共用） -->
    <ContextMenu />
    <!-- 轻量输入/确认框（重命名应用与标签、移除标签） -->
    <PromptDialog v-if="promptState.open" />

    <transition name="toast">
      <div class="toast" v-if="store.toast">{{ store.toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.app-frame {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--content-bg);
}

.app-body {
  flex: 1;
  display: flex;
  min-height: 0;
  position: relative;
  /* 内容列背后的灰底：让内容卡片左上圆角处透出侧栏同色 */
  background: var(--rail-bg);
}

.list-area {
  flex: 1;
  display: flex;
  min-width: 0;
  position: relative;
  /* 内容区做成卡片：左上角与侧栏/标题栏交界处圆角（Apple 内容卡片样式） */
  background: var(--content-bg);
  border-top-left-radius: 12px;
}

.app-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--label-3);
}
</style>
