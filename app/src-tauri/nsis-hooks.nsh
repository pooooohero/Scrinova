; Scrinova NSIS 安装钩子（tauri.conf.json bundle.windows.nsis.installerHooks 引用）
; 只做进程清理：升级/卸载前先结束运行中的 Scrinova（及旧版 KeyNest），避免文件占用导致覆盖失败。
; 注意：退出提示交给用户，安装器只兜底强杀托盘常驻进程。

!macro NSIS_HOOK_PREINSTALL
  DetailPrint "正在关闭运行中的 Scrinova..."
  nsExec::Exec 'taskkill /IM scrinova.exe /F'
  nsExec::Exec 'taskkill /IM keynest.exe /F'
  Sleep 800
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "正在关闭运行中的 Scrinova..."
  nsExec::Exec 'taskkill /IM scrinova.exe /F'
  nsExec::Exec 'taskkill /IM keynest.exe /F'
  Sleep 800
!macroend
