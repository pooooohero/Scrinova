<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api, normalizeUrl, tagColor, type AccountListItem } from '../api'
import { actions, store, visibleAccounts } from '../store'
import Favicon from './Favicon.vue'
import Icon from './Icon.vue'
import Logo from './Logo.vue'

const menuFor = ref<string | null>(null)
const confirmDelete = ref<string | null>(null)
let confirmTimer = 0
let fillTimer = 0

const scopeTitle = computed(() => {
  if (store.view === 'app' && store.selectedApp) return store.selectedApp
  if (store.view === 'tag' && store.selectedTag) return `#${store.selectedTag}`
  return '全部项目'
})

const scopeSub = computed(() => {
  if (store.view === 'app' && store.selectedApp) {
    const n = visibleAccounts.value.length
    return n > 1 ? `${n} 个账号` : '1 个账号'
  }
  return ''
})

/** 「全部项目」按是否开发账号分成两类；其余视图平铺 */
const sections = computed(() => {
  const list = visibleAccounts.value
  if (store.view !== 'all') return [{ key: 'all', title: '', items: list }]
  const normal = list.filter((a) => !a.dev)
  const dev = list.filter((a) => a.dev)
  const out: { key: string; title: string; items: AccountListItem[] }[] = []
  if (normal.length) out.push({ key: 'normal', title: '应用账号', items: normal })
  if (dev.length) out.push({ key: 'dev', title: '开发账号', items: dev })
  return out
})

/**
 * 作用域标识（视图 + 应用名 + 标签）。
 * 切换作用域 = 整表换血，若只按行 diff，旧行会因 .acct-row 自带的
 * background transition 被 TransitionGroup 滞留 ~120ms（等 transitionend），
 * 期间新旧两份行同屏导致列表高度先撑高再弹回——即切换应用时的抖动。
 * 把作用域编进 v-for key 后，切换时整个分组节点直接重挂载（瞬时替换，
 * 不走逐行 leave）；同一作用域内的拖拽重排 / 收藏置顶仍走 FLIP 动画。
 */
const scopeKey = computed(
  () => `${store.view}:${store.selectedApp ?? ''}:${store.selectedTag ?? ''}:`,
)

/** 应用作用域下主行显示账号（用户名），全局视图下显示应用名 */
const isAppScope = computed(() => store.view === 'app' && !!store.selectedApp)
function rowTitle(item: AccountListItem): string {
  if (isAppScope.value) return item.username || '（未填账号）'
  return item.title
}
function rowSub(item: AccountListItem): string {
  if (isAppScope.value) return item.tags.length ? item.tags.join(' · ') : item.title
  return item.username || '—'
}

function newAccount() {
  // 在「全部项目」下新增：应用名留空由用户填写；
  // 在某个应用下新增：默认沿用该应用名（同一应用的多个账号）
  const presetTitle = isAppScope.value ? (store.selectedApp ?? '') : ''
  store.accountEditor = {
    mode: 'new',
    account: {
      id: null,
      title: presetTitle,
      username: '',
      password: '',
      urls: [],
      totp: null,
      notes: '',
      custom_fields: [],
      tags: store.view === 'tag' && store.selectedTag ? [store.selectedTag] : [],
      dev: false,
      favorite: false,
      clone_src: null,
      pw_history: [],
      updated_at: null,
    },
  }
}

async function editAccount(item: AccountListItem) {
  menuFor.value = null
  try {
    const full = await api.getAccount(item.id)
    store.accountEditor = { mode: 'edit', account: full }
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '读取账号失败')
  }
}

async function clone(item: AccountListItem) {
  menuFor.value = null
  try {
    await actions.cloneAccount(item.id)
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '克隆失败')
  }
}

function askDelete(item: AccountListItem) {
  if (confirmDelete.value === item.id) {
    window.clearTimeout(confirmTimer)
    confirmDelete.value = null
    menuFor.value = null
    actions.deleteAccount(item.id).catch((e) =>
      actions.toast(typeof e === 'string' ? e : '删除失败'),
    )
  } else {
    confirmDelete.value = item.id
    window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => (confirmDelete.value = null), 2500)
  }
}

