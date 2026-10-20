<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { formatDate } from '../api'
import { actions, store } from '../store'
import { categoryVisual } from '../secrets'
import Icon from './Icon.vue'

const secret = computed(() => store.secretDetail)

/** 多行敏感值（PEM 等）的展开状态：按字段索引记录 */
const expanded = ref<Record<number, boolean>>({})
/** 明文显示中的敏感字段（按字段索引记录） */
const revealed = ref<Record<number, boolean>>({})
const busy = ref(false)
const confirmDel = ref(false)
let confirmTimer = 0

const visual = computed(() => categoryVisual(secret.value?.category ?? ''))

function isMulti(v: string): boolean {
  return v.includes('\n') || v.length > 60
}

watch(
  () => secret.value?.id,
  () => {
    expanded.value = {}
    revealed.value = {}
    confirmDel.value = false
    window.clearTimeout(confirmTimer)
  },
  { immediate: true },
)

async function toggleFavorite() {
  if (!secret.value || busy.value) return
  busy.value = true
  try {
    await actions.saveSecret({ ...secret.value, favorite: !secret.value.favorite })
    await actions.refreshSecret()
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '操作失败')
  } finally {
    busy.value = false
  }
}

function edit() {
  if (secret.value) {
    actions.openSecretEditor(secret.value, 'edit')
  }
}

function remove() {
  if (!secret.value?.id) return
  if (confirmDel.value) {
    window.clearTimeout(confirmTimer)
    confirmDel.value = false
    const id = secret.value.id
    actions.deleteSecret(id).catch((e) => actions.toast(typeof e === 'string' ? e : '删除失败'))
  } else {
    confirmDel.value = true
    window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => (confirmDel.value = false), 2500)
  }
}
</script>

<template>
  <transition name="slide">
    <aside class="sdetail" v-if="secret">
      <header class="sdetail__head">
        <span class="sdetail__ava" :style="{ background: visual.color }">{{ visual.glyph }}</span>
        <div class="sdetail__head-main">
          <h2 class="sdetail__title">{{ secret.title }}</h2>
          <div class="sdetail__head-meta">{{ secret.category || '通用机密' }}</div>
        </div>
        <div class="sdetail__head-actions">
          <button class="icon-btn" title="收藏" @click="toggleFavorite">
            <Icon name="star" :size="16" :filled="secret.favorite" />
          </button>
          <button class="icon-btn" title="关闭" @click="actions.closeSecret()">
            <Icon name="x" :size="16" />
          </button>
        </div>
      </header>

      <div class="sdetail__scroll">
        <section class="sdetail__card" v-if="secret.fields.length">
          <div
            class="srow"
            :class="{ 'srow--multi': isMulti(f.v) }"
            v-for="(f, i) in secret.fields"
            :key="i"
          >
            <span class="srow__label">
              {{ f.k }}
              <Icon class="srow__lock" name="lock" :size="9" v-if="f.secret" />
            </span>

            <!-- 多行值 -->
            <template v-if="isMulti(f.v)">
              <span
                class="srow__val srow__val--mono srow__val--block"
                :class="{ folded: !expanded[i] }"
              >{{ f.secret && !revealed[i] ? '••••••••••••••••' : f.v }}</span>
              <span class="srow__ops">
                <button
                  v-if="f.secret"
                  class="icon-btn"
                  :title="revealed[i] ? '隐藏' : '显示'"
                  @click="revealed[i] = !revealed[i]"
                >
                  <Icon :name="revealed[i] ? 'eye-off' : 'eye'" :size="13" />
                </button>
                <button
                  v-if="isMulti(f.v)"
                  class="icon-btn"
                  :title="expanded[i] ? '收起' : '展开'"
                  @click="expanded[i] = !expanded[i]"
                >
                  <Icon name="chevron" :size="13" :class="{ fold: expanded[i] }" class="srow__chev" />
                </button>
                <button class="icon-btn" :title="`复制${f.k}`" @click="f.secret ? actions.copySecret(f.v, f.k) : actions.copyPlain(f.v, f.k)">
                  <Icon name="copy" :size="13" />
                </button>
              </span>
            </template>

            <!-- 单行值 -->
            <template v-else>
              <span
                class="srow__val"
                :class="{ 'srow__val--mono': f.secret, 'srow__val--masked': f.secret && !revealed[i] }"
              >{{ f.secret && !revealed[i] ? '••••••••••' : f.v || '—' }}</span>
              <span class="srow__ops">
                <button
                  v-if="f.secret && f.v"
                  class="icon-btn"
                  :title="revealed[i] ? '隐藏' : '显示'"
                  @click="revealed[i] = !revealed[i]"
                >
                  <Icon :name="revealed[i] ? 'eye-off' : 'eye'" :size="13" />
                </button>
                <button
                  v-if="f.v"
                  class="icon-btn"
                  :title="`复制${f.k}`"
                  @click="f.secret ? actions.copySecret(f.v, f.k) : actions.copyPlain(f.v, f.k)"
                >
                  <Icon name="copy" :size="13" />
                </button>
              </span>
            </template>
          </div>
        </section>

        <section class="sdetail__section" v-if="secret.notes">
          <h3 class="sdetail__section-title"><Icon name="pencil" :size="13" /> 备注</h3>
          <p class="sdetail__notes">{{ secret.notes }}</p>
        </section>
      </div>

      <footer class="sdetail__foot">
        <div class="sdetail__foot-actions">
          <button class="btn" @click="edit">
            <Icon name="pencil" :size="14" /> 编辑
          </button>
          <button class="btn btn--danger sdetail__del" :class="{ confirm: confirmDel }" @click="remove">
            <Icon name="trash" :size="14" />
            {{ confirmDel ? '确认？' : '删除' }}
          </button>
        </div>
        <p class="sdetail__meta" v-if="secret.updated_at">更新于 {{ formatDate(secret.updated_at) }}</p>
      </footer>
    </aside>
  </transition>
