; Cadrega 3 Windows Installer (NSIS 3, Modern UI 2, per-user by default).
; Built by scripts/package-installers.mjs from the audited payload produced by scripts/package-desktop.mjs.

Unicode true
SetCompressor /SOLID lzma
ManifestDPIAware true
RequestExecutionLevel user

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!ifndef APP_NAME
  !define APP_NAME "Cadrega 3"
!endif
!ifndef APP_EXE
  !define APP_EXE "Cadrega 3.exe"
!endif
!ifndef APP_VERSION
  !define APP_VERSION "3.5.0"
!endif
!ifndef APP_VI_VERSION
  !define APP_VI_VERSION "3.5.0.0"
!endif
!ifndef APP_PUBLISHER
  !define APP_PUBLISHER "Cadrega"
!endif
!ifndef APP_HOMEPAGE
  !define APP_HOMEPAGE "https://github.com/Vitali115/Cadrega"
!endif
!ifndef APP_ARCH
  !define APP_ARCH "x64"
!endif
!ifndef SOURCE_DIR
  !error "SOURCE_DIR must be defined via /DSOURCE_DIR=..."
!endif
!ifndef ICON_FILE
  !error "ICON_FILE must be defined via /DICON_FILE=..."
!endif
!ifndef OUT_FILE
  !error "OUT_FILE must be defined via /DOUT_FILE=..."
!endif

!define UNINSTALL_REG_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP_NAME}"
InstallDirRegKey HKCU "${UNINSTALL_REG_KEY}" "InstallLocation"
BrandingText "${APP_NAME} ${APP_VERSION} (${APP_ARCH})"

VIProductVersion "${APP_VI_VERSION}"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "FileDescription" "${APP_NAME} Installer"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Apache-2.0 License"

!ifdef SIGN_UNINSTALLER_CMD
  !uninstfinalize '${SIGN_UNINSTALLER_CMD}'
!endif

!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Avvia ${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!ifdef LICENSE_FILE
  !insertmacro MUI_PAGE_LICENSE "${LICENSE_FILE}"
!endif
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "Italian"
!insertmacro MUI_LANGUAGE "English"

; Guard against replacing files while Cadrega 3.exe is still running.
!macro CHECK_NOT_RUNNING UN
Function ${UN}CheckNotRunning
  StrCpy $3 30
  retry:
  nsExec::ExecToStack '"$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXE}" /FO CSV /NH'
  Pop $0
  Pop $1
  ${If} $0 != 0
    Abort
  ${EndIf}
  StrCpy $4 '"${APP_EXE}"'
  StrLen $2 $4
  StrCpy $1 $1 $2
  ${If} $1 == $4
    IfSilent wait_silent
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${APP_NAME} è ancora in esecuzione. Chiudilo e premi Riprova per continuare." IDRETRY retry
    Abort
    wait_silent:
    ${If} $3 > 0
      IntOp $3 $3 - 1
      Sleep 500
      Goto retry
    ${EndIf}
    DetailPrint "${APP_EXE} is running; aborting silent operation."
    Abort
  ${EndIf}
FunctionEnd
!macroend

!insertmacro CHECK_NOT_RUNNING ""
!insertmacro CHECK_NOT_RUNNING "un."

Function .onInit
  !if "${APP_ARCH}" == "x64"
    ${IfNot} ${RunningX64}
      MessageBox MB_OK|MB_ICONSTOP "${APP_NAME} (${APP_ARCH}) richiede Windows a 64 bit."
      Abort
    ${EndIf}
  !endif
  Call CheckNotRunning
FunctionEnd

Function .onInstSuccess
  IfSilent 0 done
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/RELAUNCH" $1
  IfErrors done
  Exec '"$INSTDIR\${APP_EXE}"'
  done:
FunctionEnd

Function un.onInit
  Call un.CheckNotRunning
FunctionEnd

Section "${APP_NAME} (obbligatorio)" SecCore
  SectionIn RO
  SetOutPath "$INSTDIR"

  ; Remove previous app payload before copying so upgrades leave no stale files behind.
  IfFileExists "$INSTDIR\resources\app\*.*" 0 +2
    RMDir /r "$INSTDIR\resources\app"

  File /r "${SOURCE_DIR}\*.*"

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Disinstalla ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\Uninstall.exe" 0

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0

  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "URLInfoAbout" "${APP_HOMEPAGE}"
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_REG_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_REG_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_REG_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINSTALL_REG_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Collegamento sul Desktop" SecDesktop
  CreateShortcut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
SectionEnd

; Uninstall removes the program and shortcuts only; user data in %APPDATA%\Cadrega 3 is preserved.
Section "Uninstall"
  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Disinstalla ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"

  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "${UNINSTALL_REG_KEY}"
SectionEnd
