// Scrinova 独立扩展 popup - 主区渲染（toolbar + 列表 / 回收站）

import * as vault from '../../core/vault.js'
import { totpNow, isValidBase32 } from '../../core/totp.js'
import { store, emit, refreshAccounts } from './state.js'
import { h, icon, toast, copyText, confirmModal, openCtxMenu, faviconTile, tagColorOf } from './ui.js'
import { currentViewLabel } from './sidebar.js'
import { restoreMatchBar } from './matchbar.js'
import { openDetail } from './detail.js'
import { openFormModal } from './form.js'
import { openShareModal, openShareImportModal } from './share.js'

// ---------- TOTP 徽章统一刷新 ----------
const totpCells = new Set() // { el(badge), remEl, acc }
let ticker = 0

function startTicker() {
  if (ticker) return
  ticker = setInterval(() => tickTotp(), 1000)
}

async function tickTotp() {
  if (!totpCells.size) return
  const now = Date.now()
  for (const cell of totpCells) {
    try {
      const { remaining } = await totpNow(cell.acc.totp.secret, cell.acc.totp, now)
      cell.remEl.textContent = `${remaining}s`
      cell.el.classList.toggle('totp-badge--urgent', remaining <= 5)
    } catch { /* 密钥非法时静默 */ }
  }
}

function buildTotpBadge(acc) {
  const remEl = h('span', { class: 'totp-rem' }, '')
  // 对齐桌面 totp-badge：剩秒小胶囊；点击复制验证码（扩展增强）
  const el = h('button', { class: 'totp-badge', title: '点击复制验证码' }, icon('clock', 10), remEl)
  el.addEventListener('click', async (e) => {
    e.stopPropagation()
    try {
      const { code } = await totpNow(acc.totp.secret, acc.totp)
      copyText(code, '已复制验证码')
    } catch { toast('验证码计算失败', 'error') }
  })
  totpCells.add({ el, remEl, acc })
  startTicker()
  return el
}

// 定期清理失联 cell（重绘后旧 DOM 节点不在文档里则剔除）
setInterval(() => {
  for (const cell of totpCells) {
    if (!cell.el.isConnected) totpCells.delete(cell)
  }
}, 5000)

