<!-- 站点图标：设置开启「联网抓取图标」且有地址时显示站点 favicon，否则回退首字母方块 -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { avatarColor } from '../api'
import { faviconFor, faviconVersion } from '../favicon'
import { store } from '../store'

const props = withDefaults(
  defineProps<{
    /** 首字母与配色的种子（一般传应用名） */
    seed: string
    /** 显示用的名称（取首字母） */
    title?: string
    /** 用于抓图标的主地址 */
    url?: string | null
    size?: number
  }>(),
  { title: '', url: null, size: 26 },
)

const src = ref<string | null>(null)

watch(
  () => [props.url, store.settings.favicon, props.seed, faviconVersion.value] as const,
  async () => {
    src.value = null
    if (!store.settings.favicon || !props.url) return
    const got = await faviconFor(props.url)
    src.value = got
  },
  { immediate: true },
)

const letter = computed(() => {
  const t = (props.title || props.seed || '?').trim()
  return (t.charAt(0) || '?').toUpperCase()
})

const box = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  borderRadius: `${Math.round(props.size * 0.3)}px`,
  background: src.value ? 'transparent' : avatarColor(props.seed || props.title || '?'),
}))

const letterSize = computed(() => `${Math.round(props.size * 0.46)}px`)
</script>

<template>
  <span class="kn-fav" :style="box">
    <img v-if="src" :src="src" alt="" />
    <span v-else class="kn-fav__letter" :style="{ fontSize: letterSize }">{{ letter }}</span>
  </span>
</template>

<style scoped>
.kn-fav {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: #fff;
  font-weight: 600;
  line-height: 1;
}

/* 抓取到的 favicon 在盒子内缩一档：部分站点图标顶满画布（如 GitHub），
   100% 填充会比首字母方块显得大一圈，80% 左右光学尺寸一致 */
.kn-fav img {
  width: 80%;
  height: 80%;
  object-fit: contain;
}

.kn-fav__letter {
  transform: translateY(0.5px);
}
</style>
