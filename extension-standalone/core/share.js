// Scrinova 独立扩展 - 账号分享（scrinova-share v1）
// 与桌面 share.rs / share-html-selftest.mjs 严格同构，载荷可跨端互导：
//   口令归一（去分隔符/大写）→ Argon2id(m=19456,t=2,p=1,salt16) → KEK
//   → AES-256-GCM unwrap 随机 DEK → AES-256-GCM 解字段 JSON
// Argon2id 来自 hash-wasm UMD（popup.html 先于 module 加载挂 window.hashwasm；
// 生成自解密 HTML 时把同一份 UMD 读出来内联进文件，file:// 下零依赖可用）。

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // 桌面同款：去 I L O U

export function generatePassphrase() {
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  let s = ''
  for (const b of bytes) s += CROCKFORD[b % 32]
  return s
}

/** 口令展示分组：AB2CD-EF3GH-…（导入侧会归一化，分组只是便于抄写） */
export function groupPassphrase(pass) {
  return (pass.match(/.{1,5}/g) || []).join('-')
}

// ---------- 编码 ----------
const b64 = (u8) => btoa(String.fromCharCode(...u8))
const unb64 = (s) => {
  const bin = atob(s)
  const u8 = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
  return u8
}

// ---------- seal：nonce(12) || ct || tag(16)，与桌面同构 ----------
async function seal(keyBytes, plaintextU8) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt'])
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plaintextU8))
  const out = new Uint8Array(12 + ct.length)
  out.set(nonce)
  out.set(ct, 12)
  return out
}

async function unseal(keyBytes, b64str) {
  const raw = unb64(b64str)
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt'])
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12)))
}

async function argon2idKek(normPass, salt, kdf) {
  if (!self.hashwasm || !self.hashwasm.argon2id) throw new Error('Argon2 库未加载')
  return new Uint8Array(await self.hashwasm.argon2id({
    password: normPass,
    salt,
    iterations: kdf.t,
    parallelism: kdf.p,
    memorySize: kdf.m,
    hashLength: 32,
    outputType: 'binary',
  }))
}

const normalizePass = (pass) => pass.replace(/[^0-9a-zA-Z]/g, '').toUpperCase()

// ---------- 生成 ----------
/** account = 明文账号（label/username/password/urls/totp/tags/notes）；
    options = {url,username,password,totp,tags,note} 布尔勾选；
    expiresHint = 'YYYY-MM-DD' | null。返回 {payload, passphrase, fingerprint} */
export async function shareCreate(account, options, expiresHint) {
  const content = {
    urls: options.url ? (account.urls || []).map((u) => ({ label: u.label || '网址', url: u.url })).filter((u) => u.url) : [],
    username: options.username ? (account.username || '') : '',
    password: options.password ? (account.password || '') : '',
    totp: options.totp && account.totp && account.totp.secret
      ? { secret: account.totp.secret, digits: account.totp.digits || 6, period: account.totp.period || 30, algorithm: account.totp.algorithm || 'SHA1' }
      : null,
    tags: options.tags ? (account.tags || []).slice() : [],
    note: options.note ? (account.notes || '') : '',
  }
  const passphrase = generatePassphrase()
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const kdf = { alg: 'argon2id', m: 19456, t: 2, p: 1, salt: b64(salt) }
  const kek = await argon2idKek(normalizePass(passphrase), salt, kdf)
  const dek = crypto.getRandomValues(new Uint8Array(32))
  const wrapped = await seal(kek, dek)
  const ct = await seal(dek, new TextEncoder().encode(JSON.stringify(content)))
  const payload = JSON.stringify({
    fmt: 'scrinova-share',
    v: 1,
    kdf,
    cipher: 'aes-256-gcm',
    title_hint: account.label || '',
    expires_hint: expiresHint ? expiresHint + 'T00:00:00Z' : null,
    wrapped_dek: b64(wrapped),
    ct: b64(ct),
  })
  return { payload, passphrase, fingerprint: await fingerprintOf(payload) }
}

