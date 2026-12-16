<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api, normalizeUrl, formatDate, tagColor, type TotpNowResult } from '../api'
import { actions, store } from '../store'
import Favicon from './Favicon.vue'
import Icon from './Icon.vue'

const account = computed(() => store.detail)

const showPw = ref(false)
const showHistory = ref(false)
const busy = ref(false)
const confirmDel = ref(false)
const addingTag = ref(false)
const newTag = ref('')
let confirmTimer = 0
let fillTimer = 0

/** 顺序填充的时距：用户名粘贴后密码自动顶进剪贴板 */
const FILL_DELAY_MS = 8000

const totp = ref<TotpNowResult | null>(null)
const totpError = ref('')
let timer: number | undefined

const cloneTitle = computed(() => {
  if (!account.value?.clone_src) return null
  for (const item of store.accounts) {
    if (item.id === account.value.clone_src) return item.title
  }
  return null
})

async function tick() {
  if (!account.value?.id) return
  // 隐藏到托盘后不再每秒打 IPC 取码（取到也没人看，白解密一次）
  if (store.windowHidden) return
  try {
    totp.value = await api.totpNow(account.value.id)
    totpError.value = ''
  } catch (e) {
    totp.value = null
    totpError.value = typeof e === 'string' ? e : 'TOTP 不可用'
  }
}

function startTimer() {
  window.clearInterval(timer)
  totp.value = null
  totpError.value = ''
  // 没有 TOTP 的账号不必起 1 秒轮询：原来会每秒发起一次必然报错的 IPC
  if (!account.value?.totp) return
  tick()
  timer = window.setInterval(tick, 1000)
}

watch(
  () => account.value?.id,
  (id) => {
    showPw.value = false
    confirmDel.value = false
    addingTag.value = false
    window.clearTimeout(fillTimer)
    if (id) startTimer()
  },
  { immediate: true },
)

onBeforeUnmount(() => window.clearInterval(timer))

// 编辑账号时可能新增/移除 TOTP（id 不变），这里跟着重建轮询
watch(
  () => !!account.value?.totp,
  () => {
    if (account.value?.id) startTimer()
  },
)

