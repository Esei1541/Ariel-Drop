; Installs into folders that only administrators may write to, such as Program Files.
;
; The installer runs with the rights of the user. When these do not suffice, it starts itself once
; more as administrator, only to create the folder and let the user change it. The installation then
; goes on with the rights of the user, and so do later updates.

; Pushes 1 if the user can write to $INSTDIR and replace the app in it, otherwise 0.
!macro ArielCanWrite
  StrCpy $0 0
  ClearErrors
  FileOpen $1 "$INSTDIR\.arieldrop-check" w
  ${IfNot} ${Errors}
    FileClose $1
    Delete "$INSTDIR\.arieldrop-check"
    StrCpy $0 1
    ${If} ${FileExists} "$INSTDIR\ArielDrop.exe"
      SetFileAttributes "$INSTDIR\ArielDrop.exe" NORMAL
      ; GENERIC_WRITE, shared with everyone, OPEN_EXISTING
      Push "$INSTDIR\ArielDrop.exe"
      System::Call 'kernel32::CreateFileW(w s, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p .r1 ?e'
      Pop $2
      ${If} $1 P<> -1
        System::Call 'kernel32::CloseHandle(p r1)'
      ${ElseIf} $2 = 5 ; ERROR_ACCESS_DENIED. A running app gives another error and is asked to close later.
        StrCpy $0 0
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  Push $0
!macroend

; Pushes 1 if $INSTDIR is missing or holds nothing but this app, otherwise 0.
; Only such a folder may be handed to the user, never one like Program Files itself.
!macro ArielOwnsFolder
  StrCpy $0 1
  Push "$INSTDIR"
  System::Call 'kernel32::GetFileAttributesW(w s) i .r1'
  ${If} $1 <> -1
    IntOp $1 $1 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
    ${If} $1 <> 0
      StrCpy $0 0
    ${EndIf}
    ClearErrors
    FindFirst $1 $2 "$INSTDIR\*.*"
    ${DoWhile} $2 != ""
      ${If} $2 != "."
      ${AndIf} $2 != ".."
      ${AndIf} $2 != "ArielDrop.exe"
      ${AndIf} $2 != "uninstall.exe"
        StrCpy $0 0
      ${EndIf}
      FindNext $1 $2
    ${Loop}
    FindClose $1
  ${EndIf}
  ClearErrors
  Push $0
!macroend

; The administrator's part. Comes before every other section and ends the installer.
Section
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/GRANT=" $R1
  ${IfNot} ${Errors}
    SetErrorLevel 1
    StrCpy $R2 $R1 4
    !insertmacro ArielOwnsFolder
    Pop $0
    ${If} $R2 == "S-1-"
    ${AndIf} $0 = 1
      CreateDirectory "$INSTDIR"
      nsExec::Exec '"$SYSDIR\icacls.exe" "$INSTDIR" /grant *$R1:(OI)(CI)M'
      Pop $0
      ${If} $0 == 0
        SetErrorLevel 0
      ${EndIf}
    ${EndIf}
    Quit
  ${EndIf}
  ClearErrors
SectionEnd

!macro NSIS_HOOK_PREINSTALL
  !insertmacro ArielCanWrite
  Pop $R0
  ${If} $R0 = 0
    !insertmacro ArielOwnsFolder
    Pop $0
    ${If} $0 = 0
      StrCpy $R1 "쓰기 권한이 없고, 다른 파일이 들어 있거나 다른 위치로 연결된 폴더라 설치하지 못했습니다.$\r$\n$INSTDIR"
    ${Else}
      ; The administrator can be another account, so the user is passed on.
      StrCpy $R2 ""
      System::Call 'advapi32::OpenProcessToken(p -1, i 8, *p .r0) i .r1'
      ${If} $1 <> 0
        System::Call 'advapi32::GetTokenInformation(p r0, i 1, p 0, i 0, *i .r2)'
        System::Alloc $2
        Pop $3
        System::Call 'advapi32::GetTokenInformation(p r0, i 1, p r3, i r2, *i .r2) i .r1'
        ${If} $1 <> 0
          System::Call '*$3(p .r4)'
          System::Call 'advapi32::ConvertSidToStringSidW(p r4, *p .r5) i .r1'
          ${If} $1 <> 0
            System::Call '*$5(&w${NSIS_MAX_STRLEN} .R2)'
            System::Call 'kernel32::LocalFree(p r5)'
          ${EndIf}
        ${EndIf}
        System::Free $3
        System::Call 'kernel32::CloseHandle(p r0)'
      ${EndIf}

      ; The program starts in the output folder, which does not exist yet for a new installation.
      SetOutPath $SYSDIR
      ClearErrors
      ExecShellWait "runas" "$EXEPATH" "/S /GRANT=$R2 /D=$INSTDIR"
      ${If} ${Errors}
        StrCpy $R1 "관리자 권한을 얻지 못해 설치하지 못했습니다.$\r$\n$INSTDIR$\r$\n$\r$\n이 폴더에 설치하려면 사용자 계정 컨트롤 창에서 허용해 주세요."
      ${Else}
        StrCpy $R1 "관리자 권한으로도 이 폴더에 쓸 수 없어 설치하지 못했습니다.$\r$\n$INSTDIR"
      ${EndIf}
      StrCpy $0 $INSTDIR 2
      StrCpy $1 $INSTDIR 3
      System::Call 'kernel32::GetDriveTypeW(w r1) i .r1'
      ; A drive made with `subst` stands for a path like \??\C:\folder.
      System::Call 'kernel32::QueryDosDeviceW(w r0, w .r2, i ${NSIS_MAX_STRLEN})'
      StrCpy $2 $2 4
      ${If} $0 == "\\"
      ${OrIf} $1 = 4 ; DRIVE_REMOTE
      ${OrIf} $2 == "\??\"
        StrCpy $R1 "$R1$\r$\n$\r$\n네트워크 드라이브나 폴더를 연결한 드라이브는 관리자 계정에서 보이지 않을 수 있습니다."
      ${EndIf}
      SetOutPath $INSTDIR
      !insertmacro ArielCanWrite
      Pop $R0
    ${EndIf}

    ${If} $R0 = 0
      MessageBox MB_OK|MB_ICONSTOP "$R1" /SD IDOK
      SetErrorLevel 2
      ; The app closed itself for the update.
      ${If} $UpdateMode = 1
      ${AndIf} ${FileExists} "$INSTDIR\ArielDrop.exe"
        nsis_tauri_utils::RunAsUser "$INSTDIR\ArielDrop.exe" ""
      ${EndIf}
      ${If} $PassiveMode = 1
        Quit
      ${EndIf}
      Abort "$R1"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\*\shell\ArielDropUpload"
  DeleteRegKey HKCU "Software\Classes\*\shell\ArielDropDirect"
!macroend
