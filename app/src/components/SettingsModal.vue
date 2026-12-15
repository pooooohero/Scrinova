<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { getVersion } from '@tauri-apps/api/app'
import { openUrl } from '@tauri-apps/plugin-opener'
import { save } from '@tauri-apps/plugin-dialog'
import { api, passwordStrength, type BackupStatus, type Settings } from '../api'
import { check, relaunch, openReleasesPage, type Update } from '../updater'
import { clearServerFaviconCache } from '../favicon'
import { openPrompt } from '../dialog'
import { actions, store } from '../store'
import Icon from './Icon.vue'
import Logo from './Logo.vue'
import AppSelect from './AppSelect.vue'

const form = reactive<Settings>({ ...store.settings })
const busy = ref(false)
const error = ref('')
const showPw = ref(false)

type PaneKey = 'general' | 'security' | 'autofill' | 'sync' | 'data' | 'update' | 'about'
// 右键菜单「关于 / 检查更新」可指定一次性定位；读一次就清掉，关闭后回到默认分区
const pane = ref<PaneKey>((store.settingsPane as PaneKey) || 'general')
store.settingsPane = ''
const NAV: { key: PaneKey; label: string; icon: string }[] = [
  { key: 'general', label: '通用', icon: 'settings' },
  { key: 'security', label: '安全', icon: 'shield' },
  { key: 'autofill', label: '自动填充', icon: 'external' },
  { key: 'sync', label: '同步', icon: 'refresh' },
  { key: 'data', label: '数据', icon: 'layers' },
  { key: 'update', label: '软件更新', icon: 'download' },
  { key: 'about', label: '关于', icon: 'info' },
]

// 开机自启（注册表 HKCU Run）
const autostart = ref(false)

async function loadAutostart() {
  try {
    autostart.value = await api.getAutostart()
  } catch {
    /* 读取失败保持关闭态 */
  }
}

async function toggleAutostart() {
  const next = !autostart.value
  autostart.value = next
  try {
    autostart.value = await api.setAutostart(next)
  } catch (e) {
    autostart.value = !next
    actions.toast(typeof e === 'string' ? e : '开机自启设置失败')
  }
}

// 图标缓存
const clearingIcons = ref(false)

// ---------- 全局呼出快捷键：键盘录入 ----------
// 点击按钮进入录制态，直接按下组合键即录入；Esc 取消，Delete/Backspace 清除（禁用）。
// 纯修饰键按下时只更新占位提示，等主键落下才算完整组合。
const hotkeyRecording = ref(false)
const hotkeyHint = ref('')

/** 主键显示名：字母 / 数字 / F1-F24 / 常用特殊键 */
function mainKeyLabel(e: KeyboardEvent): string | null {
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase()
  if (/^[0-9]$/.test(e.key)) return e.key
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.key)) return e.key
  const special: Record<string, string> = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Insert: 'Ins',
    Enter: 'Enter',
    Tab: 'Tab',
  }
  return special[e.key] ?? null
}

/** 组合成 Ctrl+Alt+Shift+Super+Key 的规范串；无修饰键返回 null（全局键会误触日常输入） */
function formatCombo(e: KeyboardEvent): string | null {
  const main = mainKeyLabel(e)
  if (!main) return null
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return null
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Super')
  return [...parts, main].join('+')
}

function onHotkeyKeydown(e: KeyboardEvent) {
  e.preventDefault()
  e.stopImmediatePropagation()
  if (e.key === 'Escape') {
    stopHotkeyRecording()
    return
  }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    form.hotkey = ''
    stopHotkeyRecording()
    return
  }
  const combo = formatCombo(e)
  if (!combo) {
    // 还没按到主键：用已按下的修饰键做实时提示
    const mods: string[] = []
    if (e.ctrlKey) mods.push('Ctrl')
    if (e.altKey) mods.push('Alt')
    if (e.shiftKey) mods.push('Shift')
    if (e.metaKey) mods.push('Super')
    hotkeyHint.value = mods.length ? `${mods.join('+')}+…` : ''
    return
  }
  form.hotkey = combo
  stopHotkeyRecording()
}

function startHotkeyRecording() {
  if (hotkeyRecording.value) return
  hotkeyRecording.value = true
  hotkeyHint.value = ''
  window.addEventListener('keydown', onHotkeyKeydown, true)
  // 窗口失焦（点击了别处应用）自动退出录制态
  window.addEventListener('blur', stopHotkeyRecording)
}

function stopHotkeyRecording() {
  hotkeyRecording.value = false
  hotkeyHint.value = ''
  window.removeEventListener('keydown', onHotkeyKeydown, true)
  window.removeEventListener('blur', stopHotkeyRecording)
}

onBeforeUnmount(stopHotkeyRecording)
async function clearIcons() {
  clearingIcons.value = true
  try {
    const n = await clearServerFaviconCache()
    actions.toast(`已清除图标缓存（${n} 项），将重新联网获取`)
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '清除失败')
  } finally {
    clearingIcons.value = false
  }
}

// 自动填充宿主
const extId = ref('')
const hostBusy = ref(false)
const hostMsg = ref('')
const hostError = ref('')
const hostInstalled = ref(false)
const hostChecked = ref(false)
const hostManifestOk = ref(false)
const hostRegistryOk = ref(false)
const hostExeOk = ref(true)

