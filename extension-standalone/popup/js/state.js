// Scrinova 独立扩展 popup - 共享状态与事件总线

export const store = {
  accounts: [], // 明文账号（未删除）
  trash: [], // 明文账号（已删除）
  settings: {},
  initialized: false, // 保险库是否已设置主密码
  unlocked: false,
  view: { type: 'all' }, // all | app:<label> | tag:<name> | trash
  filterText: '',
}

const listeners = new Map()
export function on(event, cb) {
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event).add(cb)
}
export function emit(event, data) {
  const set = listeners.get(event)
  if (set) for (const cb of set) cb(data)
}

// 事件约定：
//   renderAll   - 数据变化后整体重绘（侧栏+列表+标题）
//   renderList  - 仅列表
//   lockChanged - 锁状态变化

/** 从 vault 重读全量账号并写回内存 store（写路径已失效明文缓存，这里重建）。
    所有「对象离开/进入数组」的写操作（新增/编辑/删除/恢复/清空）之后必须调用——
    renderAll 只渲染内存数组；就地改引用的场景（收藏/标签）可不调。 */
export async function refreshAccounts() {
  const { getAllDecrypted } = await import('../../core/vault.js')
  const all = await getAllDecrypted({ includeDeleted: true }).catch(() => [])
  store.accounts = all.filter((a) => !a.deleted_at)
  store.trash = all.filter((a) => a.deleted_at)
}
