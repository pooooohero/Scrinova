<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api, tagColor, type BackupStatus } from '../api'
import { actions, allApps, allTags, store } from '../store'
import { openContextMenu, type CtxItem } from '../ctxmenu'
import { openPrompt } from '../dialog'
import Favicon from './Favicon.vue'
import Icon from './Icon.vue'

const collapsed = computed(() => store.sidebarCollapsed)
const totalAccounts = computed(() => store.accounts.length)

// ---------- 右键菜单（应用行 / 标签行 / 空白区） ----------

function appMenu(e: MouseEvent, name: string) {
  const items: CtxItem[] = [
    { label: '新建该应用的账号', icon: 'plus', onClick: () => actions.newAccount({ app: name }) },
    { label: '复制应用名', icon: 'copy', onClick: () => actions.copyPlain(name, '应用名') },
    { divider: true },
    { label: '重命名应用', icon: 'pencil', onClick: () => renameApp(name) },
  ]
  openContextMenu(e, items)
}

function tagMenu(e: MouseEvent, tag: string) {
  const items: CtxItem[] = [
    { label: '筛选该标签', icon: 'tag', onClick: () => actions.selectTag(tag) },
    { label: '在此标签下新建账号', icon: 'plus', onClick: () => actions.newAccount({ tag }) },
    { label: '复制标签名', icon: 'copy', onClick: () => actions.copyPlain(`#${tag}`, '标签') },
    { divider: true },
    { label: '重命名标签', icon: 'pencil', onClick: () => renameTag(tag) },
    {
      label: '从所有账号移除该标签',
      icon: 'trash',
      danger: true,
      onClick: () => removeTag(tag),
    },
  ]
  openContextMenu(e, items)
}

function blankMenu(e: MouseEvent) {
  openContextMenu(e, [
    { label: '新建账号', icon: 'plus', onClick: () => actions.newAccount() },
    { label: '全局搜索', icon: 'search', hint: 'Ctrl+F', onClick: () => { store.paletteOpen = true } },
    { divider: true },
    {
      label: collapsed.value ? '展开侧栏' : '折叠侧栏',
      icon: collapsed.value ? 'panel-open' : 'panel-close',
      onClick: () => actions.toggleSidebar(),
    },
    { label: '本地备份', icon: 'download', onClick: () => backupNow() },
    { label: '打开设置', icon: 'settings', onClick: () => { store.settingsOpen = true } },
  ])
}

function renameApp(name: string) {
  openPrompt({
    title: '重命名应用',
    label: '应用名称',
    value: name === '未命名' ? '' : name,
    placeholder: '例如：GitHub',
    confirmLabel: '重命名',
    message: '会同时修改该应用下所有账号的应用名称。',
    onConfirm: async (v) => {
      try {
        await actions.renameApp(name, v)
      } catch (e) {
        actions.toast(typeof e === 'string' ? e : '重命名失败')
      }
    },
  })
}

function renameTag(tag: string) {
  openPrompt({
    title: '重命名标签',
    label: '标签名',
    value: tag,
    placeholder: '例如：工作',
    confirmLabel: '重命名',
    onConfirm: async (v) => {
      try {
        await actions.renameTag(tag, v)
      } catch (e) {
        actions.toast(typeof e === 'string' ? e : '重命名失败')
      }
    },
  })
}

function removeTag(tag: string) {
  openPrompt({
    title: '移除标签',
    confirmOnly: true,
    danger: true,
    confirmLabel: '移除',
    message: `将从所有账号上移除标签「${tag}」，账号本身不受影响。`,
    onConfirm: async () => {
      try {
        await actions.deleteTag(tag)
      } catch (e) {
        actions.toast(typeof e === 'string' ? e : '操作失败')
      }
    },
  })
}

async function backupNow() {
  try {
    await api.runLocalBackup()
    actions.toast('本地备份完成')
    void refreshBackup()
  } catch (e) {
    actions.toast(typeof e === 'string' ? `备份失败：${e}` : '备份失败')
  }
}

// ---------- 同步 / 备份状态指示 ----------
const backup = ref<BackupStatus | null>(null)
const nowTick = ref(Date.now())

async function refreshBackup() {
  if (store.phase !== 'ready') return
  // 隐藏到托盘后不再轮询同步状态（没人看，还白占一次 IPC）
  if (store.windowHidden) return
  try {
    backup.value = await api.backupStatus()
  } catch {
    /* 锁定态等场景读不到，静默 */
  }
}

