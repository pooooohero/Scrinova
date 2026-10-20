// Scrinova 自动填充 - content script
// 识别登录表单（用户名 / 密码 / 动态验证码），从 Scrinova 取凭证填充；
// 已登录或非登录页面自动退让（不弹不填，手动「填充当前页」不受限）；
// 检测到图形验证码时给出提示（无法自动完成的部分交给用户）。

(function () {
  if (window.__knLoaded) return
  window.__knLoaded = true

  // ---------- 基础工具 ----------

  function send(payload) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'kn-request', payload }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message })
        } else {
          resolve(resp || { ok: false, error: 'no response' })
        }
      })
    })
  }

  function isVisible(el) {
    if (!el || el.disabled || el.readOnly) return false
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return false
    const st = window.getComputedStyle(el)
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05
  }

  /** 元素的“身份特征串”：name/id/autocomplete/placeholder/aria-label + 邻近 label 文本 */
  function signature(el) {
    const parts = [
      el.name || '',
      el.id || '',
      el.getAttribute('autocomplete') || '',
      el.placeholder || '',
      el.getAttribute('aria-label') || '',
      el.getAttribute('data-testid') || '',
    ]
    if (el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
      if (lab) parts.push(lab.textContent || '')
    }
    const wrap = el.closest('label')
    if (wrap) parts.push(wrap.textContent || '')
    // 前置兄弟节点的文字（很多表单把标签放在输入框前面）
    const prev = el.previousElementSibling
    if (prev && /label|span|div|p/i.test(prev.tagName)) parts.push(prev.textContent || '')
    return parts.join(' ').toLowerCase().replace(/\s+/g, ' ').trim()
  }

  const RX = {
    user: /username|user[\s_-]?(name|id|account)?|email|account|login[\s_-]?(name|id)?|phone|mobile|tel|邮箱|账号|帐号|用户名|手机|电话|登录名/,
    code: /one[\s_-]?time[\s_-]?code|otp|totp|verify|verification|vcode|auth[\s_-]?code|sms[\s_-]?code|dynamic|security[\s_-]?code|验证码|动态码|短信码|安全码|口令/,
    captcha: /captcha|verify[\s_-]?(code|img)|vcode|check[\s_-]?code|valid[\s_-]?code|图形验证|验证码图片|看不清/,
    // 搜索框绝不能被当成账号框填充
    search: /search|query|keyword|filter[\s_-]?box|搜索|查询|检索/,
  }

  const NON_TEXT_TYPES = [
    'submit', 'button', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color',
    'search', 'date', 'number', 'url', 'month', 'week', 'time', 'datetime-local',
  ]

  // 登录按钮文本特征（findSubmit 与点击触发保存共用）
  const RX_LOGIN = /登录|登陆|登入|提交|立即登录|sign\s*-?\s?in|log\s*-?\s?in|submit|continue|next|进入|确\s*定|确\s*认/

  function isTextish(el) {
    return ['text', 'email', 'tel', ''].includes((el.type || 'text').toLowerCase())
  }

  /** 用户名必须是「密码框之前」的字段：登录表单里账号框永远在密码框前面 */
  function isBefore(a, b) {
    return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  }

  /**
   * 表单字段分类。策略（按可靠度排序）：
   * 1) 密码框：type=password（最可靠）
   * 2) 动态验证码：autocomplete=one-time-code 或特征串命中
   * 3) 用户名：**只在与密码框同一容器、且位于密码框之前**的文本框里挑选
   *    （避免把密码框后面无关的输入框当成账号，例如邮箱/验证框）
   * 4) 没有密码框时：命中特征串的文本框 > 全页唯一文本框（分步登录）
   * 5) 搜索框、按钮类、隐藏元素一律排除
   */
  function classifyInputs() {
    const inputs = Array.from(document.querySelectorAll('input')).filter(
      (el) => el.type !== 'hidden' && isVisible(el),
    )

    // 1) 密码框
    const pwd = inputs.find((el) => (el.type || '').toLowerCase() === 'password') || null

    // 排除按钮类 / 搜索框，剩下的才是候选文本框
    const usable = inputs.filter((el) => {
      const t = (el.type || 'text').toLowerCase()
      if (NON_TEXT_TYPES.includes(t)) return false
      if (RX.search.test(signature(el))) return false
      if (el === pwd) return false
      return true
    })

    // 2) 动态验证码（排除密码框）
    const code = usable.find((el) => RX.code.test(signature(el))) || null

    // 3) 用户名：与密码框同容器、且位于密码框之前
    let user = null
    if (pwd) {
      const scope = pwd.closest('form') || document.body
      const before = usable.filter(
        (el) => el !== code && isTextish(el) && scope.contains(el) && isBefore(el, pwd),
      )
      const matched = before.filter(
        (el) => RX.user.test(signature(el)) || el.type === 'email' || el.type === 'tel',
      )
      user = matched[0] || before[before.length - 1] || null

      // 极少见：账号框排在密码框后面（仅当前面完全没有候选时才考虑）
      if (!user) {
        const after = usable.filter(
          (el) => el !== code && isTextish(el) && scope.contains(el) && !isBefore(el, pwd),
        )
        user =
          after.find((el) => (el.getAttribute('autocomplete') || '').includes('username')) ||
          after.find((el) => RX.user.test(signature(el))) ||
          null
      }
    } else {
      // 4) 分步登录 / 只有账号的页面
      const texts = usable.filter((el) => el !== code && isTextish(el))
      const matched = texts.filter(
        (el) => RX.user.test(signature(el)) || el.type === 'email' || el.type === 'tel',
      )
      user = matched[0] || (texts.length === 1 ? texts[0] : null)
    }

    return { user, pwd, code }
  }

  /** 诊断：把页面上所有输入框的结构导出（排查填错字段用） */
  function diagnose() {
    const lines = []
    lines.push(`URL: ${location.href}`)
    lines.push(`frames: ${window.top === window ? 'top' : 'iframe'}`)
    const all = Array.from(document.querySelectorAll('input, textarea')).slice(0, 24)
    all.forEach((el, i) => {
      const t = (el.type || el.tagName).toLowerCase()
      const vis = isVisible(el)
      const d = {
        i,
        tag: el.tagName.toLowerCase(),
        type: t,
        name: el.name || '',
        id: el.id || '',
        autocomplete: el.getAttribute('autocomplete') || '',
        placeholder: el.placeholder || '',
        readonly: el.readOnly,
        disabled: el.disabled,
        visible: vis,
        valueLen: (el.value || '').length,
        rect: (() => {
          const r = el.getBoundingClientRect()
          return `${Math.round(r.width)}x${Math.round(r.height)}`
        })(),
      }
      lines.push(
        `[${d.i}] ${d.tag}/${d.type} name="${d.name}" id="${d.id}" ac="${d.autocomplete}" ph="${d.placeholder}" vis=${d.visible} ro=${d.readonly} size=${d.rect}`,
      )
    })
    const f = classifyInputs()
    const name = (el) => (el ? `${el.tagName.toLowerCase()}/${(el.type || '').toLowerCase()}#${el.id || ''}[${el.name || ''}]` : 'null')
    lines.push(`=> 判定 user=${name(f.user)} pwd=${name(f.pwd)} code=${name(f.code)}`)
    const sb = findSubmit(f.pwd)
    lines.push(
      `=> 提交按钮 ${
        sb
          ? `${sb.tagName.toLowerCase()}#${sb.id || ''}"${((sb.innerText || sb.value || sb.textContent || '') + '')
              .trim()
              .slice(0, 14)}"`
          : 'null'
      }`,
    )
    return lines.join('\n')
  }

  // ---------- 已登录 / 非登录页识别（只拦自动填充，不拦手动触发） ----------

  /**
   * 页面是否已处于登录态。最强特征是「退出/登出」入口：
   * 文本命中或 href 带 logout/signout。命中后自动填充一律退让——
   * 已登录的页面上往残余输入框里灌凭证既是打扰也可能填进改密表单。
   */
  let loggedInCache = { at: 0, val: false }

  function looksLoggedIn() {
    // 3 秒缓存：聚焦/自动尝试会频繁调用，大页面全量扫描别重复做
    const now = Date.now()
    if (now - loggedInCache.at < 3000) return loggedInCache.val
    let found = false
    const nodes = document.querySelectorAll(
      'a, button, [role=button], [href*="logout"], [href*="signout"], [href*="logoff"]',
    )
    for (const el of nodes) {
      const label = ((el.innerText || el.textContent || '') + '').trim().toLowerCase()
      const href = (el.getAttribute('href') || '').toLowerCase()
      if (/log\s*-?\s*out|sign\s*-?\s*out|log\s*-?\s*off|退出登录|退出帐号|退出账号|注销登录|登出/.test(label)) {
        found = true
        break
      }
      if (label === '退出' || label === '注销') {
        found = true
        break
      }
      if (/\/(logout|signout|sign-out|logoff|log-off)/.test(href)) {
        found = true
        break
      }
    }
    loggedInCache = { at: now, val: found }
    return found
  }

  /**
   * 字段周围是否像登录场景（供「无密码框」的独立账号框使用，
   * 区分分步登录页 vs 订阅框 / 评论框等非登录输入）：邻近存在登录类按钮，
   * 或字段显式声明了 autocomplete=username。
   */
  function loginContextNear(field) {
    if ((field.getAttribute('autocomplete') || '').toLowerCase().includes('username')) return true
    const scope = field.closest('form') || document.body
    const btns = scope.querySelectorAll('button, input[type=submit], [role=button]')
    for (const b of btns) {
      if (!isVisible(b)) continue
      if (RX_LOGIN.test(((b.innerText || b.value || b.textContent || '') + '').trim())) return true
    }
    return false
  }

  /** 图形验证码检测（用于提示用户手动完成） */
  function detectCaptcha() {
    const nodes = Array.from(document.querySelectorAll('img, canvas, svg'))
    for (const el of nodes) {
      if (el.tagName === 'SVG' && el.closest('[class*="icon"],[class*="logo"]')) continue
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      const sig = `${el.id || ''} ${el.className || ''} ${el.getAttribute && (el.getAttribute('src') || '')} ${el.getAttribute && (el.getAttribute('alt') || '')}`.toLowerCase()
      if (RX.captcha.test(sig)) return el
      // 小尺寸图片（典型验证码尺寸）且附近有输入框
      const nearInput = el.parentElement && el.parentElement.querySelector('input')
      if (el.tagName === 'IMG' && r.width >= 60 && r.width <= 220 && r.height >= 20 && r.height <= 90 && nearInput) return el
    }
    return null
  }

  function setValue(el, value) {
    if (!el || value == null || value === '') return
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    el.dispatchEvent(new Event('blur', { bubbles: true }))
  }

  // ---------- 统一提示（右上角卡片堆叠，全站样式一致） ----------

  const NOTIFY_KINDS = {
    ok: '#0ca678',
    warn: '#ff9500',
    error: '#ff3b30',
    info: '#0a84ff',
  }

  let notifyStack = null

  function notifyStackEl() {
    if (!notifyStack || !document.body.contains(notifyStack)) {
      notifyStack = document.createElement('div')
      notifyStack.style.cssText =
        'position:fixed;top:16px;right:16px;z-index:2147483647;display:flex;flex-direction:column;align-items:flex-end;gap:8px;max-width:min(460px,92vw)'
      document.body.appendChild(notifyStack)
    }
    return notifyStack
  }

  /**
   * 统一卡片基底：白底圆角 + 左侧类型色条 + 应用图标，附进右上角堆叠容器。
   * kind: ok / warn / error / info
   * 返回 { body, close }；内容用 addCardText / addCardButtons 按顺序塞进 body。
   */
  function makeCard(kind, opts) {
    const card = document.createElement('div')
    card.style.cssText = `display:flex;align-items:flex-start;gap:10px;background:#fff;color:#1d1d1f;
      font:13px/1.5 system-ui;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.22);
      border:1px solid rgba(0,0,0,.08);border-left:3px solid ${NOTIFY_KINDS[kind] || NOTIFY_KINDS.ok};
      padding:10px 12px;max-width:100%;overflow:hidden`
    const logo = document.createElement('img')
    logo.src = chrome.runtime.getURL('icons/32.png')
    logo.style.cssText = 'width:20px;height:20px;border-radius:5px;flex:none;margin-top:1px'
    const body = document.createElement('div')
    body.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:8px'
    card.append(logo, body)
    body.__knCard = card
    const close = () => {
      card.style.transition = 'opacity .16s, transform .16s'
      card.style.opacity = '0'
      card.style.transform = 'translateX(12px)'
      window.setTimeout(() => card.remove(), 160)
    }
    notifyStackEl().appendChild(card)
    // 简单限流：最多同时 4 张卡，超出的收起最旧的
    const cards = notifyStackEl().children
    while (cards.length > 4) cards[0].remove()
    if (!(opts && opts.sticky)) {
      window.setTimeout(close, opts && opts.ttl ? opts.ttl : 3200)
    }
    return { body, close, card }
  }

  function addCardText(body, text, opts) {
    const span = document.createElement('span')
    span.textContent = text
    span.style.cssText = 'display:block;word-break:break-word' + (opts && opts.strong ? ';font-weight:600' : '')
    body.appendChild(span)
    return span
  }

  /** 按钮行：primary 用实心主色，其余描边次要样式 */
  function addCardButtons(body, buttons) {
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap'
    for (const b of buttons) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.textContent = b.label
      if (b.link) {
        btn.style.cssText =
          'flex:none;border:none;background:none;color:#6e6e73;cursor:pointer;font:inherit;font-size:12px;padding:0 2px'
      } else if (b.primary) {
        btn.style.cssText =
          'flex:none;height:28px;padding:0 14px;border:none;border-radius:7px;background:#087f5c;color:#fff;cursor:pointer;font:inherit;font-weight:600'
      } else {
        btn.style.cssText =
          'flex:none;height:28px;padding:0 10px;border:1px solid rgba(0,0,0,.14);border-radius:7px;background:#fff;cursor:pointer;font:inherit'
      }
      if (b.title) btn.title = b.title
      btn.onclick = () => {
        closeCard(body)
        b.onClick && b.onClick(b.value)
      }
      row.appendChild(btn)
    }
    body.appendChild(row)
    return row
  }

  /** 由 body 反查卡片并关闭（供按钮回调用） */
  function closeCard(body) {
    const card = body.__knCard
    if (!card) return
    card.style.transition = 'opacity .16s, transform .16s'
    card.style.opacity = '0'
    card.style.transform = 'translateX(12px)'
    window.setTimeout(() => card.remove(), 160)
  }

  /** 轻提示：toast(text, kind?, action?)，kind 缺省 ok，action = { label, onClick } */
  function toast(text, kind, action) {
    const { body } = makeCard(kind || 'ok', action ? { ttl: 8000 } : undefined)
    addCardText(body, text)
    if (action) addCardButtons(body, [{ label: action.label, primary: true, onClick: action.onClick }])
  }

  /** 扩展设置（popup 里配置），默认值见下 */
  function getSetting(key, def) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ [key]: def }, (o) => {
          resolve(chrome.runtime.lastError ? def : o[key])
        })
      } catch {
        resolve(def)
      }
    })
  }

  function setSetting(key, value) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.set({ [key]: value }, () => resolve(!chrome.runtime.lastError))
      } catch {
        resolve(false)
      }
    })
  }

  // ---------- 站点规则（黑名单）----------
  // siteRules: { [hostname]: 'never-ask'（不再询问保存）| 'never-fill'（不再自动填充） }
  function getHost() {
    return location.hostname.replace(/^www\./, '').toLowerCase()
  }

  async function getSiteRule() {
    const rules = await getSetting('siteRules', {})
    return rules[getHost()] || null
  }

  async function setSiteRule(rule) {
    const rules = await getSetting('siteRules', {})
    if (rule) rules[getHost()] = rule
    else delete rules[getHost()]
    return setSetting('siteRules', rules)
  }

  /**
   * 找登录/提交按钮。优先级：
   * 1) 文本命中（登录/登陆/登入/提交/sign in/log in/submit…）
   * 2) 表单内 type=submit
   * 3) 表单内唯一的按钮
   * 只在密码框所在的表单/容器里找，避免点到页面别处的按钮。
   */
  function findSubmit(pwd) {
    const scope = (pwd && pwd.closest('form')) || document.body
    const nodes = Array.from(
      scope.querySelectorAll('button, input[type=submit], input[type=button], [role=button]'),
    ).filter((el) => isVisible(el) && !el.disabled)
    if (!nodes.length) return null

    const label = (el) =>
      ((el.innerText || el.value || el.textContent || '') + '').trim().toLowerCase()
    // 次要操作：绝不能被当成登录按钮
    const RX_NO = /取消|重置|忘记|注册|切换|返回|清空|关闭|退出/
    const positive = (el) => !RX_NO.test(label(el))

    // 1) 文本命中
    const byText = nodes.find((el) => positive(el) && RX_LOGIN.test(label(el)))
    if (byText) return byText

    // 2) 显式 submit：input[type=submit] 优先（一定是提交控件）
    const byInput = nodes.find((el) => el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'submit')
    if (byInput) return byInput
    const byBtnAttr = nodes.find(
      (el) =>
        el.tagName === 'BUTTON' &&
        (el.getAttribute('type') || '').toLowerCase() === 'submit' &&
        positive(el),
    )
    if (byBtnAttr) return byBtnAttr

    // 3) 容器内唯一按钮，且不像次要操作
    const btns = nodes.filter((el) => el.tagName === 'BUTTON' && positive(el))
    return btns.length === 1 ? btns[0] : null
  }

  /** 触发提交（点击；必要时补一次 requestSubmit） */
  function submitForm(btn, pwd) {
    try {
      btn.click()
    } catch {
      /* 忽略 */
    }
    // 有些站点按钮是装饰性的，真正提交挂在 form 上
    setTimeout(() => {
      const form = pwd && pwd.closest('form')
      if (form && typeof form.requestSubmit === 'function') {
        // 仅当点击后看起来没反应（表单还在、密码框仍有值）时才补
        try {
          form.requestSubmit()
        } catch {
          /* 忽略 */
        }
      }
    }, 600)
  }

  // （原居中多账号弹层已删除：多账号统一走字段锚定下拉 openAnchor）

  /**
   * 页内询问卡（替代 confirm，右上角统一卡片）。
   * 返回 true（点了主操作）/ false（拒绝或超时）/ 'never'（点了 neverLabel「此站点不再询问」）
   */
  function askBanner(text, primaryLabel, neverLabel) {
    return new Promise((resolve) => {
      const { body, close } = makeCard('info', { sticky: true })
      const done = (val) => {
        window.clearTimeout(tm)
        close()
        resolve(val)
      }
      addCardText(body, text)
      const buttons = [
        { label: '不保存', onClick: () => done(false) },
        { label: primaryLabel, primary: true, onClick: () => done(true) },
      ]
      if (neverLabel) {
        buttons.push({
          label: neverLabel,
          link: true,
          title: '此站点不再弹出保存/更新询问（可在扩展弹窗里恢复）',
          onClick: () => done('never'),
        })
      }
      addCardButtons(body, buttons)
      const tm = window.setTimeout(() => done(false), 15000)
    })
  }

  /**
   * 多候选更新卡：列出候选账号让用户点选（右上角统一卡片）。
   * 返回选中的账号 / null（不更新）/ 'never'（此站点不再询问）
   */
  function pickUpdateBanner(candidates) {
    return new Promise((resolve) => {
      const { body, close } = makeCard('info', { sticky: true })
      const done = (val) => {
        window.clearTimeout(tm)
        close()
        resolve(val)
      }
      addCardText(body, '本次输入的凭证与 Scrinova 已存不同，要更新哪个账号？', { strong: true })
      for (const acc of candidates) {
        const b = document.createElement('button')
        b.type = 'button'
        b.style.cssText =
          'display:block;width:100%;text-align:left;border:1px solid rgba(0,0,0,.14);background:#fff;padding:6px 10px;border-radius:8px;cursor:pointer;font:inherit'
        const n = document.createElement('div')
        n.style.cssText = 'font-weight:600'
        n.textContent = acc.title
        const s = document.createElement('div')
        s.style.cssText = 'font-size:11px;color:#6e6e73'
        s.textContent = acc.username || ''
        b.append(n, s)
        b.onmouseenter = () => (b.style.background = 'rgba(8,127,92,.08)')
        b.onmouseleave = () => (b.style.background = '#fff')
        b.onclick = () => done(acc)
        body.appendChild(b)
      }
      addCardButtons(body, [
        { label: '不保存', onClick: () => done(null) },
        {
          label: '此站点不再询问',
          link: true,
          title: '此站点不再弹出保存/更新询问（可在扩展弹窗里恢复）',
          onClick: () => done('never'),
        },
      ])
      const tm = window.setTimeout(() => done(null), 20000)
    })
  }

  // ---------- 主流程 ----------

  // 自动尝试只做一次；popup 的「填充当前页」强制重试
  let autoTried = false

  // TOTP 填充状态（供验证码框再次聚焦时过期重填）
  let totpState = null // { el, accountId, at }

  /** 把账号填进当前表单字段（账号名/密码/TOTP），返回已填充项列表 */
  async function fillAccount(f, acc) {
    const filled = []
    if (f.user && acc.username) {
      setValue(f.user, acc.username)
      filled.push('账号')
    }
    if (f.pwd && acc.password) {
      setValue(f.pwd, acc.password)
      filled.push('密码')
    }
    if (f.code) {
      const r = await send({ type: 'totp', account_id: acc.id })
      if (r.ok && r.code) {
        setValue(f.code, r.code)
        filled.push('验证码')
        totpState = { el: f.code, accountId: acc.id, at: Date.now() }
      }
    }
    return filled
  }

  async function tryFill(force) {
    if (autoTried && !force) return
    const f = classifyInputs()
    if (!f.pwd && !f.user && !f.code) return
    if (f.pwd && f.pwd.value && !force) return
    if (!force && (await getSiteRule()) === 'never-fill') return
    // 已登录页面：自动填充一律退让（手动「填充当前页」不受影响）
    if (!force && looksLoggedIn()) return
    // 页面只有账号框（无密码框/验证码框）：可能是分步登录，也可能是订阅框、
    // 评论框等非登录输入——仅当字段显式 autocomplete=username 或邻近有登录类
    // 按钮时才自动填充，其余情况交给用户聚焦字段时的手动选择
    if (!force && !f.pwd && !f.code && !loginContextNear(f.user)) return
    autoTried = true

    const res = await send({ type: 'get', url: location.href })
    if (!res.ok) {
      if (force) {
        const map = {
          locked: 'Scrinova 已锁定，请先在应用中解锁',
          'scrinova not running': 'Scrinova 未运行，请先启动应用',
        }
        toast(map[res.error] || '无法连接 Scrinova：' + (res.error || ''), 'warn')
      }
      return
    }
    const list = (res.accounts || []).filter((a) => a.username || a.password)
    if (!list.length) {
      if (force) toast('Scrinova 里没有匹配本站点的账号（检查账号地址的主机名）', 'warn')
      return
    }

    if (list.length > 1) {
      // 多账号：不再弹居中弹层，直接把账号下拉锚定在账号框/密码框下方
      const anchor = f.user || f.pwd
      if (anchor) {
        openAnchor(list, anchor)
        return
      }
      toast('匹配到多个账号，请点击登录框选择要填充的账号', 'warn')
      return
    }
    const acc = list[0]

    const hasCaptcha = !!detectCaptcha()
    const filled = await fillAccount(f, acc)

    const summary = filled.length
      ? `已填充 ${acc.title}：${filled.join(' / ')}`
      : '未找到可填充的字段（页面结构可能较特殊）'
    const btn = findSubmit(f.pwd)

    // 有图形验证码：绝不自动提交，交给用户输完再点
    if (filled.length && hasCaptcha) {
      toast(`${summary}；检测到图形验证码，请输入后点登录`, 'warn')
      return
    }
    // 有登录按钮：按设置自动提交，或给一个可点的「登录」按钮
    if (filled.length && btn) {
      const auto = await getSetting('autoSubmit', true)
      if (auto) {
        toast(`${summary}，正在登录…`)
        setTimeout(() => submitForm(btn, f.pwd), 250)
      } else {
        toast(summary, 'ok', { label: '登录', onClick: () => submitForm(btn, f.pwd) })
      }
      return
    }
    if (filled.length || force) {
      toast(summary, filled.length ? undefined : 'warn')
    }
  }

  // ---------- 保存 / 更新检测 ----------
  // 触发源：① form submit ② 登录类按钮点击（SPA 登录大量不走 form submit）③ 输入框内回车。
  // 多个触发源经 500ms 防抖合并；执行时重新读字段值，保证拿到的是最新输入。
  let saveTimer = 0
  let saveBusy = false

  function scheduleSaveCapture() {
    if (saveBusy || anchorBox) return
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(runSaveCapture, 500)
  }

  async function runSaveCapture() {
    const f = classifyInputs()
    if (!f.pwd || !f.pwd.value) return
    if (saveBusy) return
    if ((await getSiteRule()) === 'never-ask') return
    saveBusy = true
    try {
      const password = f.pwd.value
      const username = f.user ? f.user.value : ''
      const res = await send({ type: 'get', url: location.href })
      const list = (res.ok && res.accounts) || []

      if (list.length) {
        // 先按用户名精确匹配；匹配不上（或没填用户名）时列出候选让用户选，绝不静默选第一个
        const sameUser = list.filter((a) => a.username && a.username === username)
        const candidates = sameUser.length ? sameUser : list

        if (candidates.length === 1) {
          const match = candidates[0]
          if (match.password === password) return
          const yes = await askBanner(
            `Scrinova 中「${match.title}」的密码与本次输入不同，要更新吗？`,
            '更新',
            '此站点不再询问',
          )
          if (yes === 'never') {
            await setSiteRule('never-ask')
            toast('已设置：此站点不再弹出保存/更新询问')
            return
          }
          if (!yes) return
          const r = await send({ type: 'update', account_id: match.id, password, username })
          toast(r.ok ? '已更新 Scrinova 中的密码（旧密码保留在历史中）' : '更新失败：' + (r.error || ''), r.ok ? undefined : 'error')
          return
        }

        const picked = await pickUpdateBanner(candidates)
        if (picked === 'never') {
          await setSiteRule('never-ask')
          toast('已设置：此站点不再弹出保存/更新询问')
          return
        }
        if (!picked) return
        if (picked.password === password) return
        const r = await send({ type: 'update', account_id: picked.id, password, username })
        toast(r.ok ? `已更新「${picked.title}」的密码（旧密码保留在历史中）` : '更新失败：' + (r.error || ''), r.ok ? undefined : 'error')
        return
      }

      const yes = await askBanner('将该登录凭证保存到 Scrinova？', '保存', '此站点不再询问')
      if (yes === 'never') {
        await setSiteRule('never-ask')
        toast('已设置：此站点不再弹出保存/更新询问')
        return
      }
      if (!yes) return
      const r = await send({
        type: 'save',
        url: location.origin + location.pathname,
        username,
        password,
        title: location.hostname,
      })
      toast(r.ok ? '已保存到 Scrinova' : '保存失败：' + (r.error || ''), r.ok ? undefined : 'error')
    } finally {
      saveBusy = false
    }
  }

  // ① form submit（原有路径，传统表单登录/跳转前触发）
  document.addEventListener('submit', scheduleSaveCapture, true)

  // ② 登录类按钮点击。为避免误触发（显示密码、切换登录方式等按钮），
  //    仅当按钮文本命中登录特征、或正是 findSubmit 选中的提交按钮时才触发
  document.addEventListener(
    'click',
    (e) => {
      const t =
        e.target instanceof Element
          ? e.target.closest('button, input[type=submit], input[type=button], [role=button], a')
          : null
      if (!t || t.disabled) return
      const label = ((t.innerText || t.value || t.textContent || '') + '').trim()
      if (/取消|重置|忘记|切换|返回|清空|关闭|退出/.test(label)) return
      const f = classifyInputs()
      if (!f.pwd || !f.pwd.value) return
      if (!RX_LOGIN.test(label) && findSubmit(f.pwd) !== t) return
      scheduleSaveCapture()
    },
    true,
  )

  // ③ 输入框内回车（分步登录、无表单页面的常见提交方式）
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter') return
      if (!(e.target instanceof HTMLInputElement)) return
      scheduleSaveCapture()
    },
    true,
  )

  // ---------- 字段级填充入口（锚定下拉）+ TOTP 过期重填 ----------
  let anchorBox = null
  let anchorField = null
  let anchorSuppressed = null // 关闭后：该字段 blur 前不再自动弹
  let anchorCleanup = null

  function closeAnchor() {
    if (anchorCleanup) anchorCleanup()
  }

  /** 在字段正下方弹出账号下拉；点选后按该账号填充并直接登录 */
  function openAnchor(list, field) {
    closeAnchor()
    anchorField = field
    const box = document.createElement('div')
    anchorBox = box
    box.style.cssText =
      'position:absolute;z-index:2147483647;background:#fff;color:#1d1d1f;font:13px/1.5 system-ui;border-radius:10px;box-shadow:0 12px 36px rgba(0,0,0,.22);padding:6px;max-width:380px;border:1px solid rgba(0,0,0,.08)'

    /** 精确定位：始终贴住字段正下方；页面/内层容器滚动、窗口缩放都实时跟随 */
    const place = () => {
      if (!document.contains(field)) {
        cleanup()
        return
      }
      const r = field.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) {
        cleanup()
        return
      }
      box.style.top = r.bottom + window.scrollY + 4 + 'px'
      const left = Math.max(
        4,
        Math.min(
          r.left + window.scrollX,
          window.scrollX + document.documentElement.clientWidth - box.offsetWidth - 4,
        ),
      )
      box.style.left = left + 'px'
      box.style.minWidth = Math.max(Math.round(r.width), 240) + 'px'
    }

    let idx = 0
    const itemBtns = []
    const paint = () =>
      itemBtns.forEach((b, i) => (b.style.background = i === idx ? 'rgba(8,127,92,.12)' : 'none'))
    const cleanup = () => {
      anchorCleanup = null
      anchorBox = null
      anchorField = null
      field.removeEventListener('input', onFieldInput)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onOutside, true)
      box.remove()
    }
    const done = (val) => {
      anchorSuppressed = field
      cleanup()
      if (val) fillFromAnchor(val)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        done(null)
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        idx = (idx + 1) % itemBtns.length
        paint()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        idx = (idx - 1 + itemBtns.length) % itemBtns.length
        paint()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        done(itemBtns[idx] ? list[idx] : null)
      }
    }
    const onOutside = (e) => {
      if (box.contains(e.target) || e.target === field) return
      done(null)
    }
    // 用户开始手动输入 → 收起下拉，交还给用户（不与提交快捷键抢 Enter）
    const onFieldInput = () => done(null)

    list.forEach((acc, i) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.style.cssText =
        'display:block;width:100%;text-align:left;border:none;background:none;padding:7px 9px;border-radius:8px;cursor:pointer;font:inherit'
      const name = document.createElement('div')
      name.style.cssText = 'font-weight:600'
      name.textContent = acc.title
      const sub = document.createElement('div')
      sub.style.cssText = 'font-size:11px;color:#6e6e73'
      sub.textContent = acc.username || ''
      btn.append(name, sub)
      btn.onmouseenter = () => {
        idx = i
        paint()
      }
      btn.onclick = () => done(acc)
      box.appendChild(btn)
      itemBtns.push(btn)
    })

    paint()
    document.body.appendChild(box)
    place() // 先入文档拿到宽度，再精确定位
    anchorCleanup = cleanup
    document.addEventListener('keydown', onKey, true)
    field.addEventListener('input', onFieldInput)
    // 捕获阶段监听滚动：页面与任何内层滚动容器都能带动下拉跟随字段
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    // 延后一拍注册，避免打开下拉的那次点击立刻把它关掉
    window.setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0)
  }

  /**
   * 选中账号后：填充 + 直接按已选账号自动登录。
   * 有图形验证码绝不自动提交；autoSubmit 关闭时给一个可点的「登录」按钮。
   */
  async function fillFromAnchor(acc) {
    const f = classifyInputs()
    const filled = await fillAccount(f, acc)
    if (!filled.length) {
      toast('未找到可填充的字段（页面结构可能较特殊）', 'warn')
      return
    }
    const summary = `已填充 ${acc.title}：${filled.join(' / ')}`
    const btn = findSubmit(f.pwd)
    if (detectCaptcha()) {
      toast(`${summary}；检测到图形验证码，请输入后点登录`, 'warn')
      return
    }
    if (btn) {
      const auto = await getSetting('autoSubmit', true)
      if (auto) {
        toast(`${summary}，正在登录…`)
        setTimeout(() => submitForm(btn, f.pwd), 250)
      } else {
        toast(summary, 'ok', { label: '登录', onClick: () => submitForm(btn, f.pwd) })
      }
      return
    }
    toast(summary)
  }

  async function openAnchorFor(field) {
    if ((await getSiteRule()) === 'never-fill') return
    const res = await send({ type: 'get', url: location.href })
    if (!res.ok) return
    if (document.activeElement !== field) return // 等待期间焦点已离开
    const list = (res.accounts || []).filter((a) => a.username || a.password)
    if (!list.length) return
    openAnchor(list, field)
  }

  /** 聚焦验证码框且距上次填充超过 20 秒（30 秒码留足余量）→ 取当前码回填 */
  async function refreshTotp() {
    if (!totpState) return
    const r = await send({ type: 'totp', account_id: totpState.accountId })
    if (r.ok && r.code) {
      setValue(totpState.el, r.code)
      totpState.at = Date.now()
      toast('验证码已刷新')
    }
  }

  // 聚焦登录相关字段 → 弹锚定下拉（字段已填过/黑名单/其他弹层打开时不弹）
  document.addEventListener(
    'focusin',
    (e) => {
      const el = e.target
      if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly) return
      const t = (el.type || 'text').toLowerCase()
      if (NON_TEXT_TYPES.includes(t) && t !== 'password') return
      if (saveBusy || anchorBox) return

      const f = classifyInputs()
      if (el !== f.user && el !== f.pwd && el !== f.code) return

      // TOTP 过期重填路径
      if (el === f.code && totpState && totpState.el === el) {
        if (Date.now() - totpState.at > 20000) refreshTotp()
        return
      }

      // 已登录页面 / 非登录输入（无密码框且不像登录场景）：聚焦时不弹账号下拉
      if (looksLoggedIn()) return
      if (!f.pwd && !f.code && !loginContextNear(el)) return

      if (anchorSuppressed === el) return
      // 任一关键字段已有值（自动填充过或用户已输入）就不打扰
      if ((f.pwd && f.pwd.value) || (f.user && f.user.value)) return
      openAnchorFor(el)
    },
    true,
  )

  // 字段失焦后解除同字段的弹层抑制（下次聚焦重新允许弹出）
  document.addEventListener(
    'focusout',
    (e) => {
      if (anchorSuppressed && e.target === anchorSuppressed) anchorSuppressed = null
    },
    true,
  )

  // 初次 + SPA 变化（内部有「只自动尝试一次」的闸门）
  setTimeout(() => tryFill(false), 800)
  let debounce = 0
  const mo = new MutationObserver(() => {
    window.clearTimeout(debounce)
    debounce = window.setTimeout(() => tryFill(false), 1000)
  })
  mo.observe(document.documentElement, { childList: true, subtree: true })

  // popup 手动触发：强制重试 / 诊断字段
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return
    if (msg.type === 'kn-fill-now') {
      tryFill(true)
    } else if (msg.type === 'kn-diagnose') {
      let text = ''
      try {
        text = diagnose()
      } catch (e) {
        text = '诊断失败：' + (e && e.message ? e.message : e)
      }
      sendResponse({ ok: true, text })
    }
  })
})()