/** 未连接时告诉用户缺哪一步，而不是只显示一个「未连接」 */
const hostProblem = computed(() => {
  const isMac = navigator.userAgent.includes('Macintosh')
  if (!hostExeOk.value) return isMac
    ? '找不到 scrinova-host：它应在 .app 的 Contents/Resources/ 下（或与主程序同目录）'
    : '找不到 scrinova-host.exe：它需要与 scrinova.exe 放在同一目录'
  if (!hostManifestOk.value) return '宿主清单指向的程序路径与当前不一致：点「安装 / 更新」重新写入'
  if (!hostRegistryOk.value) return isMac
    ? '浏览器目录未注册（Chrome / Edge）：点「安装 / 更新」'
    : '浏览器注册表未写入（Chrome / Edge）：点「安装 / 更新」'
  return ''
})

async function loadHostStatus() {
  try {
    const st = await api.nativeHostStatus()
    hostInstalled.value = st.installed
    hostManifestOk.value = st.manifest_ok
    hostRegistryOk.value = st.registry_ok
    hostExeOk.value = st.host_exists
    if (st.ext_id && !extId.value) extId.value = st.ext_id
  } catch {
    /* 状态查询失败不影响手动安装 */
  } finally {
    hostChecked.value = true
  }
}

async function installHost() {
  hostBusy.value = true
  hostMsg.value = ''
  hostError.value = ''
  try {
    const id = extId.value.trim()
    await api.installNativeHost(id || undefined)
    await loadHostStatus()
    hostMsg.value = id ? '已安装，刷新网页即可自动填充' : '已注册，但缺少扩展 ID（浏览器会拒绝连接）'
  } catch (e) {
    hostError.value = typeof e === 'string' ? e : '安装失败'
  } finally {
    hostBusy.value = false
  }
}

// WebDAV
const syncing = ref<'idle' | 'test' | 'upload' | 'download'>('idle')
const syncMsg = ref('')
const downloadPw = ref('')
const confirmDownload = ref(false)

const AUTO_LOCK_OPTIONS = [
  { value: 1, label: '1 分钟' },
  { value: 5, label: '5 分钟' },
  { value: 10, label: '10 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 0, label: '从不' },
]
const PRIVATE_LOCK_OPTIONS = [
  { value: 5, label: '5 分钟' },
  { value: 10, label: '10 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 0, label: '从不' },
]
const SYNC_INTERVAL_OPTIONS = [
  { value: 5, label: '5 分钟' },
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 60, label: '60 分钟' },
]
const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

function webdavReady(): boolean {
  return !!form.webdav_url.trim() && !!form.webdav_path.trim()
}

async function runSync(kind: 'test' | 'upload' | 'download') {
  syncMsg.value = ''
  error.value = ''
  syncing.value = kind
  try {
    if (kind === 'test') {
      await api.webdavTest(form.webdav_url.trim(), form.webdav_username, form.webdav_password)
      syncMsg.value = '连接成功'
    } else if (kind === 'upload') {
      await actions.saveSettings({ ...form })
      const path = await api.webdavUpload()
      syncMsg.value = `已上传：${path}`
    } else {
      if (!downloadPw.value) {
        error.value = '请输入主密码'
        return
      }
      await actions.saveSettings({ ...form })
      await api.webdavDownload(downloadPw.value)
      syncMsg.value = '已从远端恢复'
      downloadPw.value = ''
      confirmDownload.value = false
    }
  } catch (e) {
    error.value = typeof e === 'string' ? e : '操作失败'
  } finally {
    syncing.value = 'idle'
  }
}

// 改动即保存（设置面板不设「保存 / 取消」按钮）
const savedFlash = ref(false)
let saveTimer = 0
let savedSnapshot = JSON.stringify(form)

async function persist() {
  const snapshot = JSON.stringify(form)
  if (snapshot === savedSnapshot) return
  busy.value = true
  error.value = ''
  try {
    await actions.saveSettings({ ...form })
    savedSnapshot = snapshot
    savedFlash.value = true
    window.setTimeout(() => (savedFlash.value = false), 1600)
  } catch (e) {
    error.value = typeof e === 'string' ? e : '保存失败'
  } finally {
    busy.value = false
  }
}

watch(
  form,
  () => {
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(persist, 350)
  },
  { deep: true },
)

function close() {
  window.clearTimeout(saveTimer)
  void persist() // 关闭前把最后一次改动落盘
  store.settingsOpen = false
}

function openTransfer(mode: 'import' | 'export') {
  store.settingsOpen = false
  store.transfer = mode
}

async function emptyTrash() {
  store.settingsOpen = false
  try {
    await api.emptyTrash()
    actions.toast('回收站已清空')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '清空失败')
  }
}

async function lockNow() {
  store.settingsOpen = false
  actions.lock()
}

/** 导出扩展导入包（scrinova-ext JSON）：全量账号字段级加密打包，独立版扩展「设置 → 数据 → 导入」直接使用 */
function exportExtension() {
  openPrompt({
    title: '导出扩展导入包',
    label: '设置导入密码（扩展端导入时需输入同一密码）',
    placeholder: '导入包密码（至少 8 位）',
    confirmLabel: '导出',
    onConfirm: async (pwd) => {
      if (pwd.length < 8) {
        actions.toast('导入包密码至少 8 位')
        return
      }
      try {
        const path = await save({
          title: '导出扩展导入包',
          defaultPath: 'Scrinova_Extension_Import.json',
          filters: [{ name: 'JSON', extensions: ['json'] }],
        })
        if (!path) return
        const n = await api.exportExtensionBundle(path, pwd)
        actions.toast(`已导出 ${n} 个账号的扩展导入包`)
      } catch (e) {
        actions.toast(typeof e === 'string' ? e : '导出扩展导入包失败')
      }
    },
  })
}

// 修改主密码（弹窗形式，设置 → 安全入口）
const pwOpen = ref(false)
const pwBusy = ref(false)
const pwError = ref('')
const pwOld = ref('')
const pwNew = ref('')
const pwConfirm = ref('')
const pwOldInput = ref<HTMLInputElement | null>(null)

