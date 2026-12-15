// Scrinova 独立扩展 popup - 设置模态（左导航分区 + 右面板，复刻桌面 SettingsModal）

import * as vault from '../../core/vault.js'
import { store, emit, refreshAccounts } from './state.js'
import { h, icon, toast, confirmModal, promptModal, openModal, logoMark } from './ui.js'
import { applyAppearance, renderLockView } from './app.js'

const PANES = [
  { key: 'general', label: '通用', icon: 'gear' },
  { key: 'security', label: '安全', icon: 'shield' },
  { key: 'autofill', label: '自动填充', icon: 'open' },
  { key: 'data', label: '数据', icon: 'layers' },
  { key: 'about', label: '关于', icon: 'info' },
]

export function openSettingsModal() {
  let pane = 'general'
  const { close, body } = openModal({ title: '设置' })
  body.classList.add('settings-body')

  const navEl = h('div', { class: 'settings-nav' })
  const paneEl = h('div', { class: 'settings-pane' })
  body.appendChild(h('div', { class: 'settings-shell' }, navEl, paneEl))

  const renderNav = () => {
    navEl.innerHTML = ''
    for (const p of PANES) {
      navEl.appendChild(
        h('button', {
          class: `settings-nav__item ${pane === p.key ? 'active' : ''}`,
          onclick: () => { pane = p.key; renderNav(); renderPane() },
        }, icon(p.icon, 15), h('span', {}, p.label)),
      )
    }
  }

  // ---------- 行构造 ----------
  const sec = (label, style) => h('div', { class: 'set-sec', style }, label)
  const row = (name, desc, ...ctl) =>
    h('div', { class: 'set-row' },
      h('div', { class: 'set-main' },
        h('div', { class: 'set-name' }, name),
        desc ? h('div', { class: 'set-desc' }, desc) : null,
      ),
      ...ctl,
    )
  const card = (...rows) => h('div', { class: 'set-card' }, ...rows)
  const action = (label, onclick) => h('button', { class: 'btn set-action', onclick }, label)

  // ---------- 通用 ----------
  function paneGeneral() {
    paneEl.appendChild(sec('外观'))
    const sel = h('select', { class: 'select-chip' },
      h('option', { value: 'light', selected: store.settings.appearance === 'light' ? true : undefined }, '浅色'),
      h('option', { value: 'dark', selected: store.settings.appearance === 'dark' ? true : undefined }, '深色'),
      h('option', { value: 'auto', selected: !store.settings.appearance || store.settings.appearance === 'auto' ? true : undefined }, '跟随系统'),
    )
    sel.addEventListener('change', async () => {
      store.settings.appearance = sel.value
      await vault.setSettings({ appearance: sel.value })
      applyAppearance()
    })
    paneEl.appendChild(card(row('主题', '跟随系统时自动切换深浅色', sel)))

    // 联网抓取图标（桌面同款设置项）：关闭后头像全部回退首字母色块，零网络请求
    const favT = h('button', { class: 'toggle' })
    favT.classList.toggle('on', store.settings.favicon !== false)
    favT.addEventListener('click', async () => {
      const next = !(store.settings.favicon !== false)
      store.settings.favicon = next
      await vault.setSettings({ favicon: next })
      favT.classList.toggle('on', next)
      toast(next ? '已开启联网抓取图标' : '已关闭，使用首字母色块')
      emit('renderList')
    })
    paneEl.appendChild(card(
      row('联网抓取图标', '访问账号地址抓取站点图标；关闭后使用首字母色块', favT),
    ))
  }

  // ---------- 安全 ----------
  function paneSecurity() {
    paneEl.appendChild(sec('锁定'))
    const lockSel = h('select', { class: 'select-chip' },
      ...[[1, '1 分钟'], [5, '5 分钟'], [10, '10 分钟'], [30, '30 分钟'], [0, '从不']].map(([v, t]) =>
        h('option', { value: String(v), selected: Number(store.settings.autoLockMinutes) === v ? true : undefined }, t),
      ),
    )
    lockSel.addEventListener('change', async () => {
      store.settings.autoLockMinutes = Number(lockSel.value)
      await vault.setSettings({ autoLockMinutes: Number(lockSel.value) })
      toast('自动锁定策略已更新')
    })
    const clipSel = h('select', { class: 'select-chip' },
      ...[[15, '15 秒'], [30, '30 秒'], [60, '60 秒'], [0, '关闭']].map(([v, t]) =>
        h('option', { value: String(v), selected: Number(store.settings.clipboardClearSeconds) === v ? true : undefined }, t),
      ),
    )
    clipSel.addEventListener('change', async () => {
      store.settings.clipboardClearSeconds = Number(clipSel.value)
      await vault.setSettings({ clipboardClearSeconds: Number(clipSel.value) })
    })
    paneEl.appendChild(card(
      row('自动锁定', '无操作超时后上锁，「从不」保留到浏览器退出', lockSel),
      row('剪贴板自动清除', '复制的凭证在指定时间后清空', clipSel),
    ))
    paneEl.appendChild(sec('主密码', 'margin-top:14px'))
    paneEl.appendChild(card(
      row('修改主密码', '重新派生密钥并重加密全部字段', action('更换密码', () => changePwFlow())),
    ))
  }

  // ---------- 自动填充 ----------
  function paneAutofill() {
    paneEl.appendChild(sec('填充行为'))
    // 自动填充开关（顶层镜像键，content.js 直读；默认开 = 刷新/进入登录页即填已存账号）
    const f = h('button', { class: 'toggle' })
    chrome.storage.local.get({ autoFill: true }, (o) => f.classList.toggle('on', o.autoFill !== false))
    f.addEventListener('click', () => {
      chrome.storage.local.get({ autoFill: true }, (o) => {
        const next = !(o.autoFill !== false)
        chrome.storage.local.set({ autoFill: next })
        f.classList.toggle('on', next)
        toast(next ? '已开启自动填充' : '已关闭自动填充；仍可点击输入框从下拉选择账号')
      })
    })
    const t = h('button', { class: 'toggle' })
    chrome.storage.local.get({ autoSubmit: true }, (o) => t.classList.toggle('on', o.autoSubmit !== false))
    t.addEventListener('click', () => {
      chrome.storage.local.get({ autoSubmit: true }, (o) => {
        const next = !(o.autoSubmit !== false)
        chrome.storage.local.set({ autoSubmit: next })
        t.classList.toggle('on', next)
      })
    })
    paneEl.appendChild(card(
      row('自动填充登录框', '打开登录页 / 刷新页面时自动填入已存账号；关闭后点击输入框仍可从下拉选择', f),
      row('填充后自动登录', '填充完成后自动点击登录按钮（有滑块/验证码时不会代点）；关闭后登录按钮交给你手动点击', t),
    ))
    paneEl.appendChild(sec('桌面端联动', 'margin-top:14px'))
    paneEl.appendChild(card(
      row('桌面端联动', '桌面端 Scrinova 运行并解锁时，网页填充自动使用桌面端实时数据（需在其设置 → 自动填充登记本扩展 ID）；未运行时用本机保险库，数据互不影响'),
    ))
    paneEl.appendChild(sec('站点规则', 'margin-top:14px'))
    paneEl.appendChild(card(
      row('按站点管理', '允许 / 不再询问保存 / 不再自动填充；在网页的保存提示里点「此站点不再询问」会自动生成', action('管理', () => openSiteRules())),
    ))
  }

  // ---------- 数据 ----------
  function paneData() {
    paneEl.appendChild(sec('导入 / 导出'))
    paneEl.appendChild(card(
      row('导入扩展包', '桌面端「导出扩展导入包」或扩展导出的 .json，合并进本机保险库', action('导入', () => importFlow())),
      row('导出备份', '全密文 JSON，可在扩展之间互导', action('导出', () => exportFlow())),
    ))
    paneEl.appendChild(sec('快速操作', 'margin-top:14px'))
    paneEl.appendChild(card(
      row('立即锁定', '清除会话密钥，下次使用需重新输入主密码',
        action('锁定', async () => {
          await vault.lock()
          close()
          store.unlocked = false
          renderLockView()
        }),
      ),
    ))
  }

  // ---------- 关于 ----------
  const REPO_URL = 'https://github.com/pooooohero/Scrinova'
  const RELEASES_URL = `${REPO_URL}/releases/latest`

  function paneAbout() {
    const ver = chrome.runtime.getManifest().version
    paneEl.appendChild(
      h('div', { class: 'about' },
        h('div', { class: 'about__logo' }, logoMark(56)),
        h('div', { class: 'about__name' }, 'Scrinova 独立版'),
        h('div', { class: 'about__ver' }, `Version ${ver}`),
        h('div', { class: 'about__desc', style: 'font-size:11px;color:var(--label-3)' }, '数据仅存本机浏览器，不上传任何服务器'),
        h('button', {
          class: 'about__link',
          onclick: () => chrome.tabs.create({ url: REPO_URL }),
        }, icon('open', 13), h('span', {}, 'github.com/pooooohero/Scrinova')),
        h('div', { class: 'about__license' }, '开源许可 · MIT'),
      ),
    )

    // 软件更新：与 GitHub Releases 最新发布版本比对；新版引导到 Releases 页下载新 zip
    paneEl.appendChild(sec('软件更新', 'margin-top:14px'))
    const updDesc = h('div', { class: 'set-desc' }, '尚未检查')
    const goBtn = h('button', {
      class: 'btn-solid set-action',
      style: 'display:none;height:30px;padding:0 14px;border-radius:8px;font-size:12.5px;flex:none',
      onclick: () => chrome.tabs.create({ url: RELEASES_URL }),
    }, '前往下载页')
    const checkBtn = h('button', {
      class: 'btn set-action',
      onclick: () => checkExtUpdate(updDesc, goBtn, checkBtn),
    }, '检查更新')
    paneEl.appendChild(card(
      h('div', { class: 'set-row' },
        h('div', { class: 'set-main' },
          h('div', { class: 'set-name' }, '检查更新'),
          updDesc,
        ),
        h('div', { class: 'about__ops' }, checkBtn, goBtn),
      ),
    ))
  }

  /** 带 8s 超时的 fetch（github.com 在弱网/代理下可能长时间不响应，不能挂住 popup） */
  function fetchWithTimeout(u, opts = {}, ms = 8000) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), ms)
    return fetch(u, { ...opts, signal: ctl.signal }).finally(() => clearTimeout(timer))
  }

  /**
   * 查最新版本 tag。主通道走 github.com 的 releases/latest——它 302 到
   * /releases/tag/<tag>，fetch 跟随后 resp.url 即最终地址，从里面提取版本号。
   * 不碰 api.github.com：匿名限额 60 次/小时/IP，共享代理出口极容易 403。
   * API 仅作兜底（主通道被墙/超时/解析失败时），403 时给出限流文案。
   */
  async function fetchLatestTag() {
    try {
      const resp = await fetchWithTimeout('https://github.com/pooooohero/Scrinova/releases/latest', {
        redirect: 'follow',
        headers: { Accept: 'text/html' },
      })
      const m = /\/releases\/tag\/([^/?#]+)/.exec(resp.url || '')
      if (m) return decodeURIComponent(m[1])
      // 未 302（仓库暂无正式 release 时停在列表页）：抓页面里首个 tag 链接兜底
      if (resp.ok) {
        const html = await resp.text()
        const m2 = /\/releases\/tag\/([^"'/?#]+)/.exec(html)
        if (m2) return decodeURIComponent(m2[1])
      }
    } catch {
      /* 主通道网络层失败：落到 API 兜底 */
    }
    const resp = await fetchWithTimeout('https://api.github.com/repos/pooooohero/Scrinova/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!resp.ok) {
      if (resp.status === 403) throw new Error('GitHub 接口限流（匿名 60 次/小时/IP），请稍后再试')
      throw new Error(`HTTP ${resp.status}`)
    }
    const data = await resp.json()
    return String(data.tag_name || '').trim()
  }

  /** 拉取 GitHub Releases 最新版本并与 manifest 版本比较（公开仓库，无需凭证） */
  async function checkExtUpdate(descEl, goBtn, checkBtn) {
    descEl.textContent = '正在检查…'
    goBtn.style.display = 'none'
    checkBtn.disabled = true
    const cur = chrome.runtime.getManifest().version
    try {
      const raw = await fetchLatestTag()
      const latest = String(raw || '').replace(/^[vV]/, '').trim()
      if (!latest) throw new Error('响应缺少版本号')
      if (isNewer(latest, cur)) {
        descEl.textContent = `发现新版本 ${latest}，前往 Releases 页下载新的 zip 重新加载`
        goBtn.style.display = ''
      } else {
        descEl.textContent = '已是最新版本'
      }
    } catch (e) {
      descEl.textContent = `检查失败：${e && e.message ? e.message : '网络错误'}`
    } finally {
      checkBtn.disabled = false
    }
  }

  /** 语义化版本比较：a > b 返回 true；逐段数字比较，缺失段按 0 */
  function isNewer(a, b) {
    const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0)
    const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0)
    for (let i = 0; i < 3; i++) {
      const d = (pa[i] || 0) - (pb[i] || 0)
      if (d) return d > 0
    }
    return false
  }

  function renderPane() {
    paneEl.innerHTML = ''
    const fn = { general: paneGeneral, security: paneSecurity, autofill: paneAutofill, data: paneData, about: paneAbout }[pane]
    fn()
  }

  renderNav()
  renderPane()

  // ---------- 子流程 ----------
  async function changePwFlow() {
    if (!store.initialized) { toast('本地保险库尚未创建', 'warn'); return }
    const oldPw = await promptModal({ title: '修改主密码', label: '', password: true, placeholder: '当前主密码', confirmLabel: '下一步' })
    if (oldPw === null) return
    const newPw = await promptModal({ title: '修改主密码', label: '', password: true, placeholder: '新主密码（至少 4 位）', confirmLabel: '确认修改' })
    if (newPw === null) return
    if (newPw.length < 4) { toast('新密码至少 4 位', 'warn'); return }
    try {
      await vault.changePassword(oldPw, newPw)
      toast('主密码已修改，全部字段已重加密')
      emit('renderAll')
    } catch (e) {
      toast(e && e.message ? e.message : '修改失败', 'error')
    }
  }

  async function exportFlow() {
    try {
      const pw = await promptModal({ title: '导出备份', label: '', password: true, placeholder: '为备份文件设置一个密码', message: '导出内容为全密文 JSON，导入时需输入此密码。', confirmLabel: '导出' })
      if (pw === null || !pw) return
      const json = await vault.exportBundle(pw)
      const blob = new Blob([json], { type: 'application/json' })
      const a = document.createElement('a')
      const d = new Date()
      const ts = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
      a.href = URL.createObjectURL(blob)
      a.download = `scrinova-ext-backup-${ts}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 5000)
      toast('备份已导出')
    } catch (e) {
      toast(e && e.message ? e.message : '导出失败', 'error')
    }
  }

  async function importFlow() {
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' })
    document.body.appendChild(fileInput)
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files && fileInput.files[0]
      fileInput.remove()
      if (!f) return
      const text = await f.text()
      const pw = await promptModal({ title: '导入扩展包', label: '', password: true, placeholder: '该文件的密码', confirmLabel: '导入' })
      if (pw === null) return
      try {
        const r = await vault.importBundle(text, pw)
        toast(`导入完成：新增 ${r.added}，更新 ${r.updated}`)
        // 重读全量（importBundle 的 saveAllPlain 已失效缓存）再整体重绘——
        // 只 emit renderAll 会渲染内存里的旧数组，列表看不到导入结果
        await refreshAccounts()
        emit('renderAll')
      } catch (e) {
        const msg = e && e.message ? e.message : '导入失败'
        toast(msg === 'locked' ? '请先解锁本地保险库再导入' : msg, 'error')
      }
    })
    fileInput.click()
  }

  /** 输入规范化为站点主机名（与 content.js getHost 同规则：去协议/www/路径/端口） */
  function normHost(s) {
    let v = String(s || '').trim().toLowerCase()
    v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    v = v.replace(/^www\./, '')
    v = v.split('/')[0].split('?')[0].split('#')[0]
    v = v.split(':')[0]
    return v
  }

  async function openSiteRules() {
    const rules = await new Promise((resolve) => {
      chrome.storage.local.get({ siteRules: {} }, (o) => resolve(o.siteRules || {}))
    })
    const { close: closeRules, body: rbody } = openModal({ title: '站点规则', small: true })

    // ---------- 手动新增规则 ----------
    const addInput = h('input', {
      type: 'text',
      placeholder: 'example.com',
      spellcheck: 'false',
      autocomplete: 'off',
    })
    const addType = h('select', { class: 'select-chip', style: 'flex:none' },
      h('option', { value: 'never-ask' }, '不再询问保存'),
      h('option', { value: 'never-fill' }, '不再自动填充'),
    )
    const addBtn = h('button', {
      class: 'btn-solid',
      style: 'flex:none;height:30px;padding:0 14px;border-radius:8px;font-size:12.5px',
      onclick: async () => {
        const host = normHost(addInput.value)
        if (!host || host.includes(' ')) { toast('请输入有效的主机名，如 example.com', 'warn'); return }
        const cur = await new Promise((r2) => chrome.storage.local.get({ siteRules: {} }, (o) => r2(o.siteRules || {})))
        const existed = !!cur[host]
        cur[host] = addType.value
        await chrome.storage.local.set({ siteRules: cur })
        toast(existed ? `已更新 ${host} 的规则` : '已添加规则')
        closeRules()
        openSiteRules()
      },
    }, '添加')
    addInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click() })
    rbody.appendChild(h('div', { class: 'rule-add' }, addInput, addType, addBtn))

    // ---------- 现有规则列表 ----------
    const entries = Object.entries(rules).sort((a, b) => a[0].localeCompare(b[0]))
    if (!entries.length) {
      rbody.appendChild(h('div', { class: 'empty-hint' }, '还没有站点规则', h('br'), '手动添加，或在网页的保存/更新提示里点「此站点不再询问」自动生成'))
    }
    for (const [host, rule] of entries) {
      const sel = h('select', { class: 'select-chip' },
        h('option', { value: '', selected: !rule ? true : undefined }, '允许'),
        h('option', { value: 'never-ask', selected: rule === 'never-ask' ? true : undefined }, '不再询问保存'),
        h('option', { value: 'never-fill', selected: rule === 'never-fill' ? true : undefined }, '不再自动填充'),
      )
      sel.addEventListener('change', async () => {
        const cur = await new Promise((r2) => chrome.storage.local.get({ siteRules: {} }, (o) => r2(o.siteRules || {})))
        if (sel.value) cur[host] = sel.value
        else delete cur[host]
        await chrome.storage.local.set({ siteRules: cur })
        toast('站点规则已更新')
      })
      rbody.appendChild(
        h('div', { class: 'rule-row' },
          h('span', { class: 'host mono' }, host),
          sel,
          h('button', {
            class: 'url-del', title: '删除规则',
            onclick: async () => {
              const cur = await new Promise((r2) => chrome.storage.local.get({ siteRules: {} }, (o) => r2(o.siteRules || {})))
              delete cur[host]
              await chrome.storage.local.set({ siteRules: cur })
              toast('已删除规则')
              closeRules()
              openSiteRules()
            },
          }, icon('trash', 13)),
        ),
      )
    }
  }
}
