<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { api, formatDate, type SecretTrashItem } from '../api'
import { actions, store, visibleSecrets } from '../store'
import { categoryVisual } from '../secrets'
import Icon from './Icon.vue'

const tab = ref<'items' | 'trash'>('items')
const trash = ref<SecretTrashItem[]>([])
const confirmDel = ref<string | null>(null)
const confirmEmpty = ref(false)
let confirmTimer = 0
let emptyTimer = 0

async function loadTrash() {
  if (!store.privateUnlocked) return
  try {
    trash.value = await api.listSecretTrash()
  } catch {
    trash.value = []
  }
}

watch(
  () => store.view,
  (v) => {
    if (v === 'private') {
      tab.value = 'items'
      if (store.privateUnlocked) actions.reloadSecrets().catch(() => undefined)
    }
  },
)

watch(
  () => store.secrets.length,
  () => {
    if (tab.value === 'trash') loadTrash()
  },
)

function switchTab(t: 'items' | 'trash') {
  tab.value = t
  if (t === 'trash') loadTrash()
}

function sub(item: { category: string; subtitle: string }): string {
  return [item.category, item.subtitle].filter(Boolean).join(' · ') || '—'
}

function askDelete(id: string) {
  if (confirmDel.value === id) {
    window.clearTimeout(confirmTimer)
    confirmDel.value = null
    actions.deleteSecret(id).catch((e) => actions.toast(typeof e === 'string' ? e : '删除失败'))
  } else {
    confirmDel.value = id
    window.clearTimeout(confirmTimer)
    confirmTimer = window.setTimeout(() => (confirmDel.value = null), 2500)
  }
}

async function editItem(id: string) {
  try {
    const full = await api.getSecret(id)
    actions.openSecretEditor(full, 'edit')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '读取条目失败')
  }
}

async function restore(item: SecretTrashItem) {
  try {
    await actions.restoreSecret(item.id)
    await loadTrash()
    actions.toast('已恢复')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '恢复失败')
  }
}

async function purge(item: SecretTrashItem) {
  try {
    await actions.purgeSecret(item.id)
    await loadTrash()
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '删除失败')
  }
}

function emptyAll() {
  if (confirmEmpty.value) {
    window.clearTimeout(emptyTimer)
    confirmEmpty.value = false
    actions
      .emptySecretTrash()
      .then(() => loadTrash())
      .catch((e) => actions.toast(typeof e === 'string' ? e : '清空失败'))
  } else {
    confirmEmpty.value = true
    window.clearTimeout(emptyTimer)
    emptyTimer = window.setTimeout(() => (confirmEmpty.value = false), 2500)
  }
}

onMounted(() => {
  if (store.view === 'private' && store.privateUnlocked) actions.reloadSecrets().catch(() => undefined)
})
onBeforeUnmount(() => {
  window.clearTimeout(confirmTimer)
  window.clearTimeout(emptyTimer)
})
</script>

