<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import {
  parseOtpauth,
  passwordStrength,
  generatePassword,
  tagColor,
  type CustomField,
  type AccountFull,
  type NamedUrl,
  type TotpParams,
} from '../api'
import { actions, allTags, store } from '../store'
import Icon from './Icon.vue'

const state = store.accountEditor!

const form = reactive<AccountFull>({
  ...state.account,
  urls: state.account.urls.map((u) => ({ ...u })),
  custom_fields: state.account.custom_fields.map((f) => ({ ...f })),
  pw_history: [...state.account.pw_history],
})
/** 开发账号开关：开启后暴露多条地址与标签字段 */
const isDev = ref(state.account.dev)
const tagsText = ref(state.account.tags.join(', '))
const totpInput = ref(state.account.totp?.secret ?? '')
const totpUriMode = ref(false)
const showPw = ref(false)
const showTotp = ref(false)
const busy = ref(false)
const error = ref('')

const gen = reactive({ length: 16, lower: true, upper: true, digits: true, symbols: true })
const genOpen = ref(false)

const strength = computed(() => passwordStrength(form.password))
const strengthLabel = computed(() => ['太短', '弱', '一般', '强'][strength.value])
const strengthColor = computed(() => ['var(--danger)', 'var(--danger)', 'var(--warn)', 'var(--ok)'][strength.value])

const parsedTotp = computed<TotpParams | null>(() => parseOtpauth(totpInput.value))

/** 开启开发账号时默认带出一个「名称 - 地址」输入行，不用再手动点 + */
function ensureUrlRow() {
  if (isDev.value && !form.urls.length) form.urls.push({ label: '', url: '' } as NamedUrl)
}
watch(isDev, (on) => {
  if (on) ensureUrlRow()
})
ensureUrlRow()
const totpPreview = computed(() => {
  if (!totpInput.value.trim()) return ''
  const p = parsedTotp.value
  return p ? `${p.algorithm} · ${p.period}s · ${p.digits} 位` : '无法解析的密钥或 URI'
})

// ---------- 标签：当前已选 chips + 可复用已有标签 ----------

const tagList = computed(() =>
  tagsText.value
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean),
)

/** 已有标签里还没被选中的（按使用频率排序，最多 6 个常驻快捷入口） */
const tagSuggestions = computed(() => {
  const own = new Set(tagList.value)
  return allTags.value
    .map((t) => t.name)
    .filter((n) => !own.has(n))
    .slice(0, 6)
})

// ---------- 聚焦联想：打字即时过滤，↑↓ 选择，Enter/点击加入 ----------

const tagInput = ref<HTMLInputElement | null>(null)
const tagOpen = ref(false)
const tagIdx = ref(-1)

/** 输入框里最后一个逗号之后的片段（用户正在打的词） */
const tagTyping = computed(() => {
  const parts = tagsText.value.split(/[,，]/)
  return (parts[parts.length - 1] ?? '').trim()
})

const tagMatches = computed(() => {
  const q = tagTyping.value.toLowerCase()
  const own = new Set(tagList.value)
  return allTags.value
    .map((t) => t.name)
    .filter((n) => !own.has(n) && (!q || n.toLowerCase().includes(q)))
    .slice(0, 8)
})

/** 加入标签：替换正在输入的片段，去掉重复，收尾不留逗号 */
function addTag(name: string) {
  const raw = tagsText.value.split(/[,，]/)
  const last = (raw[raw.length - 1] ?? '').trim()
  const kept = (last ? raw.slice(0, -1) : raw)
    .map((t) => t.trim())
    .filter(Boolean)
  tagsText.value = [...new Set([...kept, name])].join(', ')
  tagIdx.value = -1
  tagOpen.value = false
  void nextTick(() => tagInput.value?.focus())
}

function removeTag(i: number) {
  const list = [...tagList.value]
  list.splice(i, 1)
  tagsText.value = list.join(', ')
}