const pwNewStrength = computed(() => passwordStrength(pwNew.value))
const pwNewStrengthLabel = computed(() => ['太短', '弱', '一般', '强'][pwNewStrength.value])
const pwNewStrengthColor = computed(
  () => ['var(--danger)', 'var(--danger)', 'var(--warn)', 'var(--ok)'][pwNewStrength.value],
)

/** 弹窗打开期间拦截全局 Escape（否则 App.vue 会把整个设置弹窗一起关掉） */
function onPwKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && pwOpen.value) {
    e.stopImmediatePropagation()
    closePwModal()
  }
}

function openPwModal() {
  pwError.value = ''
  pwOld.value = pwNew.value = pwConfirm.value = ''
  pwOpen.value = true
  window.addEventListener('keydown', onPwKey, true)
  void nextTick(() => pwOldInput.value?.focus())
}

function closePwModal() {
  pwOpen.value = false
  pwOld.value = pwNew.value = pwConfirm.value = ''
  window.removeEventListener('keydown', onPwKey, true)
}

async function submitChangePw() {
  pwError.value = ''
  if (!pwOld.value) {
    pwError.value = '请输入当前主密码'
    return
  }
  if (pwNew.value.length < 8) {
    pwError.value = '新密码至少 8 位'
    return
  }
  if (pwNew.value !== pwConfirm.value) {
    pwError.value = '两次输入的新密码不一致'
    return
  }
  pwBusy.value = true
  try {
    await api.changeMasterPassword(pwOld.value, pwNew.value)
    closePwModal()
    actions.toast('主密码已修改，请在其他设备上使用新密码解锁')
  } catch (e) {
    pwError.value = typeof e === 'string' ? e : '修改失败'
  } finally {
    pwBusy.value = false
  }
}

// 软件更新页：应用内自动更新（tauri-plugin-updater）
const appVersion = ref('')
type UpdState = 'idle' | 'checking' | 'uptodate' | 'available' | 'downloading' | 'installed'
const updState = ref<UpdState>('idle')
const updVersion = ref('')
const updNotes = ref('')
const updError = ref('')
const dlPct = ref(0)
// 下载/安装阶段区分：Progress 收满字节后安装器静默运行，期间无进度事件
const updPhase = ref<'dl' | 'install' | 'done'>('dl')
const dlGot = ref(0)
const dlTotal = ref(0)
const dlBytes = computed(() =>
  dlTotal.value > 0 ? `${(dlGot.value / 1048576).toFixed(1)} / ${(dlTotal.value / 1048576).toFixed(1)} MB` : '',
)
let updUpdate: Update | null = null
// WorkBuddy 式体验：安装完成后自动重启进新版本；relaunch 失败才回退到手动按钮
const autoRestarting = ref(false)
const autoRestartFailed = ref(false)

async function autoRestart() {
  autoRestarting.value = true
  window.setTimeout(async () => {
    try {
      await relaunch()
    } catch {
      autoRestarting.value = false
      autoRestartFailed.value = true
    }
  }, 1800)
}

async function loadVersion() {
  try {
    appVersion.value = await getVersion()
  } catch {
    appVersion.value = ''
  }
}

async function checkUpdate() {
  updError.value = ''
  updState.value = 'checking'
  try {
    const u = await check()
    if (u) {
      updUpdate = u
      updVersion.value = u.version
      updNotes.value = (u.body ?? '').trim()
      updState.value = 'available'
    } else {
      updUpdate = null
      updState.value = 'uptodate'
    }
  } catch (e) {
    updState.value = 'idle'
    updError.value = typeof e === 'string' ? e : '无法连接更新源，请稍后重试'
  }
}

/** 下载并静默安装新版本；完成后由用户点击重启生效 */
async function installUpdate() {
  const u = updUpdate
  if (!u || updState.value !== 'available') return
  updState.value = 'downloading'
  dlPct.value = 0
  updPhase.value = 'dl'
  dlGot.value = 0
  dlTotal.value = 0
  let total = 0
  let received = 0
  try {
    await u.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data.contentLength ?? 0
        dlTotal.value = total
        dlGot.value = 0
        updPhase.value = 'dl'
      } else if (event.event === 'Progress') {
        received += event.data.chunkLength
        dlGot.value = received
        if (total > 0) dlPct.value = Math.min(99, Math.round((received / total) * 100))
        // 字节收满即进入安装阶段（NSIS 静默安装运行期间没有进度事件，满格脉冲示意）
        if (total > 0 && received >= total) {
          dlPct.value = 100
          updPhase.value = 'install'
        }
      } else if (event.event === 'Finished') {
        dlPct.value = 100
        updPhase.value = 'done'
        updState.value = 'installed'
        // 安装完成自动重启进新版本（relaunch 失败则回退手动按钮）
        void autoRestart()
      }
    })
  } catch (e) {
    updState.value = 'available'
    updError.value = typeof e === 'string' ? e : '下载或安装失败，请重试'
  }
}

async function restartToUpdate() {
  try {
    await relaunch()
  } catch {
    /* 重启失败保持原状，用户可手动重开应用 */
  }
}

// ---------- 本地滚动备份 ----------
const backupInfo = ref<BackupStatus | null>(null)
const backupBusy = ref(false)
const restoreName = ref('')
const restoring = ref(false)

async function loadBackupInfo() {
  try {
    backupInfo.value = await api.backupStatus()
  } catch {
    /* 锁定态等场景静默 */
  }
}

