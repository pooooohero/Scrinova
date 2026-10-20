/**
 * 自解密分享 HTML 全链路自测（不进产物，仅开发验证）。
 *
 * 链路：Node 按 share.rs 同构规则生成载荷（argon2id + AES-256-GCM wrap）
 *   → esbuild 编译真实 share-decrypter.ts（含 ?raw argon2 UMD）
 *   → buildShareHtml 产出 HTML
 *   → ① Node 内执行模板解密脚本（真 wasm + 真 WebCrypto）验证字段往返
 *   → ② 生成自动解密变体，用无头 Edge --dump-dom --virtual-time-budget 实测
 *      CSP 下 wasm 编译 + 渲染（grep 密码值）
 *
 * 跑法（app 目录）：node scripts/share-html-selftest.mjs
 */
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { webcrypto } from 'node:crypto'

const require = createRequire(import.meta.url)
const APP = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

// ---------- ① 用 esbuild 编译真实模板模块（?raw → text） ----------
const entry = join(tmpdir(), 'share-selftest-entry.ts')
writeFileSync(
  entry,
  `import { buildShareHtml } from ${JSON.stringify(join(APP, 'src', 'share', 'share-decrypter.ts'))};\n` +
    `(globalThis).__buildShareHtml = buildShareHtml;\n`,
)
const outfile = join(tmpdir(), 'share-selftest-bundle.cjs')
await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  plugins: [
    {
      name: 'raw',
      setup(b) {
        b.onLoad({ filter: /argon2\.umd\.min\.js/ }, (args) => ({
          contents: readFileSync(args.path.replace(/\?raw$/, ''), 'utf8'),
          loader: 'text',
        }))
      },
    },
  ],
})
require(outfile)
const buildShareHtml = globalThis.__buildShareHtml

// ---------- ② Node 侧生成载荷（与 src-tauri/src/share.rs 严格同构） ----------
const require2 = createRequire(import.meta.url)
const { argon2id } = require2('hash-wasm')

const subtle = webcrypto.subtle
const randomBytes = (n) => webcrypto.getRandomValues(new Uint8Array(n))
const b64 = (u8) => Buffer.from(u8).toString('base64')
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'))

/** seal 同构：nonce(12) || ct || tag(16) */
async function seal(keyBytes, plaintext) {
  const nonce = randomBytes(12)
  const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt'])
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plaintext))
  const out = new Uint8Array(12 + ct.length)
  out.set(nonce)
  out.set(ct, 12)
  return out
}

