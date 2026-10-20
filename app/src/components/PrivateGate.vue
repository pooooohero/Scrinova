<script setup lang="ts">
import { ref } from 'vue'
import { actions } from '../store'
import Icon from './Icon.vue'

const password = ref('')
const showPw = ref(false)
const busy = ref(false)
const error = ref('')
const shake = ref(false)

async function submit() {
  if (!password.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await actions.unlockPrivate(password.value)
    password.value = ''
  } catch (e) {
    error.value = typeof e === 'string' ? e : '主密码不正确'
    shake.value = true
    window.setTimeout(() => (shake.value = false), 420)
    password.value = ''
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="modal-mask pgate-mask" @click.self="actions.closePrivateGate()">
    <div class="pgate" :class="{ shake }">
      <button class="icon-btn pgate__close" @click="actions.closePrivateGate()">
        <Icon name="x" :size="16" />
      </button>
      <div class="pgate__icon">
        <Icon name="vault" :size="22" />
      </div>
      <h3 class="pgate__title">私密保险库已锁定</h3>
      <p class="pgate__sub">其中的机密条目已加密，输入主密码以继续</p>

      <form class="pgate__form" @submit.prevent="submit">
        <div class="pgate__field">
          <input
            v-model="password"
            :type="showPw ? 'text' : 'password'"
            placeholder="主密码"
            autocomplete="off"
            spellcheck="false"
            autofocus
          />
          <button type="button" class="icon-btn pgate__reveal" tabindex="-1" @click="showPw = !showPw">
            <Icon :name="showPw ? 'eye-off' : 'eye'" :size="15" />
          </button>
        </div>

        <p class="pgate__error" v-if="error">
          <Icon name="alert" :size="13" />
          {{ error }}
        </p>

        <button class="btn btn--primary pgate__submit" :disabled="!password || busy">
          {{ busy ? '正在验证…' : '解锁' }}
        </button>
      </form>

      <p class="pgate__hint">主密码仅用于本地验证，不会上传；连续输错将递增等待</p>
    </div>
  </div>
</template>

<style scoped>
.pgate-mask {
  z-index: 260;
}

.pgate {
  position: relative;
  width: 340px;
  padding: 30px 30px 22px;
  border-radius: 16px;
  background: var(--card-bg);
  border: 1px solid var(--hairline);
  box-shadow: var(--modal-shadow);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.pgate.shake {
  animation: pgate-shake 0.4s;
}

@keyframes pgate-shake {
  0%, 100% { transform: translateX(0); }
  20% { transform: translateX(-8px); }
  40% { transform: translateX(8px); }
  60% { transform: translateX(-5px); }
  80% { transform: translateX(5px); }
}

.pgate__close {
  position: absolute;
  top: 10px;
  right: 10px;
  color: var(--label-3);
}

.pgate__icon {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-tint);
  color: var(--accent);
  margin-bottom: 14px;
}

.pgate__title {
  font-size: 16px;
  font-weight: 650;
}

.pgate__sub {
  margin-top: 5px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--label-2);
}

.pgate__form {
  width: 100%;
  margin-top: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pgate__field {
  position: relative;
}

.pgate__field input {
  width: 100%;
  height: 38px;
  padding: 0 36px 0 12px;
  border-radius: 8px;
  border: 1px solid var(--input-border);
  background: var(--input-bg);
  font-size: 13.5px;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.pgate__field input:focus {
  border-color: var(--input-focus);
  box-shadow: 0 0 0 3px var(--focus-ring);
}

.pgate__reveal {
  position: absolute;
  right: 5px;
  top: 5px;
}

.pgate__error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--danger);
}

.pgate__submit {
  height: 38px;
  font-size: 13.5px;
}

.pgate__hint {
  margin-top: 14px;
  font-size: 11px;
  line-height: 1.55;
  color: var(--label-3);
}
</style>
