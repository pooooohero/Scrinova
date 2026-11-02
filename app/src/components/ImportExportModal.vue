<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { open, save } from '@tauri-apps/plugin-dialog'
import { api } from '../api'
import { actions, store } from '../store'
import Icon from './Icon.vue'

const mode = computed(() => store.transfer)
const isExport = computed(() => mode.value === 'export')
const isBrowser = computed(() => mode.value === 'browser')

const password = ref('')
const confirm = ref('')
const usePassword = ref(false)
/** 导出是否包含私密保险库（默认包含；同一密文格式） */
const includeSecrets = ref(true)
const filePath = ref('')
const busy = ref(false)
const error = ref('')

watch(mode, () => {
  password.value = ''
  confirm.value = ''
  usePassword.value = false
  includeSecrets.value = true
  filePath.value = ''
  error.value = ''
})

async function pickSavePath() {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  const path = await save({
    title: '导出保险库备份',
    defaultPath: `scrinova-backup-${stamp}.svault`,
    filters: [{ name: 'Scrinova 备份', extensions: ['svault'] }],
  })
  if (path) filePath.value = path
}

async function pickOpenPath() {
  const path = await open({
    title: isBrowser.value ? '选择浏览器导出的 CSV' : '选择导入的备份文件',
    multiple: false,
    filters: isBrowser.value
      ? [{ name: 'CSV 文件', extensions: ['csv'] }]
      : // knest 是旧版备份后缀，保留只为兼容老文件
        [{ name: 'Scrinova 备份', extensions: ['svault', 'knest', 'json'] }],
  })
  if (typeof path === 'string') filePath.value = path
}

const pwMismatch = computed(() => isExport.value && usePassword.value && password.value !== confirm.value)

const canSubmit = computed(() => {
  if (busy.value) return false
  if (isBrowser.value) return !!filePath.value
  if (isExport.value) {
    return !!filePath.value && (!usePassword.value || (password.value.length >= 8 && !pwMismatch.value))
  }
  return !!filePath.value && password.value.length > 0
})

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  error.value = ''
  try {
    if (isExport.value) {
      await api.exportVault(filePath.value, usePassword.value ? password.value : null, includeSecrets.value)
      actions.toast('备份已导出')
    } else if (isBrowser.value) {
      const n = await api.importBrowserCsv(filePath.value)
      await actions.reload()
      actions.toast(`已从浏览器导入 ${n} 个账号`)
    } else {
      await api.importVault(filePath.value, password.value)
      store.view = 'all'
      store.selectedTag = null
      store.detail = null
      await actions.init()
      actions.toast('备份已导入')
    }
    store.transfer = null
  } catch (e) {
    error.value = typeof e === 'string' ? e : '操作失败，请检查口令或文件'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <!-- 操作进行中不允许误触遮罩关闭，只能用关闭按钮 -->
  <div class="modal-mask">
    <div class="modal-card modal-card--narrow">
      <div class="modal-card__head">
        <h3 class="modal-card__title">{{ isExport ? '导出备份' : isBrowser ? '浏览器导入' : '导入备份' }}</h3>
        <button class="icon-btn" @click="store.transfer = null">
          <Icon name="x" :size="16" />
        </button>
      </div>

      <div class="modal-card__body">
        <div class="file-row">
          <input class="field__input file-row__path" :value="filePath" readonly placeholder="选择文件位置…" />
          <button class="btn" @click="isExport ? pickSavePath() : pickOpenPath()">浏览…</button>
        </div>

        <div class="notice" v-if="isBrowser">
          <Icon name="download" :size="14" />
          <div class="notice__body">
            <p>支持 Chrome / Edge / Firefox / LastPass 导出的密码 CSV。导入为普通账号（单地址、无标签），<strong>不会覆盖现有数据</strong>，可重复导入。</p>
          </div>
        </div>

        <div class="notice" v-else-if="isExport">
          <Icon name="shield" :size="14" />
          <div class="notice__body">
            <p>备份为加密的完整保险库（.svault），可整机迁移。</p>
            <label class="notice__check">
              <input type="checkbox" v-model="includeSecrets" />
              包含私密保险库（机密条目一并导出，同一密文格式）
            </label>
            <label class="notice__check">
              <input type="checkbox" v-model="usePassword" />
              为备份使用独立口令（与主密码不同）
            </label>
          </div>
        </div>

        <template v-if="!isBrowser && (isExport ? usePassword : true)">
          <div class="field">
            <label class="field__label">{{ isExport ? '备份口令（至少 8 位）' : '备份口令 *' }}</label>
            <input v-model="password" type="password" class="field__input" autocomplete="off" />
          </div>
          <div class="field" v-if="isExport">
            <label class="field__label">确认口令</label>
            <input v-model="confirm" type="password" class="field__input" autocomplete="off" />
            <p class="mismatch" v-if="pwMismatch">两次输入不一致</p>
          </div>
        </template>

        <div class="notice notice--warn" v-if="!isExport && !isBrowser">
          <Icon name="alert" :size="14" />
          <p>导入将<strong>替换当前全部数据</strong>，请确认已备份现有内容。</p>
        </div>

        <p class="form-error" v-if="error">
          <Icon name="alert" :size="14" /> {{ error }}
        </p>
      </div>

      <div class="modal-card__foot">
        <button class="btn" @click="store.transfer = null">取消</button>
        <button class="btn btn--primary" :disabled="!canSubmit" @click="submit">
          {{ busy ? '处理中…' : isExport ? '导出' : '导入' }}
        </button>      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-card--narrow {
  width: 440px;
}

.file-row {
  display: flex;
  gap: 10px;
}

.file-row__path {
  flex: 1;
  color: var(--label-2);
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

.notice__check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  cursor: pointer;
  color: var(--label);
}

.notice__check input {
  accent-color: var(--accent);
}

.mismatch {
  font-size: 12px;
  color: var(--danger);
}

.form-error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
}
</style>
