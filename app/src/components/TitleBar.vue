<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { store } from '../store'
import Icon from './Icon.vue'
import Logo from './Logo.vue'

const win = getCurrentWindow()

const now = ref(Date.now())
let timer: number | undefined

onMounted(() => {
  timer = window.setInterval(() => (now.value = Date.now()), 1000)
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
  <header class="titlebar" data-tauri-drag-region>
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
  </header>
</template>

<style scoped>
.titlebar {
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
