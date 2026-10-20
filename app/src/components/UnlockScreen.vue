<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { store, actions } from '../store'
import { passwordStrength } from '../api'
import Icon from './Icon.vue'
import Logo from './Logo.vue'

const isSetup = computed(() => store.phase === 'setup')
const password = ref('')
const confirm = ref('')
const showPw = ref(false)
const busy = ref(false)
const error = ref('')
const shake = ref(false)

const strength = computed(() => passwordStrength(password.value))
const strengthLabel = computed(() => ['太短', '弱', '一般', '强'][strength.value])
const strengthColor = computed(() => ['var(--danger)', 'var(--danger)', 'var(--warn)', 'var(--ok)'][strength.value])

const canSubmit = computed(() => {
  if (isSetup.value) {
    return password.value.length >= 8 && password.value === confirm.value && !busy.value
  }
  return password.value.length > 0 && !busy.value
})

watch(
  () => store.phase,
  () => {
    password.value = ''
    confirm.value = ''
    error.value = ''
  },
)

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  error.value = ''
  try {
    if (isSetup.value) await actions.createVault(password.value)
    else await actions.unlock(password.value)
  } catch (e) {
    error.value = typeof e === 'string' ? e : '解锁失败，请检查主密码'
    shake.value = true
    window.setTimeout(() => (shake.value = false), 420)
    password.value = ''
    confirm.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="unlock">
    <div class="unlock__card" :class="{ shake }">
      <div class="unlock__logo">
        <Logo :size="44" />
      </div>
      <h1 class="unlock__title">{{ isSetup ? '创建你的保险库' : '解锁保险库' }}</h1>
      <p class="unlock__subtitle">
        {{ isSetup ? '设置一个主密码，本地加密所有账户数据' : '输入主密码继续' }}
      </p>

      <form class="unlock__form" @submit.prevent="submit">
        <div class="unlock__field">
          <input
            v-model="password"
            :type="showPw ? 'text' : 'password'"
            :placeholder="isSetup ? '主密码（至少 8 位）' : '主密码'"
            autocomplete="off"
            spellcheck="false"
            :autofocus="true"
          />
          <button
            type="button"
            class="unlock__reveal icon-btn"
            tabindex="-1"
            @click="showPw = !showPw"
          >
            <Icon :name="showPw ? 'eye-off' : 'eye'" :size="16" />
          </button>
        </div>

        <template v-if="isSetup">
          <div class="unlock__meter" v-if="password">
            <span class="unlock__meter-bar">
              <span
                class="unlock__meter-fill"
                :style="{ width: `${(strength + 1) * 25}%`, background: strengthColor }"
              />
            </span>
            <span class="unlock__meter-label" :style="{ color: strengthColor }">
              {{ strengthLabel }}
            </span>
          </div>
          <div class="unlock__field">
            <input
              v-model="confirm"
              type="password"
              placeholder="确认主密码"
              autocomplete="off"
            />
          </div>
          <p class="unlock__warning" v-if="confirm && password !== confirm">两次输入不一致</p>
          <div class="unlock__notice">
            <Icon name="shield" :size="14" />
            主密码用于派生加密密钥，一旦丢失将无法找回数据
          </div>
        </template>

        <p class="unlock__error" v-if="error">
          <Icon name="alert" :size="14" />
          {{ error }}
        </p>

        <button class="btn btn--primary unlock__submit" :disabled="!canSubmit">
          {{ busy ? '正在处理…' : isSetup ? '创建并解锁' : '解锁' }}
        </button>
      </form>
    </div>
  </div>
</template>

<style scoped>
.unlock {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(1200px 500px at 20% -10%, var(--accent-tint), transparent 60%),
    var(--content-bg);
}

.unlock__card {
  width: 380px;
  padding: 36px 36px 32px;
  border-radius: 16px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: 0 14px 44px rgba(0, 0, 0, 0.1);
  display: flex;
  flex-direction: column;
  align-items: center;
}

.unlock__card.shake {
  animation: shake 0.4s;
}

@keyframes shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-8px); }
  40% { transform: translateX(8px); }
  60% { transform: translateX(-5px); }
  80% { transform: translateX(5px); }
}

.unlock__logo {
  display: flex;
  align-items: center;
  justify-content: center;
  filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.08));
  margin-bottom: 18px;
}

.unlock__title {
  font-size: 20px;
  font-weight: 650;
}

.unlock__subtitle {
  margin-top: 6px;
  font-size: 13px;
  color: var(--label-2);
}

.unlock__form {
  width: 100%;
  margin-top: 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.unlock__field {
  position: relative;
}

.unlock__field input {
  width: 100%;
  height: 40px;
  padding: 0 38px 0 12px;
  border-radius: 8px;
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  font-size: 14px;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.unlock__field input:focus {
  border-color: var(--input-focus);
  box-shadow: 0 0 0 3px var(--focus-ring);
}

.unlock__reveal {
  position: absolute;
  right: 6px;
  top: 6px;
}

.unlock__meter {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
}

.unlock__meter-bar {
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: var(--badge-bg);
  overflow: hidden;
}

.unlock__meter-fill {
  display: block;
  height: 100%;
  border-radius: 2px;
  transition: width 0.2s;
}

.unlock__meter-label {
  font-size: 11px;
  font-weight: 550;
}

.unlock__warning {
  font-size: 12px;
  color: var(--danger);
  padding: 0 2px;
}

.unlock__notice {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--label-2);
  background: var(--card-2-bg);
  border-radius: 8px;
  padding: 8px 10px;
}

.unlock__notice svg {
  flex: none;
  margin-top: 1px;
  color: var(--label-3);
}

.unlock__error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
  padding: 0 2px;
}

.unlock__submit {
  height: 40px;
  width: 100%;
  margin-top: 4px;
  font-size: 14px;
}
</style>
