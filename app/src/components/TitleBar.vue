<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { actions, store } from '../store'
import {
  updCenter,
  updCheck,
  updDismiss,
  updDownload,
  updPct,
  updProgressText,
  updRestart,
} from '../updateCenter'
import { openContextMenu } from '../ctxmenu'
import Icon from './Icon.vue'
import Logo from './Logo.vue'

const win = getCurrentWindow()

const now = ref(Date.now())
let timer: number | undefined

// ---------- 标题栏空白处右键：应用级操作 ----------

function blankMenu(e: MouseEvent) {
  openContextMenu(e, [
    {
      label: '锁定保险库',
      icon: 'lock',
      disabled: store.phase !== 'ready',
      onClick: () => actions.lock().catch(() => undefined),
    },
    { divider: true },
    { label: '打开设置', icon: 'settings', onClick: () => { store.settingsOpen = true } },
    { label: '检查更新', icon: 'refresh', onClick: () => void updCheck('menu') },
    {
      label: '关于 Scrinova',
      icon: 'info',
      onClick: () => {
        store.settingsPane = 'about'
        store.settingsOpen = true
      },
    },
  ])
}

onMounted(() => {
  // 隐藏到托盘后没必要每秒刷新倒计时（后端会先发 app-hidden 再挂起 WebView）
  timer = window.setInterval(() => {
    if (store.windowHidden) return
    now.value = Date.now()
  }, 1000)
})
onBeforeUnmount(() => window.clearInterval(timer))

/** 距自动锁定剩余 mm:ss；null = 不自动锁定 */
const lockCountdown = computed(() => {
  if (store.phase !== 'ready') return null
  const minutes = store.settings.auto_lock_minutes
  if (minutes <= 0) return null
  const remain = Math.max(0, store.lastActivity + minutes * 60_000 - now.value)
  const m = Math.floor(remain / 60_000)
  const s = Math.floor((remain % 60_000) / 1000)
  return `${m}:${String(s).padStart(2, '0')}`
})
</script>

<template>
  <header class="titlebar" data-tauri-drag-region @contextmenu.self.prevent="blankMenu($event)">
    <div class="titlebar__title" data-tauri-drag-region>
      <span class="titlebar__logo" data-tauri-drag-region>
        <Logo :size="20" />
      </span>
      <span class="titlebar__name" data-tauri-drag-region>Scrinova</span>
      <span
        class="titlebar__lockpill"
        data-tauri-drag-region
        v-if="store.phase === 'ready' && lockCountdown"
      >
        <span class="lock-dot" />
        已解锁 · {{ lockCountdown }}
      </span>
      <button class="titlebar__upd" v-if="store.updFound" @click="updCenter.open = !updCenter.open">
        <span class="upd-dot" />
        新版本 {{ store.updFound }}
      </button>
    </div>

    <div class="titlebar__window">
      <button class="win-btn" title="最小化" @click="win.minimize()">
        <Icon name="win-min" :size="14" />
      </button>
      <button class="win-btn" title="最大化 / 还原" @click="win.toggleMaximize()">
        <Icon name="win-max" :size="12" />
      </button>
      <button class="win-btn win-btn--close" title="关闭" @click="win.close()">
        <Icon name="x" :size="14" />
      </button>
    </div>

    <!-- WorkBuddy 式更新卡片：发现新版本自动弹出 / 点胶囊收合；下载完成后停在「立即重启」 -->
    <div class="upd-card" v-if="updCenter.open">
      <div class="upd-card__head">
        <span class="upd-card__title">
          <template v-if="updCenter.state === 'ready'">更新就绪</template>
          <template v-else-if="updCenter.state === 'downloading' || updCenter.state === 'installing'">正在更新</template>
          <template v-else-if="updCenter.state === 'checking'">正在检查更新</template>
          <template v-else-if="updCenter.state === 'uptodate'">已是最新版本</template>
          <template v-else>发现新版本 {{ updCenter.version }}</template>
        </span>
        <button class="upd-card__x" title="收起" @click="updDismiss">
          <Icon name="x" :size="13" />
        </button>
      </div>

      <div class="upd-card__notes" v-if="updCenter.notes && updCenter.state === 'available'">{{ updCenter.notes }}</div>
      <div class="upd-card__err" v-if="updCenter.error && (updCenter.state === 'available' || updCenter.state === 'error')">{{ updCenter.error }}</div>

      <div
        class="upd-card__progress"
        v-if="updCenter.state === 'downloading' || updCenter.state === 'installing' || updCenter.state === 'ready'"
      >
        <div class="upd-card__bar">
          <div
            class="upd-card__fill"
            :class="{ 'upd-card__fill--busy': updCenter.state === 'installing' }"
            :style="{ width: updCenter.state === 'downloading' ? updPct + '%' : '100%' }"
          />
        </div>
        <span class="upd-card__pct">{{ updProgressText }}</span>
      </div>
      <div class="upd-card__state" v-else-if="updCenter.state === 'idle'">尚未检查</div>

      <div class="upd-card__ops" v-if="updCenter.state !== 'uptodate'">
        <template v-if="updCenter.state === 'available'">
          <button class="btn btn--primary" @click="updDownload">
            <Icon name="download" :size="13" /> 下载并安装
          </button>
          <button class="btn" @click="updDismiss">稍后</button>
        </template>
        <template v-else-if="updCenter.state === 'ready'">
          <button class="btn btn--primary" @click="updRestart">
            <Icon name="refresh" :size="13" /> 立即重启
          </button>
          <button class="btn" @click="updCenter.open = false">稍后</button>
        </template>
        <template v-else-if="updCenter.state === 'idle' || updCenter.state === 'error'">
          <button class="btn" @click="void updCheck('menu')">
            <Icon name="refresh" :size="13" /> 检查更新
          </button>
        </template>
      </div>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  position: relative;
  height: 40px;
  flex: none;
  display: flex;
  align-items: center;
  background: var(--rail-bg);
}

