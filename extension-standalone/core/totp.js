// Scrinova 独立保险库 - TOTP（WebCrypto HMAC，对齐桌面 totp.rs 语义）
// 支持 SHA1 / SHA256（桌面默认 SHA1）、6/8 位、任意周期。

function base32Decode(input) {
  const s = (input || '').toUpperCase().replace(/=+$/, '').replace(/[\s-]/g, '')
  let bits = 0
  let nbits = 0
  const out = []
  for (const ch of s) {
    const v = ch >= 'A' && ch <= 'Z' ? ch.charCodeAt(0) - 65
      : ch >= '2' && ch <= '7' ? ch.charCodeAt(0) - 50 + 26
      : -1
    if (v < 0) throw new Error('非法 Base32 字符')
    bits = (bits << 5) | v
    nbits += 5
    if (nbits >= 8) {
      nbits -= 8
      out.push((bits >> nbits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

function counterBytes(counter) {
  const buf = new Uint8Array(8)
  // 64 位大端（JS 用两个 32 位拆，避免 Number 精度问题）
  const hi = Math.floor(counter / 0x100000000)
  const lo = counter >>> 0
  for (let i = 0; i < 4; i++) {
    buf[i] = (hi >>> (24 - i * 8)) & 0xff
    buf[4 + i] = (lo >>> (24 - i * 8)) & 0xff
  }
  return buf
}

async function hmac(keyBytes, msg, algorithm) {
  const hash = algorithm === 'SHA256' ? 'SHA-256' : 'SHA-1'
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash }, false, ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, msg)
  return new Uint8Array(sig)
}

/**
 * 计算当前 TOTP。
 * @param {string} secret base32 密钥
 * @param {{digits?:number, period?:number, algorithm?:string}} opts
 * @param {number} [nowMs] 当前毫秒时间戳（默认 Date.now()）
 * @returns {Promise<{code:string, remaining:number}>}
 */
export async function totpNow(secret, opts = {}, nowMs) {
  const digits = opts.digits && opts.digits > 0 ? opts.digits : 6
  const period = opts.period && opts.period > 0 ? opts.period : 30
  const algorithm = (opts.algorithm || 'SHA1').toUpperCase()
  const keyBytes = base32Decode(secret)
  if (!keyBytes.length) throw new Error('空密钥')

  const nowSec = Math.floor((nowMs === undefined ? Date.now() : nowMs) / 1000)
  const counter = Math.floor(nowSec / period)
  const mac = await hmac(keyBytes, counterBytes(counter), algorithm)
  const off = mac[mac.length - 1] & 0x0f
  const bin =
    ((mac[off] & 0x7f) << 24) |
    ((mac[off + 1] & 0xff) << 16) |
    ((mac[off + 2] & 0xff) << 8) |
    (mac[off + 3] & 0xff)
  const code = String(bin % 10 ** digits).padStart(digits, '0')
  const remaining = period - (nowSec % period)
  return { code, remaining }
}

/** 格式化显示：6 位「123 456」，8 位「1234 5678」 */
export function formatCode(code) {
  if (!code) return ''
  return code.length === 6 ? code.slice(0, 3) + ' ' + code.slice(3)
    : code.length === 8 ? code.slice(0, 4) + ' ' + code.slice(4)
    : code
}

/** otpauth://totp/…?secret=..&digits=..&period=..&algorithm=.. 解析 */
export function parseOtpAuthUri(uri) {
  try {
    if (!/^otpauth:\/\//i.test(uri || '')) return null
    const u = new URL(uri.replace(/^otpauth:\/\//i, 'https://x.invalid/'))
    const secret = (u.searchParams.get('secret') || '').replace(/\s/g, '')
    if (!secret) return null
    const digits = parseInt(u.searchParams.get('digits') || '6', 10)
    const period = parseInt(u.searchParams.get('period') || '30', 10)
    const algorithm = (u.searchParams.get('algorithm') || 'SHA1').toUpperCase()
    return {
      secret,
      digits: digits > 0 ? digits : 6,
      period: period > 0 ? period : 30,
      algorithm: algorithm === 'SHA256' ? 'SHA256' : 'SHA1',
    }
  } catch {
    return null
  }
}

/** 校验 base32 密钥是否合法（用于表单保存前检查） */
export function isValidBase32(secret) {
  try {
    return base32Decode(secret).length > 0
  } catch {
    return false
  }
}
