// Scrinova 独立扩展 popup - 分享弹窗（生成 scrinova-share v1 / 导入分享）
// 与桌面 ShareModal.vue / ShareImportModal.vue 同构：
//   生成 = 选字段 + 建议有效期 → 口令（只显示一次）+ 载荷 + 自解密 HTML 下载
//   导入 = 粘贴载荷 + 口令 → 解密预览 → 存为新账号（跨端互通：桌面 / 扩展载荷互导）

import * as vault from '../../core/vault.js'
import * as share from '../../core/share.js'
import { emit, refreshAccounts } from './state.js'
import { h, icon, toast, openModal, copyText } from './ui.js'

// ---------- 生成分享 ----------
export function openShareModal(acc) {
  const { close, body } = openModal({
    title: '分享「' + (acc.label || '未命名') + '」',
    dismissible: false, // 含凭证字段的弹窗禁遮罩关闭（对齐桌面终版）
    onClose: () => {},
  })

  const opts = { username: true, password: true, totp: false, url: true, tags: false, note: false }
  let expires = ''
  let busy = false
  let draft = null

  const bodyEl = h('div', { class: 'modal-form__body share-body' })
  body.appendChild(bodyEl)

  const errorEl = h('p', { class: 'share-error' })
  const showError = (msg) => { errorEl.textContent = msg; errorEl.style.display = msg ? 'flex' : 'none' }

  const notice = ( iconName, text) => h('div', { class: 'notice notice--warn' }, icon(iconName, 14), h('p', {}, text))

  // 第一步 UI：字段勾选 + 建议有效期
  const chips = h('div', { class: 'share-chips' })
  const chipDefs = [
    ['username', '账号'], ['password', '密码'], ['totp', '验证码密钥'],
    ['url', '网址'], ['tags', '标签'], ['note', '备注'],
  ]
  for (const [key, label] of chipDefs) {
    const cb = h('input', { type: 'checkbox' })
    cb.checked = opts[key]
    cb.addEventListener('change', () => { opts[key] = cb.checked })
    chips.appendChild(h('label', { class: 'share-chip' }, cb, label))
  }
  const expiresInput = h('input', { class: 'field__input', type: 'date' })
  expiresInput.addEventListener('input', () => { expires = expiresInput.value })

  const step1 = h('div', { class: 'share-step' },
    h('div', { class: 'field' }, h('label', { class: 'field__label' }, '要包含的字段'), chips),
    h('div', { class: 'field' }, h('label', { class: 'field__label' }, '建议有效期（可选）'), expiresInput),
    notice('alert', '发出后无法撤回，口令请单独发送'),
    errorEl,
  )
  bodyEl.appendChild(step1)

  // 第二步 UI：口令 + 载荷（生成后替换显示）
  const step2 = h('div', { class: 'share-step', style: 'display:none' })
  bodyEl.appendChild(step2) // 必须挂载：此前漏了这句，生成成功后内容游离在文档外（弹窗空白）
  const buildStep2 = () => {
    step2.innerHTML = ''
    step2.appendChild(
      h('div', { class: 'share-step' },
        notice('key', '口令只显示这一次，请立即复制并单独发送'),
        h('div', { class: 'pass-row' },
          h('code', { class: 'pass-val' }, share.groupPassphrase(draft.passphrase)),
          h('button', { class: 'btn-ghost', onclick: () => copyText(draft.passphrase, '分享口令') }, icon('copy', 13), '复制口令'),
        ),
        h('div', { class: 'field' },
          h('label', { class: 'field__label' },
            '分享载荷（scrinova-share）',
            h('span', { class: 'fp' }, '校验指纹 ' + draft.fingerprint),
          ),
          (() => {
            const ta = h('textarea', { class: 'field__input payload', readonly: true, rows: 5, spellcheck: 'false' })
            ta.value = draft.payload
            ta.addEventListener('focus', () => ta.select())
            return ta
          })(),
        ),
        h('div', { class: 'share-exports' },
          h('button', { class: 'btn-ghost', onclick: () => copyText(draft.payload, '分享载荷') }, icon('copy', 13), '复制载荷'),
          downloadBtn,
        ),
        h('p', { class: 'share-hint' }, 'HTML 供未安装 Scrinova 的接收方：浏览器打开、输口令即看'),
      ),
    )
  }

  const downloadBtn = h('button', { class: 'btn-solid' }, icon('download', 13), '下载自解密 HTML')
  downloadBtn.addEventListener('click', async () => {
    downloadBtn.disabled = true
    try {
      const html = await share.buildShareHtml(draft.payload)
      const safe = (acc.label || '账号').replace(/[\\/:*?"<>|]/g, '_')
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      const a = h('a', { href: url, download: safe + '-分享.html' })
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
      toast('自解密 HTML 已开始下载')
    } catch (e) {
      toast(e && e.message ? e.message : '生成 HTML 失败', 'error')
    } finally {
      downloadBtn.disabled = false
    }
  })

  const generate = async () => {
    if (busy) return
    if (draft) { close(); return } // 已生成 → 按钮此时是「完成」
    const anySelected = Object.values(opts).some(Boolean)
    if (!anySelected) { showError('至少选择一个要分享的字段'); return }
    const checkedCount = Object.values(opts).filter(Boolean).length
    const missing = []
    if (opts.username && !acc.username) missing.push('账号')
    if (opts.password && !acc.password) missing.push('密码')
    if (opts.url && !(acc.urls || []).length) missing.push('网址')
    if (opts.totp && !(acc.totp && acc.totp.secret)) missing.push('验证码密钥')
    if (opts.tags && !(acc.tags || []).length) missing.push('标签')
    if (opts.note && !(acc.notes || '').trim()) missing.push('备注')
    if (missing.length === checkedCount) { showError('该账号没有可分享的内容：勾选的字段都是空的'); return }
    busy = true
    showError('')
    genBtn.textContent = '生成中…'
    try {
      draft = await share.shareCreate(acc, opts, expires || null)
      step1.style.display = 'none'
      buildStep2()
      step2.style.display = ''
      genBtn.textContent = '完成'
    } catch (e) {
      showError(e && e.message ? e.message : '生成失败')
    } finally {
      busy = false
      if (!draft) genBtn.textContent = '生成分享'
    }
  }

  const genBtn = h('button', { class: 'btn-solid', onclick: generate }, '生成分享')
  const body2 = body.parentElement
  body2.appendChild(
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn-ghost', onclick: () => close() }, '取消'),
      genBtn,
    ),
  )
}

// ---------- 导入分享 ----------
export function openShareImportModal(prefill = '') {
  const { close, body } = openModal({ title: '导入分享', dismissible: false, onClose: () => {} })
  const bodyEl = h('div', { class: 'modal-form__body share-body' })
  body.appendChild(bodyEl)

  const errorEl = h('p', { class: 'share-error' })
  const showError = (msg) => { errorEl.textContent = msg; errorEl.style.display = msg ? 'flex' : 'none' }

  const payloadTa = h('textarea', {
    class: 'field__input payload', rows: 5, spellcheck: 'false',
    placeholder: '粘贴 scrinova-share 载荷',
  })
  payloadTa.value = prefill || ''
  const passInput = h('input', { class: 'field__input', type: 'text', placeholder: '口令，如 AB2CD-EF3GH-…', autocomplete: 'off', spellcheck: 'false' })

  // 解密成功后的预览态
  let opened = null
  const previewEl = h('div', { class: 'share-step', style: 'display:none' })
  let titleInput = null

  const step1 = h('div', { class: 'share-step' },
    h('div', { class: 'field' }, h('label', { class: 'field__label' }, '分享载荷'), payloadTa),
    h('div', { class: 'field' }, h('label', { class: 'field__label' }, '口令'), passInput),
    errorEl,
  )
  bodyEl.appendChild(step1)
  bodyEl.appendChild(previewEl)

  const decrypt = async () => {
    if (busy) return
    if (!payloadTa.value.trim() || !passInput.value.trim()) { showError('请粘贴分享载荷并输入口令'); return }
    busy = true
    showError('')
    decryptBtn.textContent = '解密中…'
    try {
      opened = await share.shareOpen(payloadTa.value.trim(), passInput.value)
      step1.style.display = 'none'
      footEl.dataset.mode = 'import'
      importBtn.style.display = ''
      decryptBtn.style.display = 'none'
      buildPreview(opened)
      previewEl.style.display = ''
    } catch (e) {
      showError(e && e.message ? e.message : '解密失败')
    } finally {
      busy = false
      decryptBtn.textContent = '解密'
    }
  }

  const buildPreview = (o) => {
    previewEl.innerHTML = ''
    const c = o.content
    titleInput = h('input', { class: 'field__input', value: o.title_hint || '导入的账号', spellcheck: 'false' })
    const rows = h('div', { class: 'share-preview' })
    const addRow = (label, val, mono) => {
      if (!val) return
      rows.appendChild(
        h('div', { class: 'share-preview__row' },
          h('span', { class: 'share-preview__label' }, label),
          h('span', { class: 'share-preview__val' + (mono ? ' mono' : '') }, String(val)),
        ),
      )
    }
    addRow('账号', c.username)
    addRow('密码', c.password ? '••••••••（' + c.password.length + ' 位）' : '')
    addRow('验证码密钥', c.totp && c.totp.secret ? '已包含' : '')
    for (const u of c.urls || []) addRow(u.label || '网址', u.url)
    addRow('标签', (c.tags || []).join('、'))
    addRow('备注', c.note)
    previewEl.appendChild(
      h('div', { class: 'share-step' },
        h('div', { class: 'field' }, h('label', { class: 'field__label' }, '应用名称'), titleInput),
        rows,
        o.expires_hint
          ? h('div', { class: 'notice notice--warn' }, icon('alert', 14), h('p', {}, '建议有效期至 ' + String(o.expires_hint).slice(0, 10)))
          : null,
        errorEl,
      ),
    )
  }

  const doImport = async () => {
    if (!opened || busy) return
    busy = true
    try {
      const c = opened.content
      await vault.saveAccount({
        id: null,
        label: (titleInput && titleInput.value.trim()) || '导入的账号',
        dev: false,
        username: c.username || '',
        password: c.password || '',
        urls: (c.urls || []).filter((u) => u && u.url),
        totp: c.totp && c.totp.secret ? { secret: c.totp.secret, digits: c.totp.digits || 6, period: c.totp.period || 30, algorithm: c.totp.algorithm || 'SHA1' } : null,
        notes: c.note || '',
        tags: (c.tags || []).slice(),
        favorite: false,
        sort_order: undefined,
        deleted_at: 0,
      })
      await refreshAccounts()
      toast('已导入分享的账号')
      close()
      emit('renderAll')
    } catch (e) {
      showError(e && e.message ? e.message : '保存失败')
    } finally {
      busy = false
    }
  }

  let busy = false
  const decryptBtn = h('button', { class: 'btn-solid', onclick: decrypt }, '解密')
  const importBtn = h('button', { class: 'btn-solid', onclick: doImport, style: 'display:none' }, '导入为新账号')

  const body2 = body.parentElement
  const footEl = h('div', { class: 'modal-foot' },
    h('button', { class: 'btn-ghost', onclick: () => close() }, '取消'),
    decryptBtn,
    importBtn,
  )
  body2.appendChild(footEl)

  // 口令回车 = 解密
  passInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') decrypt() })
}
