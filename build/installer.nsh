!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.Kurmatik Exchange"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Kurmatik Exchange"
!macroend
