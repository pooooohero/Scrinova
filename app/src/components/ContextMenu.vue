<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { closeContextMenu, ctxMenu, type CtxItem } from '../ctxmenu'
import Icon from './Icon.vue'

const root = ref<HTMLElement | null>(null)
const box = reactive({ left: 0, top: 0 })
const active = ref(-1)

const items = computed(() => ctxMenu.items)
const selectable = computed(() =>
  items.value.map((it, i) => (it.divider || it.disabled ? -1 : i)).filter((i) => i >= 0),
)

/** 贴边翻转：右下角放不下就翻到点击点左侧 / 上方，永不溢出窗口 */
async function place() {
  await nextTick()
  const el = root.value
  if (!el) return
  const pad = 8
  const w = el.offsetWidth || 208
  const h = el.offsetHeight || 0
  let left = ctxMenu.x
  let top = ctxMenu.y
  if (left + w > window.innerWidth - pad) left = Math.max(pad, ctxMenu.x - w)
  if (top + h > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - h - pad)
  box.left = left
  box.top = top
}

function step(dir: number) {
  const list = selectable.value
  if (!list.length) return
  const cur = list.indexOf(active.value)
  const next = cur < 0 ? (dir > 0 ? 0 : list.length - 1) : (cur + dir + list.length) % list.length
  active.value = list[next]
}

async function run(item: CtxItem) {
  if (item.divider || item.disabled) return
  const fn = item.onClick
  closeContextMenu()
  if (fn) await fn()
}

/** Esc / ↑↓ / Enter：菜单打开时抢在全局快捷键之前处理 */
function onKey(e: KeyboardEvent) {
  if (!ctxMenu.open) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeContextMenu()
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    e.stopPropagation()
    step(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    e.stopPropagation()
    step(-1)
  } else if (e.key === 'Enter' && active.value >= 0) {
    e.preventDefault()
    e.stopPropagation()
    run(items.value[active.value])
  }
}

function onDocDown(e: MouseEvent) {
  if (!ctxMenu.open) return
  if (root.value && root.value.contains(e.target as Node)) return
  closeContextMenu()
}

const closeOnBlur = () => closeContextMenu()
const closeOnScroll = () => closeContextMenu()

watch(
  () => [ctxMenu.open, ctxMenu.x, ctxMenu.y, ctxMenu.items] as const,
  () => {
    if (!ctxMenu.open) return
    active.value = -1
    void place()
  },
)

onMounted(() => {
  window.addEventListener('keydown', onKey, true)
  document.addEventListener('mousedown', onDocDown, true)
  window.addEventListener('blur', closeOnBlur)
  window.addEventListener('resize', closeOnBlur)
  // 捕获阶段监听滚动：任何内层滚动容器滚动时菜单都跟着关（否则会「浮」在原位）
  window.addEventListener('scroll', closeOnScroll, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey, true)
  document.removeEventListener('mousedown', onDocDown, true)
  window.removeEventListener('blur', closeOnBlur)
  window.removeEventListener('resize', closeOnBlur)
  window.removeEventListener('scroll', closeOnScroll, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="ctxMenu.open"
      ref="root"
      class="ctxmenu"
      :style="{ left: `${box.left}px`, top: `${box.top}px` }"
      role="menu"
      @contextmenu.prevent
    >
      <template v-for="(it, i) in items" :key="i">
        <div v-if="it.divider" class="ctxmenu__sep"></div>
        <button
          v-else
          type="button"
          role="menuitem"
          class="ctxmenu__item"
          :class="{
            'is-danger': it.danger,
            'is-active': active === i,
            'is-disabled': it.disabled,
          }"
          :disabled="it.disabled"
          @mouseenter="active = it.disabled ? -1 : i"
          @click="run(it)"
        >
          <span class="ctxmenu__ico">
            <Icon v-if="it.icon" :name="it.icon" :size="13" />
          </span>
          <span class="ctxmenu__label">{{ it.label }}</span>
          <span class="ctxmenu__hint" v-if="it.hint">{{ it.hint }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.ctxmenu {
  position: fixed;
  z-index: 4000;
  min-width: 208px;
  max-width: 288px;
  padding: 5px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.06);
  display: flex;
  flex-direction: column;
  gap: 1px;
  transform-origin: top left;
  animation: ctx-in 0.09s ease-out;
}

@keyframes ctx-in {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.ctxmenu__item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--label);
  text-align: left;
  white-space: nowrap;
}

.ctxmenu__item.is-active {
  background: var(--accent-tint);
  color: var(--accent);
}

.ctxmenu__item.is-danger {
  color: var(--danger);
}

.ctxmenu__item.is-danger.is-active {
  background: var(--danger-tint);
}

.ctxmenu__item.is-disabled {
  color: var(--label-4, #aeaeb2);
  cursor: default;
}

.ctxmenu__ico {
  width: 14px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0.9;
}

.ctxmenu__label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ctxmenu__hint {
  flex: none;
  font-size: 11px;
  color: var(--label-3);
}

.ctxmenu__sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--hairline);
}
</style>
