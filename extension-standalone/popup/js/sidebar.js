// Scrinova 独立扩展 popup - 侧栏（复刻桌面 SideNav：搜索/全部项目/应用/标签/数据源状态/回收站/设置/折叠）

import * as vault from '../../core/vault.js'
import { store, emit } from './state.js'
import { h, icon, openCtxMenu, tagColorOf, copyText, confirmModal, promptModal, faviconTile } from './ui.js'
import { openSettingsModal } from './settings.js'
import { openFormModal } from './form.js'

/** 应用 / 标签聚合（应用键 = 账号 label，与列表过滤、重命名、表单预填同一语义）。
    排序对齐桌面 SideNav（store.allApps）：应用 = 收藏置顶 + 手动排序中的首次出现序，
    纯开发账号的应用整体置底（含一个应用账号即视为应用账号）；标签 = 数量降序。 */
function deriveAggregates() {
  const ordered = [...store.accounts].sort(
    (a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || (a.sort_order || 0) - (b.sort_order || 0),
  )
  const appMap = new Map()
  const devOnly = new Map()
  const tagMap = new Map()
  for (const a of ordered) {
    const app = a.label || '未命名'
    appMap.set(app, (appMap.get(app) || 0) + 1)
    devOnly.set(app, (devOnly.get(app) ?? true) && !!a.dev)
    for (const t of a.tags || []) tagMap.set(t, (tagMap.get(t) || 0) + 1)
  }
  const apps = [...appMap.entries()].map(([name, count]) => ({ name, count }))
  const tags = [...tagMap.entries()].map(([name, count]) => ({ name, count })).sort((x, y) => y.count - x.count)
  return {
    apps: [...apps.filter((x) => !devOnly.get(x.name)), ...apps.filter((x) => devOnly.get(x.name))],
    tags,
  }
}

/** 当前视图标题（list.js toolbar 用） */
export function currentViewLabel() {
  const v = store.view
  if (v.type === 'app') return v.name
  if (v.type === 'tag') return '#' + v.name
  if (v.type === 'trash') return '回收站'
  return '全部项目'
}

/** 应用行 favicon 地址：取该应用下第一个带 URL 的账号（应用行与列表行同一站点图标） */
function firstUrlForApp(appName) {
  const acc = store.accounts.find(
    (a) => (a.label || '未命名') === appName && a.urls && a.urls[0] && a.urls[0].url,
  )
  return acc ? acc.urls[0].url : null
}

/** 当前视图键（与行 dataset.view 同构） */
export function viewKey() {
  const v = store.view
  if (v.type === 'app') return 'app:' + v.name
  if (v.type === 'tag') return 'tag:' + v.name
  if (v.type === 'trash') return 'trash'
  return 'all'
}

/** 只同步侧栏选中态（不全量重建 DOM）：点击菜单零重绘 = 图标零闪烁、
    滚动零跳动。全量 renderSidebar 只留给聚合数据 / 折叠态变化。 */
export function syncSidebarSelection() {
  const key = viewKey()
  document.querySelectorAll('#sidenav .sn-row').forEach((el) => {
    el.classList.toggle('is-on', el.dataset.view === key)
  })
}

export function renderSidebar() {
  const nav = document.getElementById('sidenav')
  // 全量重建会重置滚动位置——切换菜单不跳顶（抖动修复之一）
  const prevScroll = nav.querySelector('.sn-scroll')?.scrollTop || 0
  nav.innerHTML = ''
  const collapsed = !!store.settings.sidebarCollapsed
  nav.classList.toggle('collapsed', collapsed)

  // 搜索框
  if (!collapsed) {
    const searchInput = h('input', {
      placeholder: '搜索',
      value: store.filterText,
      spellcheck: 'false',
      title: '过滤当前列表',
      oninput: (e) => {
        store.filterText = e.target.value
        emit('renderList')
      },
    })
    nav.appendChild(
      h('div', { class: 'sn-search' },
        icon('search', 13),
        searchInput,
        h('span', { class: 'kbd' }, '⌘F'),
      ),
    )
  } else {
    nav.appendChild(
      h('button', { class: 'sn-icon-btn', title: '搜索（Ctrl+F）', onclick: () => toggleCollapse() }, icon('search', 17)),
    )
  }

  // 顶部固定：全部项目
  const isAll = store.view.type === 'all'
  nav.appendChild(
    h('div', { class: 'sn-fixed' },
      h('button', {
        class: `sn-row ${isAll ? 'is-on' : ''}`,
        'data-view': 'all',
        title: collapsed ? '全部项目' : undefined,
        onclick: () => {
          if (store.view.type === 'all') return // 当前视图重复点击：不重绘防抖动
          store.view = { type: 'all' }
          syncSidebarSelection()
          emit('renderList')
        },
      },
        h('span', { class: 'sn-ico' }, icon('list', 15)),
        collapsed ? null : h('span', { class: 'sn-name' }, '全部项目'),
        collapsed ? null : h('span', { class: 'sn-count' }, String(store.accounts.length)),
      ),
    ),
  )

  // 滚动区：应用 / 标签
  const { apps, tags } = deriveAggregates()
  const scroll = h('div', { class: 'sn-scroll' })
  if (apps.length) {
    scroll.appendChild(h('div', { class: 'sn-sec' }, '应用'))
    for (const app of apps) {
      const isOn = store.view.type === 'app' && store.view.name === app.name
      scroll.appendChild(
        h('button', {
          class: `sn-row ${isOn ? 'is-on' : ''}`,
          'data-view': 'app:' + app.name,
          title: collapsed ? app.name : undefined,
          onclick: () => {
            if (isOn) return // 当前视图重复点击：不重绘防抖动
            store.view = { type: 'app', name: app.name }
            syncSidebarSelection()
            emit('renderList')
          },
          oncontextmenu: (e) => { e.preventDefault(); appMenu(e, app.name) },
        },
          faviconTile(app.name, firstUrlForApp(app.name), 20),
          collapsed ? null : h('span', { class: 'sn-name' }, app.name),
          collapsed ? null : h('span', { class: 'sn-count' }, String(app.count)),
        ),
      )
    }
  }
  if (tags.length && !collapsed) {
    const tagsClosed = !!store.settings.tagsCollapsed
    const sec = h('div', { class: `sn-sec clickable ${tagsClosed ? 'is-closed' : ''}` },
      h('span', { style: 'display:flex;align-items:center' }, '标签'),
      h('span', { class: 'caret', style: 'display:flex' }, icon('chevR', 11)),
      h('span', { class: 'sp' }),
      h('span', { class: 'n' }, String(tags.length)),
    )
    sec.addEventListener('click', async () => {
      store.settings.tagsCollapsed = !store.settings.tagsCollapsed
      await vault.setSettings({ tagsCollapsed: store.settings.tagsCollapsed })
      renderSidebar()
    })
    scroll.appendChild(sec)
  }
  if (tags.length && !store.settings.tagsCollapsed) {
    for (const t of tags) {
      const isOn = store.view.type === 'tag' && store.view.name === t.name
      scroll.appendChild(
        h('button', {
          class: `sn-row ${isOn ? 'is-on' : ''}`,
          'data-view': 'tag:' + t.name,
          title: collapsed ? '#' + t.name : undefined,
          onclick: () => {
            if (isOn) return // 当前视图重复点击：不重绘防抖动
            store.view = { type: 'tag', name: t.name }
            syncSidebarSelection()
            emit('renderList')
          },
          oncontextmenu: (e) => { e.preventDefault(); tagMenu(e, t.name) },
        },
          h('span', { class: 'sn-ico' }, h('i', { class: 'sn-tagbar', style: `background:${tagColorOf(t.name)}` })),
          collapsed ? null : h('span', { class: 'sn-name' }, t.name),
          collapsed ? null : h('span', { class: 'sn-count' }, String(t.count)),
        ),
      )
    }
  }
  if (!apps.length && !tags.length && !collapsed) {
    const hint = h('div', { class: 'empty-hint' }, '还没有账号', h('br'), '点「＋」新增，或从桌面端导入扩展包')
    scroll.appendChild(hint)
  }
  nav.appendChild(scroll)
  // 恢复滚动位置（重建前后同一容器高度一致，直接回写即可）
  const sc = nav.querySelector('.sn-scroll')
  if (sc && prevScroll) sc.scrollTop = prevScroll

  // 栏底：数据源状态 / 回收站 / 设置 / 折叠
  const bottom = h('div', { class: 'sn-bottom' })
  const syncRow = h('button', {
    class: 'sn-row',
    title: '本地保险库状态（点击打开设置）',
    onclick: () => openSettingsModal(),
  },
    h('span', { class: 'sn-ico' }, h('span', { class: 'sn-sync-dot idle' })),
    collapsed ? null : h('span', { class: 'sn-sync-text' }, '读取中…'),
  )
  bottom.appendChild(syncRow)

  bottom.appendChild(
    h('button', {
      class: `sn-row ${store.view.type === 'trash' ? 'is-on' : ''}`,
      'data-view': 'trash',
      title: collapsed ? '回收站' : undefined,
      onclick: () => {
        if (store.view.type === 'trash') return // 当前视图重复点击：不重绘防抖动
        store.view = { type: 'trash' }
        syncSidebarSelection()
        emit('renderList')
      },
    },
      h('span', { class: 'sn-ico' }, icon('trash', 15)),
      collapsed ? null : h('span', { class: 'sn-name' }, '回收站'),
      collapsed ? null : (store.trash.length ? h('span', { class: 'sn-count' }, String(store.trash.length)) : null),
    ),
  )
  bottom.appendChild(
    h('button', {
      class: 'sn-row',
      title: collapsed ? '设置' : undefined,
      onclick: () => openSettingsModal(),
    },
      h('span', { class: 'sn-ico' }, icon('gear', 15)),
      collapsed ? null : h('span', { class: 'sn-name' }, '设置'),
    ),
  )
  bottom.appendChild(
    h('button', {
      class: 'sn-row dim',
      title: collapsed ? '展开侧栏' : '折叠侧栏',
      onclick: () => toggleCollapse(),
    },
      h('span', { class: 'sn-ico' }, icon(collapsed ? 'panelOpen' : 'panelClose', 15)),
      collapsed ? null : h('span', { class: 'sn-name' }, collapsed ? '展开' : '折叠'),
    ),
  )
  nav.appendChild(bottom)

  updateStatusLine()
}

async function toggleCollapse() {
  store.settings.sidebarCollapsed = !store.settings.sidebarCollapsed
  await vault.setSettings({ sidebarCollapsed: store.settings.sidebarCollapsed })
  renderSidebar()
  emit('renderList')
}

// ---------- 状态行（本地保险库状态） ----------
export async function updateStatusLine() {
  const row = document.querySelector('.sn-bottom .sn-row')
  if (!row) return
  const dot = row.querySelector('.sn-sync-dot')
  const text = row.querySelector('.sn-sync-text')
  const unlocked = store.initialized && store.unlocked
  const cls = unlocked ? '' : 'idle'
  const label = unlocked ? '本地保险库 · 已解锁' : store.initialized ? '本地保险库 · 已锁定' : '本地保险库未创建'
  if (dot) dot.className = `sn-sync-dot ${cls}`
  if (text) text.textContent = label
}

// ---------- 右键菜单 ----------
function appMenu(e, name) {
  openCtxMenu(e.clientX, e.clientY, [
    { label: '新建该应用的账号', icon: 'plus', onClick: () => openFormModal(null, name) },
    { label: '复制应用名', icon: 'copy', onClick: () => copyText(name, '已复制应用名') },
    { divider: true },
    {
      label: '重命名应用', icon: 'pencil',
      onClick: async () => {
        const v = await promptModal({
          title: '重命名应用', label: '', value: name === '未命名' ? '' : name,
          placeholder: '例如：GitHub', confirmLabel: '重命名',
          message: '会同时修改该应用下所有账号的应用名称。',
        })
        if (v === null) return
        const list = store.accounts.filter((a) => (a.label || '未命名') === name)
        for (const a of list) { a.label = v; await vault.saveAccount(a) }
        if (store.view.type === 'app' && store.view.name === name) store.view = { type: 'app', name: v }
        emit('renderAll')
      },
    },
  ])
}

function tagMenu(e, name) {
  openCtxMenu(e.clientX, e.clientY, [
    { label: '筛选该标签', icon: 'tag', onClick: () => { store.view = { type: 'tag', name }; syncSidebarSelection(); emit('renderList') } },
    { label: '复制标签名', icon: 'copy', onClick: () => copyText(name, '已复制标签名') },
    { divider: true },
    {
      label: '重命名标签', icon: 'pencil',
      onClick: async () => {
        const v = await promptModal({ title: '重命名标签', label: '', value: name, placeholder: '例如：工作', confirmLabel: '重命名' })
        if (v === null || v === name) return
        const list = store.accounts.filter((a) => (a.tags || []).includes(name))
        for (const a of list) { a.tags = a.tags.map((t) => (t === name ? v : t)); await vault.saveAccount(a) }
        if (store.view.type === 'tag' && store.view.name === name) store.view = { type: 'tag', name: v }
        emit('renderAll')
      },
    },
    {
      label: '从所有账号移除该标签', icon: 'trash', danger: true,
      onClick: async () => {
        const ok = await confirmModal({
          title: '移除标签',
          message: `将从所有账号上移除标签「${name}」，账号本身不受影响。`,
          confirmLabel: '移除', danger: true,
        })
        if (!ok) return
        const list = store.accounts.filter((a) => (a.tags || []).includes(name))
        for (const a of list) { a.tags = (a.tags || []).filter((t) => t !== name); await vault.saveAccount(a) }
        if (store.view.type === 'tag' && store.view.name === name) store.view = { type: 'all' }
        emit('renderAll')
      },
    },
  ])
}
