// Scrinova 独立扩展 popup - 详情覆盖面板（复刻桌面 AccountDetail：白卡行 / 悬浮操作 / 标签增删 / 底部动作条）

import * as vault from '../../core/vault.js'
import { formatCode, totpNow } from '../../core/totp.js'
import { store, emit, refreshAccounts } from './state.js'
import { h, icon, toast, copyText, faviconTile, tagColorOf } from './ui.js'
import { openFormModal } from './form.js'
import { openShareModal } from './share.js'

/** 详情底部时间戳（对齐桌面 formatDate：YYYY-MM-DD HH:mm）。
    单位兼容：桌面端库内是秒（导入包带过来的账号），本机新建是毫秒（Date.now）——
    <1e12 视为秒 ×1000，否则直接用（修「更新于 1970」） */
function fmtDate(ts) {
  const v = Number(ts) || 0
  if (!v) return ''
  const d = new Date(v < 1e12 ? v * 1000 : v)
  if (isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

let ticker = 0
const RING_C = 2 * Math.PI * 9

function stopTicker() {
  if (ticker) { clearInterval(ticker); ticker = 0 }
}

export function closeDetail() {
  const root = document.getElementById('overlayRoot')
  root.innerHTML = ''
  stopTicker()
}

/** 详情环形倒计时 SVG（桌面同款：22 viewBox / r9 / 2.5 描边） */
function ringSvg() {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 22 22')
  svg.setAttribute('width', '24')
  svg.setAttribute('height', '24')
  svg.innerHTML =
    `<circle cx="11" cy="11" r="9" fill="none" stroke="var(--hairline-strong)" stroke-width="2.5"/>` +
    `<circle class="totp-ring-fg" cx="11" cy="11" r="9" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="${RING_C}" stroke-dashoffset="0" transform="rotate(-90 11 11)" style="transition:stroke-dashoffset 1s linear"/>`
  return svg
}

export function openDetail(id) {
  const acc = store.accounts.find((a) => a.id === id)
  if (!acc) return
  const root = document.getElementById('overlayRoot')
  root.innerHTML = ''
  stopTicker()

  // ---------- 头部：favicon + 标题 + 标签色条 + 收藏 + 关闭（对齐桌面 detail__head） ----------
  const starBtn = h('button', { class: 'icon-btn icon-btn--fav', title: '收藏' })
  const paintStar = () => {
    starBtn.innerHTML = ''
    starBtn.appendChild(icon('star', 15))
    starBtn.querySelector('svg').setAttribute('fill', acc.favorite ? 'currentColor' : 'none')
    starBtn.style.color = acc.favorite ? 'var(--warn)' : 'var(--label-3)'
  }
  paintStar()
  starBtn.addEventListener('click', async () => {
    acc.favorite = !acc.favorite
    try {
      await vault.saveAccount(acc)
      paintStar()
      emit('renderList')
    } catch (e) {
      acc.favorite = !acc.favorite
      const msg = e && e.message ? e.message : '操作失败'
      toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
    }
  })

  const head = h('div', { class: 'detail-head' },
    faviconTile(acc.label, acc.urls && acc.urls[0] && acc.urls[0].url, 30),
    h('div', { class: 'detail-head__main' },
      h('h2', { class: 'detail-title' }, acc.label || '未命名'),
    ),
    h('span', { class: 'spacer' }),
    starBtn,
    h('button', { class: 'icon-btn', title: '关闭', onclick: () => closeDetail() }, icon('x', 15)),
  )

  // ---------- 凭证卡（账号 / 密码 / 验证码；操作按钮 hover 浮现） ----------
  const showPw = { on: false }
  const pwVal = h('span', { class: 'card-row__val card-row__val--mono' })
  const paintPw = () => {
    const v = acc.password || ''
    pwVal.textContent = v ? (showPw.on ? v : '••••••••••') : '—'
  }
  paintPw()
  const eyeBtn = h('button', {
    class: 'icon-btn', title: '显示密码',
    onclick: () => {
      showPw.on = !showPw.on
      paintPw()
      eyeBtn.innerHTML = ''
      eyeBtn.appendChild(icon(showPw.on ? 'eyeOff' : 'eye', 13))
      eyeBtn.title = showPw.on ? '隐藏密码' : '显示密码'
    },
  }, icon('eye', 13))

  /** 复制成功闪现 √（对齐桌面 copyWithFlash：800ms 后复原） */
  const copyBtn = (key, title, fn) => {
    const b = h('button', { class: 'icon-btn', title: title }, icon('copy', 13))
    b.addEventListener('click', async () => {
      try {
        await fn()
      } catch { return }
      b.classList.add('icon-btn--copied')
      b.innerHTML = ''
      b.appendChild(icon('check', 13))
      setTimeout(() => {
        b.classList.remove('icon-btn--copied')
        b.innerHTML = ''
        b.appendChild(icon('copy', 13))
      }, 800)
    })
    return b
  }

  const cardRow = (label, valEl, ...ops) =>
    h('div', { class: 'card-row' },
      h('span', { class: 'card-row__label' }, label),
      valEl,
      ops.length ? h('span', { class: 'card-row__ops' }, ...ops) : null,
    )

  const credCard = h('div', { class: 'detail-card' },
    cardRow('账号',
      h('span', { class: 'card-row__val' }, acc.username || '—'),
      acc.username ? copyBtn('username', '复制账号', () => copyText(acc.username, '已复制账号')) : null,
    ),
    cardRow('密码', pwVal,
      acc.password ? eyeBtn : null,
      acc.password ? copyBtn('password', '复制密码', () => copyText(acc.password, '已复制密码')) : null,
    ),
  )

  // TOTP 行（环形倒计时 + 大码 + 剩秒，桌面 totp-line 同构）
  let totpRow = null
  let codeEl = null
  let secEl = null
  let ringFg = null
  if (acc.totp && acc.totp.secret) {
    const warnWrap = h('span', { class: 'card-row__val totp-line' })
    codeEl = h('span', { class: 'totp-code mono' }, '· · · ·')
    secEl = h('span', { class: 'totp-sec' }, '')
    const svg = ringSvg()
    ringFg = svg.querySelector('.totp-ring-fg')
    warnWrap.appendChild(svg)
    warnWrap.appendChild(codeEl)
    warnWrap.appendChild(secEl)
    totpRow = cardRow('验证码', warnWrap,
      copyBtn('totp', '复制验证码', async () => {
        try {
          const { code } = await totpNow(acc.totp.secret, acc.totp)
          copyText(code, '已复制验证码')
        } catch { toast('验证码计算失败', 'error') }
      }),
    )
    const tick = async () => {
      try {
        const { code, remaining } = await totpNow(acc.totp.secret, acc.totp)
        codeEl.textContent = formatCode(code)
        secEl.textContent = `${remaining}s`
        const period = acc.totp.period || 30
        ringFg.setAttribute('stroke-dashoffset', String(RING_C * (1 - remaining / period)))
        ringFg.setAttribute('stroke', remaining <= 5 ? 'var(--danger)' : 'var(--accent)')
        codeEl.style.color = remaining <= 5 ? 'var(--danger)' : 'var(--label)'
      } catch {
        codeEl.textContent = '密钥无效'
        secEl.textContent = ''
        ringFg.setAttribute('stroke-dashoffset', String(RING_C))
      }
    }
    tick()
    ticker = setInterval(tick, 1000)
    credCard.appendChild(totpRow)
  }

  // ---------- 地址卡（label + mono 地址 + 打开并填充/复制） ----------
  const urlsCard = (acc.urls || []).length
    ? h('div', { class: 'detail-card' },
        acc.urls.map((u, i) =>
          h('div', { class: 'card-row' },
            h('span', { class: 'card-row__label card-row__label--url' }, u.label || `网址${i + 1}`),
            h('span', { class: 'card-row__val card-row__val--mono card-row__val--url', title: u.url }, u.url),
            h('span', { class: 'card-row__ops' },
              h('button', {
                class: 'icon-btn', title: '打开并填充',
                onclick: () => openAndFill(u.url),
              }, icon('open', 13)),
              copyBtn('url:' + u.url, '复制地址', () => copyText(u.url, '已复制地址')),
            ),
          ),
        ),
      )
    : null

  // ---------- 标签行（点标签移除、＋ 新增，桌面同交互） ----------
  const tagsEl = h('div', { class: 'detail-tags' })
  const paintTags = () => {
    tagsEl.innerHTML = ''
    tagsEl.appendChild(h('span', { class: 'detail-tags__label' }, '标签'))
    for (const t of acc.tags || []) {
      const chip = h('span', {
        class: 'tag tag--box', title: '点击移除', style: `--tag-c: ${tagColorOf(t)}`,
        onclick: async () => {
          const prev = acc.tags
          acc.tags = acc.tags.filter((x) => x !== t)
          try {
            await vault.saveAccount(acc)
            paintTags()
            emit('renderAll') // 标签增删影响侧栏聚合，renderList 不刷新侧栏
          } catch (e) {
            acc.tags = prev
            const msg = e && e.message ? e.message : '移除标签失败'
            toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
          }
        },
      }, h('span', { class: 'tag__name' }, t), icon('x', 9))
      tagsEl.appendChild(chip)
    }
    const addBtn = h('button', { class: 'tag-add', title: '添加标签' }, '＋')
    addBtn.addEventListener('click', () => {
      const input = h('input', { class: 'tag-add-input', placeholder: '回车确认', spellcheck: 'false' })
      addBtn.replaceWith(input)
      input.focus()
      const commit = async () => {
        const t = input.value.trim()
        if (t && !(acc.tags || []).includes(t)) {
          const prev = acc.tags
          acc.tags = [...(acc.tags || []), t]
          try {
            await vault.saveAccount(acc)
            paintTags()
            emit('renderAll') // 标签增删影响侧栏聚合，renderList 不刷新侧栏
          } catch (e) {
            acc.tags = prev
            const msg = e && e.message ? e.message : '添加标签失败'
            toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
          }
        } else {
          paintTags()
        }
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') paintTags()
      })
      input.addEventListener('blur', commit)
    })
    tagsEl.appendChild(addBtn)
  }
  paintTags()

  // ---------- 备注（桌面 section 形态） ----------
  const notesSec = acc.notes
    ? h('div', { class: 'detail-section' },
        h('h3', { class: 'detail-section__title' }, icon('pencil', 12), '备注'),
        h('p', { class: 'detail-notes' }, acc.notes),
      )
    : null

  // ---------- 底部动作条（打开并填充全宽一行；编辑/分享/删除三等分一行） ----------
  const openAndFill = async (url) => {
    const target = url || (acc.urls && acc.urls[0] && acc.urls[0].url)
    if (!target) { toast('该账号没有地址'); return }
    // 必须等 pending 落盘再关 popup：storage 写入与 window.close 竞态会导致
    // 新页面探测不到「打开并填充」交接 → 跳转后不自动填充（要手动选）
    try { await vault.setPendingFill(acc.id) } catch { /* 忽略 */ }
    // tabs.create 需要绝对 URL：库里常见无 scheme 的内网地址，按 https 补全
    const abs = target.includes('://') ? target : 'https://' + target
    chrome.tabs.create({ url: abs })
    window.close()
  }
  const openFillBtn = h('button', { class: 'btn-primary' }, icon('open', 12), '打开并填充')
  if (!(acc.urls && acc.urls[0])) openFillBtn.disabled = true
  openFillBtn.addEventListener('click', () => openAndFill())

  let delConfirm = false
  let delTimer = 0
  const delBtn = h('button', { class: 'btn-danger-solid' }, icon('trash', 12), h('span', { class: 'del-txt' }, '删除'))
  const paintDel = () => {
    delBtn.querySelector('.del-txt').textContent = delConfirm ? '确认？' : '删除'
    delBtn.classList.toggle('confirm', delConfirm)
  }
  delBtn.addEventListener('click', async () => {
    if (!delConfirm) {
      delConfirm = true
      paintDel()
      clearTimeout(delTimer)
      delTimer = setTimeout(() => { delConfirm = false; paintDel() }, 2500)
      return
    }
    clearTimeout(delTimer)
    try {
      await vault.deleteAccountSoft(acc.id)
      closeDetail()
      await refreshAccounts() // 对象离开数组，必须重读内存 store
      toast('已移入回收站')
      emit('renderAll')
    } catch (e) {
      const msg = e && e.message ? e.message : '删除失败'
      toast(msg === 'locked' ? '保险库已锁定，请解锁后重试' : msg, 'error')
      delConfirm = false
      paintDel()
    }
  })

  const foot = h('div', { class: 'detail-foot' },
    h('div', { class: 'detail-foot__primary' },
      openFillBtn,
    ),
    h('div', { class: 'detail-foot__actions' },
      h('button', { class: 'btn-secondary', onclick: () => openFormModal(acc) }, icon('pencil', 12), '编辑'),
      h('button', { class: 'btn-secondary', onclick: () => openShareModal(acc) }, icon('share', 12), '分享'),
      delBtn,
    ),
    acc.updated_at
      ? h('p', { class: 'detail-meta' }, '更新于 ' + fmtDate(acc.updated_at))
      : null,
  )

  const body = h('div', { class: 'detail-body' },
    credCard,
    urlsCard,
    tagsEl,
    notesSec,
  )

  const panel = h('div', { class: 'detail' },
    head,
    body,
    foot,
  )
  panel.addEventListener('scr-close', () => closeDetail())
  // 点详情外区域关闭（透明遮罩层：列表可见可读，点击即收起；右键菜单 z100 不受影响）
  const outside = h('div', { class: 'detail-outside' })
  outside.addEventListener('click', () => closeDetail())
  // 遮罩会吞掉主列表的滚轮（全屏覆盖 z39）——转发给 .list，详情开着时列表照常滚动
  outside.addEventListener('wheel', (e) => {
    const list = document.querySelector('#main .list')
    if (!list || list.scrollHeight <= list.clientHeight) return
    e.preventDefault()
    list.scrollTop += e.deltaY
  }, { passive: false })
  root.appendChild(outside)
  root.appendChild(panel)
}
