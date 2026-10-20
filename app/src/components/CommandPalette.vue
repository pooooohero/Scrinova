<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, type SearchHit, type SecretListItem } from '../api'
import { actions, store } from '../store'
import Icon from './Icon.vue'

type Row =
  | { kind: 'account'; id: string; title: string; sub: string; tags: string[]; totp: boolean; totpPeriod: number | null }
  | { kind: 'secret'; id: string; title: string; sub: string }
  | { kind: 'action-share'; title: string; sub: string }

const query = ref('')
const rows = ref<Row[]>([])
const activeIndex = ref(0)
const busy = ref(false)
let debounceTimer: number | undefined

/** 输入为 scrinova-share 载荷（用户直接把收到的 JSON 粘进面板） */
function isPayloadLike(q: string): boolean {
  const t = q.trim()
  return t.startsWith('{') && t.includes('scrinova-share')
}

/** 触发「导入分享」动作行的关键词 */
function isShareImportQuery(q: string): boolean {
  const t = q.trim().toLowerCase()
  return t === '导入分享' || t === '分享导入' || t === 'share' || t === '分享'
}

async function runSearch() {
  const q = query.value.trim()
  if (!q) {
    rows.value = []
    activeIndex.value = 0
    return
  }
  // 「导入分享」动作行：关键词命中，或直接粘贴了载荷 JSON
  const shareAction: Row | null =
    isShareImportQuery(q) || isPayloadLike(q)
      ? {
          kind: 'action-share',
          title: isPayloadLike(q) ? '导入粘贴的分享载荷' : '导入分享',
          sub: isPayloadLike(q) ? '检测到 scrinova-share 文本，回车载入' : '粘贴载荷 + 输入口令，存为新账号',
        }
      : null
  busy.value = true
  try {
    const hits: Row[] = (await api.search(q)).map((h: SearchHit) => ({
      kind: 'account' as const,
      id: h.account_id,
      title: h.title,
      sub: h.username,
      tags: h.tags,
      totp: h.totp_enabled,
      totpPeriod: h.totp_period,
    }))
    // 私密保险库已解锁时，机密条目并入结果（仅当前会话；门锁时完全不出现）
    if (store.privateUnlocked) {
      const nq = q.toLowerCase()
      for (const s of store.secrets) {
        if (
          s.title.toLowerCase().includes(nq) ||
          s.category.toLowerCase().includes(nq) ||
          s.subtitle.toLowerCase().includes(nq)
        ) {
          hits.push({
            kind: 'secret',
            id: s.id,
            title: s.title,
            sub: [s.category, s.subtitle].filter(Boolean).join(' · '),
          })
        }
      }
    }
    rows.value = shareAction ? [shareAction, ...hits] : hits
    activeIndex.value = 0
  } catch {
    rows.value = []
  } finally {
    busy.value = false
  }
}

watch(query, () => {
  window.clearTimeout(debounceTimer)
  debounceTimer = window.setTimeout(runSearch, 150)
})

function move(delta: number) {
  if (!rows.value.length) return
  activeIndex.value = (activeIndex.value + delta + rows.value.length) % rows.value.length
}

async function pick(row?: Row) {
  const target = row ?? rows.value[activeIndex.value]
  if (!target) return
  store.paletteOpen = false
  if (target.kind === 'action-share') {
    store.shareImportPayload = isPayloadLike(query.value) ? query.value.trim() : ''
    store.shareImportOpen = true
  } else if (target.kind === 'secret') {
    actions.requestPrivate()
    await actions.openSecret(target.id)
  } else {
    await actions.openAccount(target.id)
  }
}