function onTagKey(e: KeyboardEvent) {
  if (e.isComposing) return
  const open = tagOpen.value && tagMatches.value.length > 0
  if (e.key === 'ArrowDown' && open) {
    e.preventDefault()
    tagIdx.value = (tagIdx.value + 1) % tagMatches.value.length
  } else if (e.key === 'ArrowUp' && open) {
    e.preventDefault()
    tagIdx.value = tagIdx.value <= 0 ? tagMatches.value.length - 1 : tagIdx.value - 1
  } else if (e.key === 'Enter' && open && tagIdx.value >= 0) {
    e.preventDefault()
    addTag(tagMatches.value[tagIdx.value])
  } else if (e.key === 'Escape' && tagOpen.value) {
    e.preventDefault()
    tagOpen.value = false
    tagIdx.value = -1
  }
}

function onTagFocus() {
  tagOpen.value = true
}

/** 打字/点击也打开联想：Esc 收起后继续输入能自然唤回，且不依赖 focus 事件 */
function onTagInput() {
  tagOpen.value = true
  tagIdx.value = -1
}

function onTagBlur() {
  // 延迟收起：让联想项的点击先落地
  window.setTimeout(() => {
    tagOpen.value = false
    tagIdx.value = -1
  }, 120)
}

function regenerate() {
  form.password = generatePassword(gen.length, gen)
  showPw.value = true
}

function addUrl() {
  form.urls.push({ label: '', url: '' } as NamedUrl)
}

function removeUrl(i: number) {
  form.urls.splice(i, 1)
}

function addField() {
  form.custom_fields.push({ k: '', v: '' } as CustomField)
}

function removeField(i: number) {
  form.custom_fields.splice(i, 1)
}

const canSave = computed(() => form.title.trim().length > 0 && !busy.value)

async function save() {
  if (!canSave.value) return
  busy.value = true
  error.value = ''
  try {
    const totp = totpInput.value.trim() ? parsedTotp.value : null
    if (totpInput.value.trim() && !totp) {
      error.value = 'TOTP 密钥无法解析，请检查输入'
      busy.value = false
      return
    }
    const payload: AccountFull = {
      ...form,
      title: form.title.trim(),
      dev: isDev.value,
      urls: form.urls
        .map((u) => ({ label: u.label.trim() || '网址', url: u.url.trim() }))
        .filter((u) => u.url),
      custom_fields: form.custom_fields.filter((f) => f.k.trim() || f.v.trim()),
      tags: tagsText.value
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
      totp,
    }
    const saved = await actions.saveAccount(payload)
    store.accountEditor = null
    if (state.mode === 'new') {
      await actions.openAccount(saved.id)
    } else {
      await actions.refreshDetail()
    }
  } catch (e) {
    error.value = typeof e === 'string' ? e : '保存失败'
  } finally {
    busy.value = false
  }
}

function close() {
  store.accountEditor = null
}
</script>