// ---------- 拖拽手动排序 ----------
// 列表顺序 = 收藏置顶 + 用户手动排列（accounts.sort_order 持久化），拖拽随时可用

const dragId = ref<string | null>(null)
const dragOverId = ref<string | null>(null)
/** 拖拽结束时刻：短暂抑制 click，防止松手瞬间误开详情 */
let dragEndAt = 0

/** 仅无搜索词时可拖（搜索过滤下拖拽语义混乱） */
const canDrag = computed(() => !store.searchText.trim())

function onRowClick(item: AccountListItem) {
  if (Date.now() - dragEndAt < 300) return
  actions.openAccount(item.id)
}

function onDragStart(e: DragEvent, item: AccountListItem) {
  dragId.value = item.id
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    // Firefox 需要 setData 才会启动拖拽
    e.dataTransfer.setData('text/plain', item.id)
  }
}

function onDragOver(e: DragEvent, item: AccountListItem) {
  if (!dragId.value || dragId.value === item.id) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  dragOverId.value = item.id
}

function onDrop(e: DragEvent, item: AccountListItem) {
  e.preventDefault()
  const from = dragId.value
  dragId.value = null
  dragOverId.value = null
  if (!from || from === item.id) return
  // 在全量列表上把拖拽项挪到目标位置，整体持久化
  const ids = store.accounts.map((a) => a.id)
  const fromIdx = ids.indexOf(from)
  const toIdx = ids.indexOf(item.id)
  if (fromIdx < 0 || toIdx < 0) return
  ids.splice(fromIdx, 1)
  ids.splice(toIdx, 0, from)
  actions.reorderAccounts(ids)
}

function onDragEnd() {
  dragId.value = null
  dragOverId.value = null
  dragEndAt = Date.now()
}

function onDocClick() {
  menuFor.value = null
  confirmDelete.value = null
}

async function openFirst(item: AccountListItem) {
  try {
    const full = await api.getAccount(item.id)
    const target = full.urls[0]?.url
    if (!target) {
      actions.toast('该账号没有地址')
      return
    }
    await openUrl(normalizeUrl(target))
    if (full.username) {
      await actions.copyPlain(full.username, '账号')
      if (full.password) {
        actions.toast('已打开网页并复制账号，8 秒后自动复制密码')
        window.clearTimeout(fillTimer)
        fillTimer = window.setTimeout(() => actions.copySecret(full.password, '密码'), 8000)
      }
    } else if (full.password) {
      await actions.copySecret(full.password, '密码')
    }
  } catch {
    actions.toast('无法打开链接')
  }
}

onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocClick))

// ---------- TOTP 剩秒徽章（设计规格：徽章显示当前周期剩余秒数，≤5s 转警示色） ----------
const nowSec = ref(Math.floor(Date.now() / 1000))
let totpTimer = 0
onMounted(() => {
  totpTimer = window.setInterval(() => {
    nowSec.value = Math.floor(Date.now() / 1000)
  }, 1000)
})
onBeforeUnmount(() => window.clearInterval(totpTimer))

function totpRemain(item: AccountListItem): number {
  const period = item.totp_period || 30
  return period - (nowSec.value % period)
}
</script>

