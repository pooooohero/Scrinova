import { reactive } from 'vue'

/**
 * 全局右键菜单状态。
 *
 * 统一入口的好处：菜单永远只有一份（不会两个菜单同屏），
 * 层级、配色、贴边翻转逻辑集中在一处，列表 / 侧栏 / 详情共用同一套手感。
 */
export interface CtxItem {
  /** 文本；divider 项不需要 */
  label?: string
  /** Icon.vue 的图标名 */
  icon?: string
  /** 右侧灰色提示（快捷键、数量等） */
  hint?: string
  /** 危险操作（删除等），红色 */
  danger?: boolean
  /** 置灰不可点 */
  disabled?: boolean
  /** 分隔线 */
  divider?: boolean
  onClick?: () => void | Promise<void>
}

export const ctxMenu = reactive({
  open: false,
  x: 0,
  y: 0,
  items: [] as CtxItem[],
})

/** 在点击位置弹出菜单（MouseEvent 或手动坐标都行） */
export function openContextMenu(at: { clientX: number; clientY: number }, items: CtxItem[]) {
  if (!items.length) return
  ctxMenu.items = items
  ctxMenu.x = at.clientX
  ctxMenu.y = at.clientY
  ctxMenu.open = true
}

/** 就地刷新菜单内容（例如「删除」→「确认删除？」的两段式），位置不变 */
export function refreshContextMenu(items: CtxItem[]) {
  ctxMenu.items = items
  ctxMenu.open = true
}

export function closeContextMenu() {
  if (!ctxMenu.open) return
  ctxMenu.open = false
  ctxMenu.items = []
}