.titlebar__title {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 14px;
  flex: 1;
  min-width: 0;
}

.titlebar__logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.titlebar__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--label);
}

.titlebar__lockpill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 10px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--ok);
  font-variant-numeric: tabular-nums;
}

.lock-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  flex: none;
}

/* 可更新胶囊：琥珀色圆点 + 版本号，点击收合/展开更新卡片 */
.titlebar__upd {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 14%, transparent);
  flex: none;
}

.titlebar__upd:hover {
  background: color-mix(in srgb, var(--warn) 24%, transparent);
}

.upd-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warn);
  flex: none;
}

/* ---------- 更新卡片 ---------- */
.upd-card {
  position: absolute;
  top: 44px;
  right: 16px;
  width: 340px;
  z-index: 500;
  background: var(--card);
  border: 0.5px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.25);
}

.upd-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.upd-card__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--label);
}

.upd-card__x {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: var(--label-2);
}

.upd-card__x:hover {
  background: var(--row-hover);
  color: var(--label);
}

.upd-card__notes {
  margin-top: 8px;
  max-height: 150px;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.55;
  color: var(--label-2);
  white-space: pre-wrap;
  word-break: break-word;
}

.upd-card__err {
  margin-top: 8px;
  font-size: 12px;
  color: var(--warn);
}

.upd-card__state {
  margin-top: 8px;
  font-size: 12px;
  color: var(--label-2);
}

.upd-card__progress {
  margin-top: 10px;
}

.upd-card__bar {
  height: 6px;
  border-radius: 3px;
  background: var(--row-hover);
  overflow: hidden;
}

.upd-card__fill {
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
  transition: width 0.2s;
}

.upd-card__fill--busy {
  animation: upd-busy 1.1s ease-in-out infinite;
}

@keyframes upd-busy {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

.upd-card__pct {
  display: block;
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--label-2);
  font-variant-numeric: tabular-nums;
}

.upd-card__ops {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}

.titlebar__window {
  display: flex;
  align-items: stretch;
  align-self: stretch;
}

.win-btn {
  width: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: var(--label-2);
}

.win-btn:hover {
  background: var(--row-hover);
  color: var(--label);
}

.win-btn--close:hover {
  background: #e81123;
  color: #fff;
}
</style>
