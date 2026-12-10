; Server edition: default install dir D:\NexStaff\App (fixed D: drive) else C:\NexStaff\App,
; so the program (App) and the data (Data) sit under one parent folder.
; An existing install (upgrade) keeps its current location. The client edition is left alone.
!macro customInit
  ; Close any running NexStaff (tray + server utility processes hold the files) before installing.
  nsExec::Exec 'taskkill /IM "${APP_EXECUTABLE_FILENAME}" /F /T'
  Pop $R7
  Sleep 3000
  !if "${PRODUCT_NAME}" == "NexStaff"
    StrCpy $R8 ""
    ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCmp $R8 "" 0 nexstaff_keep
    ReadRegStr $R8 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCmp $R8 "" 0 nexstaff_keep
    System::Call 'kernel32::GetDriveTypeW(w "D:\")i.r9'
    StrCmp $9 3 0 nexstaff_c
      StrCpy $INSTDIR "D:\NexStaff\App"
      Goto nexstaff_done
    nexstaff_c:
      StrCpy $INSTDIR "C:\NexStaff\App"
      Goto nexstaff_done
    nexstaff_keep:
      StrCpy $INSTDIR "$R8"
    nexstaff_done:
  !endif
!macroend

; Silent upgrades (/S) skip the finish page, so restart the app ourselves.
; The installer is elevated: StdUtils.ExecShellAsUser (bundled with electron-builder; the same call its own
; run-after-finish uses) starts NexStaff at the logged-on user's normal rights, so later shortcut launches can reach it.
; Note: the update receiver's 'cmd /c start "" "<exe>" /S' inherits the app's rights; the relaunch below is still
; de-elevated, and the app also de-elevates itself when started elevated with --from-installer.
!macro customInstall
  ; Restrict <installParent>\Data to the installing user + SYSTEM + Administrators so other Windows
  ; accounts cannot read the database or backups. Tolerant: any failure is logged and ignored.
  !if "${PRODUCT_NAME}" == "NexStaff"
    CreateDirectory "$INSTDIR\..\Data"
    ExpandEnvStrings $R6 "%USERNAME%"
    nsExec::ExecToLog 'icacls "$INSTDIR\..\Data" /inheritance:r /grant:r "$R6:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"'
    Pop $R7
    DetailPrint "Data folder permissions (icacls) exit code: $R7 (failure is ignored)"
  !endif
  IfSilent 0 +2
    ${StdUtils.ExecShellAsUser} $R5 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--from-installer"
!macroend