<template>
  <div class="aclist">
    <header class="aclist__header">
      <h2 class="aclist__title t-page">{{ scopeTitle }}</h2>
      <span class="aclist__count t-sub" v-if="scopeSub">{{ scopeSub }}</span>
      <span class="aclist__count t-sub" v-else-if="visibleAccounts.length">
        {{ visibleAccounts.length }} 个账号
      </span>
      <div class="aclist__ops">
        <button class="aclist__op" title="新增账号" @click="newAccount()">
          <Icon name="plus" :size="15" />
        </button>
        <span class="aclist__op-divider"></span>
        <button class="aclist__op" title="导入分享" @click="store.shareImportOpen = true">
          <Icon name="share" :size="15" />
        </button>
      </div>
    </header>

    <div class="aclist__scroll" v-if="visibleAccounts.length" @click.self="actions.closeDetail()">
      <template v-for="sec in sections" :key="scopeKey + sec.key">
        <div class="aclist__sec-head" v-if="sec.title">
          {{ sec.title }}
          <span class="aclist__sec-count">{{ sec.items.length }}</span>
        </div>
        <!-- TransitionGroup：拖拽重排时对位移做 FLIP 动画 -->
        <TransitionGroup tag="div" name="row" class="aclist__sec">
          <div
            v-for="item in sec.items"
            :key="item.id"
            class="acct-row"
            :class="{
              'acct-row--open': store.detail?.id === item.id,
              'acct-row--dragging': dragId === item.id,
              'acct-row--drop-above': dragOverId === item.id && dragId !== item.id,
            }"
            :draggable="canDrag"
            @click="onRowClick(item)"
            @dragstart="onDragStart($event, item)"
            @dragover="onDragOver($event, item)"
            @drop="onDrop($event, item)"
            @dragend="onDragEnd"
          >
        <Favicon
          class="acct-row__ava"
          :seed="item.title"
          :title="item.title"
          :url="item.url_hint"
          :size="26"
        />
        <span class="acct-row__main">
          <span class="acct-row__name">
            <Icon class="acct-row__fav" name="star" :size="11" :filled="true" v-if="item.favorite" />
            {{ rowTitle(item) }}
          </span>
          <span class="acct-row__sub">{{ rowSub(item) }}</span>
        </span>
        <span class="acct-row__badges">
          <span class="tag-pill" v-for="t in item.tags.slice(0, 2)" :key="t" :style="{ '--tag-c': tagColor(t) }">{{ t }}</span>
          <span class="tag-pill tag-pill--more" v-if="item.tags.length > 2">+{{ item.tags.length - 2 }}</span>
          <span
            class="totp-badge"
            v-if="item.totp_enabled"
            :class="{ 'totp-badge--urgent': totpRemain(item) <= 5 }"
          >
            <Icon name="clock" :size="10" /> {{ totpRemain(item) }}s
          </span>
        </span>
        <span class="acct-row__ops" @click.stop>
          <button class="icon-btn" title="打开地址" @click="openFirst(item)">
            <Icon name="external" :size="13" />
          </button>
          <button class="icon-btn" title="更多" @click.stop="menuFor = menuFor === item.id ? null : item.id">
            <Icon name="more" :size="14" />
          </button>
        </span>

        <div class="acct-menu" v-if="menuFor === item.id" @click.stop>
          <button class="acct-menu__item" @click="editAccount(item)">
            <Icon name="pencil" :size="13" /> 编辑账号
          </button>
          <button class="acct-menu__item" @click="clone(item)">
            <Icon name="copy" :size="13" /> 克隆账号
          </button>
          <button
            class="acct-menu__item acct-menu__item--danger"
            :class="{ confirm: confirmDelete === item.id }"
            @click="askDelete(item)"
          >
            <Icon name="trash" :size="13" />
            {{ confirmDelete === item.id ? '确认删除？进回收站' : '删除账号' }}
          </button>
        </div>
      </div>
        </TransitionGroup>
      </template>

    </div>

    <div class="aclist__empty" v-else>
      <div class="aclist__empty-icon">
        <Logo :size="56" />
      </div>
      <h3>{{ store.searchText ? '没有匹配的账号' : '这里还没有账号' }}</h3>
      <p v-if="!store.searchText">添加第一个账号，同一应用可以添加多个账号</p>
      <button class="btn btn--primary" v-if="!store.searchText" @click="newAccount()">
        <Icon name="plus" :size="15" /> 新增账号
      </button>
    </div>
  </div>
</template>

<style scoped>
.aclist {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* 背景由 .list-area 统一提供（左上圆角卡片），保持透明避免盖住圆角 */
}

.aclist__header {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 16px 20px 10px;
}

.aclist__title {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.2px;
}

.aclist__count {
  font-size: 11px;
  color: var(--label-3);
}

.aclist__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 0 10px 20px;
}

.aclist__sec {
  display: flex;
  flex-direction: column;
}