<template>
  <div class="pv">
    <!-- 锁定占位（超时 / 联动上锁后停留本页时出现） -->
    <div class="pv__locked" v-if="!store.privateUnlocked">
      <div class="pv__locked-icon"><Icon name="vault" :size="26" /></div>
      <h3>私密保险库已锁定</h3>
      <p>输入主密码以查看其中的机密条目</p>
      <button class="btn btn--primary" @click="store.privateGateOpen = true">
        <Icon name="lock" :size="14" /> 输入主密码解锁
      </button>
    </div>

    <template v-else>
      <header class="pv__header">
        <template v-if="tab === 'items'">
          <h2 class="pv__title t-page">机密条目</h2>
          <span class="pv__count t-sub">{{ visibleSecrets.length }} 条</span>
          <div class="pv__seg">
            <button class="pv__seg-btn on">条目</button>
            <button class="pv__seg-btn" @click="switchTab('trash')">
              回收站<span class="pv__seg-n" v-if="trash.length"> {{ trash.length }}</span>
            </button>
          </div>
          <button class="btn btn--primary pv__new" @click="actions.newSecret()">
            <Icon name="plus" :size="14" /> 新建
          </button>
        </template>
        <template v-else>
          <h2 class="pv__title t-page">私密回收站</h2>
          <span class="pv__count t-sub">{{ trash.length }} 条</span>
          <div class="pv__seg">
            <button class="pv__seg-btn" @click="switchTab('items')">条目</button>
            <button class="pv__seg-btn on">回收站</button>
          </div>
          <button
            class="btn pv__new"
            :class="{ 'btn--danger': confirmEmpty }"
            :disabled="!trash.length"
            @click="emptyAll"
          >
            <Icon name="trash" :size="14" /> {{ confirmEmpty ? '确认清空？' : '清空' }}
          </button>
        </template>
      </header>

      <!-- 条目列表 -->
      <div class="pv__scroll" v-if="tab === 'items' && visibleSecrets.length" @click.self="actions.closeSecret()">
        <div
          v-for="item in visibleSecrets"
          :key="item.id"
          class="pv-row"
          :class="{ 'pv-row--open': store.secretDetail?.id === item.id }"
          @click="actions.openSecret(item.id)"
        >
          <span class="pv-row__ava" :style="{ background: categoryVisual(item.category).color }">
            {{ categoryVisual(item.category).glyph }}
          </span>
          <span class="pv-row__main">
            <span class="pv-row__name">
              <Icon class="pv-row__fav" name="star" :size="11" :filled="true" v-if="item.favorite" />
              {{ item.title }}
            </span>
            <span class="pv-row__sub">{{ sub(item) }}</span>
          </span>
          <span class="pv-row__ops" @click.stop>
            <button class="icon-btn" title="编辑" @click="editItem(item.id)">
              <Icon name="pencil" :size="13" />
            </button>
            <button
              class="icon-btn pv-row__del"
              :title="confirmDel === item.id ? '确认删除？进私密回收站' : '删除'"
              @click="askDelete(item.id)"
            >
              <Icon name="trash" :size="13" />
            </button>
          </span>
        </div>

        <button class="pv-add" @click="actions.newSecret()">
          <Icon name="plus" :size="14" />
          新建机密条目
        </button>
      </div>

      <!-- 条目空态 -->
      <div class="pv__empty" v-else-if="tab === 'items'">
        <div class="pv__empty-icon"><Icon name="vault" :size="26" /></div>
        <h3>{{ store.searchText ? '没有匹配的条目' : '这里还没有机密条目' }}</h3>
        <p v-if="!store.searchText">云服务器、SSH 密钥、API Token、恢复码……统一放在这里</p>
        <button class="btn btn--primary" v-if="!store.searchText" @click="actions.newSecret()">
          <Icon name="plus" :size="15" /> 新建机密条目
        </button>
      </div>

      <!-- 私密回收站 -->
      <div class="pv__scroll" v-else-if="trash.length">
        <div class="pv-row pv-row--static" v-for="item in trash" :key="item.id">
          <span class="pv-row__ava" :style="{ background: categoryVisual(item.category).color }">
            {{ categoryVisual(item.category).glyph }}
          </span>
          <span class="pv-row__main">
            <span class="pv-row__name">{{ item.title }}</span>
            <span class="pv-row__sub">
              {{ item.category || '—' }} · 删除于 {{ formatDate(item.deleted_at) }}
            </span>
          </span>
          <span class="pv-row__ops" style="display: inline-flex">
            <button class="btn pv-trash-btn" @click="restore(item)">
              <Icon name="refresh" :size="12" /> 恢复
            </button>
            <button class="btn pv-trash-btn pv-trash-btn--danger" @click="purge(item)">
              <Icon name="x" :size="12" /> 彻底删除
            </button>
          </span>
        </div>
      </div>

      <div class="pv__empty" v-else>
        <div class="pv__empty-icon"><Icon name="trash" :size="26" /></div>
        <h3>私密回收站是空的</h3>
        <p>删除的机密条目在这里保留，主回收站看不到它们</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.pv {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* 背景由 .list-area 统一提供（左上圆角卡片），保持透明避免盖住圆角 */
}

.pv__header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 20px 10px;
}

.pv__title {
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.2px;
}

.pv__count {
  font-size: 11px;
  color: var(--label-3);
}

.pv__seg {
  display: inline-flex;
  background: var(--badge-bg);
  border-radius: 8px;
  padding: 2px;
  margin-left: 6px;
}

.pv__seg-btn {
  height: 22px;
  padding: 0 11px;
  border-radius: 6px;
  font-size: 11.5px;
  color: var(--label-2);
}

.pv__seg-btn.on {
  background: var(--card-bg);
  color: var(--label);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.pv__seg-n {
  color: var(--label-3);
  font-weight: 500;
}

.pv__new {
  margin-left: auto;
  height: 28px;
  padding: 0 12px;
  font-size: 12.5px;
}

.pv__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 0 10px 20px;
}

.pv-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 46px;
  padding: 6px 10px;
  border-radius: 12px;
  transition: background 0.12s;
}

.pv-row:hover {
  background: var(--row-hover);
}

.pv-row--open {
  background: var(--accent-tint);
}

.pv-row--static:hover {
  background: var(--row-hover);
}

.pv-row__ava {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: #fff;
}

.pv-row__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pv-row__name {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pv-row__fav {
  color: var(--warn);
  flex: none;
}

.pv-row__sub {
  font-size: 11px;
  color: var(--label-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pv-row__ops {
  display: none;
  align-items: center;
  gap: 2px;
  flex: none;
}

.pv-row:hover .pv-row__ops {
  display: inline-flex;
}

.pv-row__del:hover {
  color: var(--danger);
}

.pv-trash-btn {
  height: 26px;
  padding: 0 10px;
  font-size: 11.5px;
}

.pv-trash-btn--danger {
  color: var(--danger);
}

.pv-trash-btn--danger:hover {
  background: var(--danger-tint);
}

.pv-add {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin: 8px 6px 4px;
  padding: 7px 12px;
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--label-3);
  border: 1.5px dashed var(--hairline-strong);
}

.pv-add:hover {
  background: var(--accent-tint);
  border-color: var(--accent);
  border-style: solid;
  color: var(--accent);
}

.pv__locked,
.pv__empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 9px;
  color: var(--label-2);
}

.pv__locked-icon,
.pv__empty-icon {
  width: 64px;
  height: 64px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--card-2-bg);
  border: 1px solid var(--hairline);
  color: var(--label-3);
  margin-bottom: 4px;
}

.pv__locked h3,
.pv__empty h3 {
  font-size: 15px;
  font-weight: 600;
  color: var(--label);
}

.pv__locked p,
.pv__empty p {
  font-size: 12.5px;
  color: var(--label-3);
  margin-bottom: 10px;
}
</style>