const codeDisplay = computed(() => {
  const code = totp.value?.code ?? ''
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`
  return code
})

const RING_C = 2 * Math.PI * 9
const ringOffset = computed(() => {
  if (!totp.value || !account.value?.totp) return RING_C
  const period = account.value.totp.period
  return RING_C * (1 - totp.value.remaining / period)
})
const ringWarn = computed(() => (totp.value?.remaining ?? 30) <= 5)

function copyTotp() {
  if (totp.value?.code) actions.copyPlain(totp.value.code, '验证码')
}

/** 复制成功闪现 √：key 短暂置位 800ms 后复原（username/password/totp/url:<url>） */
const copiedKey = ref('')
let copiedTimer = 0
function copyWithFlash(key: string, fn: () => unknown) {
  Promise.resolve(fn())
    .then(() => {
      copiedKey.value = key
      window.clearTimeout(copiedTimer)
      copiedTimer = window.setTimeout(() => (copiedKey.value = ''), 800)
    })
    .catch(() => undefined)
}

async function openAddress(url: string) {
  try {
    await openUrl(normalizeUrl(url))
  } catch {
    actions.toast('无法打开链接')
  }
}

async function copyAddress(url: string) {
  await actions.copyPlain(url, '地址')
}

/**
 * V1「打开并填充」：打开网页后按登录顺序自动填剪贴板——
 * 先复制用户名（立即粘贴到账号框），短暂延迟后密码自动顶进剪贴板；
 * 无用户名则直接复制密码。延迟期内切换账号会取消待复制的密码。
 */
async function openAndFill(url?: string) {
  const target = url ?? account.value?.urls[0]?.url
  if (!target) {
    actions.toast('该账号没有地址')
    return
  }
  const username = account.value?.username
  const password = account.value?.password
  // 「打开并填充」交接：随机一次性 token 登记到 bridge 并拼到打开 URL
  // （?scrfill=…）——扩展只在页面 URL 带 token 时才经 Native Messaging 取
  // 该账号（独立版零常规探测；120s 内有效，填充后扩展会清掉地址栏标记）
  let openTarget = normalizeUrl(target)
  if (account.value?.id) {
    const token = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/-/g, '')
    api.setDesktopPendingFill(account.value.id, token).catch(() => {})
    // 令牌必须插在 hash 之前：SPA 地址（…/#/login）若把参数拼到末尾会落进
    // hash 段，location.search 读不到且会被前端路由重写掉，扩展识别不到交接
    const hi = openTarget.indexOf('#')
    const base = hi >= 0 ? openTarget.slice(0, hi) : openTarget
    const hashPart = hi >= 0 ? openTarget.slice(hi) : ''
    openTarget = base + (base.includes('?') ? '&' : '?') + 'scrfill=' + token + hashPart
  }
  try {
    await openUrl(openTarget)
  } catch {
    actions.toast('无法打开链接')
    return
  }
  if (username) {
    await actions.copyPlain(username, '账号')
    if (password) {
      actions.toast(`已打开网页并复制账号，${FILL_DELAY_MS / 1000} 秒后自动复制密码`)
      window.clearTimeout(fillTimer)
      fillTimer = window.setTimeout(() => {
        if (account.value?.password) actions.copySecret(account.value.password, '密码')
      }, FILL_DELAY_MS)
    }
  } else if (password) {
    await actions.copySecret(password, '密码')
  }
}

async function addTag() {
  const t = newTag.value.trim()
  if (!t || !account.value) return
  if (account.value.tags.includes(t)) {
    newTag.value = ''
    return
  }
  try {
    await actions.saveAccount({ ...account.value, tags: [...account.value.tags, t] })
    await actions.refreshDetail()
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '添加标签失败')
  }
  newTag.value = ''
  addingTag.value = false
}

async function removeTag(tag: string) {
  if (!account.value) return
  try {
    await actions.saveAccount({
      ...account.value,
      tags: account.value.tags.filter((t) => t !== tag),
    })
    await actions.refreshDetail()
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '移除标签失败')
  }
}

/**
 * 面板空白点击关闭：详情是覆盖式侧栏，列表的 click.self 够不到面板区域——
 * 点击面板自身的空白载体（面板体/滚动区/头部/卡片间隙）即关闭；
 * 按钮、文字、输入等内部元素不受影响。
 */
function blankClick(e: MouseEvent) {
  const t = e.target as HTMLElement
  if (
    t.classList.contains('detail') ||
    t.classList.contains('detail__scroll') ||
    t.classList.contains('detail__head') ||
    t.classList.contains('detail__card')
  ) {
    actions.closeDetail()
  }
}

function toggleFavorite() {
  if (!account.value || busy.value) return
  busy.value = true
  const copy = { ...account.value, favorite: !account.value.favorite }
  actions
    .saveAccount(copy)
    .then(() => actions.refreshDetail())
    .catch((e) => actions.toast(typeof e === 'string' ? e : '操作失败'))
    .finally(() => (busy.value = false))
}

function edit() {
  if (account.value) {
    store.accountEditor = { mode: 'edit', account: account.value }
  }
}

function share() {
  if (account.value) {
    store.shareAccount = account.value
  }
}

function remove() {
  if (!account.value?.id) return
  if (confirmDel.value) {
    window.clearTimeout(confirmTimer)
    confirmDel.value = false
    const id = account.value.id
    actions.deleteAccount(id).catch((e) => actions.toast(typeof e === 'string' ? e : '删除失败'))
  } else {
    confirmDel.value = true
    window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => (confirmDel.value = false), 2500)
  }
}

async function copyHistory(pw: string) {
  await actions.copySecret(pw, '历史密码')
}
</script>

<template>
  <transition name="slide">
    <aside class="detail" v-if="account" @click="blankClick">
      <header class="detail__head">
        <Favicon
          class="detail__head-icon"
          :seed="account.id ?? account.title"
          :title="account.title"
          :url="account.urls[0]?.url"
          :size="34"
        />
        <div class="detail__head-main">
          <h2 class="detail__title">{{ account.title }}</h2>
        </div>
        <div class="detail__head-actions">
          <button class="icon-btn" :class="{ 'icon-btn--fav': account.favorite }" title="收藏" @click="toggleFavorite">
            <Icon name="star" :size="16" :filled="account.favorite" />
          </button>
          <button class="icon-btn" title="关闭" @click="actions.closeDetail()">
            <Icon name="x" :size="16" />
          </button>
        </div>
      </header>

      <div class="detail__scroll">
        <!-- 凭证卡片 -->
        <section class="detail__card">
          <div class="card-row">
            <span class="card-row__label">账号</span>
            <span class="card-row__val">{{ account.username || '—' }}</span>
            <span class="card-row__ops">
              <button
                class="icon-btn"
                :class="{ 'icon-btn--copied': copiedKey === 'username' }"
                v-if="account.username"
                title="复制账号"
                @click="copyWithFlash('username', () => actions.copyPlain(account!.username, '账号'))"
              >
                <Icon :name="copiedKey === 'username' ? 'check' : 'copy'" :size="13" />
              </button>
            </span>
          </div>
          <div class="card-row">
            <span class="card-row__label">密码</span>
            <span class="card-row__val card-row__val--mono">
              {{ account.password ? (showPw ? account.password : '••••••••••') : '—' }}
            </span>
            <span class="card-row__ops">
              <button class="icon-btn" v-if="account.password" :title="showPw ? '隐藏密码' : '显示密码'" @click="showPw = !showPw">
                <Icon :name="showPw ? 'eye-off' : 'eye'" :size="13" />
              </button>
              <button
                class="icon-btn"
                :class="{ 'icon-btn--copied': copiedKey === 'password' }"
                v-if="account.password"
                title="复制密码"
                @click="copyWithFlash('password', () => actions.copySecret(account!.password, '密码'))"
              >
                <Icon :name="copiedKey === 'password' ? 'check' : 'copy'" :size="13" />
              </button>
            </span>
          </div>
          <div class="card-row" v-if="account.totp">
            <span class="card-row__label">验证码</span>
            <span class="card-row__val totp-line" :class="{ warn: ringWarn }">
              <svg width="24" height="24" viewBox="0 0 22 22" class="totp-ring">
                <circle cx="11" cy="11" r="9" fill="none" stroke="var(--hairline-strong)" stroke-width="2.5" />
                <circle
                  cx="11" cy="11" r="9" fill="none"
                  :stroke="ringWarn ? 'var(--danger)' : 'var(--accent)'"
                  stroke-width="2.5" stroke-linecap="round"
                  :stroke-dasharray="RING_C" :stroke-dashoffset="ringOffset"
                  transform="rotate(-90 11 11)"
                  :style="{ transition: 'stroke-dashoffset 1s linear' }"
                />
              </svg>
              <span class="totp-code">{{ totpError ? '— —' : codeDisplay }}</span>
              <span class="totp-sec">{{ totp?.remaining ?? '' }}</span>
            </span>
            <span class="card-row__ops">
              <button
                class="icon-btn"
                :class="{ 'icon-btn--copied': copiedKey === 'totp' }"
                title="复制验证码"
                @click="copyWithFlash('totp', copyTotp)"
              >
                <Icon :name="copiedKey === 'totp' ? 'check' : 'copy'" :size="13" />
              </button>
            </span>
          </div>
        </section>

        <!-- 地址卡片 -->
        <section class="detail__card" v-if="account.urls.length">
          <div class="card-row" v-for="u in account.urls" :key="u.label + u.url">
            <span class="card-row__label card-row__label--url">{{ u.label }}</span>
            <span class="card-row__val card-row__val--mono card-row__val--url" :title="u.url">{{ u.url }}</span>
            <span class="card-row__ops">
              <button class="icon-btn" title="打开并填充" @click="openAndFill(u.url)">
                <Icon name="external" :size="13" />
              </button>
              <button
                class="icon-btn"
                :class="{ 'icon-btn--copied': copiedKey === 'url:' + u.url }"
                title="复制地址"
                @click="copyWithFlash('url:' + u.url, () => copyAddress(u.url))"
              >
                <Icon :name="copiedKey === 'url:' + u.url ? 'check' : 'copy'" :size="13" />
              </button>
            </span>
          </div>
        </section>

        <!-- 标签行（所有账号通用：点标签移除，＋ 新增） -->
        <section class="detail__tags">
          <span class="detail__tags-label">标签</span>
          <span
            class="tag tag--box"
            v-for="t in account.tags"
            :key="t"
            :style="{ '--tag-c': tagColor(t) }"
            @click="removeTag(t)"
            title="点击移除"
          >
            <span class="tag__name">{{ t }}</span>
            <Icon name="x" :size="9" />
          </span>
          <button class="tag-add" v-if="!addingTag" @click="addingTag = true">＋</button>
          <input
            v-else
            v-model="newTag"
            class="tag-add-input"
            placeholder="回车确认"
            autofocus
            spellcheck="false"
            @keydown.enter="addTag"
            @keydown.escape="addingTag = false"
            @blur="addTag"
          />
        </section>

        <section class="detail__section" v-if="account.notes">
          <h3 class="detail__section-title"><Icon name="pencil" :size="13" /> 备注</h3>
          <p class="detail__notes">{{ account.notes }}</p>
        </section>

        <section class="detail__section" v-if="account.custom_fields.length">
          <h3 class="detail__section-title"><Icon name="layers" :size="13" /> 自定义字段</h3>
          <div class="kv" v-for="f in account.custom_fields" :key="f.k">
            <div class="kv__label">{{ f.k }}</div>
            <div class="kv__value-row">
              <span class="kv__value">{{ f.v }}</span>
              <button class="icon-btn" title="复制" @click="actions.copyPlain(f.v, f.k)">
                <Icon name="copy" :size="13" />
              </button>
            </div>
          </div>
        </section>

        <section class="detail__section" v-if="account.pw_history.length">
          <button class="detail__fold" @click="showHistory = !showHistory">
            <Icon name="clock" :size="13" /> 历史密码（{{ account.pw_history.length }}）
            <Icon name="chevron" :size="12" :class="{ fold: showHistory }" class="detail__fold-arrow" />
          </button>
          <div class="kv" v-for="(h, i) in account.pw_history" :key="i" v-show="showHistory">
            <div class="kv__label">{{ formatDate(h.changed_at) }}</div>
            <div class="kv__value-row">
              <span class="kv__value kv__value--mono">{{ h.password }}</span>
              <button class="icon-btn" title="复制" @click="copyHistory(h.password)">
                <Icon name="copy" :size="13" />
              </button>
            </div>
          </div>
        </section>
      </div>

      <footer class="detail__foot">
        <div class="detail__foot-actions">
          <button class="btn btn--primary" :disabled="!account.urls.length" @click="openAndFill()">
            <Icon name="external" :size="14" /> 打开并填充
          </button>
          <button class="btn" @click="edit">
            <Icon name="pencil" :size="14" /> 编辑
          </button>
          <button class="btn" @click="share">
            <Icon name="share" :size="14" /> 分享
          </button>
          <button class="btn btn--danger detail__del" :class="{ confirm: confirmDel }" @click="remove">
            <Icon name="trash" :size="14" />
            {{ confirmDel ? '确认？' : '删除' }}
          </button>
        </div>
        <p class="detail__meta" v-if="cloneTitle">克隆自「{{ cloneTitle }}」</p>
        <p class="detail__meta" v-if="account.updated_at">更新于 {{ formatDate(account.updated_at) }}</p>
      </footer>
    </aside>
  </transition>
</template>

<style scoped>
.detail {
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

.detail__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 16px 16px 14px 20px;
  border-bottom: 1px solid var(--hairline);
}

.detail__head-icon {
  flex: none;
}

.detail__head-main {
  flex: 1;
  min-width: 0;
}

/* 标题行高与左侧 34px 图标等高：flex-start 下图标/标题/按钮三者
   光学中线天然对齐（修复原先整块居中导致按钮比标题低的问题） */
.detail__title {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.2px;
  line-height: 34px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 头部操作按钮：与 34px 标题行居中（(34-28)/2 = 3px） */
.detail__head-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 3px;
}

/* 已收藏：实心星标用琥珀黄（与列表行内收藏星一致），hover 不回落成灰 */
.icon-btn.icon-btn--fav {
  color: var(--warn);
}

.icon-btn.icon-btn--fav:hover {
  color: var(--warn);
  opacity: 0.75;
}

.dev-badge {
  flex: none;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--accent);
  background: var(--accent-tint);
  border-radius: 6px;
  padding: 1px 6px;
}

.detail__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 14px 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* flex 列 + 滚动通坑：子元素禁收缩，否则小窗口下被压缩、滚动条不出现 */
.detail__scroll > * {
  flex-shrink: 0;
}

/* 内嵌卡片（一层边框、行间发丝线）；白底与详情面板同色，靠边框分层 */
.detail__card {
  border: 1px solid var(--hairline);
  border-radius: 12px;
  background: var(--card-bg);
  overflow: hidden;
}

.card-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  padding: 6px 12px;
}

.card-row + .card-row {
  border-top: 1px solid var(--hairline);
}

.card-row__label {
  width: 52px;
  flex: none;
  color: var(--label-2);
  font-size: 12px;
  font-weight: 500;
}

.card-row__label--url {
  font-size: 12px;
  font-weight: 500;
  color: var(--label-2);
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-row__val {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--label);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-row__val--mono {
  font-family: var(--font-mono);
  letter-spacing: 0.02em;
}

.card-row__val--url {
  font-size: 12px;
}

.card-row__ops {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s;
}

.card-row:hover .card-row__ops,
.card-row__ops:focus-within {
  opacity: 1;
}

/* 触摸/键盘场景始终可见；鼠标悬停时才浮现，减少视觉噪音 */
@media (hover: none) {
  .card-row__ops {
    opacity: 1;
  }
}

.totp-line {
  display: inline-flex;
  align-items: center;
  gap: 9px;
}

.totp-code {
  font-family: var(--font-mono);
  font-size: 19px;
  letter-spacing: 0.09em;
  font-variant-numeric: tabular-nums;
}

.totp-line.warn .totp-code {
  color: var(--danger);
}

.totp-sec {
  font-size: 10px;
  color: var(--label-3);
  font-variant-numeric: tabular-nums;
}

/* 标签行 */
.detail__tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.detail__tags-label {
  font-size: 11.5px;
  color: var(--label-3);
  margin-right: 2px;
}

.detail__tags .tag--box svg {
  opacity: 0;
  transition: opacity 0.15s;
}

.detail__tags .tag--box:hover svg {
  opacity: 0.6;
}

.tag-add {
  font-size: 11px;
  color: var(--label-3);
  padding: 2px 6px;
  border-radius: 6px;
  transition: background 0.15s, color 0.15s;
}

.tag-add:hover {
  color: var(--accent);
  background: var(--accent-tint);
}

.tag-add-input {
  width: 90px;
  height: 22px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--input-bg);
  font-size: 11px;
  padding: 0 7px;
  color: var(--label);
}

.detail__section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: 1px solid var(--hairline);
  padding-top: 12px;
}

.detail__section-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--label-2);
  letter-spacing: 0.3px;
}

.detail__notes {
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  color: var(--label);
}

.kv {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.kv__label {
  font-size: 11.5px;
  color: var(--label-3);
}

.kv__value-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.kv__value {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
  word-break: break-all;
}

.kv__value--mono {
  font-family: var(--font-mono);
  font-size: 13px;
}

.detail__fold {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--label-2);
  align-self: flex-start;
}

.detail__fold-arrow {
  transition: transform 0.18s;
}

.detail__fold-arrow.fold {
  transform: rotate(90deg);
}

.detail__foot {
  flex: none;
  border-top: 1px solid var(--hairline);
  padding: 12px 20px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.detail__foot-actions {
  display: flex;
  gap: 8px;
}

.detail__foot-actions .btn {
  flex: 1;
  /* 四按钮挤在 360px 里：禁换行 + 收紧内边距，防「打开并填充」折成两行 */
  white-space: nowrap;
  padding: 0 10px;
}

.detail__del {
  flex: none !important;
  padding: 0 12px;
}

.btn.confirm {
  background: var(--danger);
  border-color: transparent;
  color: #fff;
}

.detail__meta {
  font-size: 11px;
  color: var(--label-3);
}
</style>
