; BunPad installer (NSIS). Built by build-installer on Linux; on Windows electron-builder makes its own.
; makensis -DVERSION=1.4.0 -DSRC=..\dist\win-unpacked -DOUTFILE=..\dist\BunPad-Setup-1.4.0.exe bunpad.nsi
Unicode true
SetCompressor /SOLID lzma

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define APP "BunPad"
!define EXE "BunPad.exe"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BunPad"

Name "${APP}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\BunPad"
InstallDirRegKey HKCU "Software\BunPad" "InstallDir"
RequestExecutionLevel user
BrandingText "BunPad ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "BunPad"
VIAddVersionKey "FileDescription" "BunPad Setup"
VIAddVersionKey "CompanyName" "BunBop"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "© BunBop"

!include "MUI2.nsh"
!include "LogicLib.nsh"

!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "welcome.bmp"
!define MUI_ABORTWARNING

!define MUI_WELCOMEPAGE_TITLE "Install BunPad"
!define MUI_WELCOMEPAGE_TEXT "BunPad is your own cute soundboard with global hotkeys.$\r$\n$\r$\nIt installs just for you (no admin needed). Your sounds live in Documents\BunPad and are kept if you ever reinstall or uninstall.$\r$\n$\r$\nClick Next to continue."
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE DirLeave
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "BunPad is ready!"
!define MUI_FINISHPAGE_TEXT "You'll find BunPad on your desktop and in the Start menu."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Open BunPad now"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; always install into a folder called BunPad, so uninstalling can never wipe a folder you picked
Function DirLeave
  StrCpy $0 $INSTDIR "" -6
  ${If} $0 != "BunPad"
    StrCpy $INSTDIR "$INSTDIR\BunPad"
  ${EndIf}
FunctionEnd

Section "BunPad" SecMain
  nsExec::Exec 'taskkill /f /im "${EXE}"'
  Sleep 400
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${SRC}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall BunPad.exe"

  CreateShortCut "$DESKTOP\BunPad.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  CreateShortCut "$SMPROGRAMS\BunPad.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0

  WriteRegStr HKCU "Software\BunPad" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "BunPad"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "BunBop"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall BunPad.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" 360000
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /f /im "${EXE}"'
  Sleep 400
  Delete "$DESKTOP\BunPad.lnk"
  Delete "$SMPROGRAMS\BunPad.lnk"
  ; only remove the app folder; your sounds in Documents\BunPad and settings stay
  StrCpy $0 $INSTDIR "" -6
  ${If} $0 == "BunPad"
    RMDir /r "$INSTDIR"
  ${EndIf}
  DeleteRegKey HKCU "${UNKEY}"
  DeleteRegKey HKCU "Software\BunPad"
SectionEnd
