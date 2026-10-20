<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'

const props = withDefaults(
  defineProps<{
    modelValue: string | number
    options: { value: string | number; label: string }[]
    disabled?: boolean
    block?: boolean
  }>(),
  { disabled: false, block: false },
)
const emit = defineEmits<{ 'update:modelValue': [string | number] }>()

const open = ref(false)
const root = ref<HTMLElement>()
const btn = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const menuStyle = ref<Record<string, string>>({})

const current = computed(() => props.options.find((o) => o.value === props.modelValue)?.label ?? '')

/**
 * 菜单挂到 body 上用 fixed 定位：
 * 否则在「设置」这类可滚动、且外层 overflow:hidden 的容器里，下拉会被裁掉一截。
 */
function place() {
  const b = btn.value
  if (!b) return
  const r = b.getBoundingClientRect()
  const width = Math.max(r.width, 92)
  const maxLeft = Math.max(8, window.innerWidth - width - 8)
  const left = Math.min(Math.max(8, r.right - width), maxLeft)
  const mh = menu.value?.offsetHeight ?? 0
  let top = r.bottom + 4
  // 下方空间不足 → 向上弹出
  if (mh && top + mh > window.innerHeight - 8) {
    top = Math.max(8, r.top - mh - 4)
  }
  menuStyle.value = {
    position: 'fixed',
    left: `${left}px`,
    top: `${top}px`,
    minWidth: `${width}px`,
  }
}

function toggle() {
  if (props.disabled) return
  open.value = !open.value
  if (open.value) {
    place()
    nextTick(place) // 菜单渲染后按真实高度决定是否向上翻
  }
}

function pick(v: string | number) {
  emit('update:modelValue', v)
  open.value = false
}

function onDocMouse(e: MouseEvent) {
  const t = e.target as Node
  if (root.value?.contains(t) || menu.value?.contains(t)) return
  open.value = false
}

function onReposition() {
  if (open.value) place()
}

onMounted(() => {
  document.addEventListener('mousedown', onDocMouse)
  // 捕获阶段监听：容器内部滚动也能把菜单跟着按钮走
  window.addEventListener('scroll', onReposition, true)
  window.addEventListener('resize', onReposition)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouse)
  window.removeEventListener('scroll', onReposition, true)
  window.removeEventListener('resize', onReposition)
})
</script>

<template>
  <div class="appsel" ref="root" :class="{ 'appsel--block': block }">
    <button
      ref="btn"
      type="button"
      class="appsel__btn"
      :class="{ open, off: disabled }"
      :disabled="disabled"
      @click="toggle"
    >
      <span class="appsel__label">{{ current }}</span>
      <Icon name="chevron" :size="13" class="appsel__chev" />
    </button>

    <Teleport to="body">
      <div v-if="open" ref="menu" class="appsel__menu" :style="menuStyle">
        <button
          v-for="o in options"
          :key="o.value"
          type="button"
          class="appsel__item"
          :class="{ on: o.value === modelValue }"
          @click="pick(o.value)"
        >
          <span class="appsel__item-label">{{ o.label }}</span>
          <Icon v-if="o.value === modelValue" name="check" :size="13" />
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.appsel {
  position: relative;
  flex: none;
}

.appsel--block {
  flex: 1;
  width: 100%;
}

.appsel--block .appsel__btn {
  width: 100%;
  height: 34px;
  min-width: 0;
}

.appsel__btn {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px 0 10px;
  border-radius: 8px;
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  font-size: 13px;
  color: var(--label);
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
  min-width: 92px;
}

.appsel__btn:hover:not(.off) {
  border-color: var(--hairline-strong);
}

.appsel__btn.open {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--focus-ring);
}

.appsel__btn.off {
  opacity: 0.5;
  cursor: not-allowed;
}

.appsel__label {
  flex: 1;
  text-align: left;
  white-space: nowrap;
}

.appsel__chev {
  color: var(--label-3);
  transform: rotate(90deg);
  transition: transform 0.15s;
  flex: none;
}

.appsel__btn.open .appsel__chev {
  transform: rotate(270deg);
}

.appsel__menu {
  /* position / top / left / min-width 由 place() 以内联样式给出（Teleport 到 body） */
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  border-radius: 12px;
  box-shadow: var(--modal-shadow);
  padding: 4px;
  z-index: 300;
  max-height: 232px;
  overflow-y: auto;
}

.appsel__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: none;
  font-size: 13px;
  color: var(--label);
  cursor: pointer;
  white-space: nowrap;
  font-family: inherit;
}

.appsel__item:hover {
  background: var(--row-hover);
}

.appsel__item.on {
  color: var(--accent);
  font-weight: 500;
}

.appsel__item-label {
  flex: 1;
  text-align: left;
}
</style>