<template>
  <!-- 编辑态不允许误触遮罩关闭（防止填了一半的表单丢失），只能用关闭/取消按钮 -->
  <div class="modal-mask">
    <div class="modal-card">
      <div class="modal-card__head">
        <h3 class="modal-card__title">{{ state.mode === 'new' ? '新增账号' : '编辑账号' }}</h3>
        <button class="icon-btn" @click="close">
          <Icon name="x" :size="16" />
        </button>
      </div>

      <div class="modal-card__body">
        <div class="field">
          <label class="field__label">应用名称 *</label>
          <input v-focus v-model="form.title" class="field__input" placeholder="例如：GitHub / 公司 OA" spellcheck="false" />
        </div>

        <div class="field">
          <div class="row-head">
            <label class="field__label">开发账号</label>
            <button
              type="button"
              class="switch"
              :class="{ off: !isDev }"
              role="switch"
              :aria-checked="isDev"
              @click="isDev = !isDev"
            >
              <span class="switch__knob" />
            </button>
          </div>
        </div>

        <div class="field">
          <label class="field__label">账号</label>
          <input v-model="form.username" class="field__input" placeholder="登录账号 / 邮箱 / 手机号" spellcheck="false" />
        </div>

        <div class="field">
          <label class="field__label">密码</label>
          <div class="pw-wrap">
            <input
              v-model="form.password"
              :type="showPw ? 'text' : 'password'"
              class="field__input pw-input"
              :class="{ 'pw-input--mono': showPw }"
              spellcheck="false"
              autocomplete="off"
            />
            <div class="pw-wrap__ops">
              <button type="button" class="icon-btn" :title="showPw ? '隐藏' : '显示'" @click="showPw = !showPw">
                <Icon :name="showPw ? 'eye-off' : 'eye'" :size="14" />
              </button>
              <button type="button" class="icon-btn" title="生成密码" @click="genOpen = !genOpen">
                <Icon name="refresh" :size="14" />
              </button>
            </div>
          </div>
          <div class="pw-meter" v-if="form.password">
            <span class="pw-meter__bar">
              <span class="pw-meter__fill" :style="{ width: `${(strength + 1) * 25}%`, background: strengthColor }" />
            </span>
            <span class="pw-meter__label" :style="{ color: strengthColor }">{{ strengthLabel }}</span>
          </div>

          <div class="gen" v-if="genOpen">
            <div class="gen__row">
              <label>长度 {{ gen.length }}</label>
              <input type="range" min="8" max="32" v-model.number="gen.length" />
              <button type="button" class="btn gen__btn" @click="regenerate">生成</button>
            </div>
            <div class="gen__sets">
              <label><input type="checkbox" v-model="gen.lower" /> 小写</label>
              <label><input type="checkbox" v-model="gen.upper" /> 大写</label>
              <label><input type="checkbox" v-model="gen.digits" /> 数字</label>
              <label><input type="checkbox" v-model="gen.symbols" /> 符号</label>
            </div>
          </div>
        </div>

        <div class="field">
          <div class="row-head">
            <label class="field__label">TOTP 动态验证码</label>
            <button
              type="button"
              class="mode-toggle"
              :class="{ active: totpUriMode }"
              @click="totpUriMode = !totpUriMode"
              title="切换 otpauth URI / 密钥输入"
            >
              {{ totpUriMode ? 'URI' : '密钥' }}
            </button>
          </div>
          <div class="pw-wrap">
            <input
              v-model="totpInput"
              :type="showTotp ? 'text' : 'password'"
              class="field__input totp-input"
              :class="{ 'pw-input--mono': showTotp }"
              :placeholder="totpUriMode ? 'otpauth://totp/…?secret=…' : 'Base32 密钥，如 JBSWY3DPEHPK3PXP'"
              spellcheck="false"
              autocomplete="off"
            />
            <div class="pw-wrap__ops">
              <button type="button" class="icon-btn" :title="showTotp ? '隐藏' : '显示'" @click="showTotp = !showTotp">
                <Icon :name="showTotp ? 'eye-off' : 'eye'" :size="14" />
              </button>
            </div>
          </div>
          <p class="totp-preview" v-if="totpPreview" :class="{ bad: !parsedTotp }">{{ totpPreview }}</p>
        </div>

        <!-- 开发账号扩展区（地址 + 标签）与普通网址互斥切换，带 out-in 动画 -->
        <transition name="swap" mode="out-in">
          <div class="field" v-if="isDev" key="dev">
            <div class="row-head">
              <label class="field__label">地址</label>
              <button type="button" class="icon-btn" title="添加地址" @click="addUrl">
                <Icon name="plus" :size="14" />
              </button>
            </div>
            <div class="url-row" v-for="(u, i) in form.urls" :key="i">
              <input v-model="u.label" class="field__input url-row__label" placeholder="名称（客户端 / 服务端）" spellcheck="false" />
              <input v-model="u.url" class="field__input url-row__url" placeholder="地址，https://…" spellcheck="false" />
              <button type="button" class="icon-btn" @click="removeUrl(i)">
                <Icon name="x" :size="14" />
              </button>
            </div>
          </div>
          <div class="field" v-else key="plain">
            <label class="field__label">网址</label>
            <input
              :value="form.urls[0]?.url ?? ''"
              class="field__input"
              placeholder="https://…（选填）"
              spellcheck="false"
              @input="form.urls = [{ label: '网址', url: ($event.target as HTMLInputElement).value } as NamedUrl]"
            />
          </div>
        </transition>

        <!-- 标签：输入即联想已有标签；下方常驻 6 个常用标签做快捷入口 -->
        <div class="field">
          <label class="field__label">标签</label>
          <div class="tag-field">
            <input
              ref="tagInput"
              v-model="tagsText"
              class="field__input"
              placeholder="逗号分隔，如：工作, 金融；输入时可选已有标签"
              spellcheck="false"
              @focus="onTagFocus"
              @click="onTagFocus"
              @input="onTagInput"
              @blur="onTagBlur"
              @keydown="onTagKey"
            />
            <div class="tag-panel" v-if="tagOpen && tagMatches.length">
              <button
                type="button"
                class="tag-panel__item"
                :class="{ 'is-active': i === tagIdx }"
                v-for="(t, i) in tagMatches"
                :key="`hit-${t}`"
                :style="{ '--tag-c': tagColor(t) }"
                @mousedown.prevent
                @mouseenter="tagIdx = i"
                @click="addTag(t)"
              >
                <span class="tag"><span class="tag__name">{{ t }}</span></span>
              </button>
            </div>
          </div>
          <div class="tag-chips" v-if="tagList.length">
            <button
              type="button"
              class="tag tag--box tag-chip"
              v-for="(t, i) in tagList"
              :key="`own-${t}`"
              :style="{ '--tag-c': tagColor(t) }"
              :title="`移除标签 ${t}`"
              @click="removeTag(i)"
            >
              <span class="tag__name">{{ t }}</span>
              <Icon name="x" :size="9" />
            </button>
          </div>
          <div class="tag-sugs" v-if="tagSuggestions.length">
            <span class="tag-sugs__label">已有</span>
            <button
              type="button"
              class="tag tag--add"
              v-for="t in tagSuggestions"
              :key="`sug-${t}`"
              :style="{ '--tag-c': tagColor(t) }"
              :title="`添加标签 ${t}`"
              @click="addTag(t)"
            >
              <span class="tag__name">{{ t }}</span>
            </button>
          </div>
        </div>

        <div class="field">
          <label class="field__label">备注</label>
          <textarea v-model="form.notes" class="field__textarea" placeholder="安全问题的答案、备注…" />
        </div>

        <div class="field">
          <div class="row-head">
            <label class="field__label">自定义字段</label>
            <button type="button" class="icon-btn" title="添加字段" @click="addField">
              <Icon name="plus" :size="14" />
            </button>
          </div>
          <div class="cf" v-for="(f, i) in form.custom_fields" :key="i">
            <input v-model="f.k" class="field__input cf__k" placeholder="名称" spellcheck="false" />
            <input v-model="f.v" class="field__input cf__v" placeholder="值" spellcheck="false" />
            <button type="button" class="icon-btn" @click="removeField(i)">
              <Icon name="x" :size="14" />
            </button>
          </div>
        </div>

        <label class="check-row">
          <input type="checkbox" v-model="form.favorite" />
          收藏此账号
        </label>

        <p class="form-error" v-if="error">
          <Icon name="alert" :size="14" /> {{ error }}
        </p>
      </div>

      <div class="modal-card__foot">
        <button class="btn" @click="close">取消</button>
        <button class="btn btn--primary" :disabled="!canSave" @click="save">
          {{ busy ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
export default {
  directives: {
    focus: {
      mounted(el: HTMLElement) {
        el.focus()
      },
    },
  },
}
</script>

<style scoped>
.row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

/* 开发账号扩展区切换动画：out-in 交叉淡入 + 轻微位移 */
.swap-enter-active,
.swap-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.swap-enter-from,
.swap-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}

/* iOS 风格开关（与设置面板同一实现：accent 开、深灰关、knob transform 动画） */
.switch {
  width: 38px;
  height: 22px;
  border-radius: 11px;
  background: var(--accent);
  position: relative;
  flex: none;
  transition: background 0.18s;
}

.switch:hover {
  filter: brightness(1.05);
}

.switch.off {
  background: var(--hairline-strong);
}

.switch__knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
  transition: transform 0.18s;
}

