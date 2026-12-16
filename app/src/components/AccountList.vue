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

interface Sec {
  key: string
  title: string
  /** 分组头色条颜色（.tag 形态，与行内徽章一致）；缺省用中性灰 */
  dot?: string
  /** 分组头是否显示计数（标签组不显示） */
  count?: boolean
  items: AccountListItem[]
}

/** 应用视图下「按标签分组」开关是否生效（仅应用视图有此形态） */
const appGrouped = computed(() => store.view === 'app' && !!store.selectedApp && store.appGroupByTag)

/**
 * 标签视图按应用分组是否生效：开关打开且当前标签下账号来自 ≥2 个不同应用
 * （与 appGrouped 同一个形态开关；单应用平铺，无组头意义）。
 */
const tagGroupedActive = computed(() => {
  if (store.view !== 'tag' || !store.selectedTag || !store.appGroupByTag) return false
  const apps = new Set(visibleAccounts.value.map((a) => a.title.trim() || '未命名'))
  return apps.size >= 2
})

/**
 * 列表分组。「全部项目」按开发账号分两类；
 * 应用视图在开关打开且出现 ≥2 个不同标签时按标签分组（账号归入第一个标签的组，
 * 无标签归「未分组」置底）；标签视图在开关打开且账号来自 ≥2 个应用时按应用分组；
 * 其余情况平铺单组。
 * 组间顺序 = 组内最靠前账号在现有排序（收藏置顶 + 手动排序）中的位置，不引入新的排序状态。
 */
const sections = computed<Sec[]>(() => {
  const list = visibleAccounts.value
  if (store.view === 'all') {
    const normal = list.filter((a) => !a.dev)
    const dev = list.filter((a) => a.dev)
    const out: Sec[] = []
    if (normal.length) out.push({ key: 'normal', title: '应用账号', dot: tagColor('应用账号'), count: true, items: normal })
    if (dev.length) out.push({ key: 'dev', title: '开发账号', dot: tagColor('开发账号'), count: true, items: dev })
    return out
  }
  if (store.view === 'tag' && tagGroupedActive.value) {
    // 按应用名分组（组头已标明应用，行内主行随之改显账号名）
    const buckets = new Map<string, AccountListItem[]>()
    for (const a of list) {
      const k = a.title.trim() || '未命名'
      const arr = buckets.get(k)
      if (arr) arr.push(a)
      else buckets.set(k, [a])
    }
    if (buckets.size >= 2) {
      const firstIdx = new Map<string, number>()
      list.forEach((a, i) => {
        const k = a.title.trim() || '未命名'
        if (!firstIdx.has(k)) firstIdx.set(k, i)
      })
      return [...buckets.keys()]
        .sort((x, y) => (firstIdx.get(x) ?? 0) - (firstIdx.get(y) ?? 0))
        .map((k) => ({ key: k, title: k, dot: tagColor(k), items: buckets.get(k)! }))
    }
  }
  if (appGrouped.value) {
    const buckets = new Map<string, AccountListItem[]>()
    for (const a of list) {
      const k = a.tags[0] ?? ''
      const arr = buckets.get(k)
      if (arr) arr.push(a)
      else buckets.set(k, [a])
    }
    if (buckets.size >= 2) {
      const firstIdx = new Map<string, number>()
      list.forEach((a, i) => {
        const k = a.tags[0] ?? ''
        if (!firstIdx.has(k)) firstIdx.set(k, i)
      })
      const tagKeys = [...buckets.keys()]
        .filter((k) => k !== '')
        .sort((x, y) => (firstIdx.get(x) ?? 0) - (firstIdx.get(y) ?? 0))
      const out: Sec[] = tagKeys.map((k) => ({
        key: k,
        title: k,
        dot: tagColor(k),
        items: buckets.get(k)!,
      }))
      const untagged = buckets.get('')
      if (untagged)
        out.push({ key: 'untagged', title: '未分组', dot: 'var(--label-3)', items: untagged })
      return out
    }
  }
  return [{ key: 'all', title: '', items: list }]
})

/**
 * 应用视图副标题 = 标签（色条 .tag 形态，与分组头/侧栏/详情统一）；
 * 分组模式下排除与组头重复的组标签。行结构统一两行制，
 * 右侧徽章区不再放标签（只留 TOTP）。非应用视图返回空（副标题用纯文本）。
 */
