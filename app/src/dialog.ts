import { reactive } from 'vue'

/**
 * 轻量输入 / 确认对话框（替代 window.prompt —— WebView2 里不可用）。
 *
 * 用法：
 *   openPrompt({ title: '重命名标签', value: old, onConfirm: (v) => actions.renameTag(old, v) })
 *   openPrompt({ title: '删除标签', confirmOnly: true, danger: true, message: '…' })
 */
export interface PromptOptions {
  title: string
  /** 输入框上方的标签文字 */
  label?: string
  value?: string
  placeholder?: string
  confirmLabel?: string
  /** 只确认不输入（删除类） */
  confirmOnly?: boolean
  danger?: boolean
  /** confirmOnly 时的说明文字 */
  message?: string
  onConfirm?: (value: string) => void | Promise<void>
}

export const promptState = reactive({
  open: false,
  title: '',
  label: '',
  value: '',
  placeholder: '',
  confirmLabel: '确定',
  confirmOnly: false,
  danger: false,
  message: '',
  onConfirm: null as ((value: string) => void | Promise<void>) | null,
})

export function openPrompt(o: PromptOptions) {
  promptState.title = o.title
  promptState.label = o.label ?? ''
  promptState.value = o.value ?? ''
  promptState.placeholder = o.placeholder ?? ''
  promptState.confirmLabel = o.confirmLabel ?? '确定'
  promptState.confirmOnly = !!o.confirmOnly
  promptState.danger = !!o.danger
  promptState.message = o.message ?? ''
  promptState.onConfirm = o.onConfirm ?? null
  promptState.open = true
}

export function closePrompt() {
  promptState.open = false
  promptState.onConfirm = null
  promptState.value = ''
}
