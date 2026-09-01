; ToolZen NSIS installer theme and custom assisted-install pages.
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!macro customHeader
  SetFont /LANG=${LANG_SIMPCHINESE} "Microsoft YaHei UI" 9
!macroend

!ifndef BUILD_UNINSTALLER
  Var ToolZenInstallLocationPage
  ; 自定义安装位置页的页面句柄。
  Var ToolZenInstallLocationInput
  ; 自定义安装位置页的路径输入框句柄。
  Var ToolZenInstallLocationBrowse
  ; 自定义安装位置页的浏览按钮句柄。
  Var ToolZenInstallLocationValue
  ; 自定义安装位置页提交的安装路径。
  Var ToolZenInstallLocationFont
  ; 自定义安装位置页控件共用的字体句柄。
  Var ToolZenInstallBodyFont
  ; 自定义安装位置页正文控件共用的字体句柄。
!endif

!macro customWelcomePage
  !ifndef MUI_WELCOMEPAGE_TITLE
    !define MUI_WELCOMEPAGE_TITLE "欢迎使用 ToolZen"
  !endif
  !ifndef MUI_WELCOMEPAGE_TEXT
    !define MUI_WELCOMEPAGE_TEXT "ToolZen 将常用应用、插件和效率工具集中到一个入口.$\r$\n$\r$\n点击“下一步”开始安装。"
  !endif
  !insertmacro MUI_PAGE_WELCOME

  PageEx custom
    PageCallbacks ToolZenInstallLocationPageCreate ToolZenInstallLocationPageLeave
  PageExEnd
!macroend

!macro customFinishPage
  !ifndef MUI_FINISHPAGE_TITLE
    !define MUI_FINISHPAGE_TITLE "ToolZen 已准备就绪"
  !endif
  !ifndef MUI_FINISHPAGE_TEXT
    !define MUI_FINISHPAGE_TEXT "ToolZen 已成功安装到你的电脑。现在可以开始使用。"
  !endif
  !ifndef HIDE_RUN_AFTER_FINISH
    !ifndef MUI_FINISHPAGE_RUN_TEXT
      !define MUI_FINISHPAGE_RUN_TEXT "立即启动 ToolZen"
    !endif
    ; 以当前用户身份启动安装完成后的 ToolZen。
    Function ToolZenStartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "ToolZenStartApp"
  !endif
  !insertmacro MUI_PAGE_FINISH
!macroend

!ifndef BUILD_UNINSTALLER
; 创建带品牌说明和目录输入框的安装位置页。
Function ToolZenInstallLocationPageCreate
  ; 页面根容器句柄。
  nsDialogs::Create 1018
  Pop $ToolZenInstallLocationPage
  ${If} $ToolZenInstallLocationPage == error
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "选择安装位置" "为 ToolZen 选择一个安装目录"

  ; 品牌强调色竖线句柄。
  ${NSD_CreateLabel} 2u 8u 3u 48u ""
  Pop $0
  SetCtlColors $0 0x2288EA 0x2288EA

  ; 页面主标题句柄。
  ${NSD_CreateLabel} 8u 8u 90% 18u "安装 ToolZen"
  Pop $0
  ; 页面主标题字体。
  CreateFont $ToolZenInstallLocationFont "Microsoft YaHei UI" 12 700
  SendMessage $0 ${WM_SETFONT} $ToolZenInstallLocationFont 0
  ; 页面主标题颜色。
  SetCtlColors $0 0x12304E transparent

  ; 页面说明文本句柄。
  ${NSD_CreateLabel} 8u 31u 90% 14u "选择一个目录安装 ToolZen。"
  Pop $0
  ; 页面说明文本字体。
  CreateFont $ToolZenInstallBodyFont "Microsoft YaHei UI" 9 400
  SendMessage $0 ${WM_SETFONT} $ToolZenInstallBodyFont 0
  SetCtlColors $0 0x526F8B transparent

  ; 页面补充说明文本句柄。
  ${NSD_CreateLabel} 8u 47u 90% 14u "建议保留默认位置，便于后续更新和快捷方式管理。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $ToolZenInstallBodyFont 0
  SetCtlColors $0 0x526F8B transparent

  ; 安装目录分组框句柄。
  ${NSD_CreateGroupBox} 8u 70u 90% 38u "安装目录"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $ToolZenInstallBodyFont 0
  SetCtlColors $0 0x12304E transparent

  ; 安装目录输入框句柄。
  ${If} $INSTDIR == ""
    StrCpy $INSTDIR "$PROGRAMFILES\ToolZen"
  ${EndIf}
  ${NSD_CreateText} 15u 84u 66% 12u "$INSTDIR"
  Pop $ToolZenInstallLocationInput
  SendMessage $ToolZenInstallLocationInput ${WM_SETFONT} $ToolZenInstallBodyFont 0

  ; 安装目录浏览按钮句柄。
  ${NSD_CreateButton} 72% 81u 18% 18u "浏览..."
  Pop $ToolZenInstallLocationBrowse
  SendMessage $ToolZenInstallLocationBrowse ${WM_SETFONT} $ToolZenInstallBodyFont 0
  ${NSD_OnClick} $ToolZenInstallLocationBrowse ToolZenBrowseInstallDirectory

  ; 页面底部提示句柄。
  ${NSD_CreateLabel} 8u 113u 90% 13u "安装程序会创建桌面和开始菜单快捷方式。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $ToolZenInstallBodyFont 0
  SetCtlColors $0 0x526F8B transparent

  ; 页面数据保留提示句柄。
  ${NSD_CreateLabel} 8u 128u 90% 13u "卸载时会保留个人数据。"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $ToolZenInstallBodyFont 0
  SetCtlColors $0 0x526F8B transparent

  nsDialogs::Show
FunctionEnd

; 打开目录选择器并回填用户选择的路径。
Function ToolZenBrowseInstallDirectory
  nsDialogs::SelectFolderDialog "选择 ToolZen 安装目录" "$INSTDIR"
  Pop $0
  ${If} $0 != error
    ${NSD_SetText} $ToolZenInstallLocationInput $0
  ${EndIf}
FunctionEnd

; 校验自定义安装目录并同步给 NSIS 安装流程。
Function ToolZenInstallLocationPageLeave
  ${NSD_GetText} $ToolZenInstallLocationInput $ToolZenInstallLocationValue
  ${If} $ToolZenInstallLocationValue == ""
    MessageBox MB_ICONEXCLAMATION "请选择 ToolZen 的安装目录。"
    Abort
  ${EndIf}
  StrCpy $INSTDIR $ToolZenInstallLocationValue
FunctionEnd
!endif