function subTags(item: AccountListItem, sec: Sec): string[] {
  if (!isAppScope.value) return []
  if (appGrouped.value && sec.key !== 'untagged' && item.tags[0] === sec.key)
    return item.tags.slice(1)
  return item.tags
}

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
function rowTitle(item: AccountListItem, sec: Sec): string {
  if (isAppScope.value) return item.username || '（未填账号）'
  // 标签视图按应用分组时，应用名已在组头，主行改显账号名（避免重复）
  if (store.view === 'tag' && sec.title) return item.username || '（未填账号）'
  return item.title
}
function rowSub(item: AccountListItem, sec: Sec): string {
  // 应用视图：副标题 = 非组标签灰字（· 分隔）；无标签时回退应用名——行结构
  // 统一两行制不再塌陷，应用名页头虽有但行内归属一眼可见（用户定稿 2026-12-15）
  if (isAppScope.value) {
    const tags = subTags(item, sec)
    return tags.length ? tags.join(' · ') : (item.title || '')
  }
  // 标签视图分组：组头已标标签，副标题回退应用名（保持两行制）
  if (store.view === 'tag' && sec.title) return item.title || ''
  return item.username || '—'
}

/** 行内右侧标签：标签视图下当前选中标签已在页头标明，行内不再重复 */
function badgeTags(item: AccountListItem): string[] {
  if (store.view === 'tag' && store.selectedTag)
    return item.tags.filter((t) => t !== store.selectedTag)
  return item.tags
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
// 列表顺序 = 收藏置顶 + 用户手动排列（accounts.sort_order 持久化），拖拽随时可用。
// 标签分组模式下只允许组内拖拽（分组由标签派生，跨组拖拽改变不了组归属，直接忽略）。

const dragItem = ref<AccountListItem | null>(null)
const dragOverId = ref<string | null>(null)
/** 拖拽结束时刻：短暂抑制 click，防止松手瞬间误开详情 */
let dragEndAt = 0

/** 仅无搜索词时可拖（搜索过滤下拖拽语义混乱） */
const canDrag = computed(() => !store.searchText.trim())

/** 行当前所属组 key（与 sections 实际分组状态一致）；未分组返回 null → 不限制。
 *  「全部项目」的固定分组不限制拖拽；应用/标签视图的开关分组只允许组内拖拽。 */
function groupKeyOf(item: AccountListItem): string | null {
  if (store.view !== 'app' && store.view !== 'tag') return null
  if (sections.value.length <= 1) return null
  for (const sec of sections.value) {
    if (sec.items.some((a) => a.id === item.id)) return sec.key
  }
  return null
}

function onRowClick(item: AccountListItem) {
  if (Date.now() - dragEndAt < 300) return
  actions.openAccount(item.id)
}

function onDragStart(e: DragEvent, item: AccountListItem) {
  dragItem.value = item
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    // Firefox 需要 setData 才会启动拖拽
    e.dataTransfer.setData('text/plain', item.id)
  }
}

