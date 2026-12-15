// Scrinova 独立扩展 popup - 账号表单模态（新增 / 编辑，复刻桌面 AccountEditor.vue）

import * as vault from '../../core/vault.js'
import { isValidBase32, parseOtpAuthUri } from '../../core/totp.js'
import { store, emit, refreshAccounts } from './state.js'
import { h, icon, tagColorOf, toast, openModal } from './ui.js'

// ---------- 密码生成（与桌面 generatePassword 同语义：每类至少保底一个） ----------
const GEN_SETS = {
  lower: 'abcdefghijkmnpqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!@#$%&*?-_=+',
}
function genPassword(len, sets) {
  const on = Object.entries(sets).filter(([, v]) => v).map(([k]) => k)
  if (!on.length) on.push('lower')
  const pools = on.map((k) => GEN_SETS[k])
  const arr = crypto.getRandomValues(new Uint32Array(len))
  const out = [...arr].map((n) => {
    const pool = pools[n % pools.length]
    return pool[Math.floor((n >>> 8) % pool.length)]
  })
  // 每个字符集至少保底一个字符
  for (let i = 0; i < pools.length && i < len; i++) out[i] = pools[i][arr[i] % pools[i].length]
  return out.join('')
}

// ---------- 密码强度（桌面 passwordStrength 同标签：太短/弱/一般/强） ----------
function strengthOf(pw) {
  if (!pw || pw.length < 8) return 0
  let kinds = /[a-z]/.test(pw) + /[A-Z]/.test(pw) + /\d/.test(pw) + /[^A-Za-z0-9]/.test(pw)
  if (kinds >= 3 && pw.length >= 14) return 3
  if (kinds >= 2 && pw.length >= 10) return 2
  return 1
}