async function doBackup() {
  backupBusy.value = true
  try {
    await api.runLocalBackup()
    await loadBackupInfo()
    actions.toast('本地备份完成')
  } catch (e) {
    actions.toast(typeof e === 'string' ? `备份失败：${e}` : '备份失败')
  } finally {
    backupBusy.value = false
  }
}

const backupLine = computed(() => {
  const b = backupInfo.value
  if (!b) return '手动备份，保留最近 5 份'
  return `共 ${b.backup_count} 份 · 手动备份，保留最近 5 份`
})

function fmtBackupTime(ms: number) {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function fmtBackupSize(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

async function doRestore() {
  const name = restoreName.value
  if (!name) return
  restoring.value = true
  try {
    // 后端要求锁定态；锁库同时让前端回到锁定屏并清掉内存态
    await actions.lock()
    await api.restoreLocalBackup(name)
    restoreName.value = ''
    store.settingsOpen = false
    actions.toast('已从备份恢复，请用该备份时的主密码解锁')
  } catch (e) {
    actions.toast(typeof e === 'string' ? `恢复失败：${e}` : '恢复失败')
  } finally {
    restoring.value = false
  }
}

// 首次切到「软件更新」页自动检查一次
watch(pane, (p) => {
  if (p === 'update' && updState.value === 'idle' && !updError.value) void checkUpdate()
})

function openRepo() {
  void openUrl('https://github.com/pooooohero/Scrinova')
}

onMounted(() => {
  loadHostStatus()
  loadAutostart()
  loadVersion()
  loadBackupInfo()
})
</script>

<template>
  <!-- 配置输入中不允许误触遮罩关闭，只能用右上角 × 关闭 -->
  <div class="modal-mask">
    <div class="modal-card settings-card">
      <div class="modal-card__head">
        <h3 class="modal-card__title">设置</h3>
        <span class="save-hint" :class="{ on: savedFlash }">{{ savedFlash ? '已保存' : '' }}</span>
        <button class="icon-btn" @click="close">
          <Icon name="x" :size="16" />
        </button>
      </div>

      <div class="settings-shell">
        <nav class="settings-nav">
          <button
            v-for="n in NAV"
            :key="n.key"
            class="settings-nav__item"
            :class="{ active: pane === n.key }"
            @click="pane = n.key"
          >
            <Icon :name="n.icon" :size="15" />
            <span>{{ n.label }}</span>
          </button>
        </nav>

        <div class="settings-pane">
          <!-- 通用 -->
          <template v-if="pane === 'general'">
            <div class="set-sec">通用</div>
            <div class="set-card">
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">主题</div>
                </div>
                <AppSelect v-model="form.theme" :options="THEME_OPTIONS" />
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">开机自启</div>
                  <div class="set-desc">登录电脑后自动启动 Scrinova</div>
                </div>
                <button
                  class="switch"
                  :class="{ off: !autostart }"
                  role="switch"
                  :aria-checked="autostart"
                  @click="toggleAutostart"
                >
                  <span class="switch__knob" />
                </button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">联网抓取图标</div>
                  <div class="set-desc">关闭后使用首字母色块</div>
                </div>
                <button
                  class="switch"
                  :class="{ off: !form.favicon }"
                  role="switch"
                  :aria-checked="form.favicon"
                  @click="form.favicon = !form.favicon"
                >
                  <span class="switch__knob" />
                </button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">图标缓存</div>
                  <div class="set-desc">抓到的图标会缓存在本地，重启无需重新联网</div>
                </div>
                <button class="btn set-action" :disabled="clearingIcons" @click="clearIcons">
                  {{ clearingIcons ? '清除中…' : '清除' }}
                </button>
              </div>
            </div>
          </template>

          <!-- 安全 -->
          <template v-else-if="pane === 'security'">
            <div class="set-sec">安全</div>
            <div class="set-card">
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">自动锁定</div>
                  <div class="set-desc">无操作后自动锁定保险库</div>
                </div>
                <AppSelect v-model="form.auto_lock_minutes" :options="AUTO_LOCK_OPTIONS" />
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">私密保险库自动上锁</div>
                  <div class="set-desc">无操作后自动上锁私密保险库（主库锁定时同步上锁）</div>
                </div>
                <AppSelect v-model="form.private_lock_minutes" :options="PRIVATE_LOCK_OPTIONS" />
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">全局呼出快捷键</div>
                  <div class="set-desc">点击后直接按下组合键录入；Esc 取消，Delete 清除（禁用）</div>
                </div>
                <button
                  type="button"
                  class="hotkey-rec"
                  :class="{ recording: hotkeyRecording, empty: !form.hotkey }"
                  :title="hotkeyRecording ? '按 Esc 取消，Delete 清除' : '点击后按下新的组合键'"
                  @click="hotkeyRecording ? stopHotkeyRecording() : startHotkeyRecording()"
                >
                  {{ hotkeyRecording ? hotkeyHint || '按下组合键…' : form.hotkey || '未设置' }}
                </button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">修改主密码</div>
                  <div class="set-desc">更换后所有数据保持不变，其他设备需用新密码解锁</div>
                </div>
                <button class="btn set-action" @click="openPwModal">更换密码</button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">剪贴板自动清除</div>
                  <div class="set-desc">复制凭证后 {{ form.clipboard_seconds }} 秒清空剪贴板</div>
                </div>
                <button
                  class="switch"
                  :class="{ off: !form.clipboard_clear }"
                  role="switch"
                  :aria-checked="form.clipboard_clear"
                  @click="form.clipboard_clear = !form.clipboard_clear"
                >
                  <span class="switch__knob" />
                </button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">泄露检查（HIBP）</div>
                  <div class="set-desc">比对数亿条已泄露密码，密码不离开本机</div>
                </div>
                <button
                  class="switch"
                  :class="{ off: !form.hibp_enabled }"
                  role="switch"
                  :aria-checked="form.hibp_enabled"
                  @click="form.hibp_enabled = !form.hibp_enabled"
                >
                  <span class="switch__knob" />
                </button>
              </div>
            </div>
          </template>

          <!-- 自动填充 -->
          <template v-else-if="pane === 'autofill'">
            <div class="set-sec">自动填充</div>
            <div class="set-card">
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">浏览器扩展</div>
                  <div class="set-desc">
                    <code class="code-inline">chrome://extensions</code> 加载 Scrinova 的 extension 目录，填入下方扩展 ID
                  </div>
                </div>
                <span class="host-chip" :class="{ on: hostInstalled }">
                  {{ hostInstalled ? '已连接' : '未连接' }}
                </span>
              </div>
              <div class="set-row set-row--column" v-if="hostChecked && !hostInstalled && hostProblem">
                <div class="set-desc set-warn">{{ hostProblem }}</div>
              </div>
              <div class="set-row set-row--column">
                <div class="set-grid2">
                  <div>
                    <label class="field__label">扩展 ID</label>
                    <input
                      v-model="extId"
                      class="field__input"
                      placeholder="abcdefghijklmnop…"
                      spellcheck="false"
                    />
                  </div>
                  <div>
                    <label class="field__label">宿主</label>
                    <button class="btn set-action set-action--full" :disabled="hostBusy" @click="installHost">
                      <Icon name="shield" :size="13" />
                      {{ hostBusy ? '安装中…' : '安装 / 更新' }}
                    </button>
                  </div>
                </div>
                <div class="set-desc set-ok" v-if="hostMsg">{{ hostMsg }}</div>
                <div class="set-desc set-warn" v-if="hostError">{{ hostError }}</div>
              </div>
            </div>
          </template>

          <!-- 同步 -->
          <template v-else-if="pane === 'sync'">
            <div class="set-sec">WebDAV 同步</div>
            <div class="set-card">
              <div class="set-row set-row--column">
                <label class="field__label">服务器地址</label>
                <input
                  v-model="form.webdav_url"
                  class="field__input"
                  placeholder="https://example.com/remote.php/dav/files/user/"
                  spellcheck="false"
                />
              </div>
              <div class="set-row set-row--column">
                <div class="set-grid2">
                  <div>
                    <label class="field__label">用户名</label>
                    <input v-model="form.webdav_username" class="field__input" placeholder="用户名" spellcheck="false" />
                  </div>
                  <div>
                    <label class="field__label">密码</label>
                    <div class="pw-wrap">
                      <input
                        v-model="form.webdav_password"
                        :type="showPw ? 'text' : 'password'"
                        class="field__input"
                        placeholder="密码"
                        spellcheck="false"
                      />
                      <button class="pw-toggle" type="button" :title="showPw ? '隐藏' : '显示'" @click="showPw = !showPw">
                        <Icon :name="showPw ? 'eye-off' : 'eye'" :size="14" />
                      </button>
                    </div>
                  </div>
                </div>
                <label class="set-check">
                  <input v-model="form.webdav_remember" type="checkbox" />
                  <span>记住密码（使用保险库密钥加密保存）</span>
                </label>
              </div>
              <div class="set-row set-row--column">
                <label class="field__label">远端路径</label>
                <input v-model="form.webdav_path" class="field__input" placeholder="Scrinova/vault-snapshot.json" spellcheck="false" />
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">自动上传</div>
                </div>
                <AppSelect
                  v-model="form.webdav_interval_min"
                  :options="SYNC_INTERVAL_OPTIONS"
                  :disabled="!form.webdav_auto_enabled"
                />
                <button
                  class="switch"
                  :class="{ off: !form.webdav_auto_enabled }"
                  role="switch"
                  :aria-checked="form.webdav_auto_enabled"
                  @click="form.webdav_auto_enabled = !form.webdav_auto_enabled"
                >
                  <span class="switch__knob" />
                </button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">快照包含私密保险库</div>
                  <div class="set-desc">开启后上传的快照会携带机密条目（默认关闭，避免机密自动上云）</div>
                </div>
                <button
                  class="switch"
                  :class="{ off: !form.webdav_include_secrets }"
                  role="switch"
                  :aria-checked="form.webdav_include_secrets"
                  @click="form.webdav_include_secrets = !form.webdav_include_secrets"
                >
                  <span class="switch__knob" />
                </button>
              </div>
              <div class="set-row set-row--actions">
                <button class="btn set-action" :disabled="!webdavReady() || syncing !== 'idle'" @click="runSync('test')">
                  <Icon name="refresh" :size="13" /> {{ syncing === 'test' ? '测试中…' : '测试' }}
                </button>
                <button class="btn set-action" :disabled="!webdavReady() || syncing !== 'idle'" @click="confirmDownload = true">
                  <Icon name="download" :size="13" /> 下载
                </button>
                <button class="btn btn--primary set-action" :disabled="!webdavReady() || syncing !== 'idle'" @click="runSync('upload')">
                  <Icon name="upload" :size="13" /> {{ syncing === 'upload' ? '上传中…' : '上传' }}
                </button>
              </div>
              <div class="set-row set-row--column" v-if="confirmDownload">
                <div class="set-desc set-warn">下载会整体覆盖本地数据，输入主密码确认：</div>
                <div class="set-grid2">
                  <input v-model="downloadPw" type="password" class="field__input" placeholder="主密码" spellcheck="false" />
                  <button class="btn set-action" :disabled="syncing !== 'idle'" @click="runSync('download')">
                    {{ syncing === 'download' ? '恢复中…' : '确认恢复' }}
                  </button>
                </div>
              </div>
              <div class="set-row set-row--column" v-if="syncMsg">
                <div class="set-desc set-ok">{{ syncMsg }}</div>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">本地滚动备份</div>
                  <div class="set-desc">{{ backupLine }}</div>
                </div>
                <button class="btn set-action" :disabled="backupBusy" @click="doBackup">
                  {{ backupBusy ? '备份中…' : '立即备份' }}
                </button>
              </div>
              <div class="set-row set-row--column" v-if="backupInfo && backupInfo.backups.length">
                <div class="backup-list">
                  <div class="backup-item" v-for="b in backupInfo.backups" :key="b.name">
                    <span class="backup-item__time">{{ fmtBackupTime(b.created_at) }}</span>
                    <span class="backup-item__size">{{ fmtBackupSize(b.size_bytes) }}</span>
                    <button
                      class="icon-btn"
                      :class="{ 'icon-btn--danger': restoreName === b.name }"
                      :disabled="restoring"
                      title="从此备份恢复"
                      @click="restoreName = restoreName === b.name ? '' : b.name"
                    >
                      <Icon name="refresh" :size="14" />
                    </button>
                  </div>
                </div>
                <div class="set-desc set-warn" v-if="restoreName">
                  恢复会用「{{ fmtBackupTime(backupInfo.backups.find((b) => b.name === restoreName)?.created_at ?? 0) }}」这份快照整体覆盖当前数据，应用将回到锁定状态。
                </div>
                <div class="set-grid2" v-if="restoreName">
                  <button class="btn set-action" :disabled="restoring" @click="restoreName = ''">取消</button>
                  <button class="btn btn--primary set-action" :disabled="restoring" @click="doRestore">
                    {{ restoring ? '恢复中…' : '确认恢复' }}
                  </button>
                </div>
              </div>
            </div>
          </template>

          <!-- 数据 -->
          <template v-else-if="pane === 'data'">
            <div class="set-sec">数据</div>
            <div class="set-card">
              <div class="set-row set-row--actions">
                <button class="btn set-action" @click="openTransfer('export')">
                  <Icon name="download" :size="14" /> 导出备份
                </button>
                <button class="btn set-action" @click="openTransfer('import')">
                  <Icon name="upload" :size="14" /> 导入备份
                </button>
                <button class="btn set-action" @click="exportExtension">
                  <Icon name="download" :size="14" /> 导出扩展导入包
                </button>
                <button class="btn set-action set-action--danger" @click="emptyTrash">
                  <Icon name="trash" :size="14" /> 清空回收站
                </button>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">立即锁定</div>
                </div>
                <button class="btn" @click="lockNow">
                  <Icon name="lock" :size="13" /> 锁定
                </button>
              </div>
            </div>
          </template>

          <!-- 软件更新 -->
          <template v-else-if="pane === 'update'">
            <div class="set-sec">软件更新</div>
            <div class="set-card">
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">当前版本</div>
                </div>
                <span class="upd-ver">{{ appVersion || '…' }}</span>
              </div>
              <div class="set-row">
                <div class="set-main">
                  <div class="set-name">检查更新</div>
                  <div class="set-desc" v-if="updState === 'available'">
                    <span class="about__new-text">发现新版本{{ appVersion ? `：${appVersion} → ${updVersion}` : ` ${updVersion}` }}</span>
                  </div>
                  <div class="set-desc set-ok" v-else-if="updState === 'uptodate'">已是最新版本</div>
                  <div class="set-desc set-warn" v-else-if="updError">{{ updError }}</div>
                  <div class="set-desc" v-else-if="updState === 'checking'">正在检查…</div>
                  <div class="set-desc" v-else>尚未检查</div>
                  <div class="upd-notes" v-if="updNotes && updState === 'available'">{{ updNotes }}</div>
                  <div class="upd-progress" v-if="updState === 'downloading' || updState === 'installed'">
                    <div class="upd-progress__bar">
                      <div
                        class="upd-progress__fill"
                        :class="{ 'upd-progress__fill--busy': updState === 'downloading' && updPhase === 'install' }"
                        :style="{ width: updState === 'downloading' && updPhase === 'install' ? '100%' : dlPct + '%' }"
                      />
                    </div>
                    <span class="upd-progress__pct">
                      {{
                        updState === 'installed'
                          ? autoRestartFailed
                            ? '安装完成'
                            : '更新完成，正在重启…'
                          : updPhase === 'install'
                            ? '正在安装新版本…'
                            : dlPct > 0
                              ? `下载中 ${dlPct}%${dlBytes ? ` · ${dlBytes}` : ''}`
                              : '准备下载…'
                      }}
                    </span>
                  </div>
                </div>
                <div class="about__ops">
                  <button v-if="updState === 'installed' && autoRestartFailed" class="btn btn--primary set-action" @click="restartToUpdate">
                    <Icon name="refresh" :size="13" /> 重启完成更新
                  </button>
                  <button
                    v-else-if="updState === 'available'"
                    class="btn btn--primary set-action"
                    :disabled="updState !== 'available'"
                    @click="installUpdate"
                  >
                    <Icon name="download" :size="13" /> 下载并安装
                  </button>
                  <button v-else class="btn set-action" :disabled="updState === 'checking'" @click="checkUpdate">
                    <Icon name="refresh" :size="13" /> {{ updState === 'checking' ? '检查中…' : '检查更新' }}
                  </button>
                  <button class="btn set-action" @click="openReleasesPage">
                    <Icon name="external" :size="13" /> 前往下载页
                  </button>
                </div>
              </div>
            </div>
            <div class="set-desc upd-auto-hint">
              应用内更新经 Ed25519 签名校验，从 GitHub Releases 分发；安装后本地数据不受影响。
            </div>
          </template>

          <!-- 关于 -->
          <template v-else>
            <div class="about">
              <div class="about__logo"><Logo :size="56" /></div>
              <div class="about__name">Scrinova</div>
              <div class="about__ver">版本 {{ appVersion || '…' }}</div>
              <p class="about__desc">本地优先的桌面密码管理器：数据只存本机，Argon2id 派生密钥 + AES-256-GCM 层层加密，无账号、无云端、完全离线。</p>
              <div class="about__links">
                <button class="about__link" @click="openRepo">
                  <Icon name="external" :size="13" /> github.com/pooooohero/Scrinova
                </button>
                <span class="about__license">开源许可 · MIT</span>
              </div>
            </div>
          </template>

          <p class="form-error" v-if="error">
            <Icon name="alert" :size="14" /> {{ error }}
          </p>
        </div>
      </div>
    </div>
  </div>

  <!-- 修改主密码弹窗（表单弹窗：禁点遮罩关闭，只能 × / 取消 / 提交成功后关闭） -->
  <div class="modal-mask" v-if="pwOpen">
    <div class="modal-card pw-card">
      <div class="modal-card__head">
        <h3 class="modal-card__title">修改主密码</h3>
        <button class="icon-btn" @click="closePwModal">
          <Icon name="x" :size="16" />
        </button>
      </div>
      <div class="modal-card__body">
        <div class="field">
          <label class="field__label">当前密码</label>
          <input
            ref="pwOldInput"
            v-model="pwOld"
            type="password"
            class="field__input"
            placeholder="输入当前主密码"
            spellcheck="false"
          />
        </div>
        <div class="field">
          <label class="field__label">新密码（至少 8 位）</label>
          <input v-model="pwNew" type="password" class="field__input" placeholder="输入新主密码" spellcheck="false" />
          <div class="pw-meter" v-if="pwNew">
            <span class="pw-meter__bar">
              <span
                class="pw-meter__fill"
                :style="{ width: `${(pwNewStrength + 1) * 25}%`, background: pwNewStrengthColor }"
              />
            </span>
            <span class="pw-meter__label" :style="{ color: pwNewStrengthColor }">{{ pwNewStrengthLabel }}</span>
          </div>
        </div>
        <div class="field">
          <label class="field__label">确认新密码</label>
          <input
            v-model="pwConfirm"
            type="password"
            class="field__input"
            placeholder="再次输入新主密码"
            spellcheck="false"
            @keyup.enter="submitChangePw"
          />
        </div>
        <p class="form-error" v-if="pwError">
          <Icon name="alert" :size="14" /> {{ pwError }}
        </p>
      </div>
      <div class="modal-card__foot">
        <button class="btn" @click="closePwModal">取消</button>
        <button class="btn btn--primary" :disabled="pwBusy" @click="submitChangePw">
          {{ pwBusy ? '提交中…' : '确认更换' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-card {
  /* 比通用弹窗宽：左右分栏 + 表单两列排布 */
  width: 860px;
  /* 弹窗整体浅灰底，设置分组用白色卡片浮在上面（参考 WorkBuddy 设置页） */
  background: var(--rail-bg);
}

/* 头部压缩到与首页标题栏一致的节奏，避免标题下留一大条空白 */
.settings-card.modal-card .modal-card__head {
  padding: 12px 18px 0;
}

.save-hint {
  flex: 1;
  text-align: right;
  font-size: 11.5px;
  color: var(--ok);
  opacity: 0;
  transition: opacity 0.2s ease;
}

.save-hint.on {
  opacity: 1;
}

/* ---------- 开关（Apple 风格） ---------- */
.switch {
  flex: none;
  position: relative;
  width: 38px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 11px;
  background: var(--accent);
  cursor: pointer;
  transition: background 0.18s ease;
}

.switch.off {
  background: var(--hairline-strong);
}

.switch__knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  transition: transform 0.18s ease;
}

.switch:not(.off) .switch__knob {
  transform: translateX(16px);
}

.switch:hover {
  filter: brightness(1.05);
}

.settings-shell {
  display: flex;
  /* 固定高度：内容多少都不改变弹窗尺寸，避免切换分类时弹窗跳动；
     内容超出时由右侧面板内部滚动（配 scrollbar-gutter 防止滚动条出现/消失造成抖动）。
     允许收缩（shrink 1）：窗口太小被 modal-card 的 max-height 裁不动时，
     shell 跟着收缩，面板内部滚动兜底（配合 .settings-pane > * 的 flex-shrink:0） */
  flex: 0 1 auto;
  height: min(530px, 64vh);
  min-height: 0;
  margin-top: 8px;
  overflow: hidden;
}

.settings-nav {
  width: 168px;
  flex: none;
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--rail-bg);
}

.settings-nav__item {
  display: flex;
  align-items: center;
  gap: 9px;
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--label);
  text-align: left;
}

.settings-nav__item:hover {
  background: var(--row-hover);
}

.settings-nav__item.active {
  background: var(--accent-tint);
  color: var(--accent);
  font-weight: 600;
}

.settings-pane {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 14px 18px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* flex 列 + 滚动通坑：子元素禁用收缩，内容超出时溢出触发滚动条
   （否则子元素被压缩、scrollHeight 恒等于 clientHeight，永远无法滚动） */
.settings-pane > * {
  flex-shrink: 0;
}

.set-sec {
  font-size: 11px;
  font-weight: 600;
  color: var(--label-3);
  letter-spacing: 0.4px;
  margin: 2px 2px 0;
}

.set-card {
  border-radius: 12px;
  background: var(--card-bg);
  overflow: hidden;
}

.set-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
}

.set-row--column {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.set-row--actions {
  flex-wrap: wrap;
  gap: 8px;
}

.set-main {
  flex: 1;
  min-width: 0;
}

.set-name {
  font-size: 13px;
  font-weight: 600;
}

.set-desc {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--label-3);
  margin-top: 2px;
}

.set-desc.set-ok {
  color: var(--ok);
}

.set-desc.set-warn {
  color: var(--warn);
}

.set-action {
  height: 30px;
  padding: 0 12px;
  font-size: 12.5px;
}

.set-action--full {
  width: 100%;
}

.set-action--danger {
  color: var(--danger);
}

/* 本地滚动备份快照列表 */
.backup-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.backup-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--card-2-bg);
}

