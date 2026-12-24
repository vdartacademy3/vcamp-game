; Custom NSIS pre-flight validation & reliable extraction checks for VCamp Windows x64 Setup
; Ensures temporary extraction storage (%TEMP%) has sufficient free space BEFORE unpacking
; the embedded 7z archive cleanly.

!macro customHeader
  !include "LogicLib.nsh"
!macroend

!macro preInit
  ${IfNot} ${Silent}
    ClearErrors
    System::Call 'kernel32::GetDiskFreeSpaceExW(w "$TEMP", *l .r1, *l, *l) i .r0'
    ${If} $0 != 0
      System::Int64Op $1 / 1048576
      Pop $2
      ${If} $2 L< 400
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION \
          "Insufficient free disk space in Windows Temporary folder:$\r$\n$TEMP$\r$\n$\r$\nAvailable: $2 MB$\r$\nRequired for installation: 400 MB$\r$\n$\r$\nFree space on C: or set TEMP/TMP to another drive before continuing." \
          IDCANCEL _vcamp_abort_temp_space
        Goto _vcamp_temp_ok
        _vcamp_abort_temp_space:
          Abort
        _vcamp_temp_ok:
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  RMDir /r "$PLUGINSDIR\7z-out"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.vcompanion.desktop" '"$INSTDIR\VCompanion.exe" --minimized'
!macroend

!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.vcompanion.desktop"
!macroend
