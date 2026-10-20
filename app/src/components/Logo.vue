<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ size?: number }>(), { size: 20 })

/** ≤24px 唯一补偿：环描边加粗到 1.6px、加深到 50%，几何与其余尺寸同构。 */
const small = computed(() => props.size <= 24)
</script>

<!-- Scrinova 标识：「密层」设计规范 v2（与 icons/generate.py 同一套主几何，
     300 栅格 → 24 viewBox）：环 230/300·18/300·41% → 白缝 9% →
     实心方 140/300 → 芯点 r20/300；底板/描边走 CSS 变量适配明暗主题。 -->
<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none">
    <!-- 底板：卡片底 + hairline 描边 -->
    <rect
      x="0.5" y="0.5" width="23" height="23" rx="5.4"
      fill="var(--card-bg)"
      stroke="var(--hairline)"
      stroke-width="1"
    />
    <!-- 主几何（≤24px 仅环加粗加深补偿） -->
    <rect
      :stroke-width="small ? 1.6 : 1.44"
      :stroke-opacity="small ? 0.5 : 0.41"
      x="3.52" y="3.52" width="16.96" height="16.96" rx="4.48"
      stroke="var(--accent)"
    />
    <rect x="6.4" y="6.4" width="11.2" height="11.2" rx="3.2" fill="var(--accent)" />
    <circle cx="12" cy="12" r="1.6" fill="var(--card-bg)" />
  </svg>
</template>