async function main() {
  const passphrase = '86KTZ5X17C19NNN6JC08' // 与用户实测同形：20 位 Crockford
  const salt = randomBytes(16)
  const kek = await argon2id({
    password: passphrase,
    salt,
    iterations: 2,
    parallelism: 1,
    memorySize: 19456,
    hashLength: 32,
    outputType: 'binary',
  })
  const dek = randomBytes(32)
  const wrapped = await seal(kek, dek)
  const content = {
    urls: [
      { label: '官网', url: 'https://example.com' },
      { label: '备用', url: 'https://backup.example.org' },
    ],
    username: 'alice',
    password: 'P@ssw0rd-自测',
    totp: { secret: 'JBSWY3DPEHPK3PXP', digits: 6, period: 30, algorithm: 'SHA1' },
    tags: ['工作', '自测'],
    note: '自测备注',
  }
  const ct = await seal(dek, new TextEncoder().encode(JSON.stringify(content)))
  const payload = JSON.stringify({
    fmt: 'scrinova-share',
    v: 1,
    kdf: { alg: 'argon2id', m: 19456, t: 2, p: 1, salt: b64(salt) },
    cipher: 'aes-256-gcm',
    title_hint: '自测账号',
    expires_hint: '2026-10-27T00:00:00Z',
    wrapped_dek: b64(wrapped),
    ct: b64(ct),
  })

  const html = buildShareHtml(payload)
  const dir = mkdtempSync(join(tmpdir(), 'share-html-'))
  const htmlPath = join(dir, 'share.html')
  writeFileSync(htmlPath, html)
  console.log('[1] HTML 已生成:', htmlPath, `(${html.length} 字节)`)

  // ---------- ③ Node 内跑模板解密脚本（真实 wasm + WebCrypto） ----------
  const umd = readFileSync(join(APP, 'node_modules', 'hash-wasm', 'dist', 'argon2.umd.min.js'), 'utf8')
  if (umd.includes('</' + 'script')) throw new Error('UMD 含 </script，无法内联')
  new Function(umd)() // UMD 走 globalThis 分支 → globalThis.hashwasm
  if (!globalThis.hashwasm) throw new Error('hashwasm 未挂载')

  const appScript = html.split('</script>')[1].replace(/^\s*<script>/, '')
  if (!appScript.includes('PAYLOAD_B64')) throw new Error('模板应用脚本未提取到')

  // 最小 document/window 桩：脚本尾部会绑事件/聚焦，render 会建节点
  const el = () => ({
    value: '', textContent: '', innerHTML: '', hidden: false, readOnly: false, type: '',
    className: '', title: '', style: {},
    classList: { add() {}, remove() {} },
    appendChild() {}, removeChild() {},
    addEventListener() {}, focus() {}, select() {},
  })
  const rows = []
  globalThis.document = {
    getElementById: (id) => (id === 'fields' ? Object.assign(el(), { appendChild: (n) => rows.push(n) }) : el()),
    createElement: () => el(),
    body: el(),
  }
  globalThis.window = globalThis

  await new Function(appScript + '\n;globalThis.__unlock = unlock;')()
  const opened = await globalThis.__unlock('86KTZ-5X17C-19NNN-6JC08') // 带连字符小写混合输入
  if (opened.password !== content.password) throw new Error('密码不匹配: ' + opened.password)
  if (opened.username !== content.username) throw new Error('用户名不匹配')
  if (opened.urls.length !== 2 || opened.urls[1].url !== 'https://backup.example.org') {
    throw new Error('多地址不匹配: ' + JSON.stringify(opened.urls))
  }
  if (opened.totp.secret !== content.totp.secret) throw new Error('TOTP 不匹配')
  if (JSON.stringify(opened.tags) !== JSON.stringify(content.tags)) throw new Error('标签不匹配')
  if (opened.note !== content.note) throw new Error('备注不匹配')
  console.log('[2] Node 内模板解密脚本往返 OK（含连字符归一化）:', JSON.stringify(opened))
  return { htmlPath, dir }
}

const res = await main().catch((e) => {
  console.error('SELFTEST FAILED:', e)
  process.exit(1)
})

// ---------- ④ 无头 Edge 实测（CSP 下 wasm 编译 + 自动解密渲染） ----------
const autoHtml = readFileSync(res.htmlPath, 'utf8').replace(
  '</body>',
  '<script>\n' +
    'window.onerror=function(m){document.title="ONERR:"+m};\n' +
    'document.getElementById("pass").value="86KTZ-5X17C-19NNN-6JC08";\n' +
    'tryUnlock();\n' +
    'setTimeout(function(){document.title="AUTO|fields:"+document.getElementById("fields").textContent+"|err:"+document.getElementById("err").textContent;},2500);\n' +
    '</scr' + 'ipt>\n</body>',
)
const autoPath = join(res.dir, 'share-auto.html')
writeFileSync(autoPath, autoHtml)

const { execFileSync } = await import('node:child_process')
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const dom = execFileSync(
  edge,
  [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--user-data-dir=${join(res.dir, 'profile')}`,
    '--virtual-time-budget=8000', '--dump-dom', pathToFileURL(autoPath).href,
  ],
  { encoding: 'utf8', timeout: 60000 },
)
const m = dom.match(/<title>([^<]*)<\/title>/)
const title = m ? m[1] : '(无 title)'
console.log('[3] 无头 Edge title =', title)
// 密码渲染为 <input type=password>，值不在 textContent 里；
// render() 只在解密成功后执行 → 字段按 账号/密码/验证码密钥/网址/标签/备注 顺序
// 齐全 + err 为空 = 成功
const seq = ['账号', '密码', '验证码密钥', '官网', '备用', '标签', '工作、自测', '备注'].map((s) =>
  title.indexOf(s),
)
const ordered = seq.every((v, i) => v >= 0 && (i === 0 || v > seq[i - 1]))
const ok = ordered && title.includes('|err:') && title.split('|err:')[1].trim() === ''
if (ok) {
  console.log('[3] 无头 Edge 实测 OK：CSP 下 wasm 编译成功，字段已渲染')
} else {
  console.error('[3] 无头 Edge 未成功（见上方 title 里的错误信息）')
  process.exit(1)
}
