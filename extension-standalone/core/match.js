// Scrinova 独立保险库 - 站点匹配引擎
// 从桌面端 app/src-tauri/src/bridge.rs 逐条移植（唯一事实来源），T02 需与宿主行为对拍。
// 语义要点：
//   - 端口保留：同域不同端口是不同服务（localhost:3000 ≠ localhost:8080）
//   - http:80 / https:443 视作默认端口，不进站点键（老账号地址没写端口不失配）
//   - 忽略 www. 前缀与大小写
//   - 同主域放宽：共享托管后缀（github.io 等）绝不放宽；两段式公共后缀（com.cn 等）取三段

/** 拆出「主机 + 非默认端口」，返回 [host, port|null] 或 null（无法解析） */
export function siteParts(url) {
  const t = (url || '').trim()
  if (!t) return null
  let scheme = 'https'
  let rest = t
  const idx = t.indexOf('://')
  if (idx >= 0) {
    scheme = t.slice(0, idx).toLowerCase()
    rest = t.slice(idx + 3)
  }
  let authority = rest.split(/[/?#]/)[0] || ''
  const at = authority.lastIndexOf('@')
  if (at >= 0) authority = authority.slice(at + 1) // 去掉 userinfo
  if (!authority) return null

  let hostRaw, portRaw = ''
  if (authority.startsWith('[')) {
    // IPv6：[::1]:8080
    const close = authority.indexOf(']')
    if (close >= 0) {
      hostRaw = authority.slice(0, close + 1)
      const after = authority.slice(close + 1)
      if (after.startsWith(':')) portRaw = after.slice(1)
    } else {
      hostRaw = authority
    }
  } else {
    const c = authority.lastIndexOf(':')
    if (c >= 0) {
      const h = authority.slice(0, c)
      const p = authority.slice(c + 1)
      if (/^\d+$/.test(p)) {
        hostRaw = h
        portRaw = p
      } else {
        // 端口位置不是数字（畸形地址）：整段当主机名
        hostRaw = h
      }
    } else {
      hostRaw = authority
    }
  }
  let host = String(hostRaw || '').toLowerCase()
  if (host.startsWith('www.')) host = host.slice(4)
  if (!host) return null

  const defPort = scheme === 'http' ? 80 : scheme === 'https' ? 443 : 0
  let port = null
  if (portRaw) {
    const p = parseInt(portRaw, 10)
    if (p > 0 && !(defPort !== 0 && p === defPort)) port = p
  }
  return [host, port]
}

/** 站点键：host 或 host:port（仅非默认端口带端口） */
export function siteKey(url) {
  const parts = siteParts(url)
  if (!parts) return null
  const [h, p] = parts
  return p ? `${h}:${p}` : h
}

/** 两段式公共后缀：命中时取三段作为可注册域 */
const MULTI_SUFFIX = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'com.hk', 'com.tw',
  'com.sg', 'com.my', 'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'co.uk', 'org.uk', 'ac.uk',
  'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'com.br', 'com.mx',
  'co.in', 'co.za', 'com.ru', 'com.tr', 'com.sa', 'com.ar',
])

/** 共享托管后缀：每个子域属于不同的人，绝不放宽 */
const SHARED_SUFFIX = new Set([
  'github.io', 'githubusercontent.com', 'gitlab.io', 'gitee.io', 'pages.dev',
  'workers.dev', 'netlify.app', 'vercel.app', 'herokuapp.com', 'azurewebsites.net',
  'cloudfront.net', 's3.amazonaws.com', 'aliyuncs.com', 'myqcloud.com', 'qiniudn.com',
  'blogspot.com', 'appspot.com', 'firebaseapp.com', 'web.app', 'glitch.me',
  'onrender.com', 'fly.dev', 'ngrok.io', 'ngrok-free.app', 'duckdns.org', 'no-ip.org',
  'myshopify.com', 'readthedocs.io', 'surge.sh', 'repl.co', 'weebly.com', 'wixsite.com',
  'wordpress.com', 'tumblr.com', 'notion.site', 'sharepoint.com', 'googleusercontent.com',
])

/** 可注册域（eTLD+1）。返回 null = 不该做同主域匹配（IP / 单标签 / 共享托管后缀） */
export function baseDomain(host) {
  if (!host) return null
  // IPv4 / IPv6 直接拒绝
  if (/^[\d.]+$/.test(host) || host.includes(':')) return null
  const labels = host.split('.')
  if (labels.length < 2) return null
  const last2 = labels.slice(-2).join('.')
  if (SHARED_SUFFIX.has(last2)) return null
  const take = MULTI_SUFFIX.has(last2) ? 3 : 2
  if (labels.length < take) return last2
  return labels.slice(-take).join('.')
}

/**
 * 两级匹配（与 bridge.rs dispatch "get" 一致）：
 * 精确（主机+端口）命中优先；一个都没有才放宽到同主域（端口必须一致）。
 * accounts 为「已解密且未删除」的账号数组。
 * 返回 { exact: [...], byDomain: [...] }，元素为协议应答形态。
 */
export function matchAccounts(accounts, url) {
  const empty = { exact: [], byDomain: [] }
  const want = siteParts(url)
  if (!want) return empty
  const [wantHost, wantPort] = want
  const wantBase = baseDomain(wantHost)
  const site = siteKey(url) || ''
  const exact = []
  const byDomain = []
  for (const acc of accounts) {
    if (acc.deleted_at) continue
    let isExact = false
    let isDomain = false
    for (const u of acc.urls || []) {
      const parts = siteParts(u.url)
      if (!parts) continue
      const [h, p] = parts
      if (h === wantHost && p === wantPort) {
        isExact = true
        break
      }
      if (p === wantPort) {
        const hb = baseDomain(h)
        if (wantBase && hb && wantBase === hb) isDomain = true
      }
    }
    if (!isExact && !isDomain) continue
    const payload = {
      id: acc.id,
      title: acc.label,
      username: acc.username || '',
      password: acc.password || '',
      url: (acc.urls && acc.urls[0] && acc.urls[0].url) || '',
      match: isExact ? 'exact' : 'domain',
      site,
    }
    if (isExact) exact.push(payload)
    else byDomain.push(payload)
  }
  return { exact, byDomain }
}

/** update 的覆盖校验：请求 URL 的站点键必须命中账号某个地址的站点键（urls 为空时放行，与宿主一致） */
export function accountCoversSite(acc, url) {
  const key = siteKey(url)
  if (!key) return true
  const urls = acc.urls || []
  if (!urls.length) return true // 与宿主语义一致：没有地址的老账号不拦
  return urls.some((u) => siteKey(u.url) === key)
}
