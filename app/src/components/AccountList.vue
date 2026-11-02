<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api, normalizeUrl, tagColor, type AccountListItem } from '../api'
import { actions, store, visibleAccounts } from '../store'
import { closeContextMenu, openContextMenu, refreshContextMenu, type CtxItem } from '../ctxmenu'
import Favicon from './Favicon.vue'
import Icon from './Icon.vue'
import Logo from './Logo.vue'

// 行操作全部收进右键菜单（不再有 hover 悬浮按钮）
let fillTimer = 0
let confirmDeleteId: string | null = null
let confirmTimer = 0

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
  // 在某个应用下新增：默认沿用该应用名（同一应用的多个账号）；
  // 在某个标签下新增：默认带上该标签
  actions.newAccount({
    app: isAppScope.value ? (store.selectedApp ?? '') : undefined,
    tag: store.view === 'tag' && store.selectedTag ? store.selectedTag : undefined,
  })
}

/** 列表空白处右键（新建 / 导入分享） */
function blankMenu(e: MouseEvent) {
  openContextMenu(e, [
    { label: '新建账号', icon: 'plus', onClick: () => newAccount() },
    { label: '导入分享', icon: 'share', onClick: () => { store.shareImportOpen = true } },
  ])
}

async function editAccount(item: AccountListItem) {
  try {
    const full = await api.getAccount(item.id)
    store.accountEditor = { mode: 'edit', account: full }
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '读取账号失败')
  }
}

async function clone(item: AccountListItem) {
  try {
    await actions.cloneAccount(item.id)
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '克隆失败')
  }
}

async function shareAccount(item: AccountListItem) {
  try {
    store.shareAccount = await api.getAccount(item.id)
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '读取账号失败')
  }
}

async function copyUsername(item: AccountListItem) {
  await actions.copyPlain(item.username, '账号')
}

async function copyPassword(item: AccountListItem) {
  try {
    const full = await api.getAccount(item.id)
    if (!full.password) {
      actions.toast('该账号没有密码')
      return
    }
    await actions.copySecret(full.password, '密码')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '复制失败')
  }
}

async function copyTotp(item: AccountListItem) {
  try {
    const r = await api.totpNow(item.id)
    await actions.copyPlain(r.code, '验证码')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '验证码不可用')
  }
}

async function toggleFavorite(item: AccountListItem) {
  try {
    const full = await api.getAccount(item.id)
    await actions.saveAccount({ ...full, favorite: !full.favorite })
    if (store.detail?.id === item.id) await actions.refreshDetail()
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '操作失败')
  }
}

/** 删除：右键菜单内两段式确认（第一次点变「确认删除？」，3 秒不点自动复位） */
function askDelete(item: AccountListItem) {
  if (confirmDeleteId === item.id) {
    window.clearTimeout(confirmTimer)
    confirmDeleteId = null
    actions
      .deleteAccount(item.id)
      .catch((e) => actions.toast(typeof e === 'string' ? e : '删除失败'))
    return
  }
  confirmDeleteId = item.id
  window.clearTimeout(confirmTimer)
  confirmTimer = window.setTimeout(() => {
    confirmDeleteId = null
    closeContextMenu()
  }, 3000)
  // 就地刷新成确认态，菜单不关、位置不动
  refreshContextMenu(rowMenu(item))
}

/** 账号行右键菜单项（顺序：常用操作 → 编辑类 → 危险操作） */
function rowMenu(item: AccountListItem): CtxItem[] {
  const confirming = confirmDeleteId === item.id
  const items: CtxItem[] = [
    { label: '打开地址', icon: 'external', onClick: () => openFirst(item) },
    {
      label: '复制账号',
      icon: 'copy',
      disabled: !item.username,
      onClick: () => copyUsername(item),
    },
    { label: '复制密码', icon: 'key', onClick: () => copyPassword(item) },
  ]
  if (item.totp_enabled) {
    items.push({ label: '复制验证码', icon: 'clock', onClick: () => copyTotp(item) })
  }
  items.push(
    { divider: true },
    { label: '编辑账号', icon: 'pencil', onClick: () => editAccount(item) },
    { label: '克隆账号', icon: 'layers', onClick: () => clone(item) },
    { label: '分享账号', icon: 'share', onClick: () => shareAccount(item) },
    {
      label: item.favorite ? '取消收藏' : '收藏',
      icon: 'star',
      onClick: () => toggleFavorite(item),
    },
    { divider: true },
    {
      label: confirming ? '确认删除？进回收站' : '删除账号',
      icon: 'trash',
      danger: true,
      onClick: () => askDelete(item),
    },
  )
  return items
}

function openRowMenu(e: MouseEvent, item: AccountListItem) {
  // 换了目标行 = 之前的确认态作废
  window.clearTimeout(confirmTimer)
  confirmDeleteId = null
  openContextMenu(e, rowMenu(item))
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
  confirmDeleteId = null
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
    // 没有任何 TOTP 账号时不必每秒重渲染整个列表；
    // 隐藏到托盘后同样停摆（否则后台每秒一次全表 VDOM 重建，内存只涨不落）
    if (store.windowHidden) return
    if (!store.accounts.some((a) => a.totp_enabled)) return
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
    <header class="aclist__header" @contextmenu.self.prevent="blankMenu($event)">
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

    <div
      class="aclist__scroll"
      v-if="visibleAccounts.length"
      @click.self="actions.closeDetail()"
      @contextmenu.self.prevent="blankMenu($event)"
    >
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
            @contextmenu.prevent="openRowMenu($event, item)"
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
          <span
            class="tag"
            v-for="t in item.tags.slice(0, 3)"
            :key="t"
            :style="{ '--tag-c': tagColor(t) }"
          >
            <span class="tag__name">{{ t }}</span>
          </span>
          <span class="tag-count" v-if="item.tags.length > 3">+{{ item.tags.length - 3 }}</span>
          <span
            class="totp-badge"
            v-if="item.totp_enabled"
            :class="{ 'totp-badge--urgent': totpRemain(item) <= 5 }"
          >
            <Icon name="clock" :size="10" /> {{ totpRemain(item) }}s
          </span>
        </span>
      </div>
        </TransitionGroup>
      </template>

    </div>

    <div class="aclist__empty" v-else @contextmenu.self.prevent="blankMenu($event)">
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
  gap: 9px;
  max-width: 46%;
  overflow: hidden;
}

/* 标签形态由全局 .tag 统一提供（3px 色条 + 灰字），这里只管行内尺寸 */
.acct-row__badges .tag {
  flex: none;
  font-size: 11px;
  max-width: 92px;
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

/* 行操作已全部收进右键菜单：行内不再有悬浮按钮 */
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
