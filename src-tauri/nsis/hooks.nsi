; ---------------------------------------------------------------------------
; Хук установщика ALL-DOWNLOAD: тёмная тема окна установки.
;
; Подключается рано (см. installer.nsi сразу после TAURIDIR), поэтому для
; переменных, которые MUI2 уже инициализировал при !include MUI2.nsh
; (MUI_DEFAULT), сначала выполняется !undef, иначе !define вызовет ошибку
; компиляции. Страницы лицензии намеренно не перекрашиваем: текст лицензии
; рисуется системным чёрным цветом и на тёмном фоне стал бы нечитаемым.
; ---------------------------------------------------------------------------

; Заголовок, страницы «Добро пожаловать» и «Готово», обход uninstaller'а.
!ifdef MUI_BGCOLOR
  !undef MUI_BGCOLOR
!endif
!define MUI_BGCOLOR "1E1E1E"

!ifdef MUI_TEXTCOLOR
  !undef MUI_TEXTCOLOR
!endif
!define MUI_TEXTCOLOR "FFFFFF"

; Журнал установки (страница прогресса): белый текст на тёмном фоне.
!ifdef MUI_INSTFILESPAGE_COLORS
  !undef MUI_INSTFILESPAGE_COLORS
!endif
!define MUI_INSTFILESPAGE_COLORS "FFFFFF 1E1E1E"

; Ссылка «Запустить приложение» на финальной странице.
!ifdef MUI_FINISHPAGE_LINK_COLOR
  !undef MUI_FINISHPAGE_LINK_COLOR
!endif
!define MUI_FINISHPAGE_LINK_COLOR "4CC2FF"

; Поля ввода путей (папка установки, меню «Пуск»).
!define MUI_DIRECTORYPAGE_BGCOLOR "252526"
!define MUI_DIRECTORYPAGE_TEXTCOLOR "FFFFFF"
!define MUI_STARTMENUPAGE_BGCOLOR "252526"
!define MUI_STARTMENUPAGE_TEXTCOLOR "FFFFFF"
