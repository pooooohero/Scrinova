<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { SecretField } from '../api'
import { actions, store } from '../store'
import { SECRET_TEMPLATES } from '../secrets'
import Icon from './Icon.vue'

const state = store.secretEditor!
const isNew = state.mode === 'new'

const form = reactive({
  title: state.secret.title,
  category: state.secret.category,
  fields: state.secret.fields.map((f) => ({ ...f })) as SecretField[],
  notes: state.secret.notes,
  favorite: state.secret.favorite,
})

const busy = ref(false)
const error = ref('')

/** 新建时顶部提供模板快选：替换字段列表与分类，标题保留 */
function applyTemplate(category: string) {
  const t = SECRET_TEMPLATES.find((t) => t.category === category)
  if (!t) return
  form.category = t.category
  form.fields = t.fields.map((x) => ({ ...x }))
}

function addField() {
  form.fields.push({ k: '', v: '', secret: false })
}

function removeField(i: number) {
  form.fields.splice(i, 1)
}

/** textarea 自动增高（上限 220px 后内部滚动） */
function autoGrow(e: Event) {
  const el = e.target as HTMLTextAreaElement
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 220)}px`
}

const canSubmit = computed(() => form.title.trim().length > 0 && !busy.value)

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  error.value = ''
  try {
    const payload = {
      ...state.secret,
      title: form.title.trim(),
      category: form.category,
      fields: form.fields.map((f) => ({ k: f.k.trim(), v: f.v, secret: f.secret })),
      notes: form.notes,
      favorite: form.favorite,
    }
    await actions.saveSecret(payload)
    store.secretEditor = null
    actions.toast(state.mode === 'new' ? '已创建机密条目' : '已保存')
  } catch (e) {
    error.value = typeof e === 'string' ? e : '保存失败'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <!-- 编辑态不允许误触遮罩关闭，只能用关闭/取消按钮 -->
  <div class="modal-mask">
    <div class="modal-card seditor">
      <div class="modal-card__head">
        <div class="seditor__headleft">
          <h3 class="modal-card__title">{{ isNew ? '新建机密条目' : '编辑机密条目' }}</h3>
          <label class="seditor__fav" title="收藏">
            <input v-model="form.favorite" type="checkbox" />
            <Icon name="star" :size="14" :filled="form.favorite" />
          </label>
        </div>
        <button class="icon-btn" @click="store.secretEditor = null">
          <Icon name="x" :size="16" />
        </button>
      </div>

      <div class="modal-card__body seditor__body">
        <!-- 模板快选（仅新建；替换字段与分类） -->
        <div class="seditor__tpls" v-if="isNew">
          <button
            v-for="t in SECRET_TEMPLATES"
            :key="t.category"
            class="seditor__tpl"
            :class="{ on: form.category === t.category }"
            type="button"
            @click="applyTemplate(t.category)"
          >
            <span class="seditor__tpl-ava" :style="{ background: t.color }">{{ t.glyph }}</span>
            {{ t.category }}
          </button>
        </div>

        <div class="field">
          <label class="field__label">标题 *</label>
          <input v-model="form.title" class="field__input" placeholder="如：阿里云 · 生产 ECS" spellcheck="false" />
        </div>

        <!-- 字段列表 -->
        <div class="seditor__fields">
          <label class="field__label">字段</label>
          <div class="seditor__frow" v-for="(f, i) in form.fields" :key="i">
            <input v-model="f.k" class="field__input seditor__fk" placeholder="字段名" spellcheck="false" />
            <textarea
              v-model="f.v"
              class="field__input seditor__fv"
              :class="{ mono: f.secret }"
              :rows="1"
              placeholder="值（可多行，如整段 PEM 私钥）"
              spellcheck="false"
              @input="autoGrow"
            ></textarea>
            <button
              type="button"
              class="seditor__secret"
              :class="{ on: f.secret }"
              :title="f.secret ? '敏感字段（详情页打码、复制后自动清空剪贴板）' : '普通字段'"
              @click="f.secret = !f.secret"
            >
              <Icon name="lock" :size="12" />
              敏感
            </button>
            <button type="button" class="icon-btn seditor__rm" title="删除字段" @click="removeField(i)">
              <Icon name="x" :size="13" />
            </button>
          </div>
          <button type="button" class="seditor__add" @click="addField">
            <Icon name="plus" :size="13" /> 添加字段
          </button>
        </div>

        <div class="field">
          <label class="field__label">备注（纯文本，不渲染 markdown）</label>
          <textarea
            v-model="form.notes"
            class="field__input seditor__notes"
            rows="3"
            placeholder="用途、轮换周期、注意事项…"
            spellcheck="false"
            @input="autoGrow"
          ></textarea>
        </div>

        <p class="form-error" v-if="error">
          <Icon name="alert" :size="14" /> {{ error }}
        </p>
      </div>

      <div class="modal-card__foot">
        <button class="btn" @click="store.secretEditor = null">取消</button>
        <button class="btn btn--primary" :disabled="!canSubmit" @click="submit">
          {{ busy ? '保存中…' : '保存' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.seditor {
  width: 560px;
  max-width: calc(100vw - 60px);
}

.seditor__headleft {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.seditor__fav {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  color: var(--label-3);
  padding: 2px;
}

.seditor__fav:hover {
  color: var(--label-2);
}

.seditor__fav input {
  display: none;
}

.seditor__fav:has(input:checked) {
  color: var(--warn);
}

.seditor__fav:has(input:checked) svg {
  color: var(--warn);
}

.seditor__body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: min(62vh, 640px);
  overflow-y: auto;
  overscroll-behavior: contain;
}

/* flex 列 + 滚动通坑：子元素禁收缩，否则小窗口下被压缩、滚动条不出现 */
.seditor__body > * {
  flex-shrink: 0;
}

/* 模板快选 */
.seditor__tpls {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.seditor__tpl {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 11px 0 5px;
  border-radius: 8px;
  border: 1px solid var(--hairline);
  font-size: 12px;
  color: var(--label);
}

.seditor__tpl:hover {
  background: var(--row-hover);
}

.seditor__tpl.on {
  border-color: var(--accent);
  background: var(--accent-tint);
  color: var(--accent);
  font-weight: 600;
}

.seditor__tpl-ava {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: #fff;
}

/* 字段行 */
.seditor__fields {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.seditor__frow {
  display: flex;
  align-items: flex-start;
  gap: 7px;
}

.seditor__fk {
  flex: 0 0 118px;
  min-width: 0;
}

.seditor__fv {
  flex: 1;
  min-width: 0;
  resize: none;
  overflow: hidden;
  /* 单行时与左侧 input(34px) 等高，用上下 padding 把单行文字垂直居中，
     与 input 的默认居中效果一致；多行时顶 padding 即常规文本域留白 */
  height: 34px;
  min-height: 34px;
  padding: 7px 10px;
  line-height: 1.5;
}

.seditor__fv.mono {
  font-family: var(--font-mono);
  font-size: 12px;
}

.seditor__secret {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--hairline);
  font-size: 11px;
  color: var(--label-3);
}

.seditor__secret.on {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-tint);
  font-weight: 600;
}

.seditor__rm {
  flex: none;
  color: var(--label-3);
}

.seditor__rm:hover {
  color: var(--danger);
}

.seditor__add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  padding: 3px 0;
}

.seditor__notes {
  resize: vertical;
  min-height: 64px;
  /* 覆盖 .field__input 的 padding: 0 10px——textarea 文字从顶部排，需要上下留白 */
  padding: 8px 10px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
}
</style>
