<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, type SecurityItem, type SecurityReport } from '../api'
import { actions, store } from '../store'
import Icon from './Icon.vue'

const report = ref<SecurityReport | null>(null)
const busy = ref(false)
const error = ref('')

// HIBP 泄露检查
const hibpOn = computed(() => store.settings.hibp_enabled)
const hibpBusy = ref(false)
const hibpRan = ref(false)
const hibpHits = ref<[string, number][]>([])
const hibpError = ref('')

const hitTitle = (id: string) => store.accounts.find((a) => a.id === id)?.title ?? id

async function runHibp() {
  hibpBusy.value = true
  hibpError.value = ''
  try {
    hibpHits.value = await api.pwnedScanAll()
    hibpRan.value = true
  } catch (e) {
    hibpError.value = typeof e === 'string' ? e : '检查失败'
  } finally {
    hibpBusy.value = false
  }
}

const issueCount = computed(() => {
  if (!report.value) return 0
  const r = report.value
  return r.weak.length + r.reused.length + r.old.length + r.empty.length
})

const RING_C = 2 * Math.PI * 26
const ringOffset = computed(() => {
  if (!report.value) return RING_C
  return RING_C * (1 - report.value.score / 100)
})
const scoreColor = computed(() => {
  const s = report.value?.score ?? 0
  if (s >= 80) return 'var(--ok)'
  if (s >= 50) return 'var(--warn)'
  return 'var(--danger)'
})
const scoreLabel = computed(() => {
  const s = report.value?.score ?? 0
  if (s >= 80) return '良好'
  if (s >= 50) return '一般'
  return '风险较高'
})

async function load() {
  busy.value = true
  error.value = ''
  try {
    report.value = await api.securityReport()
  } catch (e) {
    error.value = typeof e === 'string' ? e : '体检失败'
  } finally {
    busy.value = false
  }
}

onMounted(load)

function open(item: SecurityItem) {
  actions.openAccount(item.account_id)
}

const sections = computed(() => {
  const r = report.value
  if (!r) return []
  return [
    { key: 'weak', title: '弱密码', icon: 'alert', items: r.weak, tone: 'danger' as const },
    { key: 'reused', title: '重复密码', icon: 'copy', items: r.reused, tone: 'warn' as const },
    { key: 'old', title: '长期未改', icon: 'clock', items: r.old, tone: 'warn' as const },
    { key: 'empty', title: '未设密码', icon: 'key', items: r.empty, tone: 'danger' as const },
  ].filter((s) => s.items.length > 0)
})
</script>

<template>
  <div class="sec">
    <header class="sec__header">
      <h2 class="sec__title">安全中心</h2>
      <button class="btn" :disabled="busy" @click="load">
        <Icon name="refresh" :size="13" /> {{ busy ? '体检中…' : '重新体检' }}
      </button>
    </header>

    <div class="sec__scroll" v-if="report">
      <div class="score">
        <svg class="score__ring" viewBox="0 0 60 60" width="60" height="60">
          <circle cx="30" cy="30" r="26" fill="none" stroke="var(--badge-bg)" stroke-width="5" />
          <circle
            cx="30"
            cy="30"
            r="26"
            fill="none"
            :stroke="scoreColor"
            stroke-width="5"
            stroke-linecap="round"
            :stroke-dasharray="RING_C"
            :stroke-dashoffset="ringOffset"
            transform="rotate(-90 30 30)"
          />
        </svg>
        <div class="score__main">
          <div class="score__num" :style="{ color: scoreColor }">{{ report.score }}<span class="score__unit">分</span></div>
          <div class="score__label">{{ scoreLabel }} · 共 {{ report.total }} 个账号 · {{ issueCount }} 项待处理</div>
        </div>
      </div>

      <p class="form-error" v-if="error">
        <Icon name="alert" :size="14" /> {{ error }}
      </p>

      <template v-for="s in sections" :key="s.key">
        <div class="sec__sec-title">
          <Icon :name="s.icon" :size="13" /> {{ s.title }}（{{ s.items.length }}）
        </div>
        <div class="sec__card">
          <button
            v-for="it in s.items"
            :key="it.account_id"
            class="sec-row"
            @click="open(it)"
          >
            <span class="sec-row__main">
              <span class="sec-row__name">
                <Icon class="sec-row__fav" name="star" :size="10" :filled="true" v-if="false" />
                {{ it.title }}
              </span>
              <span class="sec-row__sub">{{ it.username || '—' }}</span>
            </span>
            <span class="sec-row__detail" :class="`sec-row__detail--${s.tone}`">{{ it.detail }}</span>
            <Icon name="chevron" :size="13" class="sec-row__go" />
          </button>
        </div>
      </template>

      <div class="sec__all-ok" v-if="!sections.length">
        <div class="sec__ok-icon">
          <Icon name="shield" :size="26" />
        </div>
        <h3>全部通过</h3>
        <p>没有发现弱密码、重复密码或长期未改的账号</p>
      </div>

      <!-- HIBP 泄露检查 -->
      <div class="sec__sec-title">
        <Icon name="shield" :size="13" /> 泄露检查（HIBP）
      </div>
      <div class="sec__card">
        <template v-if="hibpOn">
          <div class="hibp">
            <div class="hibp__main">
              <div class="hibp__name">比对 HIBP 泄露库</div>
              <div class="hibp__desc">
                密码在本机算 SHA-1，仅前 5 位发送至 api.pwnedpasswords.com，本地比对完整哈希。
                {{ hibpRan ? `发现 ${hibpHits.length} 个账号的密码已泄露` : '尚未检查' }}
              </div>
            </div>
            <button class="btn" :disabled="hibpBusy" @click="runHibp">
              <Icon name="refresh" :size="13" /> {{ hibpBusy ? '检查中…' : hibpRan ? '重新检查' : '开始检查' }}
            </button>
          </div>
          <p class="hibp__error" v-if="hibpError">
            <Icon name="alert" :size="13" /> {{ hibpError }}
          </p>
          <button
            v-for="h in hibpHits"
            :key="h[0]"
            class="sec-row"
            @click="actions.openAccount(h[0])"
          >
            <span class="sec-row__main">
              <span class="sec-row__name">{{ hitTitle(h[0]) }}</span>
              <span class="sec-row__sub">已在泄露库中出现</span>
            </span>
            <span class="sec-row__detail sec-row__detail--danger">{{ h[1].toLocaleString() }} 次</span>
            <Icon name="chevron" :size="13" class="sec-row__go" />
          </button>
        </template>
        <div class="hibp hibp--off" v-else>
          <div class="hibp__main">
            <div class="hibp__name">未启用</div>
            <div class="hibp__desc">在「设置 → 安全」开启泄露检查后，可在此联网比对 HIBP 泄露库</div>
          </div>
          <button class="btn" @click="store.settingsOpen = true">去设置</button>
        </div>
      </div>
    </div>

    <div class="sec__scroll" v-else-if="!busy">
      <div class="sec__all-ok">
        <div class="sec__ok-icon">
          <Icon name="shield" :size="26" />
        </div>
        <h3>无法体检</h3>
        <p>{{ error || '请解锁保险库后重试' }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sec {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* 背景由 .list-area 统一提供（左上圆角卡片），保持透明避免盖住圆角 */
}

.sec__header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px 10px;
}