function rowKey(row: Row): string {
  if (row.kind === 'account') return 'a-' + row.id
  if (row.kind === 'secret') return 's-' + row.id
  return 'act-share'
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    move(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    move(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    pick()
  } else if (e.key === 'Escape') {
    store.paletteOpen = false
  }
}

const inputEl = ref<HTMLInputElement | null>(null)
// ---------- TOTP 剩秒徽章（与账号列表同一口径：剩秒显示，≤5s danger 红） ----------
const nowSec = ref(Math.floor(Date.now() / 1000))
let totpTimer = 0
onMounted(() => {
  inputEl.value?.focus()
  totpTimer = window.setInterval(() => {
    nowSec.value = Math.floor(Date.now() / 1000)
  }, 1000)
})
onBeforeUnmount(() => {
  window.clearTimeout(debounceTimer)
  window.clearInterval(totpTimer)
})

function totpRemain(row: Row): number {
  if (row.kind !== 'account') return 0
  const period = row.totpPeriod || 30
  return period - (nowSec.value % period)
}
</script>

<template>
  <div class="palette-mask" @click.self="store.paletteOpen = false">
    <div class="palette">
      <div class="palette__input-row">
        <Icon name="search" :size="17" />
        <input
          ref="inputEl"
          v-model="query"
          class="palette__input"
          placeholder="搜索应用、账号、地址、备注、标签…"
          spellcheck="false"
          @keydown="onKeydown"
        />
        <span class="kbd">Esc</span>
      </div>

      <div class="palette__results" v-if="rows.length">
        <button
          v-for="(row, i) in rows"
          :key="rowKey(row)"
          class="palette__item"
          :class="{ active: i === activeIndex }"
          @mousemove="activeIndex = i"
          @click="pick(row)"
        >
          <span class="palette__item-kind" v-if="row.kind === 'secret'">
            <Icon name="vault" :size="11" />
          </span>
          <span class="palette__item-kind" v-else-if="row.kind === 'action-share'">
            <Icon name="share" :size="11" />
          </span>
          <span class="palette__item-title">{{ row.title }}</span>
          <span class="palette__item-sub">{{ row.sub }}</span>
          <span class="palette__item-tag" v-for="t in row.kind === 'account' ? row.tags.slice(0, 2) : []" :key="t">{{ t }}</span>
          <span
            class="palette__item-totp"
            v-if="row.kind === 'account' && row.totp"
            :class="{ 'palette__item-totp--urgent': totpRemain(row) <= 5 }"
          >{{ totpRemain(row) }}s</span>
          <Icon name="corner-down" :size="14" class="palette__item-enter" />
        </button>
      </div>

      <div class="palette__empty" v-else-if="query.trim()">
        {{ busy ? '搜索中…' : '没有匹配的结果' }}
      </div>

      <div class="palette__foot" v-if="rows.length">
        <span><span class="kbd">↑</span> <span class="kbd">↓</span> 选择</span>
        <span><span class="kbd">Enter</span> 打开</span>
        <span class="palette__count">{{ rows.length }} 条结果</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.palette-mask {
  position: fixed;
  inset: 0;
  background: var(--modal-mask);
  backdrop-filter: blur(6px);
  z-index: 300;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 14vh;
}

.palette {
  width: 560px;
  max-width: calc(100vw - 60px);
  border-radius: 16px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: var(--modal-shadow);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  max-height: 60vh;
}

.palette__input-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--hairline);
  color: var(--label-3);
}

.palette__input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 15px;
  color: var(--label);
}

/* 面板打开即 autofocus 此输入框，全局 :focus-visible 光环贴着裸输入框
   会画出一个矩形框，视觉上多余——面板本身就是焦点容器，这里关闭 */
.palette__input:focus-visible {
  outline: none;
  box-shadow: none;
}

.palette__input::placeholder {
  color: var(--label-3);
}

.palette__results {
  overflow-y: auto;
  padding: 6px;
}




.palette__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 13px;
  text-align: left;
}

.palette__item.active {
  background: var(--accent-tint);
}

.palette__item-kind {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--accent);
  background: var(--accent-tint);
}

.palette__item-title {
  font-weight: 550;
}

.palette__item-sub {
  color: var(--label-2);
  font-size: 12px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.palette__item-tag {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  color: var(--accent);
  background: var(--accent-tint);
  padding: 1px 6px;
  border-radius: 6px;
}

.palette__item-totp {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  color: var(--ok);
  background: rgba(52, 199, 89, 0.12);
  padding: 1px 6px;
  border-radius: 6px;
}

/* 最后 5 秒转 danger 红（全局统一 danger，不用 warning 橙） */
.palette__item-totp--urgent {
  color: var(--danger);
  background: var(--danger-tint);
}

.palette__item-enter {
  color: var(--label-3);
  opacity: 0;
}

.palette__item.active .palette__item-enter {
  opacity: 1;
}

.palette__empty {
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--label-3);
}

.palette__foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 16px;
  border-top: 1px solid var(--hairline);
  font-size: 11.5px;
  color: var(--label-3);
}

.palette__count {
  margin-left: auto;
}
</style>