</template>

<style scoped>
.sdetail {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 400px;
  max-width: 92%;
  display: flex;
  flex-direction: column;
  background: var(--card-bg);
  border-left: 1px solid var(--hairline);
  box-shadow: -12px 0 40px rgba(0, 0, 0, 0.12);
  z-index: 60;
}

.slide-enter-active {
  transition: transform 0.24s cubic-bezier(0.32, 0.72, 0.32, 1);
}

.slide-leave-active {
  transition: transform 0.22s cubic-bezier(0.32, 0.72, 0.32, 1);
}

.slide-enter-from,
.slide-leave-to {
  transform: translateX(100%);
}

.sdetail__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px 16px 14px 20px;
  border-bottom: 1px solid var(--hairline);
}

.sdetail__ava {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 17px;
  color: #fff;
}

.sdetail__head-main {
  flex: 1;
  min-width: 0;
}

/* 标题行高与左侧 38px 头像等高：图标/标题/按钮光学中线对齐 */
.sdetail__title {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.2px;
  line-height: 38px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sdetail__head-meta {
  font-size: 11.5px;
  color: var(--label-3);
  margin-top: 0;
}

/* 头部操作按钮：与 38px 头像行居中（(38-28)/2 = 5px） */
.sdetail__head-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 5px;
}

.sdetail__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 14px 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* flex 列 + 滚动通坑：子元素禁收缩，否则小窗口下被压缩、滚动条不出现 */
.sdetail__scroll > * {
  flex-shrink: 0;
}

.sdetail__card {
  border: 1px solid var(--hairline);
  border-radius: 12px;
  background: var(--card-bg);
  overflow: hidden;
}

.srow {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  padding: 6px 12px;
}

.srow + .srow {
  border-top: 1px solid var(--hairline);
}

.srow__label {
  width: 84px;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--label-2);
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.srow__lock {
  color: var(--accent);
  flex: none;
}

.srow__val {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--label);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.srow__val--mono {
  font-family: var(--font-mono);
  letter-spacing: 0.02em;
}

.srow__val--masked {
  letter-spacing: 2px;
  color: var(--label-2);
}

.srow--multi {
  align-items: flex-start;
  padding-top: 9px;
  padding-bottom: 9px;
}

.srow--multi .srow__label {
  margin-top: 2px;
}

.srow__val--block {
  display: block;
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.55;
  font-size: 11.5px;
  color: var(--label-2);
}

.srow__val--block.folded {
  max-height: 72px;
  overflow: hidden;
  mask-image: linear-gradient(to bottom, #000 60%, transparent);
  -webkit-mask-image: linear-gradient(to bottom, #000 60%, transparent);
}

.srow__ops {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s;
}

.srow:hover .srow__ops,
.srow__ops:focus-within {
  opacity: 1;
}

@media (hover: none) {
  .srow__ops {
    opacity: 1;
  }
}

.srow__chev {
  transition: transform 0.18s;
}

.srow__chev.fold {
  transform: rotate(90deg);
}

.sdetail__section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: 1px solid var(--hairline);
  padding-top: 12px;
}

.sdetail__section-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--label-2);
  letter-spacing: 0.3px;
}

.sdetail__notes {
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--label);
}

.sdetail__foot {
  flex: none;
  border-top: 1px solid var(--hairline);
  padding: 12px 20px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sdetail__foot-actions {
  display: flex;
  gap: 8px;
}

.sdetail__foot-actions .btn {
  flex: 1;
}

.sdetail__del {
  flex: none !important;
  padding: 0 12px;
}

.btn.confirm {
  background: var(--danger);
  border-color: transparent;
  color: #fff;
}

.sdetail__meta {
  font-size: 11px;
  color: var(--label-3);
}
</style>
