// Scrinova 自动填充 - content script
// 识别登录表单（用户名 / 密码 / 动态验证码），从 Scrinova 取凭证填充；
// 已登录或非登录页面自动退让（不弹不填，手动「填充当前页」不受限）；
// 检测到图形验证码时给出提示（无法自动完成的部分交给用户）。
// 数据面：常规填充一律本机金库；仅页面 URL 带 ?scrfill=<token>（桌面端
// 「打开并填充」的一次性桥接标记）时才经 Native Messaging 取桌面账号。

(function () {
  // ---------- 僵尸防护 ----------
  // 扩展重载/更新后，旧页面里驻留的旧脚本（定时器/监听器仍在跑）的 chrome.runtime
  // 通道已随旧 context 销毁，任何 runtime 调用都会抛 "Extension context invalidated"。
  // 约定：健康脚本每 5s 续期 window.__knAlive；新脚本注入时看到 15s 内的新鲜心跳则
  // 退让，看到陈旧残留（僵尸无法续期）则接管。检测到失效即 retire()：停活动循环、
  // 清注入标志，给重载后的新脚本让路。
  if (Number(window.__knAlive) && Date.now() - Number(window.__knAlive) < 15000) return
  window.__knAlive = Date.now()

  let ctxDead = false
  const retireJobs = []

  function extCtxValid() {
    try {
      return !!(chrome.runtime && chrome.runtime.id)
    } catch {
      return false
    }
  }

  function retire() {
    if (ctxDead) return
    ctxDead = true
    for (const job of retireJobs) {
      try { job() } catch { /* 忽略 */ }
    }
    try { delete window.__knAlive } catch { window.__knAlive = 0 }
  }

  // 心跳：健康续牌；发现通道失效立即自杀（不依赖「恰好再调一次 send」）
  const hbTimer = window.setInterval(() => {
    if (!extCtxValid()) {
      retire()
      return
    }
    window.__knAlive = Date.now()
  }, 5000)
  retireJobs.push(() => window.clearInterval(hbTimer))

  // ---------- 基础工具 ----------

  function send(payload) {
    return new Promise((resolve) => {
      if (!extCtxValid()) return resolve({ ok: false, error: 'ext-invalid' })
      try {
        chrome.runtime.sendMessage({ type: 'kn-request', payload }, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message })
          } else {
            resolve(resp || { ok: false, error: 'no response' })
          }
        })
      } catch {
        // context invalidated：扩展已重载/更新，本脚本随即退役
        resolve({ ok: false, error: 'ext-invalid' })
      }
    })
  }

  /** 桌面端「打开并填充」的一次性桥接标记（?scrfill=<hex>）：只有页面 URL 带
      它时 get 才带 fill_token 经 NM 桥接取桌面数据——独立版不做常规探测 */
  function readFillToken() {
    try {
      // 令牌可能在 search，也可能被拼进 hash 段（SPA 地址 …/#/login?scrfill=…）
      const h = window.location.hash || ''
      const qi = h.indexOf('?')
      const t =
        new URLSearchParams(window.location.search).get('scrfill') ||
        (qi >= 0 ? new URLSearchParams(h.slice(qi + 1)).get('scrfill') : '')
      return t && /^[a-f0-9]{16,64}$/i.test(t) ? t : ''
    } catch {
      return ''
    }
  }

  /** 桥接完成后从地址栏清掉标记（replaceState，不触发导航 / 不留历史）：
      刷新 / 分享 / 重定向不会再带着一次性 token 误触发桌面桥接 */
  function stripFillToken() {
    try {
      const u = new URL(window.location.href)
      let changed = false
      if (u.searchParams.has('scrfill')) {
        u.searchParams.delete('scrfill')
        changed = true
      }
      // hash 段里的令牌也要清（SPA 地址 …/#/login?scrfill=…）
      const qi = u.hash.indexOf('?')
      if (qi >= 0) {
        const hp = new URLSearchParams(u.hash.slice(qi + 1))
        if (hp.has('scrfill')) {
          hp.delete('scrfill')
          const rest = hp.toString()
          u.hash = u.hash.slice(0, qi) + (rest ? '?' + rest : '')
          changed = true
        }
      }
      if (!changed) return
      window.history.replaceState(null, '', u.pathname + u.search + u.hash)
    } catch {
      /* 忽略 */
    }
  }

  // 注意：这里**不**排除 readOnly —— 不少站点给账号/密码框加 readonly 挡自动填充，
  // 真正写入时由 setValue 先解除 readonly（见下方），不能因此在分类阶段就把字段丢掉
  function isVisible(el) {
    if (!el || el.disabled) return false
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
    // 动态码（TOTP）强信号：命中时优先于一般 code 特征
    otp: /one[\s_-]?time[\s_-]?code|otp|totp|2fa|two[\s_-]?factor|authenticator|动态码|动态口令/,
    captcha: /captcha|verify[\s_-]?(code|img)|vcode|check[\s_-]?code|valid[\s_-]?code|图形验证|验证码图片|看不清/,
    // 短信验证码：另一类验证码，动态码（TOTP）填进去站点只会报「验证码错误」
    sms: /sms[\s_-]?code|短信验证?码|手机验证?码/,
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
   * 深度查询：穿透开放 shadow root。
   * 有些站点把登录框封装进自定义元素（<login-form> 的 shadow 里），
   * 普通 document.querySelectorAll 完全看不到那些 input，表现就是「完全不填充」。
   */
  function deepQueryAll(selector, root) {
    const out = []
    const walk = (node) => {
      if (!node || !node.querySelectorAll) return
      out.push(...node.querySelectorAll(selector))
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot)
      }
    }
    walk(root || document)
    return out
  }

  /** 密码类字段的名称特征（type=text 但实际是密码框时的兜底判定） */
  const RX_PWD = /passw|passwd|pwd|密码|口令|\bpin\b/

  /**
   * 伪密码框：type=text 但用 CSS 把字遮起来。
   * 部分国产站点为挡自动填充会把密码框写成 text + -webkit-text-security:disc，
   * 单看 type 会判定「没有密码框」而只填账号。
   */
  function looksMaskedText(el) {
    try {
      const st = window.getComputedStyle(el)
      const ts = (st.webkitTextSecurity || st.getPropertyValue('-webkit-text-security') || '')
        .trim()
        .toLowerCase()
      return ts !== '' && ts !== 'none'
    } catch {
      return false
    }
  }

  /**
   * 表单字段分类。策略（按可靠度排序）：
   * 1) 密码框：type=password（最可靠）
   * 2) 动态验证码（TOTP）：强信号优先，图形验证码/短信码字段一律排除
   * 3) 用户名：**只在与密码框同一容器、且位于密码框之前**的文本框里挑选
   *    （避免把密码框后面无关的输入框当成账号，例如邮箱/验证框）
   * 4) 没有密码框时：命中特征串的文本框 > 全页唯一文本框（分步登录）
   * 5) 搜索框、按钮类、隐藏元素一律排除
   */
  function classifyInputs() {
    const inputs = deepQueryAll('input').filter(
      (el) => (el.type || '').toLowerCase() !== 'hidden' && isVisible(el),
    )

    // 1) 密码框：type=password 最可靠；没有时退到「遮字文本框 / 名称含密码」
    let pwd = inputs.find((el) => (el.type || '').toLowerCase() === 'password') || null
    if (!pwd) {
      pwd =
        inputs.find((el) => isTextish(el) && looksMaskedText(el)) ||
        inputs.find(
          (el) => isTextish(el) && RX_PWD.test(signature(el)) && !RX.code.test(signature(el)),
        ) ||
        null
    }

    // 排除按钮类 / 搜索框，剩下的才是候选文本框
    const usable = inputs.filter((el) => {
      const t = (el.type || 'text').toLowerCase()
      if (NON_TEXT_TYPES.includes(t)) return false
      if (RX.search.test(signature(el))) return false
      if (el === pwd) return false
      return true
    })

    // 2) 动态验证码（TOTP）：强信号（one-time-code / otp / 动态码）优先，其次一般特征；
    //    图形验证码 / 短信码字段不参与判定（见 isOtherCodeField）
    const code =
      usable.find(
        (el) => RX.otp.test(signature(el)) && !RX_PWD.test(signature(el)) && !isOtherCodeField(el),
      ) ||
      usable.find(
        (el) => RX.code.test(signature(el)) && !RX_PWD.test(signature(el)) && !isOtherCodeField(el),
      ) ||
      null

    const pickUser = (list) => {
      const named = list.filter(
        (el) =>
          (RX.user.test(signature(el)) || el.type === 'email' || el.type === 'tel') &&
          // 短信验证码框带「手机」字样，会被 RX.user 误命中，这里排除
          !RX.sms.test(signature(el)),
      )
      return named[0] || null
    }

    // 3) 用户名：优先「密码框之前、同一容器内」，找不到再放宽到全文档
    let user = null
    if (pwd) {
      const scope = pwd.closest('form') || document.body
      const before = usable.filter(
        (el) =>
          el !== code &&
          isTextish(el) &&
          scope.contains(el) &&
          isBefore(el, pwd) &&
          !isOtherCodeField(el),
      )
      user = pickUser(before) || before[before.length - 1] || null

      // 账号框和密码框不在同一个 form / 容器里（常见于只用 div 拼的登录页）
      if (!user) {
        user = pickUser(
          usable.filter(
            (el) => el !== code && isTextish(el) && isBefore(el, pwd) && !isOtherCodeField(el),
          ),
        )
      }

      // 极少见：账号框排在密码框后面（仅当前面完全没有候选时才考虑）
      if (!user) {
        const after = usable.filter(
          (el) =>
            el !== code &&
            isTextish(el) &&
            scope.contains(el) &&
            !isBefore(el, pwd) &&
            !isOtherCodeField(el),
        )
        user =
          after.find((el) => (el.getAttribute('autocomplete') || '').includes('username')) ||
          after.find((el) => RX.user.test(signature(el))) ||
          null
      }
    } else {
      // 4) 分步登录 / 只有账号的页面
      const texts = usable.filter(
        (el) => el !== code && isTextish(el) && !isOtherCodeField(el),
      )
      user = pickUser(texts) || (texts.length === 1 ? texts[0] : null)
    }

    return { user, pwd, code }
  }

  /** 诊断：把页面上所有输入框的结构导出（排查填错字段用） */
  function diagnose() {
    const lines = []
    lines.push(`URL: ${location.href}`)
    lines.push(`frames: ${window.top === window ? 'top' : 'iframe'}`)
    lines.push(`host: ${getHost()}  challenge: ${detectChallenge() ? 'yes' : 'no'}`)
    const all = deepQueryAll('input, textarea').slice(0, 24)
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
        `[${d.i}] ${d.tag}/${d.type} name="${d.name}" id="${d.id}" ac="${d.autocomplete}" ph="${d.placeholder}" vis=${d.visible} ro=${d.readonly} ms=${looksMaskedText(el) ? 1 : 0} val=${d.valueLen} size=${d.rect}`,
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

  /** 图形验证码图片检测（用于提示用户手动完成） */
  function detectCaptchaImg() {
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

  /** 验证码图片识别结果缓存（1.5 秒）：分类阶段会频繁调用 */
  let captchaImgCache = { at: 0, val: false }
  function captchaImgSeen() {
    const now = Date.now()
    if (now - captchaImgCache.at < 1500) return captchaImgCache.val
    captchaImgCache = { at: now, val: !!detectCaptchaImg() }
    return captchaImgCache.val
  }

  /**
   * 是否属于「不该填动态码」的验证码字段：图形验证码 / 短信验证码。
   * 图形码框常叫 vcode/verifycode/「验证码」，旧逻辑第一个命中就选了它，
   * 把动态码填进去站点只会报「验证码错误」——这是跳转/自动填充后
   * 验证码报错的典型根因。分层判定：
   *  - 短信码特征 → 一律排除
   *  - 图形码硬特征（captcha / 图形验证 / 验证码图片 / 看不清 / checkcode / validcode）→ 一律排除
   *  - 模糊特征（verify / vcode / 裸「验证码」）→ 仅当页面确有验证码图片时排除
   *    （两步验证的动态码页常就叫「验证码」，此时页面没有图形码图片）
   */
  function isOtherCodeField(el) {
    const s = signature(el)
    if (RX.sms.test(s)) return true
    if (/captcha|图形验证|验证码图片|看不清|check[\s_-]?code|valid[\s_-]?code/.test(s)) return true
    if (/verify|vcode|验证码/.test(s)) return captchaImgSeen()
    return false
  }

  // ---------- 挑战类验证（图形码 / 滑块 / 点选）----------
  // 滑块验证通常是「点登录 → 弹窗 → 拖过去 → 才真正提交」。
  // 扩展若在弹窗出现后继续自动点登录，弹窗会一次次被顶掉，用户永远没法手动拖，
  // 所以这里做两件事：① 认出挑战存在 ② 认出后不再自动提交（并在本页记住）

  const CHALLENGE_SELECTORS = [
    '#nc_1_wrapper', '.nc-container', '.nc_scale', '.nc_iconfont',
    '.geetest_holder', '.geetest_panel', '.geetest_box',
    '.yidun', '.yidun_panel', '[id*="tcaptcha"]', '[class*="tcaptcha"]',
    'iframe[src*="captcha"]', 'iframe[src*="verify"]',
    '[class*="slider-verify"]', '[class*="slide-verify"]', '[class*="drag-verify"]',
    '[class*="verify-slider"]', '[class*="verify-wrap"]', '[class*="captcha"]', '[id*="captcha"]',
  ]

  const CHALLENGE_TEXT = /向右滑动|拖动滑块|按住滑块|滑动验证|拖动下方|拖动到最右|请完成(安全)?验证|安全验证|人机验证|滑动以完成/

  /** 便宜的可见性判定：一次合并查询扫挑战容器，不读整页文本 */
  function challengeVisible() {
    let nodes = []
    try {
      nodes = deepQueryAll(CHALLENGE_SELECTORS.join(','))
    } catch {
      // 合并选择器万一不被支持就逐个退回去
      for (const sel of CHALLENGE_SELECTORS) {
        try {
          nodes = nodes.concat(deepQueryAll(sel))
        } catch {
          /* 忽略 */
        }
      }
    }
    for (const el of nodes) {
      if (!el || !el.getBoundingClientRect) continue
      // 隐藏的挑战容器（先渲染后显示 / 验证通过后藏起来）不算
      if (isVisible(el)) return el
    }
    return null
  }

  // 整页 innerText 会触发重排，代价不低 → 1.5 秒缓存
  let challengeTextCache = { at: 0, hit: null }
  function challengeTextHit() {
    const now = Date.now()
    if (now - challengeTextCache.at < 1500) return challengeTextCache.hit
    let hit = null
    const body = document.body
    if (body) {
      const text = ((body.innerText || '') + '').slice(0, 20000)
      if (CHALLENGE_TEXT.test(text)) hit = body
    }
    challengeTextCache = { at: now, hit }
    return hit
  }

  /** 综合判定：挑战组件可见 / 页面出现滑块文案 / 图形验证码图片 */
  function detectChallenge() {
    return challengeVisible() || challengeTextHit() || detectCaptchaImg()
  }

  // ---------- 自动提交闸门（跨 reload 生效，防滑块弹窗无限循环）----------
  // sessionStorage 在同一标签页内跨页面重载保留：即使提交后整页刷新 / iframe 重载、
  // 每份 content script 都是新的实例，也仍然记得「刚刚已经自动提交过」。
  const LEDGER_KEY = 'kn:autosubmit'
  const CHALLENGE_KEY = 'kn:challenge'
  const SUBMIT_WINDOW_MS = 90_000 // 90 秒内同一站点最多自动提交 2 次
  const SUBMIT_LIMIT = 2
  const CHALLENGE_TTL_MS = 10 * 60_000 // 出现过挑战 → 10 分钟内不再自动提交

  function kvRead(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key) || '{}') || {}
    } catch {
      return {}
    }
  }
  function kvWrite(key, val) {
    try {
      sessionStorage.setItem(key, JSON.stringify(val))
    } catch {
      /* 隐私模式等场景写不进去，退化为「本页内防重」 */
    }
  }
  function recentSubmits() {
    const map = kvRead(LEDGER_KEY)
    const now = Date.now()
    const list = (map[getHost()] || []).filter((t) => now - t < SUBMIT_WINDOW_MS)
    map[getHost()] = list
    kvWrite(LEDGER_KEY, map)
    return list
  }
  function noteSubmit() {
    const map = kvRead(LEDGER_KEY)
    const now = Date.now()
    const list = (map[getHost()] || []).filter((t) => now - t < SUBMIT_WINDOW_MS)
    map[getHost()] = [...list, now].slice(-8)
    kvWrite(LEDGER_KEY, map)
  }
  function submitBudgetLeft() {
    return Math.max(0, SUBMIT_LIMIT - recentSubmits().length)
  }
  function noteChallenge() {
    const map = kvRead(CHALLENGE_KEY)
    map[getHost()] = Date.now()
    kvWrite(CHALLENGE_KEY, map)
  }
  function challengeRecent() {
    const t = kvRead(CHALLENGE_KEY)[getHost()] || 0
    return !!t && Date.now() - t < CHALLENGE_TTL_MS
  }

  /** 提交后 15 秒内持续观察：一旦弹出验证码/滑块就记下来，此后不再自动提交 */
  let challengeWatch = 0
  function watchChallengeAfterSubmit() {
    window.clearInterval(challengeWatch)
    const deadline = Date.now() + 15_000
    challengeWatch = window.setInterval(() => {
      if (Date.now() > deadline) {
        window.clearInterval(challengeWatch)
        return
      }
      if (detectChallenge()) {
        window.clearInterval(challengeWatch)
        noteChallenge()
        toast('检测到验证码，请先完成验证', 'warn')
      }
    }, 1000)
  }

  /**
   * 写入字段值，返回是否真的写进去了。
   * 三个现实世界的坑：
   * ① 站点给账号/密码框加 readonly 挡自动填充 → 先解除 readonly 再写；
   * ② 站点用框架（React/Vue）托管 value → 必须用原型上的原生 setter 才能触发变更；
   * ③ 拿不到原型 setter 时退回直接赋值，写没写进去要回读验证。
   */
  function setValue(el, value) {
    if (!el || value == null || value === '') return false
    if (el.readOnly) {
      try {
        el.removeAttribute('readonly')
      } catch {
        /* 忽略 */
      }
    }
    try {
      el.focus({ preventScroll: true })
    } catch {
      /* 忽略 */
    }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    let ok = false
    try {
      const desc = Object.getOwnPropertyDescriptor(proto, 'value')
      if (desc && desc.set) {
        desc.set.call(el, value)
        ok = el.value === value
      }
    } catch {
      ok = false
    }
    if (!ok) {
      try {
        el.value = value
        ok = el.value === value
      } catch {
        /* 忽略 */
      }
    }
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }))
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    el.dispatchEvent(new Event('change', { bubbles: true }))
    el.dispatchEvent(new Event('blur', { bubbles: true }))
    // 被 maxlength 截断 / 被页面监听器改写时，值非空也算填过了
    return ok || (el.value || '').length > 0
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

  // 提交互斥：1.2 秒内不重复提交（连点登录会让滑块弹窗被反复顶掉）
  let submitAt = 0

  /**
   * 触发提交。只在「点到的按钮不在该表单内」（= 点击本身不可能提交表单）时
   * 才补一次 requestSubmit；否则会把已经发出的提交再提一次，
   * 典型后果就是滑块弹窗刚出现又被第二次提交顶掉，永远拖不完。
   */
  function submitForm(btn, pwd) {
    if (!btn) return
    const now = Date.now()
    if (now - submitAt < 1200) return
    submitAt = now

    let form = null
    try {
      form = (pwd && pwd.closest('form')) || btn.form || null
    } catch {
      form = null
    }
    const insideForm = !!(form && form.contains && form.contains(btn))
    try {
      btn.click()
    } catch {
      /* 忽略 */
    }
    if (!insideForm && form && typeof form.requestSubmit === 'function') {
      window.setTimeout(() => {
        try {
          form.requestSubmit()
        } catch {
          /* 忽略 */
        }
      }, 400)
    }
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
          title: '不再询问此站点',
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
      addCardText(body, '本次输入与已存不同，更新哪个账号？', { strong: true })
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
          title: '不再询问此站点',
          onClick: () => done('never'),
        },
      ])
      const tm = window.setTimeout(() => done(null), 20000)
    })
  }

  // ---------- 主流程 ----------

  // 自动尝试只做一次；popup 的「填充当前页」强制重试
  let autoTried = false
  // 失败重试预算：页面结构特殊（写不进去）时不无限重试
  let autoAttempts = 0

  // ---------- TOTP 保鲜 ----------
  // 动态码只有 30 秒寿命，而「选账号 → 等滑块 → 手动拖动 → 提交」很容易跨周期。
  // 四条规则：
  //   ① 取码时剩余不足 3 秒 → 等它滚到下一个周期再取（宁可多等几秒，不填废码）
  //   ② 填完起一个看护定时器：到周期末，只有「字段里还是我们填的那个码」才换新码；
  //      用户手动改过就彻底停手
  //   ③ 提交前剩余不足 4 秒 → 先换码再提交
  //   ④ 两步登录：验证码框晚出现时，用刚填过的账号补填（lastAccount）
  //   ⑤ 图形验证码 / 短信码字段绝不填动态码（另一类验证码，填了必报「验证码错误」）
  const TOTP_MIN_FILL = 3
  const TOTP_MIN_SUBMIT = 4
  const LAST_ACCOUNT_TTL = 5 * 60_000

  let totpState = null // { el, accountId, code, expiresAt, timer }
  let lastAccount = null // { id, title, at }

  function clearTotpWatch() {
    if (totpState && totpState.timer) window.clearTimeout(totpState.timer)
    totpState = null
  }

  /** 取一个「还够用」的码：剩余太短就先等下个周期 */
  async function fetchFreshTotp(accountId, minRemain, desktop) {
    const r = await send({ type: 'totp', account_id: accountId, desktop: !!desktop })
    if (!r.ok || !r.code) return null
    let remaining = typeof r.remaining === 'number' ? r.remaining : 30
    if (remaining >= minRemain) return { code: r.code, remaining }
    await new Promise((res) => window.setTimeout(res, (remaining + 1) * 1000))
    const again = await send({ type: 'totp', account_id: accountId, desktop: !!desktop })
    if (!again.ok || !again.code) return null
    remaining = typeof again.remaining === 'number' ? again.remaining : 30
    return { code: again.code, remaining }
  }

  function watchTotpExpiry(el, accountId, code, remaining, desktop) {
    clearTotpWatch()
    const st = { el, accountId, code, desktop: !!desktop, expiresAt: Date.now() + remaining * 1000, timer: 0 }
    totpState = st
    st.timer = window.setTimeout(async () => {
      if (totpState === st) totpState = null
      // 字段被移除，或用户自己改了码 → 不再插手
      if (!document.contains(el) || el.value !== code) return
      const got = await fetchFreshTotp(accountId, TOTP_MIN_FILL, st.desktop)
      if (got && setValue(el, got.code)) watchTotpExpiry(el, accountId, got.code, got.remaining, st.desktop)
    }, Math.max(1, remaining) * 1000 + 800)
  }

  /** 取码并填入 el；opts.silent=true 时不弹提示（自动续填用）；
      opts.desktop=true = 桌面端「打开并填充」交接账号，取码走桌面端 */
  async function fillTotp(el, accountId, opts) {
    if (!el || !document.contains(el)) return false
    // 兜底闸门：图形验证码 / 短信码字段绝不填动态码（fillTotp 有多个调用点，
    // 分类阶段漏网的在这里拦住，避免站点报「验证码错误」）
    if (isOtherCodeField(el)) return false
    const got = await fetchFreshTotp(accountId, TOTP_MIN_FILL, opts && opts.desktop)
    if (!got || !setValue(el, got.code)) return false
    watchTotpExpiry(el, accountId, got.code, got.remaining)
    if (!(opts && opts.silent)) toast(`验证码已填入，${got.remaining}s 内有效`)
    return true
  }

  /** 提交前确认码还新鲜：快过期就先换一个新码 */
  async function ensureFreshTotp() {
    if (!totpState) return
    if ((totpState.expiresAt - Date.now()) / 1000 > TOTP_MIN_SUBMIT) return
    await fillTotp(totpState.el, totpState.accountId, { silent: true, desktop: totpState.desktop })
  }

  /**
   * 把账号填进当前表单字段（账号名 / 密码 / TOTP），返回真正写进去的项。
   * overwrite=false 时不覆盖用户已经填好的字段（自动流程用）；
   * 用户在账号下拉里主动选了账号 = 明确意图，用 overwrite=true 整体覆盖。
   * desktopFill=true = 桌面端「打开并填充」交接账号：取码走桌面端（本机无此 id）
   */
  async function fillAccount(f, acc, overwrite, desktopFill) {
    const filled = []
    if (f.user && acc.username && (overwrite || !f.user.value)) {
      if (setValue(f.user, acc.username)) filled.push('账号')
    }
    if (f.pwd && acc.password && (overwrite || !f.pwd.value)) {
      if (setValue(f.pwd, acc.password)) filled.push('密码')
    }
    // 记住这次填的账号：两步登录的验证码页要靠它补填（desktop 标记随行）
    lastAccount = { id: acc.id, title: acc.title, at: Date.now(), desktop: !!desktopFill }
    if (f.code && (overwrite || !f.code.value)) {
      if (await fillTotp(f.code, acc.id, { silent: true, desktop: desktopFill })) filled.push('验证码')
    }
    return filled
  }

  /** 登录框在场报告（30s 节流）：popup 匹配栏据此决定是否显示，避免非登录页显示账号信息 */
  let lastFormReportAt = 0
  function reportFormSeen() {
    if (ctxDead) return
    const now = Date.now()
    if (now - lastFormReportAt < 30000) return
    lastFormReportAt = now
    try {
      chrome.runtime.sendMessage({ type: 'kn-form-seen', url: location.href }, () => {
        void chrome.runtime.lastError // SW 未就绪等场景静默
      })
    } catch { /* 忽略 */ }
  }

  async function tryFill(force) {
    if (ctxDead) return
    if (autoTried && !force) return
    if (!force && autoAttempts >= 4) return
    const f = classifyInputs()
    if (!f.pwd && !f.user && !f.code) return
    // 桌面端「打开并填充」：页面 URL 带 ?scrfill=<token> = 桌面刚点开本页，
    // 用户已在桌面端明确选择该账号 → 本次页面加载视为显式动作（pendingMode），
    // get 带 fill_token 经 NM 桥接（独立版唯一走 NM 的时机，其余请求一律本机）
    const desktopToken = force ? '' : readFillToken()
    let pendingMode = !!desktopToken
    if (!force && !pendingMode) {
      try {
        const r = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: 'kn-pending-check' }, (x) => {
            if (chrome.runtime.lastError || !x) resolve(null)
            else resolve(x)
          })
        })
        pendingMode = !!(r && r.ok && r.pending)
      } catch { /* SW 未就绪等：按无 pending 处理 */ }
    }
    // 账号 + 密码都已有值 = 用户/页面已经填过，不再插手（手动触发不受限）
    const userReady = !f.user || !!f.user.value
    const pwdReady = !f.pwd || !!f.pwd.value
    if (userReady && pwdReady && !force && !pendingMode) return
    if (!force && !pendingMode && (await getSiteRule()) === 'never-fill') return
    // 已登录页面：自动填充一律退让（手动「填充当前页」不受影响）
    if (!force && looksLoggedIn()) return
    // 页面只有账号框（无密码框/验证码框）：可能是分步登录，也可能是订阅框、
    // 评论框等非登录输入——仅当字段显式 autocomplete=username 或邻近有登录类
    // 按钮时才自动填充，其余情况交给用户聚焦字段时的手动选择
    if (!force && !pendingMode && !f.pwd && !f.code && !loginContextNear(f.user)) return
    if (!force) {
      // 走到这里 = 确认是未登录的登录场景 → 报告在场（popup 匹配栏的显示前提）
      reportFormSeen()
    }
    // 先取数据源再决定是否自动填：桌面 token 在场走 NM 桥接（fill:true 收敛
    // 单账号），否则一律本机金库；pendingMode（桌面 token / 打开并填充交接）
    // 本身已是显式动作，跳过自动填充开关
    const res = await send(
      desktopToken
        ? { type: 'get', url: location.href, fill_token: desktopToken }
        : { type: 'get', url: location.href },
    )
    // 桥接应答已回来（无论是否命中 fill）：地址栏标记使命完成，立刻清掉——
    // 刷新 / 分享 / 重定向不会再带着一次性 token 误触发桌面桥接
    if (res && res.ok && desktopToken) stripFillToken()
    // 本次 get 是否真正消费了「打开并填充」交接（弹窗详情页预设的账号命中当前页）。
    // 用响应标记而非预检查：pending 在场但账号不匹配当前页时不能放行直接填充
    const pendingFill = !!(res && res.ok && res.pending_fill)
    if (
      !force &&
      !pendingMode &&
      !(res && res.ok && res.src === 'desktop') &&
      !(await getSetting('autoFill', true))
    ) {
      return
    }
    autoTried = true

    if (!res.ok) {
      if (force) {
        const map = {
          locked: 'Scrinova 已锁定',
          'scrinova not running': 'Scrinova 未运行',
        }
        toast(map[res.error] || '连接失败：' + (res.error || ''), 'warn')
      }
      return
    }
    const list = (res.accounts || []).filter((a) => a.username || a.password)
    if (!list.length) {
      if (force) toast('没有匹配本站点的账号', 'warn')
      return
    }

    // 挑战先认出来：出现滑块/图形码的页面绝不自动提交
    const challenge = detectChallenge()
    if (challenge) noteChallenge()

    if (list.length > 1) {
      // 多账号：不再弹居中弹层，直接把账号下拉锚定在账号框/密码框下方
      const anchor = f.user || f.pwd
      if (anchor) {
        openAnchor(list, anchor)
        return
      }
      toast('匹配到多个账号，请在输入框选择', 'warn')
      return
    }
    // 常规自动触发不直接写输入框：单账号也弹锚定下拉，用户确认后再填
    // （点选后按 autoSubmit 设置登录）。例外 = 明确动作，直接填充并按规则登录：
    // ① 桌面端/弹窗「打开并填充」交接（desktopToken / pendingFill，已明确选号）
    // ② 手动「填充当前页」（force）
    if (!force && !desktopToken && !pendingFill) {
      const anchor = f.user || f.pwd
      if (anchor) {
        openAnchor(list, anchor)
        return
      }
    }
    const acc = list[0]
    const desktopFill = !!(res && res.src === 'desktop')

    const filled = await fillAccount(f, acc, force, desktopFill)
    if (!filled.length) {
      // 字段在但一个都没写进去：放开闸门等页面再变化时重试（有次数上限）
      autoTried = false
      autoAttempts++
      if (force) toast('未识别到登录字段', 'warn')
      return
    }

    const summary = `已填充 ${acc.title}${acc.match === 'domain' ? '（同主域匹配）' : ''}：${filled.join(' / ')}`
    const btn = findSubmit(f.pwd)

    // 有验证码 / 滑块（或本页刚出现过）：填完就交还用户，不点登录
    if (challenge || challengeRecent()) {
      toast(`已填充 ${acc.title}，请完成验证后登录`, 'warn')
      return
    }
    // 有登录按钮：按设置自动提交（默认开，与正式扩展一致），关闭时给一个
    // 可点的「登录」按钮（可选登录）
    if (btn) {
      // 明确动作（打开并填充交接 / 填充当前页）无论 autoSubmit 开关都自动登录；
      // 常规触发仍按开关（关时给可点的「登录」按钮）
      const auto = pendingFill || !!desktopToken || force || (await getSetting('autoSubmit', true))
      if (auto) {
        // 自动提交闸门：同一站点 90 秒内最多自动提交 2 次（跨页面重载生效），
        // 避免「提交 → 弹滑块 → 页面重渲染 → 再提交」的死循环。
        // 手动「填充当前页」/「打开并填充」交接 = 用户明确要求，不受预算限制
        if (!force && !pendingMode && submitBudgetLeft() <= 0) {
          toast('已自动提交过，请手动登录', 'warn')
          return
        }
        noteSubmit()
        toast('正在登录…')
        window.setTimeout(async () => {
          await ensureFreshTotp()
          submitForm(btn, f.pwd)
        }, 250)
        watchChallengeAfterSubmit()
      } else {
        toast(summary, 'ok', { label: '登录', onClick: () => submitForm(btn, f.pwd) })
      }
      return
    }
    toast(summary)
  }

  // ---------- 保存 / 更新检测 ----------
  // 触发源：① form submit ② 登录类按钮点击（SPA 登录大量不走 form submit）③ 输入框内回车。
  // 多个触发源经 500ms 防抖合并；执行时重新读字段值，保证拿到的是最新输入。
  let saveTimer = 0
  let saveBusy = false

  function scheduleSaveCapture() {
    if (ctxDead || saveBusy || anchorBox) return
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
            `更新「${match.title}」的密码？`,
            '更新',
            '此站点不再询问',
          )
          if (yes === 'never') {
            await setSiteRule('never-ask')
            toast('此站点已不再询问')
            return
          }
          if (!yes) return
          const r = await send({ type: 'update', account_id: match.id, password, username, url: location.href })
          toast(r.ok ? '密码已更新' : '更新失败：' + (r.error || ''), r.ok ? undefined : 'error')
          return
        }

        const picked = await pickUpdateBanner(candidates)
        if (picked === 'never') {
          await setSiteRule('never-ask')
          toast('此站点已不再询问')
          return
        }
        if (!picked) return
        if (picked.password === password) return
        const r = await send({ type: 'update', account_id: picked.id, password, username, url: location.href })
        toast(r.ok ? `「${picked.title}」密码已更新` : '更新失败：' + (r.error || ''), r.ok ? undefined : 'error')
        return
      }

      const yes = await askBanner('保存到 Scrinova？', '保存', '此站点不再询问')
      if (yes === 'never') {
        await setSiteRule('never-ask')
        toast('此站点已不再询问')
        return
      }
      if (!yes) return
      const r = await send({
        type: 'save',
        url: location.origin + location.pathname,
        username,
        password,
        title: location.host,
      })
      toast(r.ok ? '已保存' : '保存失败：' + (r.error || ''), r.ok ? undefined : 'error')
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
   * 选中账号后：填充并按 autoSubmit 设置直接登录——用户在字段下拉里主动选了
   * 账号 = 明确意图，与自动流程行为一致。有滑块/图形码时仍交还用户手动完成；
   * autoSubmit 关闭时给一个可点的「登录」按钮。
   */
  async function fillFromAnchor(acc) {
    const f = classifyInputs()
    const filled = await fillAccount(f, acc, true)
    if (!filled.length) {
      toast('未识别到登录字段', 'warn')
      return
    }
    const summary = `已填充 ${acc.title}：${filled.join(' / ')}`
    const btn = findSubmit(f.pwd)
    // 页面有滑块/图形码时必须手动完成验证
    const challenge = detectChallenge()
    if (challenge) noteChallenge()
    if (challenge || challengeRecent()) {
      toast(`已填充 ${acc.title}，请完成验证后登录`, 'warn')
      return
    }
    if (btn) {
      const auto = await getSetting('autoSubmit', true)
      if (auto) {
        noteSubmit()
        toast('正在登录…')
        window.setTimeout(async () => {
          await ensureFreshTotp()
          submitForm(btn, f.pwd)
        }, 250)
        watchChallengeAfterSubmit()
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


  // 聚焦登录相关字段 → 弹锚定下拉（字段已填过/黑名单/其他弹层打开时不弹）
  document.addEventListener(
    'focusin',
    (e) => {
      if (ctxDead) return
      const el = e.target
      if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly) return
      const t = (el.type || 'text').toLowerCase()
      if (NON_TEXT_TYPES.includes(t) && t !== 'password') return
      if (saveBusy || anchorBox) return

      const f = classifyInputs()
      if (el !== f.user && el !== f.pwd && el !== f.code) return

      // 验证码框：先处理动态码（滑块弹窗在屏时也要续码，否则拖完就过期了）
      if (el === f.code) {
        if (totpState && totpState.el === el) {
          if (Date.now() >= totpState.expiresAt - 1000) void fillTotp(el, totpState.accountId, {})
          return
        }
        // 两步登录 / 重渲染后新出现的验证码框：用刚填过的账号补一刀
        if (!el.value && lastAccount && Date.now() - lastAccount.at < LAST_ACCOUNT_TTL) {
          void fillTotp(el, lastAccount.id, {})
        }
        return
      }

      // 页面上已有验证码/滑块弹窗：别在它上面再盖一层账号下拉，先把验证交给用户
      if (challengeVisible()) return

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
  setTimeout(() => tryFill(false), 600)
  // 登录框经常是异步渲染 / 动画淡入的：启动后 12 秒内多探几次，之后交给 MutationObserver
  let bootTries = 0
  const bootTimer = window.setInterval(() => {
    bootTries++
    if (bootTries > 6 || autoTried) {
      window.clearInterval(bootTimer)
      return
    }
    tryFill(false)
  }, 2000)
  let debounce = 0
  const mo = new MutationObserver(() => {
    if (autoTried) return
    window.clearTimeout(debounce)
    debounce = window.setTimeout(() => tryFill(false), 800)
  })
  // 除节点增删外还要监听 class/style 变化：不少站点（如 Ant Design 的
  // 扫码/密码登录双 tab）把两个表单都预渲染好、切 tab 只改 display——
  // 纯 childList 监听永远等不到「字段出现」的那一刻
  mo.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style'],
  })

  // 僵尸退役时停掉启动期循环（心跳已在头部自注销）
  retireJobs.push(() => {
    window.clearInterval(bootTimer)
    mo.disconnect()
  })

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
