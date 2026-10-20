// Scrinova 自动填充 - popup
const dot = document.getElementById('dot')
const tip = document.getElementById('tip')
const statusText = document.getElementById('statusText')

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

/** 把底层错误翻译成用户能看懂的原因（悬停 tip 可看原始错误） */
function explain(err) {
  const e = String(err || '')
  if (/not found|forbidden|Access to the specified native messaging host/i.test(e)) {
    return '未安装宿主（Scrinova 设置 → 自动填充）'
  }
  if (/scrinova not running/i.test(e)) return 'Scrinova 未运行'
  if (/locked/i.test(e)) return 'Scrinova 已锁定'
  if (/timeout/i.test(e)) return '连接超时'
  if (/disconnected|pipe/i.test(e)) return '连接已断开，请重试'
  return '无法连接'
}

async function refresh() {
  const res = await send({ type: 'status' })
  if (!res || res.ok !== true) {
    dot.className = 'dot off'
    statusText.textContent = '未连接'
    tip.textContent = explain(res && res.error)
    tip.title = 'raw: ' + ((res && res.error) || 'unknown')
    return
  }
  tip.title = ''
  if (res.unlocked) {
    dot.className = 'dot on'
    statusText.textContent = '已连接'
    tip.textContent = '自动填充已就绪'
  } else {
    dot.className = 'dot off'
    statusText.textContent = '已锁定'
    tip.textContent = '请在应用中解锁'
  }
}

// 版本号（来自 manifest.json）
try {
  document.getElementById('ver').textContent =
    'Version v' + chrome.runtime.getManifest().version
} catch {
  /* 忽略 */
}

// 齿轮：展开/收起设置与工具区
document.getElementById('gearBtn').onclick = () => {
  document.getElementById('settings').classList.toggle('open')
}

document.getElementById('fill').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (tab?.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'kn-fill-now' }, () => {
      void chrome.runtime.lastError // 目标页可能没有 content script
    })
  }
  window.close()
}

document.getElementById('recheck').onclick = () => refresh()

// 诊断字段：把当前页所有输入框结构导出来（排查填错字段）
const diagBox = document.getElementById('diag')
const diagText = document.getElementById('diagText')

/** 扩展重载后，旧页面里的 content script 已失效 → 提示刷新页面 */
function guideRefresh(err) {
  return (
    '读不到页面。请先在目标网页按 F5 刷新一次再试\n\n' +
    '· 扩展更新后，已打开页面里的旧脚本会失效（需刷新）\n' +
    '· 浏览器内置页（chrome:// / 扩展商店 / PDF）无法注入\n\n' +
    '底层错误：' + err
  )
}

document.getElementById('diagBtn').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!tab?.id) return
  diagText.textContent = '读取中…'
  diagBox.style.display = 'block'
  chrome.tabs.sendMessage(tab.id, { type: 'kn-diagnose' }, (resp) => {
    const err = chrome.runtime.lastError
    if (err) {
      diagText.textContent = guideRefresh(err.message)
      return
    }
    if (!resp || !resp.text) {
      diagText.textContent = guideRefresh('页面没有响应')
      return
    }
    diagText.textContent = resp.text
  })
}
document.getElementById('copyDiag').onclick = async () => {
  try {
    await navigator.clipboard.writeText(diagText.textContent || '')
    document.getElementById('copyDiag').textContent = '已复制'
    setTimeout(() => (document.getElementById('copyDiag').textContent = '复制诊断结果'), 1500)
  } catch {
    /* 忽略 */
  }
}

// 「填充后自动登录」设置（存 chrome.storage.local，content script 填充时读取）
const autoSubmitBox = document.getElementById('autoSubmit')
try {
  chrome.storage.local.get({ autoSubmit: true }, (o) => {
    if (!chrome.runtime.lastError) autoSubmitBox.checked = o.autoSubmit !== false
  })
} catch {
  autoSubmitBox.checked = true
}
autoSubmitBox.onchange = () => {
  try {
    chrome.storage.local.set({ autoSubmit: autoSubmitBox.checked })
  } catch {
    /* 忽略 */
  }
}

// 「此站点规则」：允许 / 不再询问保存 / 不再自动填充（与 content script 共用 siteRules 存储）
const siteRuleSel = document.getElementById('siteRule')
const siteRuleRow = document.getElementById('siteRuleRow')
let siteHost = ''

function getRules() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get({ siteRules: {} }, (o) => resolve(chrome.runtime.lastError ? {} : o.siteRules || {}))
    } catch {
      resolve({})
    }
  })
}

try {
  chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) => {
    try {
      const u = new URL(tab.url || '')
      if (!/^https?:$/.test(u.protocol)) return // 内置页/扩展页不适用
      siteHost = u.hostname.replace(/^www\./, '').toLowerCase()
      siteRuleRow.style.display = 'flex'
      const rules = await getRules()
      siteRuleSel.value = rules[siteHost] || ''
    } catch {
      /* URL 无法解析 */
    }
  })
} catch {
  /* 忽略 */
}

siteRuleSel.onchange = async () => {
  if (!siteHost) return
  const rules = await getRules()
  const v = siteRuleSel.value
  if (v) rules[siteHost] = v
  else delete rules[siteHost]
  try {
    chrome.storage.local.set({ siteRules: rules })
  } catch {
    /* 忽略 */
  }
}

refresh()
