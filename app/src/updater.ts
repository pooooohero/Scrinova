/**
 * 应用内自动更新封装（tauri-plugin-updater + tauri-plugin-process）。
 * 流程：check() 检查新版本 → update.downloadAndInstall() 下载并静默安装（带进度回调）
 * → relaunch() 重启生效。更新源与签名公钥配置在 tauri.conf.json 的 plugins.updater，
 * 指向 GitHub Release 的 latest.json；更新包经 Ed25519 签名校验，防篡改。
 */

import { check } from '@tauri-apps/plugin-updater'
import type { Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { openUrl } from '@tauri-apps/plugin-opener'

export type { Update }
export { check, relaunch }

/** GitHub Releases 页（手动下载备选入口） */
export const RELEASES_URL = 'https://github.com/pooooohero/Scrinova/releases/latest'

export function openReleasesPage() {
  void openUrl(RELEASES_URL)
}
