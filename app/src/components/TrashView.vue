<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { formatDate, type TrashItem } from '../api'
import { api } from '../api'
import { actions, store } from '../store'
import Icon from './Icon.vue'

const items = ref<TrashItem[]>([])
const confirmEmpty = ref(false)
const busy = ref(false)
let emptyTimer = 0

async function load() {
  busy.value = true
  try {
    items.value = await api.listTrash()
  } finally {
    busy.value = false
  }
}

onMounted(load)

async function restore(item: TrashItem) {
  try {
    await actions.restoreAccount(item.account_id)
    await load()
    actions.toast('已恢复')
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '恢复失败')
  }
}

async function purge(item: TrashItem) {
  try {
    await api.purgeAccount(item.account_id)
    await load()
  } catch (e) {
    actions.toast(typeof e === 'string' ? e : '删除失败')
  }
}

async function emptyAll() {
  if (confirmEmpty.value) {
    window.clearTimeout(emptyTimer)
    confirmEmpty.value = false
    try {
      await api.emptyTrash()
      await load()
    } catch (e) {
      actions.toast(typeof e === 'string' ? e : '清空失败')
    }
  } else {
    confirmEmpty.value = true
    window.clearTimeout(emptyTimer)
    emptyTimer = window.setTimeout(() => (confirmEmpty.value = false), 2500)
  }
}
</script>

<template>
  <div class="trash">
    <header class="trash__header">
      <h2 class="trash__title">回收站</h2>
      <span class="trash__stats">{{ items.length }} 个账号</span>
      <button
        class="btn trash__empty"
        :class="{ 'btn--danger': confirmEmpty }"
        :disabled="!items.length"
        @click="emptyAll"
      >
        <Icon name="trash" :size="14" />
        {{ confirmEmpty ? '确认清空？' : '清空回收站' }}
      </button>
    </header>

    <div class="trash__scroll" v-if="items.length">
      <div class="trash__row" v-for="item in items" :key="item.account_id">
        <div class="trash__main">
          <div class="trash__name-line">
            <span class="trash__name">{{ item.title }}</span>
          </div>
          <div class="trash__sub">{{ item.username || '—' }} · 删除于 {{ formatDate(item.deleted_at) }}</div>
        </div>
        <div class="trash__ops">
          <button class="btn" @click="restore(item)">
            <Icon name="refresh" :size="13" /> 恢复
          </button>
          <button class="btn trash__purge" @click="purge(item)">
            <Icon name="x" :size="13" /> 彻底删除
          </button>
        </div>
      </div>
    </div>

    <div class="trash__empty-state" v-else>
      <div class="trash__empty-icon">
        <Icon name="trash" :size="26" />
      </div>
      <h3>{{ busy ? '加载中…' : '回收站是空的' }}</h3>
      <p>删除的账号会在这里保留，直到彻底删除</p>
      <button class="btn" @click="actions.showAll()">
        <Icon name="arrow-left" :size="13" /> 返回全部项目
      </button>
    </div>
  </div>
</template>

<style scoped>
.trash {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.trash__header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 24px 12px;
}

.trash__title {
  font-size: 17px;
  font-weight: 650;
}

.trash__stats {
  font-size: 12px;
  color: var(--label-3);
  flex: 1;
}

.trash__empty {
  height: 30px;
  padding: 0 12px;
  font-size: 12.5px;
}

.trash__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 0 20px 24px;
}

.trash__row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
  border-radius: 12px;
}

.trash__row:hover {
  background: var(--row-hover);
}

.trash__main {
  flex: 1;
  min-width: 0;
}

.trash__name-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.trash__name {
  font-size: 13px;
  font-weight: 550;
}


.trash__sub {
  font-size: 11.5px;
  color: var(--label-3);
  margin-top: 2px;
}

.trash__ops {
  display: none;
  gap: 8px;
}

.trash__row:hover .trash__ops {
  display: inline-flex;
}

.trash__ops .btn {
  height: 28px;
  padding: 0 11px;
  font-size: 12px;
}

.trash__purge {
  color: var(--danger);
}

.trash__purge:hover {
  background: var(--danger-tint);
}

.trash__empty-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--label-2);
}

.trash__empty-icon {
  width: 64px;
  height: 64px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--card-2-bg);
  color: var(--label-3);
  margin-bottom: 6px;
}

.trash__empty-state h3 {
  font-size: 15px;
  font-weight: 600;
  color: var(--label);
}

.trash__empty-state p {
  font-size: 12.5px;
  color: var(--label-3);
  margin-bottom: 8px;
}
</style>