.backup-item__time {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.backup-item__size {
  font-size: 11.5px;
  opacity: 0.55;
  font-variant-numeric: tabular-nums;
}

.icon-btn--danger {
  color: var(--danger);
}

.set-grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  /* 两列的「标签在上、控件在下」结构必须一致，否则会出现
     一列标签与输入框同行、另一列标签独占一行 → 看起来不对齐 */
  align-items: start;
}

.set-grid2 > div {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.set-check {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--label-2);
  cursor: pointer;
}

/* 包住输入框做相对定位，眼睛按钮绝对定位在框内右缘 */
.pw-wrap {
  position: relative;
  display: block;
}

.pw-toggle {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--label-3);
}

/* 输入框必须撑满容器：否则 input 保持固有宽度，
   绝对定位的眼睛按钮贴容器右缘 → 落在输入框外面 */
.pw-wrap .field__input {
  width: 100%;
  padding-right: 34px;
}

.code-inline {
  font-family: var(--font-mono);
  font-size: 11px;
  background: var(--badge-bg);
  border-radius: 4px;
  padding: 1px 5px;
}

.host-label {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.host-chip {
  font-size: 10.5px;
  font-weight: 600;
  border-radius: 6px;
  padding: 2px 8px;
  color: var(--label-2);
  background: var(--badge-bg);
  flex: none;
}

.host-chip.on {
  color: var(--ok);
  background: rgba(52, 199, 89, 0.14);
}

.about {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 26px 20px 8px;
  text-align: center;
}

.about__logo {
  display: flex;
  align-items: center;
  justify-content: center;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.08));
  margin-bottom: 6px;
}

