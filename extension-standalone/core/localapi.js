// Scrinova 本地保险库解析器（独立模式后端）
// 与桌面端 bridge.rs 协议逐条对齐；错误词汇与宿主一致（locked / …）

import * as vault from './vault.js'
import { matchAccounts, accountCoversSite, siteKey } from './match.js'
import { totpNow } from './totp.js'

export async function handleLocal(payload) {
  const type = payload && payload.type

  if (type === 'status') {
    return { ok: true, unlocked: !!(await vault.getSession()) }
  }

  const key = await vault.getSession()
  if (!key) return { ok: false, error: 'locked' }

  switch (type) {
    case 'get': {
      const url = payload.url || ''
      const accounts = await vault.getAllDecrypted()
      const { exact, byDomain } = matchAccounts(accounts, url)
      let out = exact.length ? exact : byDomain
      // 跳转填充：popup 的「打开并填充」预设了目标账号 → 只返回该账号，视为单匹配
      // 直接填充。无论单/多匹配都消费 pending（防残留：120s 内误触发其他页面自动填）
      const pendId = await vault.takePendingFillIf(out.map((a) => a.id))
      if (pendId) out = out.filter((a) => a.id === pendId)
      // pending_fill 标记：content.js 据此认定本次为「打开并填充」显式动作
      //（直接填充 + 自动登录），账号不匹配时 pending 不消费、标记不出
      return pendId
        ? { ok: true, accounts: out, pending_fill: true }
        : { ok: true, accounts: out }
    }

    case 'save': {
      const url = String(payload.url || '').trim()
      const username = String(payload.username || '')
      const password = String(payload.password || '')
      const label =
        (payload.title && String(payload.title).trim()) ||
        siteKey(url) ||
        '未命名'
      const acc = {
        id: null,
        label,
        username,
        password,
        urls: url ? [{ label: '网址', url }] : [],
        totp: null,
        notes: '',
        tags: [],
        favorite: false,
      }
      const saved = await vault.saveAccount(acc)
      return { ok: true, id: saved.id }
    }

    case 'update': {
      const id = payload.account_id
      const acc = await vault.getAccount(id)
      if (!acc || acc.deleted_at) return { ok: false, error: '账号不存在' }
      // 防误覆盖：同域不同端口是另一服务（与宿主同语义）
      if (!accountCoversSite(acc, payload.url || '')) {
        return { ok: false, error: '该账号不匹配当前站点（可能是同域名不同端口），已拒绝覆盖' }
      }
      const password = String(payload.password || '')
      const username = String(payload.username || '')
      if (password) acc.password = password
      if (username) acc.username = username
      const saved = await vault.saveAccount(acc)
      return { ok: true, id: saved.id }
    }

    case 'totp': {
      const acc = await vault.getAccount(payload.account_id)
      if (!acc || !acc.totp || !acc.totp.secret) return { ok: false, error: '该账号未配置动态验证码' }
      try {
        const { code, remaining } = await totpNow(acc.totp.secret, acc.totp)
        return { ok: true, code, remaining }
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) }
      }
    }

    default:
      return { ok: false, error: 'unknown type' }
  }
}