/** 载荷 SHA-256 前 8 位 hex（双通道口头核对用） */
export async function fingerprintOf(payload) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload)))
  return Array.from(digest.slice(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------- 解析（导入分享；口令错误/载荷被篡改都在 GCM 认证处失败） ----------
export async function shareOpen(payload, passphrase) {
  let P
  try { P = JSON.parse(payload) } catch { throw new Error('不是有效的 scrinova-share 载荷') }
  if (!P || P.fmt !== 'scrinova-share') throw new Error('不是有效的 scrinova-share 载荷')
  if (P.v !== 1) throw new Error('不支持的载荷版本 v' + P.v)
  const kek = await argon2idKek(normalizePass(passphrase), unb64(P.kdf.salt), P.kdf)
  let plain
  try {
    const dek = await unseal(kek, P.wrapped_dek)
    plain = await unseal(dek, P.ct)
  } catch {
    throw new Error('口令错误或载荷已被篡改')
  }
  const content = JSON.parse(new TextDecoder().decode(plain))
  return { content, title_hint: P.title_hint || null, expires_hint: P.expires_hint || null }
}

// ---------- 自解密 HTML（与桌面 share-decrypter.ts 同一模板，argon2 UMD 内联） ----------
const HTML_TEMPLATE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'">
<title>Scrinova 加密分享</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
    background: #f5f5f7; color: #1d1d1f; min-height: 100vh;
    display: flex; align-items: flex-start; justify-content: center; padding: 48px 16px;
  }
  .wrap { width: 100%; max-width: 460px; }
  .brand { display: flex; align-items: center; gap: 9px; font-size: 14px; font-weight: 600;
    color: #157a4d; margin-bottom: 14px; }
  .brand svg { flex: none; }
  .card { background: #fff; border: 1px solid #e5e5e7; border-radius: 16px; padding: 24px; }
  .hint { font-size: 12.5px; line-height: 1.6; color: #6e6e73; margin-bottom: 14px; }
  .row { display: flex; gap: 8px; }
  input {
    flex: 1; min-width: 0; height: 38px; border: 1px solid #d2d2d7; border-radius: 9px;
    padding: 0 12px; font-size: 14px; color: #1d1d1f; background: #fff;
    font-family: ui-monospace, Consolas, monospace; letter-spacing: 0.04em;
  }
  input:focus { outline: none; border-color: #157a4d; }
  button.main {
    height: 38px; padding: 0 18px; border: none; border-radius: 9px; background: #157a4d;
    color: #fff; font-size: 13.5px; font-weight: 600; cursor: pointer; white-space: nowrap;
  }
  button.main:disabled { opacity: 0.55; cursor: default; }
  .err { font-size: 12.5px; color: #c03b3b; margin-top: 10px; min-height: 1em; }
  .expired { margin-top: 14px; padding: 10px 12px; border-radius: 9px; background: #fdf3e3;
    color: #8a5a12; font-size: 12.5px; line-height: 1.55; }
  .fields { margin-top: 4px; }
  .f-row { display: flex; align-items: center; gap: 10px; padding: 10px 0;
    border-top: 1px solid #ececee; }
  .f-row:first-child { border-top: none; }
  .f-label { width: 76px; flex: none; font-size: 12px; font-weight: 500; color: #6e6e73; }
  .f-val { flex: 1; min-width: 0; font-size: 13.5px; word-break: break-all; }
  .f-val.masked { font-family: ui-monospace, Consolas, monospace; letter-spacing: 0.06em; }
  .f-val input { height: 30px; border: none; padding: 0; background: transparent; width: 100%; }
  .f-val input:focus { border: none; }
  .f-note { white-space: pre-wrap; font-size: 13px; line-height: 1.6; }
  .f-ops { flex: none; display: inline-flex; gap: 2px; }
  .op { width: 28px; height: 28px; border: none; background: transparent; border-radius: 7px;
    cursor: pointer; color: #6e6e73; display: inline-flex; align-items: center; justify-content: center; }
  .op:hover { background: #f0f0f2; color: #157a4d; }
  .foot { margin-top: 14px; font-size: 11px; color: #a1a1a6; text-align: center; line-height: 1.6; }
  .toast { position: fixed; top: 18px; right: 18px; background: #1d1d1f; color: #fff;
    font-size: 12.5px; padding: 8px 14px; border-radius: 9px; opacity: 0;
    transition: opacity 0.2s; pointer-events: none; }
  .toast.show { opacity: 1; }
</style>
</head>
<body>
<main class="wrap">
  <div class="brand">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="0.5" y="0.5" width="23" height="23" rx="5.4" fill="#f7f7f8" stroke="#e2e2e4"/><rect x="3.52" y="3.52" width="16.96" height="16.96" rx="4.48" stroke="#157a4d" stroke-width="1.44" stroke-opacity="0.41"/><rect x="6.4" y="6.4" width="11.2" height="11.2" rx="3.2" fill="#157a4d"/><circle cx="12" cy="12" r="1.6" fill="#fff"/></svg>
    Scrinova 加密分享
  </div>
  <div class="card">
    <section id="gate">
      <div class="row">
        <input id="pass" type="text" placeholder="口令，如 AB2CD-EF3GH-…" autocomplete="off" spellcheck="false">
        <button id="go" class="main">解密</button>
      </div>
      <p id="err" class="err"></p>
    </section>
    <div id="expired" class="expired" hidden></div>
    <section id="fields" class="fields" hidden></section>
  </div>
  <p class="foot">看完即关 · 口令请勿随本文件转发</p>
</main>
<div id="toast" class="toast"></div>
<script>/*__ARGON2_LIB__*/</script>
<script>
'use strict';
var PAYLOAD_B64 = '__PAYLOAD_B64__';

function b64ToBytes(s) {
  var bin = atob(s), u = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function utf8(u) { return new TextDecoder().decode(u); }

var P = JSON.parse(utf8(b64ToBytes(PAYLOAD_B64)));

async function aesUnseal(keyBytes, b64) {
  var raw = b64ToBytes(b64);
  var iv = raw.slice(0, 12), data = raw.slice(12);
  var key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, data);
  return new Uint8Array(pt);
}

async function unlock(pass) {
  var norm = pass.replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
  var kek = await hashwasm.argon2id({
    password: norm,
    salt: b64ToBytes(P.kdf.salt),
    iterations: P.kdf.t,
    parallelism: P.kdf.p,
    memorySize: P.kdf.m,
    hashLength: 32,
    outputType: 'binary',
  });
  var dek = await aesUnseal(kek, P.wrapped_dek);
  var plain = await aesUnseal(dek, P.ct);
  return JSON.parse(utf8(plain));
}

var EYE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S5.5 5.5 12 5.5 21.5 12 21.5 12 18.5 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
var EYEOFF = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.9 9.9a3 3 0 1 0 4.2 4.2"/><path d="M10.7 5.1A10.4 10.4 0 0 1 12 5c6.5 0 9.5 7 9.5 7a13.2 13.2 0 0 1-1.7 2.7"/><path d="M6.6 6.6A13.5 13.5 0 0 0 2.5 12s3 7 9.5 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/></svg>';
var COPY = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="13" height="13" rx="2.5"/><path d="M5 15c-1.1 0-2-.9-2-2V5a2 2 0 0 1 2-2h8c1.1 0 2 .9 2 2"/></svg>';

var toastTimer = 0;
function toast(msg) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(function () { t.classList.remove('show'); }, 1600);
}
function copyValue(v, label) {
  function done() { toast(label + '已复制'); }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(v).then(done, function () { fallbackCopy(v); done(); });
  } else { fallbackCopy(v); done(); }
}
function fallbackCopy(v) {
  var ta = document.createElement('textarea');
  ta.value = v; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (e) { /* 忽略 */ }
  document.body.removeChild(ta);
}

function fieldRow(label, value, opts) {
  opts = opts || {};
  var row = document.createElement('div');
  row.className = 'f-row';
  var lb = document.createElement('span'); lb.className = 'f-label'; lb.textContent = label;
  var val = document.createElement('span'); val.className = 'f-val' + (opts.masked ? ' masked' : '') + (opts.multi ? ' f-note' : '');
  var ops = document.createElement('span'); ops.className = 'f-ops';
  var revealed = !opts.masked;
  function renderValue() {
    val.innerHTML = '';
    if (opts.masked) {
      var inp = document.createElement('input');
      inp.type = revealed ? 'text' : 'password';
      inp.readOnly = true; inp.value = value;
      val.appendChild(inp);
    } else {
      val.textContent = value;
    }
  }
  renderValue();
  if (opts.masked) {
    var eye = document.createElement('button'); eye.className = 'op'; eye.title = '显示/隐藏';
    eye.innerHTML = EYEOFF;
    eye.onclick = function () { revealed = !revealed; eye.innerHTML = revealed ? EYE : EYEOFF; renderValue(); };
    ops.appendChild(eye);
  }
  var cp = document.createElement('button'); cp.className = 'op'; cp.title = '复制';
  cp.innerHTML = COPY;
  cp.onclick = function () { copyValue(value, label); };
  ops.appendChild(cp);
  row.appendChild(lb); row.appendChild(val); row.appendChild(ops);
  return row;
}

function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

function render(c) {
  var box = document.getElementById('fields');
  if (c.username) box.appendChild(fieldRow('账号', c.username));
  if (c.password) box.appendChild(fieldRow('密码', c.password, { masked: true }));
  if (c.totp && c.totp.secret) {
    box.appendChild(fieldRow('验证码密钥', c.totp.secret, { masked: true }));
  }
  (c.urls || []).forEach(function (u) {
    if (u && u.url) box.appendChild(fieldRow(u.label || '网址', u.url));
  });
  if (c.tags && c.tags.length) {
    box.appendChild(fieldRow('标签', c.tags.join('、')));
  }
  if (c.note) box.appendChild(fieldRow('备注', c.note, { multi: true }));
  box.hidden = false;
  document.getElementById('gate').hidden = true;
  if (P.expires_hint) {
    var t = Date.parse(P.expires_hint);
    if (!isNaN(t) && Date.now() > t) {
      var ex = document.getElementById('expired');
      ex.innerHTML = '该分享的建议有效期已过（' + esc(P.expires_hint.slice(0, 10)) +
        '）。此提示仅作提醒、不阻断查看；分享方可能已更换密码，请以对方最新凭证为准。';
      ex.hidden = false;
    }
  }
}

var go = document.getElementById('go');
var passInput = document.getElementById('pass');
async function tryUnlock() {
  var pass = passInput.value;
  if (!pass.trim()) { document.getElementById('err').textContent = '请输入口令'; return; }
  go.disabled = true; go.textContent = '派生密钥中…';
  document.getElementById('err').textContent = '';
  try {
    var c = await unlock(pass);
    render(c);
  } catch (e) {
    console.error('unlock failed:', e);
    var msg = (e && e.message) ? String(e.message) : '';
    if (msg.length > 80) msg = msg.slice(0, 80);
    document.getElementById('err').textContent =
      '口令错误或文件已被篡改' + (msg ? '（' + msg + '）' : '');
  } finally {
    go.disabled = false; go.textContent = '解密';
  }
}
go.onclick = tryUnlock;
passInput.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') tryUnlock(); });
passInput.focus();
</script>
</body>
</html>
`

/** 生成自解密 HTML。payload 为 scrinova-share JSON 文本（内部转 base64 注入）。 */
export async function buildShareHtml(payload) {
  const argon2Lib = await fetch(chrome.runtime.getURL('core/vendor/argon2.umd.min.js')).then((r) => {
    if (!r.ok) throw new Error('argon2 库文件缺失')
    return r.text()
  })
  if (argon2Lib.includes('</script')) {
    throw new Error('argon2 库源码包含 </script>，无法安全内联')
  }
  const payloadB64 = b64(new TextEncoder().encode(payload))
  return HTML_TEMPLATE.replace('/*__ARGON2_LIB__*/', () => argon2Lib).replace(
    '__PAYLOAD_B64__',
    () => payloadB64,
  )
}
