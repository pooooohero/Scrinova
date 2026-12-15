; Scrinova NSIS installer hooks (wired via bundle.windows.nsis.installerHooks).
; Root cause: scrinova-host.exe is a Native Messaging host kept alive by the
; browser for as long as an extension channel is open. Overwriting it during
; install fails with "无法打开要写入的文件" unless it is killed first.
; The default Tauri template only handles the main binary, so we handle the
; aux binaries here. Do NOT kill scrinova.exe here: in the in-app silent
; update flow the running app is the updater's initiator and must survive
; (the template's own _CHECK_APP_RUNNING deals with it when needed).

!macro NSIS_HOOK_PREINSTALL
  ; Native Messaging host spawned by Chrome/Edge
  nsExec::Exec 'taskkill /F /T /IM scrinova-host.exe'
  Pop $R0
  ; MCP helper, if a client keeps it running
  nsExec::Exec 'taskkill /F /T /IM scrinova-mcp.exe'
  Pop $R0
  ; Give the OS a moment to release file handles
  Sleep 600
  ; Browser may respawn the host inside the window: one more pass right
  ; before file copy
  nsExec::Exec 'taskkill /F /IM scrinova-host.exe'
  Pop $R0
  Sleep 400
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; No-op for now; reserved for post-install steps (e.g. first-run flags)
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Make sure helpers do not survive an uninstall
  nsExec::Exec 'taskkill /F /T /IM scrinova-host.exe'
  Pop $R0
  nsExec::Exec 'taskkill /F /T /IM scrinova-mcp.exe'
  Pop $R0
!macroend

!macro NSIS_HOOK_ABORTED
  ; No-op: aborted installs leave running processes untouched
!macroend