.sec__title {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.2px;
}

.sec__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 0 10px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* flex 列 + 滚动通坑：子元素禁收缩，否则小窗口下被压缩、滚动条不出现 */
.sec__scroll > * {
  flex-shrink: 0;
}

.score {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border: 1px solid var(--hairline);
  border-radius: 12px;
  background: var(--card-bg);
}

.score__ring {
  flex: none;
}

.score__num {
  font-size: 26px;
  font-weight: 650;
  line-height: 1;
}

.score__unit {
  font-size: 12px;
  font-weight: 400;
  color: var(--label-3);
  margin-left: 2px;
}

.score__label {
  font-size: 12px;
  color: var(--label-2);
  margin-top: 5px;
}

.sec__sec-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--label-3);
  letter-spacing: 0.4px;
  margin: 6px 2px 0;
}

.sec__card {
  border: 1px solid var(--hairline);
  border-radius: 12px;
  overflow: hidden;
  background: var(--card-bg);
}

.sec-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  text-align: left;
}

.sec-row + .sec-row {
  border-top: 1px solid var(--hairline);
}

.sec-row:hover {
  background: var(--row-hover);
}

.sec-row__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.sec-row__name {
  font-size: 13px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sec-row__sub {
  font-size: 11px;
  color: var(--label-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sec-row__detail {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  border-radius: 6px;
  padding: 2px 8px;
}

.sec-row__detail--danger {
  color: var(--danger);
  background: var(--danger-tint);
}

.sec-row__detail--warn {
  color: var(--warn);
  background: rgba(255, 149, 0, 0.12);
}

.sec-row__go {
  color: var(--label-3);
  flex: none;
}

.sec__all-ok {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--label-2);
  text-align: center;
}

.sec__ok-icon {
  width: 64px;
  height: 64px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--card-2-bg);
  color: var(--ok);
  margin-bottom: 4px;
}

.sec__all-ok h3 {
  font-size: 15px;
  font-weight: 600;
  color: var(--label);
}

.sec__all-ok p {
  font-size: 12.5px;
  color: var(--label-3);
}

/* HIBP 区块 */
.hibp {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
}

.hibp + .sec-row,
.hibp + .hibp__error {
  border-top: 1px solid var(--hairline);
}

.hibp--off {
  opacity: 0.85;
}

.hibp__main {
  flex: 1;
  min-width: 0;
}

.hibp__name {
  font-size: 13px;
  font-weight: 600;
}

.hibp__desc {
  font-size: 11.5px;
  color: var(--label-3);
  line-height: 1.5;
  margin-top: 2px;
}

.hibp__error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--danger);
  padding: 0 12px 10px;
}
</style>