.switch:not(.off) .switch__knob {
  transform: translateX(16px);
}

/* 行内操作按钮：悬浮在输入框右内侧（密码/TOTP 共用） */
.pw-wrap {
  position: relative;
}

.pw-wrap .pw-input,
.pw-wrap .totp-input {
  width: 100%;
  padding-right: 68px;
}

.pw-wrap__ops {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  gap: 2px;
}

.pw-input--mono {
  font-family: var(--font-mono);
}

.pw-meter {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
}

.pw-meter__bar {
  flex: 1;
  height: 3px;
  border-radius: 2px;
  background: var(--badge-bg);
  overflow: hidden;
}

.pw-meter__fill {
  display: block;
  height: 100%;
  border-radius: 2px;
  transition: width 0.2s;
}

.pw-meter__label {
  font-size: 11px;
  font-weight: 550;
}

.gen {
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gen__row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--label-2);
}

.gen__row input[type='range'] {
  flex: 1;
  accent-color: var(--accent);
}

.gen__btn {
  height: 26px;
  padding: 0 12px;
  font-size: 12px;
}

.gen__sets {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: var(--label-2);
  flex-wrap: wrap;
}

.gen__sets label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.gen__sets input {
  accent-color: var(--accent);
}

.url-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.url-row__label {
  width: 128px;
  flex: none;
}