.about__name {
  font-size: 16px;
  font-weight: 650;
}

.about__ver {
  font-size: 11.5px;
  color: var(--label-3);
}

.about__desc {
  font-size: 12px;
  line-height: 1.6;
  color: var(--label-2);
  margin-top: 6px;
  white-space: nowrap;
}

/* 行内按钮组（检查更新 / 前往下载） */
.about__ops {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* 软件更新页的版本号展示 */
.upd-ver {
  font-size: 12.5px;
  font-weight: 550;
  color: var(--label-2);
  font-family: var(--font-mono);
  flex: none;
}

/* 更新说明（Release Notes 折叠展示） */
.upd-notes {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--row-hover);
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--label-2);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 140px;
  overflow-y: auto;
  flex-shrink: 0;
}

/* 下载进度条 */
.upd-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.upd-progress__bar {
  flex: 1;
  height: 5px;
  border-radius: 3px;
  background: var(--row-hover);
  overflow: hidden;
}

.upd-progress__fill {
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
  transition: width 0.25s ease;
}

/* 安装阶段：无进度事件，满格脉冲示意 */
.upd-progress__fill--busy {
  animation: upd-busy 1.1s ease-in-out infinite;
}

@keyframes upd-busy {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

.upd-progress__pct {
  font-size: 11px;
  color: var(--label-2);
  font-variant-numeric: tabular-nums;
  min-width: 60px;
  text-align: right;
  flex: none;
}

.upd-auto-hint {
  margin: 10px 18px 0;
  font-size: 11px;
  color: var(--label-3);
}

/* 关于页：源仓库链接 + 许可证 */
.about__links {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
}

.about__link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--accent);
  background: none;
  border: none;
  cursor: pointer;
  padding: 4px 10px;
  border-radius: 6px;
}