// ---------- 视图过滤 ----------
function accountsForView() {
  const v = store.view
  let list = store.accounts
  if (v.type === 'app') list = list.filter((a) => (a.label || '未命名') === v.name)
  else if (v.type === 'tag') list = list.filter((a) => (a.tags || []).includes(v.name))
  const kw = store.filterText.trim().toLowerCase()
  if (kw) {
    list = list.filter((a) =>
      (a.label || '').toLowerCase().includes(kw) ||
      (a.username || '').toLowerCase().includes(kw) ||
      (a.urls || []).some((u) => (u.url || '').toLowerCase().includes(kw)) ||
      (a.tags || []).some((t) => t.toLowerCase().includes(kw)),
    )
  }
  // 收藏置顶 + 用户手动排列（sort_order 持久化），与桌面一致
  const sorted = [...list].sort(
    (a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || (a.sort_order || 0) - (b.sort_order || 0),
  )
  return sorted
}

// ---------- 主渲染 ----------
export function renderMain() {
  const main = document.getElementById('main')
  main.innerHTML = ''
  if (store.view.type === 'trash') renderTrashView(main)
  else renderListView(main)
}

function renderListView(main) {
  const isSub = store.view.type !== 'all'
  const list = accountsForView()
  const total = store.view.type === 'all' ? store.accounts.length : list.length

  const listEl = h('div', { class: 'list' })

  // 列表空白处右键（对齐桌面 AccountList：新建 / 导入分享）
  listEl.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.row')) return // 行有自己的菜单
    e.preventDefault()
    openCtxMenu(e.clientX, e.clientY, [
      { label: '新建账号', icon: 'plus', onClick: () => openFormModal(null) },
      { label: '导入分享', icon: 'share', onClick: () => openShareImportModal() },
    ])
  })

  if (!list.length && !store.filterText) {
    listEl.appendChild(
      h('div', { class: 'empty-hint' },
        isSub ? '该视图下还没有账号' : '还没有账号',
        h('br'),
        '点右上角「＋」新增，或在登录页提交时选择「保存」。',
      ),
    )
  }

  const isAppScope = store.view.type === 'app'
  const isTagScope = store.view.type === 'tag'

  /** 分组开关（与桌面 appGroupByTag 同语义，localStorage 记忆） */
  const groupOn = () => localStorage.getItem('scr.groupByTag') === '1'
  const toggleGroup = () => {
    localStorage.setItem('scr.groupByTag', groupOn() ? '0' : '1')
    emit('renderList')
  }

  /**
   * 分组规则（对齐桌面 AccountList 终版）：
   * - 应用视图：开关开且有 ≥2 个不同首标签时按标签分组（首标签归组，无标签归「未分组」置底）
   * - 标签视图：开关开且账号来自 ≥2 个应用时按应用分组
   * - 全部项目：固定分「应用账号 / 开发账号」（带计数）
   * 组间顺序 = 组内最靠前账号在现有排序中的位置。
   */
  const appGrouped = isAppScope && groupOn()
  const tagGrouped = isTagScope && groupOn()
  const buildSections = (items) => {
    if (store.view.type === 'all') {
      const normal = items.filter((a) => !a.dev)
      const dev = items.filter((a) => a.dev)
      const out = []
      if (normal.length) out.push({ key: 'normal', title: '应用账号', dot: '应用账号', count: true, items: normal })
      if (dev.length) out.push({ key: 'dev', title: '开发账号', dot: '开发账号', count: true, items: dev })
      return out
    }
    if (isTagScope && tagGrouped) {
      const buckets = new Map()
      for (const a of items) {
        const k = (a.label || '未命名').trim() || '未命名'
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push(a)
      }
      if (buckets.size >= 2) {
        const firstIdx = new Map()
        items.forEach((a, i) => {
          const k = (a.label || '未命名').trim() || '未命名'
          if (!firstIdx.has(k)) firstIdx.set(k, i)
        })
        return [...buckets.keys()]
          .sort((x, y) => (firstIdx.get(x) ?? 0) - (firstIdx.get(y) ?? 0))
          .map((k) => ({ key: k, title: k, dot: k, items: buckets.get(k) }))
      }
    }
    if (isAppScope && appGrouped) {
      const buckets = new Map()
      for (const a of items) {
        const k = (a.tags || [])[0] ?? ''
        if (!buckets.has(k)) buckets.set(k, [])
        buckets.get(k).push(a)
      }
      if (buckets.size >= 2) {
        const firstIdx = new Map()
        items.forEach((a, i) => {
          const k = (a.tags || [])[0] ?? ''
          if (!firstIdx.has(k)) firstIdx.set(k, i)
        })
        const tagKeys = [...buckets.keys()]
          .filter((k) => k !== '')
          .sort((x, y) => (firstIdx.get(x) ?? 0) - (firstIdx.get(y) ?? 0))
        const out = tagKeys.map((k) => ({ key: k, title: k, dot: k, items: buckets.get(k) }))
        if (buckets.has('')) out.push({ key: 'untagged', title: '未分组', dot: '', items: buckets.get('') })
        return out
      }
    }
    return [{ key: 'all', title: '', items }]
  }

  /** 行主/副标题（对齐桌面两行制终版） */
  const rowTitle = (acc, sec) => {
    if (isAppScope) return acc.username || '（未填账号）'
    // 标签视图按应用分组时应用名已在组头，主行改显账号名
    if (isTagScope && sec.title) return acc.username || '（未填账号）'
    return acc.label || '未命名'
  }
  /** 应用视图副标题 = 非组标签（分组时排除组头已标明的标签），无额外信息则单行 */
  const subTags = (acc, sec) => {
    const tags = acc.tags || []
    if (appGrouped && sec.key !== 'untagged' && tags[0] === sec.key) return tags.slice(1)
    return tags
  }
  const rowSub = (acc, sec) => {
    if (isAppScope) {
      const t = subTags(acc, sec)
      // 副标题始终有值保两行制：无标签时回退应用名——页头虽有应用名，
      // 但行内归属一眼可见，行高也不再随有无标签塌陷（用户定稿 2026-12-15）
      return t.length ? t.join(' · ') : (acc.label || '未命名')
    }
    // 标签视图分组：组头已标标签，副标题回退应用名（保持两行制）
    if (isTagScope && sec.title) return acc.label || '未命名'
    return acc.username || '—'
  }
  /** 行内右侧标签：标签视图下当前选中标签已在页头标明，行内不再重复 */
  const badgeTags = (acc) => {
    if (isTagScope && store.view.name) return (acc.tags || []).filter((t) => t !== store.view.name)
    return acc.tags || []
  }

  /** 克隆账号（对齐桌面 clone_account：全字段复制 + label 加「（副本）」+ 排到末尾 + clone_src 记录来源） */
  const cloneAcc = async (acc) => {
    try {
      const src = await vault.getAccount(acc.id)
      if (!src) throw new Error('账号不存在')
      const copy = JSON.parse(JSON.stringify(src))
      delete copy.deleted_at
      copy.id = '' // saveAccount 对空 id 自动 newId
      copy.label = (src.label || '未命名') + '（副本）'
      copy.created_at = Date.now()
      copy.sort_order = 0 // 自动分配 MAX+1（排到最后，与桌面一致）
      copy.clone_src = src.id
      await vault.saveAccount(copy)
      await refreshAccounts() // 对象离开数组，必须重读内存 store
      toast('已克隆账号')
      emit('renderAll')
    } catch (e) {
      const msg = e && e.message ? e.message : '克隆失败'
      toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
    }
  }

  /** 行右键菜单（对齐桌面 rowMenu：常用操作 → 编辑类 → 危险操作） */
  const rowMenu = (acc) => {
    const items = [
      {
        label: '打开地址', icon: 'open',
        disabled: !(acc.urls && acc.urls[0]),
        onClick: () => { if (acc.urls && acc.urls[0]) chrome.tabs.create({ url: acc.urls[0].url }) },
      },
      { label: '复制账号', icon: 'user', disabled: !acc.username, onClick: () => copyText(acc.username || '', '已复制账号') },
      { label: '复制密码', icon: 'pwd', disabled: !acc.password, onClick: () => copyText(acc.password || '', '已复制密码') },
    ]
    if (acc.totp && acc.totp.secret && isValidBase32(acc.totp.secret)) {
      items.push({
        label: '复制验证码', icon: 'clock',
        onClick: async () => {
          try {
            const { code } = await totpNow(acc.totp.secret, acc.totp)
            copyText(code, '已复制验证码')
          } catch { toast('验证码计算失败', 'error') }
        },
      })
    }
    items.push(
      { divider: true },
      { label: '编辑账号', icon: 'pencil', onClick: () => openFormModal(acc) },
      { label: '克隆账号', icon: 'layers', onClick: () => cloneAcc(acc) },
      { label: '分享账号', icon: 'share', onClick: () => openShareModal(acc) },
      {
        label: acc.favorite ? '取消收藏' : '收藏', icon: 'star',
        onClick: async () => {
          const prev = acc.favorite
          acc.favorite = !acc.favorite
          try {
            await vault.saveAccount(acc)
            emit('renderList')
          } catch (e) {
            acc.favorite = prev
            const msg = e && e.message ? e.message : '操作失败'
            toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
          }
        },
      },
      { divider: true },
      {
        label: '删除账号', icon: 'trash', danger: true,
        onClick: async () => {
          const ok = await confirmModal({
            title: '删除账号', danger: true, confirmLabel: '删除',
            message: `将「${acc.label || '未命名'}」移入回收站，可随时恢复。`,
          })
          if (!ok) return
          try {
            await vault.deleteAccountSoft(acc.id)
            await refreshAccounts() // 对象离开数组，必须重读内存 store
            toast('已移入回收站')
            emit('renderAll')
          } catch (e) {
            const msg = e && e.message ? e.message : '删除失败'
            toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
          }
        },
      },
    )
    return items
  }

  /** 账号行（对齐桌面 acct-row：favicon 头像 + 主列 + 徽章；行内无按钮，操作收右键菜单） */
  const mkRow = (acc, sec) => {
    const row = h('div', { class: 'row', draggable: 'true' })
    row.dataset.id = acc.id
    row.appendChild(faviconTile(acc.label, acc.urls && acc.urls[0] && acc.urls[0].url, 24))
    const rowTitleText = rowTitle(acc, sec)
    const rowSubText = rowSub(acc, sec)
    const mainCol = h('div', { class: 'row-main' },
      h('div', { class: 'row-name' },
        acc.favorite ? h('span', { class: 'row-fav' }, icon('star', 11)) : null,
        h('span', { class: 'row-name__t' }, rowTitleText),
      ),
      rowSubText ? h('div', { class: 'row-sub' }, rowSubText) : null,
    )
    row.appendChild(mainCol)
    // 徽章区（对齐桌面降噪终版）：全部视图标签用色条形态（与侧栏/组头一致），标签视图保持灰字 ×3 + 折叠计数 + TOTP 剩秒
    const badges = h('div', { class: 'row-badges' })
    if (!isAppScope) {
      const tags = badgeTags(acc)
      const isAll = store.view.type === 'all'
      for (const t of tags.slice(0, 3)) {
        badges.appendChild(
          isAll
            ? h('span', { class: 'tag', style: `--tag-c: ${tagColorOf(t)}` }, t)
            : h('span', { class: 'row-tagtxt' }, t),
        )
      }
      if (tags.length > 3) badges.appendChild(h('span', { class: 'tag-count' }, `+${tags.length - 3}`))
    }
    if (acc.totp && acc.totp.secret && isValidBase32(acc.totp.secret)) {
      badges.appendChild(buildTotpBadge(acc))
    }
    row.appendChild(badges)

    row.addEventListener('click', () => openDetail(acc.id))
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      openCtxMenu(e.clientX, e.clientY, rowMenu(acc))
    })

    // 拖拽排序（HTML5 DnD，sort_order 持久化）；分组模式下只允许组内拖拽（对齐桌面）
    row.addEventListener('dragstart', (e) => {
      dragId = acc.id
      dragGroup = sec.key
      row.classList.add('dragging')
      e.dataTransfer.effectAllowed = 'move'
      try { e.dataTransfer.setData('text/plain', acc.id) } catch { /* 忽略 */ }
    })
    row.addEventListener('dragend', () => row.classList.remove('dragging'))
    row.addEventListener('dragover', (e) => {
      e.preventDefault()
      if (dragId && dragId !== acc.id && dragGroup === sec.key) row.classList.add('drag-over')
    })
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'))
    row.addEventListener('drop', async (e) => {
      e.preventDefault()
      row.classList.remove('drag-over')
      if (!dragId || dragId === acc.id || dragGroup !== sec.key) { dragId = null; dragGroup = null; return }
      await reorder(dragId, acc.id)
      dragId = null
      dragGroup = null
      emit('renderList')
    })
    return row
  }

  // 分组渲染（sections 规则见 buildSections）；组头 = 色条标签形态（色条为分组结构锚点）
  const groups = buildSections(list)
  for (const g of groups) {
    if (g.title) {
      listEl.appendChild(
        h('div', { class: 'sec-label' },
          h('span', { class: 'tag', style: `--tag-c: ${g.dot ? tagColorOf(g.dot) : 'var(--label-3)'}` },
            h('span', { class: 'tag__name' }, g.title)),
          g.count ? h('span', { class: 'sec-count' }, String(g.items.length)) : null,
        ),
      )
    }
    for (const a of g.items) listEl.appendChild(mkRow(a, g))
  }

  const tbTitle = currentViewLabel()
  main.appendChild(
    h('div', { class: 'main-col' },
      h('div', { class: 'toolbar' },
        h('div', { class: 'tb-title' },
          h('span', { class: 'name' }, tbTitle),
          h('span', { class: 'cnt' }, `${store.filterText ? list.length + ' / ' : ''}${total} 个账号`),
        ),
        h('span', { class: 'spacer' }),
        // 操作区胶囊（对齐桌面 aclist__ops：边框+圆角+卡底，按钮贴排分段）
        h('div', { class: 'tb-ops' },
          h('button', { class: 'icon-btn', title: '新增账号', onclick: () => openFormModal(null, store.view.type === 'app' ? store.view.name : '') }, icon('plus', 15)),
          h('span', { class: 'op-divider' }),
          h('button', { class: 'icon-btn', title: '导入分享', onclick: () => openShareImportModal() }, icon('share', 15)),
          isAppScope || isTagScope
            ? h('span', { class: 'op-divider' })
            : null,
          // 分组开关（应用/标签视图显示，title 随视图；激活态高亮，对齐桌面分段控件）
          isAppScope || isTagScope
            ? h('button', {
                class: 'icon-btn icon-btn--toggle',
                style: groupOn() ? 'color: var(--accent); background: var(--accent-tint);' : '',
                title: isAppScope ? '按标签分组' : '按应用分组',
                onclick: toggleGroup,
              }, icon('list', 15))
            : null,
        ),
      ),
      h('div', { id: 'matchBarHost' }),
      listEl,
    ),
  )
  // 匹配栏缓存回填：renderMain 全量重建清掉了 host，同步回放缓存栏防高度跳变（抖动修复）
  restoreMatchBar()
}