function onDragOver(e: DragEvent, item: AccountListItem) {
  if (!dragItem.value || dragItem.value.id === item.id) return
  // 分组模式下跨组不给放置指示、松手也不生效
  if (groupKeyOf(dragItem.value) !== groupKeyOf(item)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  dragOverId.value = item.id
}

function onDrop(e: DragEvent, item: AccountListItem) {
  e.preventDefault()
  const from = dragItem.value
  dragItem.value = null
  dragOverId.value = null
  if (!from || from.id === item.id) return
  if (groupKeyOf(from) !== groupKeyOf(item)) return
  // 在全量列表上把拖拽项挪到目标位置，整体持久化
  const ids = store.accounts.map((a) => a.id)
  const fromIdx = ids.indexOf(from.id)
  const toIdx = ids.indexOf(item.id)
  if (fromIdx < 0 || toIdx < 0) return
  ids.splice(fromIdx, 1)
  ids.splice(toIdx, 0, from.id)
  actions.reorderAccounts(ids)
}

function onDragEnd() {
  dragItem.value = null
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
    // 「打开并填充」交接：随机一次性 token 登记到 bridge 并拼到打开 URL
    // （?scrfill=…）——扩展只在页面 URL 带 token 时才经 Native Messaging 取
    // 该账号（120s 内有效，填充后扩展会清掉地址栏标记）
    let openTarget = normalizeUrl(target)
    if (full.id) {
      const token = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/-/g, '')
      api.setDesktopPendingFill(full.id, token).catch(() => {})
      // 令牌必须插在 hash 之前：SPA 地址（…/#/login）若把参数拼到末尾会落进
      // hash 段，location.search 读不到且会被前端路由重写掉，扩展识别不到交接
      const hi = openTarget.indexOf('#')
      const base = hi >= 0 ? openTarget.slice(0, hi) : openTarget
      const hashPart = hi >= 0 ? openTarget.slice(hi) : ''
      openTarget = base + (base.includes('?') ? '&' : '?') + 'scrfill=' + token + hashPart
    }
    await openUrl(openTarget)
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
    <header
      class="aclist__header"
      @click.self="actions.closeDetail()"
      @contextmenu.self.prevent="blankMenu($event)"
    >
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
        <template v-if="store.view === 'app' || store.view === 'tag'">
          <span class="aclist__op-divider"></span>
          <button
            class="aclist__op"
            :class="{ 'aclist__op--active': store.appGroupByTag }"
            :title="store.view === 'app' ? '按标签分组' : '按应用分组'"
            @click="actions.toggleAppGroupByTag()"
          >
            <Icon name="list" :size="15" />
          </button>
        </template>
      </div>
    </header>

    <div
      class="aclist__scroll"
      v-if="visibleAccounts.length"
      @click.self="actions.closeDetail()"
      @contextmenu.self.prevent="blankMenu($event)"
    >
      <template v-for="sec in sections" :key="scopeKey + sec.key">
        <div
          class="aclist__sec-head"
          v-if="sec.title"
          @click.self="actions.closeDetail()"
        >
          <span class="tag" :style="{ '--tag-c': sec.dot ?? 'var(--label-3)' }">
            <span class="tag__name">{{ sec.title }}</span>
          </span>
          <span class="aclist__sec-count" v-if="sec.count">{{ sec.items.length }}</span>
        </div>
        <!-- TransitionGroup：拖拽重排时对位移做 FLIP 动画 -->
        <TransitionGroup tag="div" name="row" class="aclist__sec">
          <div
            v-for="item in sec.items"
            :key="item.id"
            class="acct-row"
            :class="{
              'acct-row--open': store.detail?.id === item.id,
              'acct-row--dragging': dragItem?.id === item.id,
              'acct-row--drop-above': dragOverId === item.id && dragItem?.id !== item.id,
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
            {{ rowTitle(item, sec) }}
          </span>
          <span class="acct-row__sub" v-if="rowSub(item, sec)">{{ rowSub(item, sec) }}</span>
        </span>
        <span class="acct-row__badges" v-if="store.view !== 'app' || item.totp_enabled">
          <template v-if="store.view !== 'app'">
            <!-- 全部项目：标签用色条形态（与侧栏/组头一致）；标签视图保持灰字（过滤当前标签后的其它标签） -->
            <span
              v-for="t in badgeTags(item).slice(0, 3)"
              :key="t"
              :class="store.view === 'all' ? 'tag' : 'acct-row__tagtxt'"
              :style="store.view === 'all' ? { '--tag-c': tagColor(t) } : undefined"
            >{{ t }}</span>
            <span class="tag-count" v-if="badgeTags(item).length > 3">
              +{{ badgeTags(item).length - 3 }}
            </span>
          </template>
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
  position: relative;
  flex: none;
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 16px 20px 10px;
}

/* 顶部渐隐遮罩：行滚入页头下沿时柔和淡出（层级低于 sticky 组头，pointer-events 穿透） */
.aclist__header::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 100%;
  height: 12px;
  background: linear-gradient(var(--content-bg), transparent);
  pointer-events: none;
  z-index: 4;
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

/* 组头：sticky 吸顶；组间靠加大留白区隔（用户定稿：不加 hairline 线） */
.aclist__sec-head {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 16px 12px 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.4px;
  color: var(--label-3);
  background: var(--content-bg);
}

.aclist__sec-head:first-child {
  padding-top: 4px;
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
  gap: 8px;
  max-width: 46%;
  overflow: hidden;
}

/* 标签视图：纯灰字元数据（全部项目视图改用下方色条形态），超宽截断 */
.acct-row__tagtxt {
  flex: none;
  max-width: 92px;
  font-size: 11px;
  color: var(--label-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 全部项目行内标签：色条形态与侧栏一致，按行内尺寸收紧 */
.acct-row__badges .tag {
  flex: none;
  max-width: 92px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.acct-row__badges .tag::before {
  height: 9px;
}

/* TOTP 徽章轻量化：常驻灰字（与元数据同层级），仅临近过期转红——状态只在异常时强调 */
.totp-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  color: var(--label-3);
  font-variant-numeric: tabular-nums;
  transition: color 0.3s;
}

/* 最后 5 秒转 danger 红（用户定稿：全局统一 danger，不用 warning 橙） */
.totp-badge--urgent {
  color: var(--danger);
  font-weight: 600;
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

/* 开关型按钮的激活态（如应用视图「按标签分组」） */
.aclist__op--active {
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