.about__link:hover {
  background: var(--accent-tint);
}

.about__license {
  font-size: 11px;
  color: var(--label-3);
}

.about__new-text {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
}

/* 修改主密码弹窗：比通用弹窗窄，垂直表单 */
.pw-card {
  width: 440px;
}

/* 强度条跟随新密码输入框下方 */
.pw-meter {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 7px;
}

.pw-meter__bar {
  flex: 1;
  height: 3px;
  border-radius: 2px;
  background: var(--badge-bg);
  overflow: hidden;
}

.pw-meter__fill {
  display: block;
  height: 100%;
  border-radius: 2px;
  transition: width 0.2s;
}

.pw-meter__label {
  font-size: 11px;
  font-weight: 550;
}

.form-error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
}

/* 全局快捷键录入按钮（与输入框同形：等宽字体 + 居中，录制态高亮描边） */
.hotkey-rec {
  width: 150px;
  height: 30px;
  text-align: center;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12px;
  border: 1px solid var(--hairline-strong);
  border-radius: 8px;
  background: var(--input-bg);
  color: var(--label);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}

.hotkey-rec:hover {
  border-color: var(--accent);
}

.hotkey-rec.empty {
  color: var(--label-3);
}

.hotkey-rec.recording {
  border-color: var(--accent);
  background: var(--accent-tint);
  color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-tint);
}
</style>