// ---------- 回收站视图 ----------
function renderTrashView(main) {
  const listEl = h('div', { class: 'list' })
  const items = [...store.trash].sort((a, b) => (b.deleted_at || 0) - (a.deleted_at || 0))
  if (!items.length) {
    listEl.appendChild(h('div', { class: 'empty-hint' }, '回收站是空的', h('br'), '删除的账号会在这里保留，可随时恢复或彻底删除。'))
  }
  for (const acc of items) {
    const row = h('div', { class: 'row' },
      faviconTile(acc.label, acc.urls && acc.urls[0] && acc.urls[0].url, 24),
      h('div', { class: 'row-main' },
        h('div', { class: 'l1' }, acc.label || '未命名'),
        h('div', { class: 'l2' }, acc.username || ''),
      ),
      h('div', { class: 'row-actions' },
        h('button', {
          class: 'icon-btn', title: '恢复',
          onclick: async (e) => {
            e.stopPropagation()
            try {
              await vault.restoreAccount(acc.id)
              await refreshAccounts() // 回收站对象挪回列表，必须重读内存 store
              toast('已恢复')
              emit('renderAll')
            } catch (err) {
              const msg = err && err.message ? err.message : '恢复失败'
              toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
            }
          },
        }, icon('restore', 14)),
        h('button', {
          class: 'icon-btn danger', title: '彻底删除',
          onclick: async (e) => {
            e.stopPropagation()
            const ok = await confirmModal({
              title: '彻底删除', danger: true, confirmLabel: '彻底删除',
              message: `将永久删除「${acc.label || '未命名'}」及其全部字段，此操作不可撤销。`,
            })
            if (!ok) return
            try {
              await vault.purgeAccount(acc.id)
              await refreshAccounts()
              toast('已彻底删除')
              emit('renderAll')
            } catch (err) {
              toast(err && err.message ? err.message : '彻底删除失败', 'error')
            }
          },
        }, icon('trash', 14)),
      ),
    )
    listEl.appendChild(row)
  }
  if (items.length) {
    listEl.appendChild(
      h('button', {
        class: 'ghost-row',
        onclick: async () => {
          const ok = await confirmModal({ title: '清空回收站', danger: true, confirmLabel: '清空', message: '将永久删除回收站中的全部账号，不可撤销。' })
          if (!ok) return
          try {
            await vault.emptyTrash()
            await refreshAccounts()
            toast('回收站已清空')
            emit('renderAll')
          } catch (err) {
            toast(err && err.message ? err.message : '清空失败', 'error')
          }
        },
      }, icon('trash', 14), '清空回收站'),
    )
  }
  main.appendChild(
    h('div', { class: 'main-col' },
      h('div', { class: 'toolbar' },
        h('div', { class: 'tb-title' }, h('span', { class: 'name' }, '回收站'), h('span', { class: 'cnt' }, `${items.length} 个账号`)),
        h('span', { class: 'spacer' }),
      ),
      listEl,
    ),
  )
}

// ---------- 拖拽排序 ----------
let dragId = null
let dragGroup = null // 拖拽起始组 key（分组模式下只允许组内拖拽）
async function reorder(sourceId, targetId) {
  const seq = accountsForView().map((a) => a.id)
  const from = seq.indexOf(sourceId)
  const to = seq.indexOf(targetId)
  if (from < 0 || to < 0) return
  seq.splice(to, 0, seq.splice(from, 1)[0])
  // 重写 sort_order（收藏置顶由渲染层保证，顺序持久化为全局序）
  let i = 1
  for (const id of seq) {
    const acc = store.accounts.find((a) => a.id === id)
    if (acc && acc.sort_order !== i) {
      acc.sort_order = i
      await vault.saveAccount(acc)
    }
    i++
  }
}