.aclist__sec-head {
  position: sticky;
  top: 0;
  z-index: 5;
  padding: 12px 10px 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--label-2);
  background: var(--content-bg);
}

.aclist__sec-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 14px 12px 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.4px;
  color: var(--label-3);
}

.aclist__sec-count {
  font-weight: 500;
  color: var(--label-3);
  opacity: 0.75;
}

.acct-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 5px 10px;
  border-radius: 12px;
  transition: background 0.12s;
}

.acct-row:hover {
  background: var(--row-hover);
}

.acct-row--open {
  background: var(--accent-tint);
}

/* 手动排序拖拽反馈 */
.acct-row[draggable='true'] {
  cursor: grab;
}

.acct-row--dragging {
  opacity: 0.4;
}

.acct-row--drop-above {
  box-shadow: inset 0 2px 0 var(--accent);
}

/* 拖拽/增删后其它行的位移补间（FLIP） */
.row-move {
  transition: transform 0.22s ease;
}

.acct-row__ava {
  flex: none;
}

.acct-row__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.acct-row__name {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.acct-row__fav {
  color: var(--warn);
  flex: none;
}

.acct-row__sub {
  font-size: 11px;
  color: var(--label-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.acct-row__badges {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 40%;
  overflow: hidden;
}

/* 颜色（--tag-c 内联传入）与胶囊形状由全局 .tag-pill 配方统一定义，
   这里只管布局：尺寸、截断 */
.tag-pill {
  flex: none;
  font-size: 10.5px;
  padding: 1px 8px;
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tag-pill--more {
  color: var(--label-3);
  background: var(--badge-bg);
}

.totp-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  font-weight: 600;
  color: var(--ok);
  background: rgba(52, 199, 89, 0.12);
  border-radius: 999px;
  padding: 1px 7px;
}

/* 最后 5 秒转 danger 红（用户定稿：全局统一 danger，不用 warning 橙） */
.totp-badge--urgent {
  color: var(--danger);
  background: var(--danger-tint);
}

.acct-row__ops {
  display: none;
  align-items: center;
  gap: 2px;
  flex: none;
}

.acct-row:hover .acct-row__ops {
  display: inline-flex;
}

.acct-menu {
  position: absolute;
  top: calc(100% - 4px);
  right: 8px;
  z-index: 50;
  min-width: 200px;
  padding: 5px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.18);
  display: flex;
  flex-direction: column;
}

.acct-menu__item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
}

.acct-menu__item:hover {
  background: var(--accent-tint);
}

.acct-menu__item--danger {
  color: var(--danger);
}

.acct-menu__item--danger:hover {
  background: var(--danger-tint);
}

.acct-menu__item--danger.confirm {
  background: var(--danger);
  color: #fff;
}

.acct-add {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  align-self: flex-start;
  margin: 8px 6px 4px;
  padding: 7px 12px;
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--label-3);
  border: 1.5px dashed var(--hairline-strong);
}

/* 标题行右侧操作：分段控件（macOS 工具栏风格），与标题垂直居中对齐 */
.aclist__ops {
  margin-left: auto;
  align-self: center;
  display: flex;
  align-items: center;
  border: 1px solid var(--hairline);
  border-radius: 8px;
  background: var(--card-bg);
  overflow: hidden;
}

.aclist__op {
  width: 32px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--label-2);
  transition: background 0.15s, color 0.15s;
}

.aclist__op:hover {
  background: var(--accent-tint);
  color: var(--accent);
}

.aclist__op-divider {
  width: 1px;
  height: 16px;
  background: var(--hairline);
}

.acct-add:hover {
  background: var(--accent-tint);
  border-color: var(--accent);
  border-style: solid;
  color: var(--accent);
}

.aclist__empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--label-2);
}

.aclist__empty-icon {
  width: 64px;
  height: 64px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  color: var(--accent);
  margin-bottom: 4px;
}

.aclist__empty h3 {
  font-size: 15px;
  font-weight: 600;
  color: var(--label);
}

.aclist__empty p {
  font-size: 12.5px;
  color: var(--label-3);
  margin-bottom: 12px;
}
</style>
