<script setup lang="ts">
import { ref } from 'vue'
import { api, type ShareOpened } from '../api'
import { actions, store } from '../store'
import Icon from './Icon.vue'

/** 导入分享：粘贴 scrinova-share 载荷 + 输入口令 → 预览 → 存为新账号 */
const payload = ref(store.shareImportPayload)
const pass = ref('')
const opened = ref<ShareOpened | null>(null)
const title = ref('')
const showPw = ref(false)
const busy = ref(false)
const error = ref('')

async function decrypt() {
  if (busy.value) return
  if (!payload.value.trim() || !pass.value.trim()) {
    error.value = '请粘贴分享载荷并输入口令'
    return
  }
  busy.value = true
  error.value = ''
  try {
    opened.value = await api.shareOpen(payload.value, pass.value)
    title.value = opened.value.title_hint || '导入的账号'
  } catch (e) {
    error.value = typeof e === 'string' ? e : '解密失败'
  } finally {
    busy.value = false
  }
}

async function importAccount() {
  if (!opened.value) return
  const c = opened.value.content
  busy.value = true
  try {
    await actions.saveAccount({
      id: null,
      title: title.value.trim() || '导入的账号',
      username: c.username,
      password: c.password,
      urls: c.urls,
      totp: c.totp,
      notes: c.note,
      custom_fields: [],
      tags: c.tags,
      dev: false,
      favorite: false,
      clone_src: null,
      pw_history: [],
      updated_at: null,
    })
    actions.toast('已导入分享的账号')
    close()
  } catch (e) {
    error.value = typeof e === 'string' ? e : '保存失败'
  } finally {
    busy.value = false
  }
}

function close() {
  store.shareImportOpen = false
  store.shareImportPayload = ''
}
</script>

<template>
  <!-- 表单弹窗惯例：禁止点遮罩关闭 -->
  <div class="modal-mask">
    <div class="modal-card share-card">
      <div class="modal-card__head">
        <h3 class="modal-card__title">导入分享</h3>
        <button class="icon-btn" @click="close">
          <Icon name="x" :size="16" />
        </button>
      </div>

      <!-- 第一步：载荷 + 口令 -->
      <div class="modal-card__body" v-if="!opened">
        <div class="field">
          <label class="field__label">分享载荷</label>
          <textarea
            v-model="payload"
            class="field__input payload"
            rows="5"
            placeholder="粘贴 scrinova-share 载荷"
            spellcheck="false"
          ></textarea>
        </div>
        <div class="field">
          <label class="field__label">口令</label>
          <input
            v-model="pass"
            type="text"
            class="field__input"
            placeholder="一次性口令"
            autocomplete="off"
            spellcheck="false"
            @keydown.enter="decrypt"
          />
        </div>
        <p class="form-error" v-if="error"><Icon name="alert" :size="14" /> {{ error }}</p>
      </div>

      <!-- 第二步：预览并保存 -->
      <div class="modal-card__body" v-else>
        <div class="field">
          <label class="field__label">保存为 *</label>
          <input v-model="title" type="text" class="field__input" autocomplete="off" spellcheck="false" />
        </div>
        <div class="pv-row" v-if="opened.content.username">
          <span class="pv-label">账号</span>
          <span class="pv-val">{{ opened.content.username }}</span>
        </div>
        <div class="pv-row" v-if="opened.content.password">
          <span class="pv-label">密码</span>
          <span class="pv-val pv-val--mono">
            {{ showPw ? opened.content.password : '••••••••••' }}
          </span>
          <button class="icon-btn" @click="showPw = !showPw">
            <Icon :name="showPw ? 'eye-off' : 'eye'" :size="13" />
          </button>
        </div>
        <div class="pv-row" v-if="opened.content.totp">
          <span class="pv-label">验证码密钥</span>
          <span class="pv-val">已包含 TOTP 密钥</span>
        </div>
        <div class="pv-row" v-for="u in opened.content.urls" :key="u.label + u.url">
          <span class="pv-label">{{ u.label || '网址' }}</span>
          <span class="pv-val pv-val--mono">{{ u.url }}</span>
        </div>
        <div class="pv-row" v-if="opened.content.tags.length">
          <span class="pv-label">标签</span>
          <span class="pv-val">{{ opened.content.tags.join('、') }}</span>
        </div>
        <div class="pv-row" v-if="opened.content.note">
          <span class="pv-label">备注</span>
          <span class="pv-val pv-val--note">{{ opened.content.note }}</span>
        </div>
        <p class="form-error" v-if="error"><Icon name="alert" :size="14" /> {{ error }}</p>
      </div>

      <div class="modal-card__foot">
        <button class="btn" @click="opened ? (opened = null, error = '') : close()">
          {{ opened ? '上一步' : '取消' }}
        </button>
        <button v-if="!opened" class="btn btn--primary" :disabled="busy" @click="decrypt">
          {{ busy ? '解密中…' : '解密' }}
        </button>
        <button v-else class="btn btn--primary" :disabled="busy" @click="importAccount">
          {{ busy ? '保存中…' : '保存为新账号' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.share-card {
  width: 480px;
}

.payload {
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.5;
  resize: none;
  color: var(--label-2);
}

/* 占位符居中（输入内容仍左对齐） */
.field__input::placeholder {
  text-align: center;
}

.payload::placeholder {
  font-family: var(--font-sans);
  font-size: 12px;
}

.form-error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
}

.pv-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 34px;
  padding: 4px 0;
  border-bottom: 1px solid var(--hairline);
  font-size: 12.5px;
}

.pv-label {
  width: 64px;
  flex: none;
  color: var(--label-3);
  font-size: 12px;
}

.pv-val {
  flex: 1;
  min-width: 0;
  word-break: break-all;
  color: var(--label);
}

.pv-val--mono {
  font-family: var(--font-mono);
  letter-spacing: 0.02em;
}

.pv-val--note {
  white-space: pre-wrap;
  font-size: 12px;
  line-height: 1.5;
}
</style>