/** 解析 TOTP 输入：otpauth URI 或 Base32 密钥；返回 params | null */
function parseTotpInput(raw, fallback) {
  const s = String(raw || '').trim()
  if (!s) return null
  if (/^otpauth:\/\//i.test(s)) return parseOtpAuthUri(s)
  const secret = s.replace(/\s+/g, '').toUpperCase()
  if (!isValidBase32(secret)) return null
  return { secret, digits: fallback.digits, period: fallback.period, algorithm: fallback.algorithm }
}

export function openFormModal(acc, presetLabel = '') {
  const isEdit = !!acc
  const { close, body } = openModal({
    title: isEdit ? '编辑账号' : '新增账号',
    dismissible: false, // 表单类禁遮罩关闭（对齐桌面终版）：误触不丢已填内容
    onClose: () => {},
  })
  body.classList.add('modal-form')

  // ---------- 草稿状态 ----------
  const draft = {
    dev: isEdit ? !!acc.dev : false,
    password: acc ? acc.password : '',
    urls: acc ? (acc.urls || []).map((u) => ({ ...u })) : [],
    tags: acc ? [...(acc.tags || [])] : [],
    favorite: acc ? !!acc.favorite : false,
    notes: acc ? acc.notes : '',
  }
  let label = acc ? acc.label : presetLabel || ''
  let username = acc ? acc.username : ''
  let totpInput = acc && acc.totp ? acc.totp.secret : ''
  let totpUriMode = false
  let showPw = false
  let showTotp = false
  const gen = { length: 16, lower: true, upper: true, digits: true, symbols: true }
  let genOpen = false
  let tagsText = draft.tags.join(', ')
  let tagOpen = false
  let tagIdx = -1
  const tagInputEl = h('input')

  // ---------- 基础构件 ----------
  const fieldLabel = (t) => h('label', { class: 'field__label' }, t)
  const mkInput = (opts = {}) => {
    const input = h('input', {
      class: 'field__input' + (opts.cls ? ' ' + opts.cls : ''),
      type: opts.type || 'text',
      placeholder: opts.placeholder || '',
      spellcheck: 'false',
      autocomplete: 'off',
    })
    if (opts.value != null) input.value = opts.value
    return input
  }

  const bodyEl = h('div', { class: 'modal-form__body' })

  // 应用名称 *
  const labelInput = mkInput({ value: label, placeholder: '例如：GitHub / 公司 OA' })
  labelInput.addEventListener('input', () => { label = labelInput.value })
  bodyEl.appendChild(
    h('div', { class: 'field' }, fieldLabel('应用名称 *'), labelInput),
  )

  // 开发账号（开关；开启后地址多行、关闭时网址单行）
  const devToggle = h('button', { class: `toggle ${draft.dev ? 'on' : ''}`, role: 'switch' })
  const rowHead = (labelText, ...ops) => h('div', { class: 'row-head' }, fieldLabel(labelText), ...ops)
  devToggle.addEventListener('click', () => {
    draft.dev = !draft.dev
    devToggle.classList.toggle('on', draft.dev)
    if (draft.dev && !draft.urls.length) draft.urls.push({ label: '', url: '' })
    renderUrlArea()
  })
  bodyEl.appendChild(h('div', { class: 'field' }, rowHead('开发账号', devToggle)))

  // 账号
  const userInput = mkInput({ value: username, placeholder: '登录账号 / 邮箱 / 手机号' })
  userInput.addEventListener('input', () => { username = userInput.value })
  bodyEl.appendChild(h('div', { class: 'field' }, fieldLabel('账号'), userInput))

  // 密码（右内侧 眼睛+生成；强度条；生成器展开面板）
  const pwdInput = mkInput({ type: 'password', cls: 'pw-input', value: draft.password })
  pwdInput.addEventListener('input', () => { draft.password = pwdInput.value; renderMeter() })
  const eyeBtn = h('button', { class: 'icon-btn', title: '显示' }, icon('eye', 14))
  eyeBtn.addEventListener('click', () => {
    showPw = !showPw
    pwdInput.type = showPw ? 'text' : 'password'
    pwdInput.classList.toggle('pw-input--mono', showPw)
    eyeBtn.innerHTML = ''
    eyeBtn.appendChild(icon(showPw ? 'eyeOff' : 'eye', 14))
    eyeBtn.title = showPw ? '隐藏' : '显示'
  })
  const genBtn = h('button', { class: 'icon-btn', title: '生成密码' }, icon('refresh', 14))
  genBtn.addEventListener('click', () => { genOpen = !genOpen; renderGen() })
  const meter = h('div', { class: 'pw-meter', style: 'display:none' },
    h('span', { class: 'pw-meter__bar' }, h('span', { class: 'pw-meter__fill' })),
    h('span', { class: 'pw-meter__label' }),
  )
  function renderMeter() {
    if (!draft.password) { meter.style.display = 'none'; return }
    const s = strengthOf(draft.password)
    const color = ['var(--danger)', 'var(--danger)', 'var(--warn)', 'var(--ok)'][s]
    meter.style.display = 'flex'
    const fill = meter.querySelector('.pw-meter__fill')
    fill.style.width = `${(s + 1) * 25}%`
    fill.style.background = color
    const lab = meter.querySelector('.pw-meter__label')
    lab.textContent = ['太短', '弱', '一般', '强'][s]
    lab.style.color = color
  }
  const genPanel = h('div')
  function renderGen() {
    genPanel.innerHTML = ''
    if (!genOpen) return
    const lenLabel = h('label', {}, `长度 ${gen.length}`)
    const range = h('input', { type: 'range', min: '8', max: '32', value: String(gen.length) })
    range.addEventListener('input', () => { gen.length = Number(range.value); lenLabel.textContent = `长度 ${gen.length}` })
    const genOnce = h('button', { class: 'btn gen__btn' }, '生成')
    genOnce.addEventListener('click', () => {
      draft.password = genPassword(gen.length, gen)
      pwdInput.value = draft.password
      showPw = true
      pwdInput.type = 'text'
      pwdInput.classList.add('pw-input--mono')
      eyeBtn.innerHTML = ''
      eyeBtn.appendChild(icon('eyeOff', 14))
      renderMeter()
    })
    const setsEl = h('div', { class: 'gen__sets' },
      ...['lower', 'upper', 'digits', 'symbols'].map((k) => {
        const cb = h('input', { type: 'checkbox' })
        cb.checked = gen[k]
        cb.addEventListener('change', () => { gen[k] = cb.checked })
        return h('label', {}, cb, { lower: '小写', upper: '大写', digits: '数字', symbols: '符号' }[k])
      }),
    )
    genPanel.appendChild(h('div', { class: 'gen' },
      h('div', { class: 'gen__row' }, lenLabel, range, genOnce), setsEl,
    ))
  }
  bodyEl.appendChild(
    h('div', { class: 'field' },
      fieldLabel('密码'),
      h('div', { class: 'pw-wrap' }, pwdInput, h('div', { class: 'pw-wrap__ops' }, eyeBtn, genBtn)),
      meter, genPanel,
    ),
  )
  renderMeter()

  // TOTP 动态验证码（密钥/URI 切换 + 眼睛 + 解析预览）
  const totpField = h('div', { class: 'field' })
  const totpPreview = h('p', { class: 'totp-preview', style: 'display:none' })
  function renderTotp() {
    totpField.innerHTML = ''
    const modeBtn = h('button', { class: `mode-toggle ${totpUriMode ? 'active' : ''}`, title: '切换 otpauth URI / 密钥输入' },
      totpUriMode ? 'URI' : '密钥')
    modeBtn.addEventListener('click', () => { totpUriMode = !totpUriMode; renderTotp() })
    const input = mkInput({
      cls: `totp-input pw-input${showTotp ? ' pw-input--mono' : ''}`,
      type: showTotp ? 'text' : 'password',
      placeholder: totpUriMode ? 'otpauth://totp/…?secret=…' : 'Base32 密钥，如 JBSWY3DPEHPK3PXP',
    })
    input.value = totpInput
    input.addEventListener('input', () => { totpInput = input.value; renderTotpPreview() })
    const eye = h('button', { class: 'icon-btn', title: showTotp ? '隐藏' : '显示' }, icon(showTotp ? 'eyeOff' : 'eye', 14))
    eye.addEventListener('click', () => {
      showTotp = !showTotp
      renderTotp()
    })
    totpField.appendChild(rowHead('TOTP 动态验证码', modeBtn))
    totpField.appendChild(h('div', { class: 'pw-wrap' }, input, h('div', { class: 'pw-wrap__ops' }, eye)))
    totpField.appendChild(totpPreview)
    renderTotpPreview()
  }
  function renderTotpPreview() {
    const s = totpInput.trim()
    if (!s) { totpPreview.style.display = 'none'; return }
    const p = parseTotpInput(s, { digits: 6, period: 30, algorithm: 'SHA1' })
    totpPreview.style.display = 'block'
    if (p) {
      totpPreview.classList.remove('bad')
      totpPreview.textContent = `${p.algorithm || 'SHA1'} · ${p.period || 30}s · ${p.digits || 6} 位`
    } else {
      totpPreview.classList.add('bad')
      totpPreview.textContent = '无法解析的密钥或 URI'
    }
  }
  bodyEl.appendChild(totpField)
  renderTotp()

  // 网址：开发账号 = 地址多行（row-head + 添加钮）；普通 = 网址单行
  const urlArea = h('div', { class: 'field' })
  function renderUrlArea() {
    urlArea.innerHTML = ''
    if (draft.dev) {
      const addBtn = h('button', { class: 'icon-btn', title: '添加地址' }, icon('plus', 14))
      addBtn.addEventListener('click', () => { draft.urls.push({ label: '', url: '' }); renderUrlArea() })
      urlArea.appendChild(rowHead('地址', addBtn))
      draft.urls.forEach((u, i) => {
        const li = mkInput({ cls: 'url-row__label', placeholder: '名称（客户端 / 服务端）', value: u.label })
        li.addEventListener('input', () => { u.label = li.value })
        const ui = mkInput({ cls: 'url-row__url', placeholder: '地址，https://…', value: u.url })
        ui.addEventListener('input', () => { u.url = ui.value })
        const rm = h('button', { class: 'icon-btn' }, icon('x', 14))
        rm.addEventListener('click', () => { draft.urls.splice(i, 1); renderUrlArea() })
        urlArea.appendChild(h('div', { class: 'url-row' }, li, ui, rm))
      })
    } else {
      const single = mkInput({ placeholder: 'https://…（选填）', value: draft.urls[0] ? draft.urls[0].url : '' })
      single.addEventListener('input', () => {
        draft.urls = single.value.trim() ? [{ label: '网址', url: single.value }] : []
      })
      urlArea.appendChild(fieldLabel('网址'))
      urlArea.appendChild(single)
    }
  }
  bodyEl.appendChild(urlArea)
  renderUrlArea()

  // 标签（输入联想 + 已选小块 + 已有快捷入口）
  const allTags = [...new Set(store.accounts.flatMap((a) => a.tags || []))]
  const tagList = () => tagsText.split(/[,，]/).map((t) => t.trim()).filter(Boolean)
  const tagTyping = () => { const p = tagsText.split(/[,，]/); return (p[p.length - 1] || '').trim() }
  const tagMatches = () => {
    const q = tagTyping().toLowerCase()
    const own = new Set(tagList())
    return allTags.filter((n) => !own.has(n) && (!q || n.toLowerCase().includes(q))).slice(0, 8)
  }
  function addTag(name) {
    const raw = tagsText.split(/[,，]/)
    const last = (raw[raw.length - 1] || '').trim()
    const kept = (last ? raw.slice(0, -1) : raw).map((t) => t.trim()).filter(Boolean)
    tagsText = [...new Set([...kept, name])].join(', ')
    tagInputEl.value = tagsText
    tagIdx = -1
    tagOpen = false
    renderTagExtras()
    tagInputEl.focus()
  }
  function renderTagExtras() {
    chipsEl.innerHTML = ''
    tagList().forEach((t, i) => {
      const chip = h('button', {
        class: 'tag tag--box tag-chip', title: `移除标签 ${t}`,
        style: `--tag-c: ${tagColorOf(t)}`,
      }, h('span', { class: 'tag__name' }, t), icon('x', 9))
      chip.addEventListener('click', () => {
        const list = tagList()
        list.splice(i, 1)
        tagsText = list.join(', ')
        tagInputEl.value = tagsText
        renderTagExtras()
      })
      chipsEl.appendChild(chip)
    })
    chipsEl.style.display = tagList().length ? 'flex' : 'none'
    sugsEl.innerHTML = ''
    const sugs = allTags.filter((n) => !new Set(tagList()).has(n)).slice(0, 6)
    if (sugs.length) {
      sugsEl.appendChild(h('span', { class: 'tag-sugs__label' }, '已有'))
      for (const t of sugs) {
        const b = h('button', {
          class: 'tag tag--add', title: `添加标签 ${t}`,
          style: `--tag-c: ${tagColorOf(t)}`,
        }, h('span', { class: 'tag__name' }, t))
        b.addEventListener('click', () => addTag(t))
        sugsEl.appendChild(b)
      }
      sugsEl.style.display = 'flex'
    } else {
      sugsEl.style.display = 'none'
    }
  }
  const panelEl = h('div', { class: 'tag-panel', style: 'display:none' })
  function renderPanel() {
    const matches = tagMatches()
    if (!tagOpen || !matches.length) { panelEl.style.display = 'none'; return }
    panelEl.innerHTML = ''
    matches.forEach((t, i) => {
      const item = h('button', {
        class: `tag-panel__item ${i === tagIdx ? 'is-active' : ''}`,
        style: `--tag-c: ${tagColorOf(t)}`,
      }, h('span', { class: 'tag tag--add' }, h('span', { class: 'tag__name' }, t)))
      item.addEventListener('mousedown', (e) => e.preventDefault())
      item.addEventListener('mouseenter', () => { tagIdx = i; renderPanel() })
      item.addEventListener('click', () => addTag(t))
      panelEl.appendChild(item)
    })
    panelEl.style.display = 'flex'
  }
  const chipsEl = h('div', { class: 'tag-chips', style: 'display:none' })
  const sugsEl = h('div', { class: 'tag-sugs', style: 'display:none' })
  tagInputEl.className = 'field__input'
  tagInputEl.placeholder = '逗号分隔，如：工作, 金融；输入时可选已有标签'
  tagInputEl.spellcheck = false
  tagInputEl.addEventListener('input', () => { tagsText = tagInputEl.value; tagOpen = true; tagIdx = -1; renderTagExtras(); renderPanel() })
  tagInputEl.addEventListener('focus', () => { tagOpen = true; renderPanel() })
  tagInputEl.addEventListener('blur', () => { window.setTimeout(() => { tagOpen = false; tagIdx = -1; renderPanel() }, 120) })
  tagInputEl.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    const open = tagOpen && tagMatches().length > 0
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault()
      tagIdx = (tagIdx + 1) % tagMatches().length
      renderPanel()
    } else if (e.key === 'ArrowUp' && open) {
      e.preventDefault()
      tagIdx = tagIdx <= 0 ? tagMatches().length - 1 : tagIdx - 1
      renderPanel()
    } else if (e.key === 'Enter' && open && tagIdx >= 0) {
      e.preventDefault()
      addTag(tagMatches()[tagIdx])
    } else if (e.key === 'Escape' && tagOpen) {
      e.preventDefault()
      tagOpen = false
      tagIdx = -1
      renderPanel()
    }
  })
  bodyEl.appendChild(
    h('div', { class: 'field' },
      fieldLabel('标签'),
      h('div', { class: 'tag-field' }, tagInputEl, panelEl),
      chipsEl, sugsEl,
    ),
  )
  renderTagExtras()

  // 备注
  const notesInput = h('textarea', { class: 'field__textarea', placeholder: '安全问题的答案、备注…', spellcheck: 'false' })
  notesInput.value = draft.notes || ''
  notesInput.addEventListener('input', () => { draft.notes = notesInput.value })
  bodyEl.appendChild(h('div', { class: 'field' }, fieldLabel('备注'), notesInput))

  // 收藏
  const favCb = h('input', { type: 'checkbox' })
  favCb.checked = draft.favorite
  favCb.addEventListener('change', () => { draft.favorite = favCb.checked })
  bodyEl.appendChild(h('label', { class: 'check-row' }, favCb, '收藏此账号'))

  // 错误行
  const errEl = h('p', { class: 'form-error', style: 'display:none' })
  function showError(msg) {
    errEl.style.display = 'flex'
    errEl.innerHTML = ''
    errEl.appendChild(icon('alert', 14))
    errEl.appendChild(document.createTextNode(' ' + msg))
  }

  // 底部：取消 / 保存
  const saveBtn = h('button', { class: 'btn-solid', onclick: save }, '保存')
  bodyEl.appendChild(errEl)
  // 底部按钮固定在弹窗底部（不随内容滚动），与桌面 modal-card__foot 同构
  const modalEl = body.parentElement
  modalEl.appendChild(
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn-ghost', onclick: () => close() }, '取消'),
      saveBtn,
    ),
  )

  body.appendChild(bodyEl)

  async function save() {
    const labelV = label.trim()
    if (!labelV) {
      labelInput.classList.add('err')
      showError('应用名称不能为空')
      return
    }
    labelInput.classList.remove('err')
    let totp = null
    if (totpInput.trim()) {
      totp = parseTotpInput(totpInput, { digits: 6, period: 30, algorithm: 'SHA1' })
      if (!totp) {
        showError('TOTP 密钥无法解析，请检查输入')
        return
      }
    }
    const plain = {
      id: isEdit ? acc.id : null,
      label: labelV,
      dev: draft.dev,
      username,
      password: draft.password,
      urls: draft.urls
        .map((u) => ({ label: (u.label || '').trim() || '网址', url: (u.url || '').trim() }))
        .filter((u) => u.url),
      totp,
      notes: draft.notes,
      tags: tagList(),
      favorite: draft.favorite,
      sort_order: isEdit ? acc.sort_order : undefined,
      deleted_at: isEdit ? acc.deleted_at : 0,
    }
    await vault.saveAccount(plain)
    await refreshAccounts() // 新增/编辑都要重读内存 store（编辑的 plain 是新对象，store 里还是旧引用）
    toast(isEdit ? '已保存' : '已新增账号')
    close()
    // 详情面板若开着，先关掉避免展示旧数据（renderAll 会刷新列表）
    try {
      const d = await import('./detail.js')
      d.closeDetail()
    } catch { /* 忽略 */ }
    emit('renderAll')
  }

  setTimeout(() => labelInput.focus(), 30)
}
