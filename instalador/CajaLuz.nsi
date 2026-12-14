; Instalador de CajaLuz para Windows (NSIS).
; Se genera con: npm run build:instalador  (primero arma dist/CajaLuz-win32-x64 y luego este instalador).
; Instala para el usuario actual, sin pedir permisos de administrador, en %LOCALAPPDATA%\Programs\CajaLuz.
; Los datos (Documentos\CajaLuz) no se tocan al instalar, actualizar ni desinstalar.

Unicode true
SetCompressor /SOLID lzma

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define APP "CajaLuz"
!define ORIGEN "..\dist\CajaLuz-win32-x64"
!define CLAVE_DESINSTALAR "Software\Microsoft\Windows\CurrentVersion\Uninstall\CajaLuz"

!include "MUI2.nsh"

Name "${APP} ${VERSION}"
OutFile "..\dist\CajaLuz-Instalador-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
InstallDirRegKey HKCU "Software\${APP}" "Carpeta"
RequestExecutionLevel user
BrandingText "${APP} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "Instalador de CajaLuz, punto de venta"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "CajaLuz"

!define MUI_ICON "..\recursos\icono.ico"
!define MUI_UNICON "..\recursos\icono.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\CajaLuz.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir CajaLuz ahora"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\LEEME.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Ver las instrucciones (LEEME)"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Spanish"

; Si CajaLuz está abierto no se pueden reemplazar sus archivos.
!macro CerrarAntes
  nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq CajaLuz.exe" | find /I "CajaLuz.exe"'
  Pop $0
  ${If} $0 == 0
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "CajaLuz está abierto. Ciérrelo (si tiene la caja abierta, no se pierde nada) y presione Aceptar." IDOK +2
    Abort
  ${EndIf}
!macroend

!include "LogicLib.nsh"

Section "CajaLuz" Principal
  SectionIn RO
  !insertmacro CerrarAntes
  SetOutPath "$INSTDIR"
  ; Una versión anterior puede dejar archivos que ya no se usan.
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${ORIGEN}\*.*"
  File "/oname=LEEME.txt" "..\LEEME.md"
  SetOutPath "$INSTDIR\plantillas"
  File /r "..\plantillas\*.*"
  SetOutPath "$INSTDIR"

  WriteUninstaller "$INSTDIR\Desinstalar CajaLuz.exe"
  CreateShortcut "$DESKTOP\CajaLuz.lnk" "$INSTDIR\CajaLuz.exe"
  CreateDirectory "$SMPROGRAMS\CajaLuz"
  CreateShortcut "$SMPROGRAMS\CajaLuz\CajaLuz.lnk" "$INSTDIR\CajaLuz.exe"
  CreateShortcut "$SMPROGRAMS\CajaLuz\Desinstalar CajaLuz.lnk" "$INSTDIR\Desinstalar CajaLuz.exe"

  WriteRegStr HKCU "Software\${APP}" "Carpeta" "$INSTDIR"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "DisplayName" "CajaLuz (punto de venta)"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "Publisher" "CajaLuz"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "DisplayIcon" "$INSTDIR\CajaLuz.exe"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${CLAVE_DESINSTALAR}" "UninstallString" '"$INSTDIR\Desinstalar CajaLuz.exe"'
  WriteRegDWORD HKCU "${CLAVE_DESINSTALAR}" "NoModify" 1
  WriteRegDWORD HKCU "${CLAVE_DESINSTALAR}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !insertmacro CerrarAntes
  Delete "$DESKTOP\CajaLuz.lnk"
  RMDir /r "$SMPROGRAMS\CajaLuz"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${CLAVE_DESINSTALAR}"
  DeleteRegKey HKCU "Software\${APP}"
  MessageBox MB_ICONINFORMATION "CajaLuz se desinstaló. Sus datos y respaldos siguen en Documentos\CajaLuz."
SectionEnd
