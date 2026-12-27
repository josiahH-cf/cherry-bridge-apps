; What our installers for Windows do beyond Tauri's own.
;
; The uninstaller asks whether to keep or delete the saved data. Tauri has a small box for that,
; and this shows the question with both answers instead. Tauri's `$DeleteAppDataCheckboxState`
; still holds the answer, so `/DELETEAPPDATA` works without a window too.

!include nsDialogs.nsh

!macroundef MUI_UNPAGE_CONFIRM
!macro MUI_UNPAGE_CONFIRM
  !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !undef MUI_PAGE_CUSTOMFUNCTION_SHOW
  !undef MUI_PAGE_CUSTOMFUNCTION_LEAVE
  UninstPage custom un.KeepOrDelete un.KeepOrDeleteDone

  Var DeleteChoice

  Function un.KeepOrDelete
    ${If} $PassiveMode = 1
      Abort ; the app asked already
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "Remove ${PRODUCTNAME}" "Do you want to keep your saved data?"
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0 0 100% 24u "${PRODUCTNAME} will be removed from this computer. Choose what happens to your saved data."
    Pop $0
    ${NSD_CreateFirstRadioButton} 0 34u 100% 12u "Keep my saved data"
    Pop $0
    ${NSD_CreateLabel} 12u 48u 90% 12u "A new install finds it again."
    Pop $1
    ${NSD_CreateAdditionalRadioButton} 0 70u 100% 12u "Delete my saved data"
    Pop $DeleteChoice
    ${NSD_CreateLabel} 12u 84u 90% 12u "Nothing of the app is left."
    Pop $1
    ${If} $DeleteAppDataCheckboxState = 1
      ${NSD_Check} $DeleteChoice
    ${Else}
      ${NSD_Check} $0
    ${EndIf}
    GetDlgItem $1 $HWNDPARENT 1
    SendMessage $1 ${WM_SETTEXT} 0 "STR:Remove"
    nsDialogs::Show
  FunctionEnd

  Function un.KeepOrDeleteDone
    ${NSD_GetState} $DeleteChoice $DeleteAppDataCheckboxState
  FunctionEnd
!macroend

; Remove a folder. The app has just closed, and Windows can hold its files for a few more seconds.
!macro RemoveSoon folder
  !define Soon ${__COUNTER__}
  StrCpy $0 0
  again_${Soon}:
    RMDir /r "${folder}"
    IfFileExists "${folder}\*.*" 0 gone_${Soon}
    IntOp $0 $0 + 1
    IntCmp $0 60 gone_${Soon}
    Sleep 500
    Goto again_${Soon}
  gone_${Soon}:
  !undef Soon
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    SetShellVarContext current
    ; Only what the app's window needs while it is open. It is no saved data.
    !insertmacro RemoveSoon "$LOCALAPPDATA\${BUNDLEID}"
    ${If} $DeleteAppDataCheckboxState = 1
      !insertmacro RemoveSoon "$APPDATA\${BUNDLEID}"
    ${EndIf}
    ; Never with /r: a person may have chosen a folder that holds other things too.
    Delete "$INSTDIR\${MAINBINARYNAME}.exe"
    RMDir "$INSTDIR"

    ; Where it was installed. Tauri keeps this together with the saved data.
    DeleteRegKey HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    ; Installers of earlier updates
    FindFirst $1 $2 "$TEMP\${PRODUCTNAME}-*-updater-*"
    ${DoWhile} $2 != ""
      RMDir /r "$TEMP\$2"
      FindNext $1 $2
    ${Loop}
    FindClose $1
  ${EndIf}
!macroend
