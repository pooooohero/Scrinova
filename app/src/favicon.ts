// 站点图标（favicon）获取与缓存。
// - 前端按主机名缓存；后端另有磁盘缓存（重启后不必重新联网）
// - 最多 4 个并发请求，防止一屏几十个账号同时打网络
import { ref } from 'vue'
import { api } from './api'

const cache = new Map<string, string | null>()
const pending = new Map<string, Promise<string | null>>()
const queue: Array<() => void> = []
let active = 0
const MAX_CONCURRENT = 4

/** 清缓存后自增：Favicon 组件监听它来重新抓取 */
export const faviconVersion = ref(0)

function pump() {
  while (active < MAX_CONCURRENT && queue.length) {
    const job = queue.shift()!
    active++
    job()
  }
}

/** 从地址里取主机名（容忍缺协议） */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = url.includes('://') ? url : `https://${url}`
    const h = new URL(u).hostname.toLowerCase()
    return h || null
  } catch {
    return null
  }
}

/** 已缓存的图标：undefined = 还没查过 */
export function cachedFavicon(url: string | null | undefined): string | null | undefined {
  const host = hostOf(url)
  if (!host) return null
  return cache.get(host)
}

/** 取图标（命中缓存直接返回；失败返回 null，调用方回退到首字母头像） */
export function faviconFor(url: string | null | undefined): Promise<string | null> {
  const host = hostOf(url)
  if (!host) return Promise.resolve(null)
  if (cache.has(host)) return Promise.resolve(cache.get(host)!)

  const inflight = pending.get(host)
  if (inflight) return inflight

  const task = new Promise<string | null>((resolve) => {
    queue.push(async () => {
      let out: string | null = null
      try {
        out = (await api.fetchFavicon(url as string)) ?? null
      } catch {
        out = null
      }
      cache.set(host, out)
      pending.delete(host)
      active--
      resolve(out)
      pump()
    })
    pump()
  })
  pending.set(host, task)
  return task
}

/** 释放所有缓存（锁定保险库、清除图标缓存后调用） */
export function clearFaviconCache() {
  cache.clear()
  pending.clear()
  faviconVersion.value++
}

/** 清除缓存并重新抓取（设置里的「清除图标缓存」） */
export async function clearServerFaviconCache(): Promise<number> {
  const n = await api.clearFaviconCache()
  clearFaviconCache()
  return n
}