const statusLine = computed(() => {
  const b = backup.value
  if (!b) return null
  const fmt = (ms: number) => {
    if (!ms) return null
    const diff = Math.max(0, nowTick.value - ms)
    const min = Math.floor(diff / 60_000)
    if (min < 1) return '刚刚'
    if (min < 60) return `${min} 分钟前`
    const h = Math.floor(min / 60)
    if (h < 24) return `${h} 小时前`
    return `${Math.floor(h / 24)} 天前`
  }
  // 优先展示 WebDAV 同步；没配置或没同步过则展示本地备份
  const synced = fmt(b.last_sync_at)
  if (synced) return { dot: 'ok', text: `已同步 · ${synced}` }
  const backed = fmt(b.last_backup_at)
  if (backed) return { dot: 'ok', text: `本地备份 · ${backed}` }
  return { dot: 'idle', text: '尚未同步或备份' }
})

let backupTimer: number | undefined
onMounted(() => {
  void refreshBackup()
  backupTimer = window.setInterval(() => {
    nowTick.value = Date.now()
    void refreshBackup()
  }, 60_000)
})
onBeforeUnmount(() => window.clearInterval(backupTimer))
</script>

<template>
  <nav class="sidenav" :class="{ collapsed }" @contextmenu.self.prevent="blankMenu($event)">
    <!-- 搜索框（列表内即时过滤） -->
    <div class="sidenav__search" v-if="!collapsed">
      <Icon name="search" :size="13" />
      <input
        v-model="store.searchText"
        placeholder="搜索"
        spellcheck="false"
        title="过滤当前列表；Ctrl+F 全局搜索"
      />
      <button
        class="sidenav__search-palette"
        title="全局搜索（Ctrl+F）"
        v-if="!store.searchText"
        @click="store.paletteOpen = true"
      >
        <span class="kbd kbd--mini">⌘F</span>
      </button>
    </div>
    <button v-else class="sidenav__icon-btn" title="搜索（Ctrl+F）" @click="store.paletteOpen = true">
      <Icon name="search" :size="17" />
    </button>

    <!-- 顶部固定菜单：不随账号列表滚动 -->
    <div class="sidenav__fixed">
      <!-- 全部项目 -->
      <button
        class="sidenav__row"
        :class="{ 'is-on': store.view === 'all' }"
        :title="collapsed ? '全部项目' : undefined"
        @click="actions.showAll()"
      >
        <span class="sidenav__ico"><Icon name="list" :size="15" /></span>
        <template v-if="!collapsed">
          <span class="sidenav__name">全部项目</span>
          <span class="sidenav__count">{{ totalAccounts }}</span>
        </template>
      </button>

      <!-- 私密保险库：需再次验证主密码，位于安全中心上方 -->
      <button
        class="sidenav__row"
        :class="{ 'is-on': store.view === 'private' }"
        :title="collapsed ? '私密保险库' : undefined"
        @click="actions.requestPrivate()"
      >
        <span class="sidenav__ico"><Icon name="vault" :size="15" /></span>
        <template v-if="!collapsed">
          <span class="sidenav__name">私密保险库</span>
          <span class="sidenav__count" v-if="store.privateUnlocked">{{ store.secrets.length }}</span>
          <span class="sidenav__count" v-else title="已锁定">🔒</span>
        </template>
      </button>

      <!-- 安全中心 -->
      <button
        class="sidenav__row"
        :class="{ 'is-on': store.view === 'security' }"
        :title="collapsed ? '安全中心' : undefined"
        @click="actions.showSecurity()"
      >
        <span class="sidenav__ico"><Icon name="shield" :size="15" /></span>
        <template v-if="!collapsed">
          <span class="sidenav__name">安全中心</span>
        </template>
      </button>
    </div>

    <div class="sidenav__scroll" @contextmenu.self.prevent="blankMenu($event)">
      <!-- 应用区：账号按应用名聚合，一个应用可含多个账号 -->
      <template v-if="allApps.length">
        <div class="sidenav__sec" v-if="!collapsed">应用</div>
        <button
          v-for="app in allApps"
          :key="app.name"
          class="sidenav__row"
          :class="{ 'is-on': store.view === 'app' && store.selectedApp === app.name }"
          :title="collapsed ? app.name : undefined"
          @click="actions.selectApp(app.name)"
          @contextmenu.prevent.stop="appMenu($event, app.name)"
        >
          <Favicon
            class="sidenav__app-ava"
            :seed="app.name"
            :title="app.name"
            :url="app.url_hint"
            :size="20"
          />
          <template v-if="!collapsed">
            <span class="sidenav__name">{{ app.name }}</span>
            <span class="sidenav__count">{{ app.count }}</span>
          </template>
        </button>
      </template>

      <!-- 标签区：可折叠（状态记在 localStorage） -->
      <template v-if="allTags.length">
        <button
          v-if="!collapsed"
          type="button"
          class="sidenav__sec sidenav__sec--toggle"
          :title="store.tagsCollapsed ? '展开标签' : '收起标签'"
          @click="actions.toggleTags()"
        >
          <span class="sidenav__sec-label">标签</span>
          <Icon
            class="sidenav__sec-caret"
            :class="{ 'is-closed': store.tagsCollapsed }"
            name="chevron"
            :size="11"
          />
          <span class="sidenav__sec-spacer"></span>
          <span class="sidenav__sec-count">{{ allTags.length }}</span>
        </button>
        <template v-if="!store.tagsCollapsed">
          <button
            v-for="t in allTags"
            :key="t.name"
            class="sidenav__row"
            :class="{ 'is-on': store.view === 'tag' && store.selectedTag === t.name }"
            :title="collapsed ? `#${t.name}` : undefined"
            @click="actions.selectTag(t.name)"
            @contextmenu.prevent.stop="tagMenu($event, t.name)"
          >
            <span class="sidenav__ico"><i class="sidenav__tag-bar" :style="{ background: tagColor(t.name) }"></i></span>
            <template v-if="!collapsed">
              <span class="sidenav__name">{{ t.name }}</span>
              <span class="sidenav__count">{{ t.count }}</span>
            </template>
          </button>
        </template>
      </template>
    </div>

    <!-- 栏底：同步状态 / 回收站 / 设置 / 折叠 -->
    <div class="sidenav__bottom">
      <button
        v-if="statusLine"
        class="sidenav__row sidenav__sync"
        :title="`${statusLine.text}（点击打开设置）`"
        @click="store.settingsOpen = true"
      >
        <span class="sidenav__ico sidenav__sync-dot" :class="`is-${statusLine.dot}`"></span>
        <span v-if="!collapsed" class="sidenav__sync-text">{{ statusLine.text }}</span>
      </button>
      <button
        class="sidenav__row"
        :class="{ 'is-on': store.view === 'trash' }"
        :title="collapsed ? '回收站' : undefined"
        @click="actions.showTrash()"
      >
        <span class="sidenav__ico"><Icon name="trash" :size="15" /></span>
        <span v-if="!collapsed" class="sidenav__name">回收站</span>
      </button>
      <button
        class="sidenav__row"
        :class="{ 'is-on': store.settingsOpen }"
        :title="collapsed ? '设置' : undefined"
        @click="store.settingsOpen = true"
      >
        <span class="sidenav__ico"><Icon name="settings" :size="15" /></span>
        <span v-if="!collapsed" class="sidenav__name">设置</span>
      </button>
      <button
        class="sidenav__row sidenav__row--collapse"
        :title="collapsed ? '展开侧栏' : '折叠侧栏'"
        @click="actions.toggleSidebar()"
      >
        <span class="sidenav__ico"><Icon :name="collapsed ? 'panel-open' : 'panel-close'" :size="15" /></span>
        <span v-if="!collapsed" class="sidenav__name">折叠</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.sidenav {
  width: 224px;
  flex: none;
  display: flex;
  flex-direction: column;
  background: var(--rail-bg);
  padding: 10px 8px;
  transition: width 0.2s cubic-bezier(0.32, 0.72, 0.32, 1);
  overflow: hidden;
}

