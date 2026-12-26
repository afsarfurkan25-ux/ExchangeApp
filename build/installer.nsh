!macro customInit
  IfFileExists "$INSTDIR\uninstallerIcon.ico" 0 +2
    SetFileAttributes "$INSTDIR\uninstallerIcon.ico" NORMAL
!macroend

!macro customInstall
  IfFileExists "$INSTDIR\uninstallerIcon.ico" 0 +2
    SetFileAttributes "$INSTDIR\uninstallerIcon.ico" NORMAL
!macroend

!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\CurrentVersion\Run" "electron.app.Kurmatik Exchange"
  DeleteRegValue HKCU "Software\Microsoft\CurrentVersion\Run" "Kurmatik Exchange"
!macroend
