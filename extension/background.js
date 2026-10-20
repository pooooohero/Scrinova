// Scrinova 自动填充 - background service worker
// 职责：维护与 scrinova-host.exe 的 Native Messaging 长连接，转发 content script / popup 的请求。
// 注意：每次新建 port 都必须重新绑定 onMessage —— 连接断开重连后旧监听器不会自动迁移。

const HOST = 'com.scrinova.host'

let port = null
const pending = new Map()
let seq = 0

function attach(p) {
  p.onMessage.addListener((msg) => {
    const id = msg && msg.id
    let resolve = id !== undefined ? pending.get(id) : undefined
    if (!resolve) {
      // 兜底：宿主没有回带 id（旧版宿主）时，按先来先服务匹配最早未完成的请求
      const first = pending.keys().next()
      if (!first.done) {
        resolve = pending.get(first.value)
        if (resolve) pending.delete(first.value)
      }
    } else {
      pending.delete(id)
    }
    if (resolve) resolve(msg)
  })
  p.onDisconnect.addListener(() => {
    const err = (chrome.runtime.lastError && chrome.runtime.lastError.message) || ''
    if (port === p) port = null
    for (const [id, resolve] of pending) {
      pending.delete(id)
      resolve({ ok: false, error: err || 'host disconnected', fatal: true })
    }
  })
}

function getPort() {
  if (port) return port
  port = chrome.runtime.connectNative(HOST)
  attach(port)
  return port
}

function once(payload) {
  return new Promise((resolve) => {
    const id = String(++seq)
    pending.set(id, resolve)
    try {
      getPort().postMessage({ ...payload, id })
    } catch (e) {
      pending.delete(id)
      resolve({ ok: false, error: String(e && e.message ? e.message : e), fatal: true })
      return
    }
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        // 超时同样视为连接失效（保留的旧 port 可能已指向消失的应用）
        resolve({ ok: false, error: 'timeout', fatal: true })
      }
    }, 6000)
  })
}

/** 丢弃当前 native 连接（下次请求会重新建立） */
function dropPort() {
  const p = port
  port = null
  if (p) {
    try {
      p.disconnect()
    } catch {
      /* 已断开 */
    }
  }
}

async function request(payload) {
  let res = await once(payload)
  // 连接失效（断开 / 超时）时彻底重连并重试一次；
  // 注意 scrinova not running、locked 属于宿主的正常应答，不重试
  if (res && res.ok === false && res.fatal) {
    dropPort()
    res = await once(payload)
  }
  return res
}

// 浏览器启动 / 扩展更新后，丢弃可能残留的连接
chrome.runtime.onStartup.addListener(dropPort)
chrome.runtime.onInstalled.addListener(dropPort)

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'kn-request') {
    request(msg.payload).then(sendResponse)
    return true // 异步响应
  }
})

// 快捷键 Ctrl+Shift+L：填充当前页（popup 打不开也要能响应，必须挂在 background）
chrome.commands.onCommand.addListener((command) => {
  if (command !== 'fill-current') return
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'kn-fill-now' }, () => {
        void chrome.runtime.lastError // 目标页可能没有 content script
      })
    }
  })
})