.sidenav.collapsed {
  width: 76px;
}

.sidenav__search {
  flex: none;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 9px;
  margin-bottom: 8px;
  border: 1px solid var(--input-border);
  border-radius: 8px;
  background: var(--input-bg);
  color: var(--label-3);
  transition: border-color 0.15s, box-shadow 0.15s;
}

.sidenav__search:focus-within {
  border-color: var(--input-focus);
  box-shadow: 0 0 0 3px var(--focus-ring);
}

.sidenav__search input {
  flex: 1;
  min-width: 0;
  /* 聚焦样式由外层 :focus-within 统一画，内层不再出现浏览器原生焦点框 */
  border: none;
  outline: none;
  background: transparent;
  font-size: 12px;
  color: var(--label);
}

/* 键盘聚焦时只让外层画一圈，内层不再叠一圈 */
.sidenav__search input:focus-visible {
  box-shadow: none;
}

.sidenav__search input::placeholder {
  color: var(--label-3);
}

.sidenav__search-palette {
  color: var(--label-3);
  display: inline-flex;
}

.kbd--mini {
  min-width: 22px;
  height: 15px;
  font-size: 9px;
}

.sidenav__icon-btn {
  flex: none;
  height: 32px;
  margin-bottom: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: var(--label-2);
}

.sidenav__icon-btn:hover {
  background: var(--row-hover);
  color: var(--label);
}

