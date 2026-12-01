Unicode true
!include "MUI2.nsh"
Name "lovod-lookout"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\lovod-lookout"
RequestExecutionLevel user
SetCompressor zlib
!define MUI_ICON "${PACKAGE_DIR}/lookout.ico"
!define MUI_UNICON "${PACKAGE_DIR}/lookout.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductName" "lovod-lookout"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileDescription" "lovod-lookout 安装程序"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "LegalCopyright" "lovod-lookout contributors"

!macro check_running
  FindWindow $0 "Chrome_WidgetWin_1" "lovod-lookout"
  StrCmp $0 0 available
  MessageBox MB_ICONEXCLAMATION|MB_OK "请先从系统托盘彻底退出 lovod-lookout，再继续。"
  Abort
  available:
!macroend

Function .onInit
  !insertmacro check_running
FunctionEnd

Function un.onInit
  !insertmacro check_running
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  File /r "${PACKAGE_DIR}/*"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortCut "$SMPROGRAMS\lovod-lookout.lnk" "$INSTDIR\lovod-lookout.exe" "" "$INSTDIR\lookout.ico"
  CreateShortCut "$DESKTOP\lovod-lookout.lnk" "$INSTDIR\lovod-lookout.exe" "" "$INSTDIR\lookout.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout" "DisplayName" "lovod-lookout"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout" "DisplayIcon" "$INSTDIR\lookout.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\lovod-lookout.lnk"
  Delete "$DESKTOP\lovod-lookout.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\lovod-lookout"
  !include "${REMOVE_FILES}"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
