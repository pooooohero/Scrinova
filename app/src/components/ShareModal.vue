<script setup lang="ts">
import { computed, ref } from 'vue'
import { save } from '@tauri-apps/plugin-dialog'
import { api, type ShareDraft, type ShareOptions } from '../api'
import { actions, store } from '../store'
import { buildShareHtml, groupPassphrase } from '../share/share-decrypter'
import Icon from './Icon.vue'

/** 分享弹窗：从详情页唤起，store.shareAccount 为被分享账号的快照 */
const account = computed(() => store.shareAccount!)

const opts = ref<ShareOptions>({
  url: true,
  username: true,
  password: true,
  totp: false,
  tags: false,
  note: false,
})
const expires = ref('')
const busy = ref(false)
const error = ref('')
const draft = ref<ShareDraft | null>(null)

function anySelected() {
  return opts.value.url || opts.value.username || opts.value.password || opts.value.totp || opts.value.tags || opts.value.note
}

/** 勾选了但该账号上没有内容的字段名 */
function emptyChecked(): string[] {
  if (!account.value) return []
  const missing: string[] = []
  if (opts.value.username && !account.value.username) missing.push('账号')
  if (opts.value.password && !account.value.password) missing.push('密码')
  if (opts.value.url && !account.value.urls.length) missing.push('网址')
  if (opts.value.totp && !account.value.totp) missing.push('验证码密钥')
  if (opts.value.tags && !account.value.tags.length) missing.push('标签')
  if (opts.value.note && !account.value.notes.trim()) missing.push('备注')
  return missing
}

async function generate() {
  if (!account.value) return
  if (!anySelected()) {
    error.value = '至少选择一个要分享的字段'
    return
  }
  const missing = emptyChecked()
  const checkedCount = [opts.value.url, opts.value.username, opts.value.password, opts.value.totp, opts.value.tags, opts.value.note].filter(Boolean).length
  if (missing.length === checkedCount) {
    error.value = '该账号没有可分享的内容：勾选的字段都是空的'
    return
  }
  busy.value = true
  error.value = ''
  try {
    draft.value = await api.shareCreate(account.value, opts.value, expires.value || null)
  } catch (e) {
    error.value = typeof e === 'string' ? e : '生成失败'
  } finally {
    busy.value = false
  }
}

async function downloadHtml() {
  if (!draft.value) return
  const safe = (account.value.title || '账号').replace(/[\\/:*?"<>|]/g, '_')
  const path = await save({
    title: '保存自解密分享文件',
    defaultPath: `${safe}-分享.html`,
    filters: [{ name: '自解密分享 HTML', extensions: ['html'] }],
  })
  if (!path) return
  try {
    await api.saveTextFile(path, buildShareHtml(draft.value.payload))
    actions.toast('自解密 HTML 已保存')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '保存失败')
  }
}

function close() {
  store.shareAccount = null
}
</script>

<template>
  <!-- 表单弹窗惯例：禁止点遮罩关闭 -->
  <div class="modal-mask">
    <div class="modal-card share-card">
      <div class="modal-card__head">
        <h3 class="modal-card__title">分享「{{ account.title }}」</h3>
        <button class="icon-btn" @click="close">
          <Icon name="x" :size="16" />
        </button>
      </div>

      <!-- 第一步：选字段 -->
      <div class="modal-card__body" v-if="!draft">
        <div class="field">
          <label class="field__label">要包含的字段</label>
          <div class="share-chips">
            <label class="share-chip"><input type="checkbox" v-model="opts.username" /> 账号</label>
            <label class="share-chip"><input type="checkbox" v-model="opts.password" /> 密码</label>
            <label class="share-chip"><input type="checkbox" v-model="opts.totp" /> 验证码密钥</label>
            <label class="share-chip"><input type="checkbox" v-model="opts.url" /> 网址</label>
            <label class="share-chip"><input type="checkbox" v-model="opts.tags" /> 标签</label>
            <label class="share-chip"><input type="checkbox" v-model="opts.note" /> 备注</label>
          </div>
        </div>

        <div class="field">
          <label class="field__label">建议有效期（可选）</label>
          <input v-model="expires" type="date" class="field__input" />
        </div>

        <div class="notice notice--warn">
          <Icon name="alert" :size="14" />
          <p>发出后无法撤回，口令请单独发送</p>
        </div>

        <p class="form-error" v-if="error"><Icon name="alert" :size="14" /> {{ error }}</p>
      </div>

      <!-- 第二步：口令 + 载荷 -->
      <div class="modal-card__body" v-else>
        <div class="notice notice--warn">
          <Icon name="key" :size="14" />
          <p><strong>口令只显示这一次</strong>，请立即复制并单独发送</p>
        </div>
        <div class="pass-row">
          <code class="pass-val">{{ groupPassphrase(draft.passphrase) }}</code>
          <button class="btn" @click="actions.copySecret(draft.passphrase, '分享口令')">
            <Icon name="copy" :size="13" /> 复制口令
          </button>
        </div>

        <div class="field">
          <label class="field__label">
            分享载荷（scrinova-share）
            <span class="fp">校验指纹 {{ draft.fingerprint }}</span>
          </label>
          <textarea
            class="field__input payload"
            :value="draft.payload"
            readonly
            rows="5"
            spellcheck="false"
            @focus="($event.target as HTMLTextAreaElement).select()"
          ></textarea>
        </div>

        <div class="share-exports">
          <button class="btn" @click="actions.copySecret(draft.payload, '分享载荷')">
            <Icon name="copy" :size="13" /> 复制载荷
          </button>
          <button class="btn btn--primary" @click="downloadHtml">
            <Icon name="download" :size="13" /> 下载自解密 HTML
          </button>
        </div>
        <p class="share-hint">HTML 供未安装 Scrinova 的接收方：浏览器打开、输口令即看</p>
      </div>

      <div class="modal-card__foot">
        <button class="btn" @click="close">取消</button>
        <button v-if="!draft" class="btn btn--primary" :disabled="busy || !anySelected()" @click="generate">
          {{ busy ? '生成中…' : '生成分享' }}
        </button>
        <button v-else class="btn btn--primary" @click="close">完成</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.share-card {
  width: 480px;
}

.share-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.share-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--label);
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 5px 10px;
  cursor: pointer;
}

.share-chip input {
  accent-color: var(--accent);
}

.notice {
  display: flex;
  gap: 9px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--card-2-bg);
  font-size: 12.5px;
  color: var(--label-2);
  line-height: 1.5;
}

.notice svg {
  flex: none;
  margin-top: 1px;
  color: var(--label-3);
}

.notice--warn svg {
  color: var(--warn);
}

.notice p {
  align-self: center;
}

.form-error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
}

.pass-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;
}

.pass-val {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 16px;
  letter-spacing: 0.08em;
  color: var(--accent);
  background: var(--accent-tint);
  border-radius: 8px;
  padding: 8px 12px;
  user-select: all;
}

.fp {
  font-weight: 400;
  font-size: 11px;
  color: var(--label-3);
  margin-left: 8px;
  font-family: var(--font-mono);
}

.payload {
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.5;
  resize: none;
  color: var(--label-2);
}

.share-exports {
  display: flex;
  gap: 8px;
}

.share-exports .btn {
  flex: 1;
}

.share-hint {
  margin-top: 10px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--label-3);
}
</style>