/* 顶部固定菜单：不滚动，与滚动区同样的行距 */
.sidenav__fixed {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.sidenav__scroll {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
}

/* flex 列 + 滚动通坑：子元素禁收缩，否则小窗口下被压缩、滚动条不出现 */
.sidenav__scroll > * {
  flex-shrink: 0;
}

.sidenav__sec {
  font-size: 11px;
  font-weight: 600;
  color: var(--label-3);
  letter-spacing: 0.4px;
  margin: 10px 8px 4px;
}

/* 可折叠的分区标题（标签）：文字与「应用」标题左对齐，箭头紧跟文字，数量靠右 */
.sidenav__sec--toggle {
  display: flex;
  align-items: center;
  gap: 3px;
  width: calc(100% - 16px);
  padding: 2px 0;
  background: none;
  border: none;
  text-align: left;
  cursor: pointer;
  border-radius: 4px;
  transition: color 0.15s;
}

.sidenav__sec--toggle:hover {
  color: var(--label-2);
}

.sidenav__sec-caret {
  flex: none;
  transform: rotate(90deg);
  transition: transform 0.15s ease;
  opacity: 0.85;
}

.sidenav__sec-caret.is-closed {
  transform: rotate(0deg);
}

.sidenav__sec-label {
  flex: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidenav__sec-spacer {
  flex: 1;
  min-width: 0;
}

.sidenav__sec-count {
  flex: none;
  font-weight: 500;
  color: var(--label-3);
  opacity: 0.75;
}

.sidenav__row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--label);
  text-align: left;
  flex: none;
}

.sidenav__row:hover {
  background: var(--row-hover);
}

.sidenav__row.is-on {
  background: var(--accent-tint);
  color: var(--accent);
  font-weight: 600;
}

.sidenav.collapsed .sidenav__row {
  justify-content: center;
  padding: 0;
}

.sidenav__ico {
  width: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--label-2);
  flex: none;
}

.sidenav__row.is-on .sidenav__ico {
  color: var(--accent);
}

/* 标签行与列表保持同一形态：3px 色条（原来是彩色 # 号） */
.sidenav__tag-bar {
  width: 3px;
  height: 11px;
  border-radius: 2px;
  background: var(--accent);
}

.sidenav__app-ava {
  flex: none;
}

.sidenav__ico--plus {
  color: var(--label-3);
}

.sidenav__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidenav__count {
  font-size: 11px;
  color: var(--label-3);
  flex: none;
}

.sidenav__row--add {
  color: var(--label-3);
  font-size: 12px;
}

.sidenav__row--add:hover {
  color: var(--accent);
}

.sidenav__row-ops {
  display: none;
  flex: none;
}

.sidenav__row:hover .sidenav__row-ops {
  display: inline-flex;
}

.sidenav__row-op {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: var(--label-3);
}

.sidenav__row-op:hover {
  background: var(--row-hover);
  color: var(--label);
}

.sidenav__menu {
  position: absolute;
  top: calc(100% - 2px);
  right: 4px;
  z-index: 80;
  min-width: 180px;
  padding: 5px;
  border-radius: 12px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.18);
  display: flex;
  flex-direction: column;
}

.sidenav__menu-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
}

.sidenav__menu-item:hover {
  background: var(--accent-tint);
}

.sidenav__menu-item--danger {
  color: var(--danger);
}

.sidenav__menu-item--danger:hover {
  background: var(--danger-tint);
}

.sidenav__menu-item--danger.confirm {
  background: var(--danger);
  color: #fff;
}

.sidenav__bottom {
  flex: none;
  margin-top: 6px;
  padding-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

/* 同步/备份状态行（栏底最上方） */
.sidenav__sync {
  cursor: pointer;
}

.sidenav__sync-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  display: inline-block;
}

.sidenav__sync-dot.is-ok {
  background: var(--ok, #0ca678);
}

.sidenav__sync-dot.is-idle {
  background: var(--label-4, #aeaeb2);
}

.sidenav__sync-text {
  font-size: 11px;
  color: var(--label-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sidenav__row--collapse {
  color: var(--label-3);
}
</style>