.url-row__url {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 12px;
}

.mode-toggle {
  font-size: 11px;
  font-weight: 550;
  color: var(--label-3);
  border: 1px solid var(--hairline);
  border-radius: 6px;
  padding: 1px 8px;
}

.mode-toggle.active {
  color: var(--accent);
  border-color: var(--accent);
}

.totp-input {
  font-family: var(--font-mono);
  font-size: 12px;
}

.totp-preview {
  font-size: 11.5px;
  color: var(--label-3);
}

.totp-preview.bad {
  color: var(--danger);
}

.cf {
  display: flex;
  gap: 8px;
  align-items: center;
}

.cf__k {
  width: 130px;
  flex: none;
}

.cf__v {
  flex: 1;
}

.check-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
  align-self: flex-start;
}

.check-row input {
  accent-color: var(--accent);
}

/* 标签：输入联想面板 + 已选小块 + 常驻快捷入口（形态由全局 .tag 统一） */
.tag-field {
  position: relative;
  display: flex;
  flex-direction: column;
}

.tag-field .field__input {
  width: 100%;
}

.tag-panel {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  z-index: 70;
  padding: 4px;
  border-radius: 10px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
  display: flex;
  flex-direction: column;
  gap: 1px;
  max-height: 208px;
  overflow-y: auto;
}

.tag-panel__item {
  flex: none;
  display: flex;
  align-items: center;
  height: 28px;
  padding: 0 9px;
  border-radius: 6px;
  text-align: left;
}

.tag-panel__item.is-active {
  background: var(--accent-tint);
}

.tag-chips,
.tag-sugs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tag-chips {
  margin-top: 2px;
}

.tag-chip svg {
  opacity: 0;
  transition: opacity 0.15s;
}

.tag-chip:hover svg {
  opacity: 0.6;
}

.tag-sugs__label {
  font-size: 11px;
  color: var(--label-3);
}

.form-error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
}
</style>
