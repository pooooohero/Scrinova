<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { closePrompt, promptState } from '../dialog'
import Icon from './Icon.vue'

const input = ref<HTMLInputElement | null>(null)
const busy = ref(false)

const canSubmit = computed(() => promptState.confirmOnly || promptState.value.trim().length > 0)

async function submit() {
  if (!canSubmit.value || busy.value) return
  const fn = promptState.onConfirm
  const value = promptState.confirmOnly ? '' : promptState.value.trim()
  busy.value = true
  try {
    if (fn) await fn(value)
    closePrompt()
  } finally {
    busy.value = false
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closePrompt()
  } else if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault()
    void submit()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey, true)
  input.value?.focus()
  input.value?.select()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true))
</script>

<template>
  <div class="modal-mask" @mousedown.self="closePrompt()">
    <div class="modal-card prompt-card" role="dialog" aria-modal="true">
      <div class="modal-card__head">
        <h3 class="modal-card__title">{{ promptState.title }}</h3>
        <button class="icon-btn" @click="closePrompt()">
          <Icon name="x" :size="16" />
        </button>
      </div>
      <div class="modal-card__body">
        <p class="prompt-msg" v-if="promptState.message">{{ promptState.message }}</p>
        <div class="field" v-if="!promptState.confirmOnly">
          <label class="field__label" v-if="promptState.label">{{ promptState.label }}</label>
          <input
            ref="input"
            v-model="promptState.value"
            class="field__input"
            :placeholder="promptState.placeholder"
            spellcheck="false"
          />
        </div>
      </div>
      <div class="modal-card__foot">
        <button class="btn" @click="closePrompt()">取消</button>
        <button
          class="btn"
          :class="promptState.danger ? 'btn--danger' : 'btn--primary'"
          :disabled="!canSubmit || busy"
          @click="submit()"
        >
          {{ busy ? '处理中…' : promptState.confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.prompt-card {
  width: 380px;
}

.prompt-msg {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--label-2);
}
</style>
