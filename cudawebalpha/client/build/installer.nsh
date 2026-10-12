; cudaweb NSIS customisation.
;
; No GPU detection here, on purpose.
; -------------------------------------------------------------------------
; This used to probe nvidia-smi in customInit and prompt when it found
; nothing. Two problems:
;
;   1. It was wrong. makensis emits a 32-bit installer stub, and on 64-bit
;      Windows the File System Redirector rewrites $SYSDIR from System32 to
;      SysWOW64 for 32-bit processes. nvidia-smi.exe lives only in System32,
;      so the check reported "no NVIDIA driver" on every 64-bit machine -
;      including ones with a perfectly good GPU.
;
;   2. Even correct, it asked the wrong question at the wrong time. Install
;      time is too early: nothing GPU-dependent happens until first run, when
;      the app builds its Python environment. That is where the check belongs,
;      and it lives there now - electron/modules/cuda-check.js, surfaced from
;      electron/main.js once the window is up.
;
; Anything added back here must account for WOW64 redirection: use
; $WINDIR\Sysnative, or disable redirection around the call.

!include "LogicLib.nsh"
!include "FileFunc.nsh"

; ${GetParent}
!insertmacro GetParent

; Declared only for the installer pass.
;
; electron-builder compiles this script twice: once for the installer and
; once for the uninstaller, the latter with -DBUILD_UNINSTALLER. customInit
; is not expanded in the uninstaller pass, so an unguarded declaration is
; "not referenced or never set" there - NSIS warning 6001, which
; electron-builder promotes to an error. The build then fails at the very
; last step, after packaging and compressing everything, with no installer
; produced at all.
!ifndef BUILD_UNINSTALLER
  Var PreviousUninstallString
!endif

; When cudaweb is already installed, ask what the user actually came to do
; instead of silently reinstalling over the top.
;
; This replaces the separate cudaweb-uninstall.exe that used to be copied next
; to the installer: one executable now does both jobs, so there is no second
; file to keep in sync or to leave orphaned after an uninstall.
;
; The real uninstaller still lives in $INSTDIR - we simply invoke it. NSIS
; uninstallers refuse to run from a copied path unless passed _?=, so calling
; the genuine one is both simpler and more reliable than duplicating it.
!macro customInit
  ; GPU capability is deliberately NOT checked here - that happens at first
  ; run, see the note at the top of this file.

  StrCpy $PreviousUninstallString ""

  ; perMachine is false, so the registration lives under HKCU. Fall back to
  ; HKLM in case an older build installed per-machine.
  ReadRegStr $PreviousUninstallString HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  ${If} $PreviousUninstallString == ""
    ReadRegStr $PreviousUninstallString HKLM "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  ${EndIf}

  ${If} $PreviousUninstallString != ""
    MessageBox MB_YESNOCANCEL|MB_ICONQUESTION \
"cudaweb is already installed on this machine.$\r$\n$\r$\n\
What would you like to do?$\r$\n$\r$\n\
Yes     -  Install / repair cudaweb$\r$\n\
No      -  Uninstall cudaweb$\r$\n\
Cancel  -  Do nothing and exit" \
      /SD IDYES IDYES cudawebDoInstall IDNO cudawebDoUninstall
    Abort

    cudawebDoUninstall:
      ; The registry stores UninstallString QUOTED, e.g.
      ;   "C:\...\Programs\cudaweb\Uninstall cudaweb.exe"
      ; ${GetParent} is pure string manipulation and does not strip quotes, so
      ; the parent came back with a leading double quote still attached and
      ; _?= received a directory that does not exist. The uninstaller then
      ; either refused to run, or ran detached and removed nothing while the
      ; installer cheerfully reported success. Strip the quotes first.
      StrCpy $1 $PreviousUninstallString 1
      ${If} $1 == '"'
        StrLen $2 $PreviousUninstallString
        IntOp $2 $2 - 2
        StrCpy $PreviousUninstallString $PreviousUninstallString $2 1
      ${EndIf}

      ; _?= keeps the uninstaller synchronous so we can wait for it; without it
      ; the uninstaller copies itself to %TEMP% and returns immediately. It
      ; also requires an UNQUOTED directory, which is why $0 is bare below.
      ${GetParent} $PreviousUninstallString $0
      ExecWait '"$PreviousUninstallString" _?=$0'
      Abort

    cudawebDoInstall:
  ${EndIf}
!macroend

!macro customInstall
  ; Ports other machines must reach.
  ;
  ; profile=any, not profile=private. Windows classifies most Wi-Fi as Public
  ; unless the user opts into discovery, and a private-only rule silently does
  ; nothing there - which is why members saw "fetch failed" against a perfectly
  ; correct coordinator address.
  ;
  ; remoteip is LocalSubnet AND the carrier-grade NAT range 100.64.0.0/10.
  ; LocalSubnet alone keeps exposure to machines on the same network, which is
  ; right for a LAN cluster and wrong for the case this product documents as
  ; the way to span sites: Tailscale and WireGuard hand each machine a 100.x
  ; address on an interface whose local subnet is a single /32, so every
  ; overlay peer sits outside LocalSubnet and has its connection refused. The
  ; machine is pingable, the address is correct, and the port is simply shut -
  ; which reads as the app being broken rather than as a firewall scope.
  ;
  ; That range is not routable from the internet; it only carries traffic from
  ; peers already inside the overlay, which is the trust boundary the overlay
  ; itself establishes.
  ;
  ; These may fail: the installer is perMachine:false and therefore unelevated,
  ; while adding a rule needs administrator. The app retries at startup and can
  ; prompt for elevation, so a failure here is not fatal.
  ; Ports the node uses on the private network. These match
  ; cudawebDC/src/cudawebdc/constants.py and the Debian postinst, so a Windows
  ; node and a Linux node can reach each other once both are approved.
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="cudaweb coordinator (31330)" dir=in action=allow protocol=TCP localport=31330 profile=any remoteip=LocalSubnet,100.64.0.0/10'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="cudaweb gateway (31331)" dir=in action=allow protocol=TCP localport=31331 profile=any remoteip=LocalSubnet,100.64.0.0/10'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="cudaweb data plane (31332)" dir=in action=allow protocol=TCP localport=31332 profile=any remoteip=LocalSubnet,100.64.0.0/10'

  ; The port peers actually connect to.
  ;
  ; The app's own HTTP server serves /api/files/peer and /api/messages/inbound,
  ; and it listens on 1717 - not on any of the three ports above. Without this
  ; rule the firewall refuses every inbound peer request, so document transfer
  ; failed even between two machines that could see each other perfectly well.
  ;
  ; This is also the port a distributed model's activations arrive on: the
  ; block server binds loopback and the app proxies to it, so a node whose 1717
  ; is closed shows as online, accepts a share of the layers, and then cannot
  ; be reached for a single token.
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="cudaweb peer data plane (1717)" dir=in action=allow protocol=TCP localport=1717 profile=any remoteip=LocalSubnet,100.64.0.0/10'

  ; Desktop icon, created unconditionally.
  ;
  ; electron-builder's own addDesktopLink honours $keepShortcuts and skips
  ; creation on a reinstall, so a machine that has installed cudaweb before can
  ; end up with no desktop icon. nsis.createDesktopShortcut is set to "always",
  ; and this is the belt-and-braces: $DESKTOP is the current user's desktop,
  ; which matches perMachine:false.
  CreateShortCut "$DESKTOP\cudaweb.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  DetailPrint "Created desktop shortcut: $DESKTOP\cudaweb.lnk"

  ; Drop a launcher shortcut beside the installer itself.
  ;
  ; $EXEDIR is the folder the user ran cudawebinstall.exe from, which is where
  ; they are already looking. The Start Menu and desktop shortcuts still get
  ; created by electron-builder; this is an extra one for convenience during
  ; testing, when the installer and the app tend to live side by side.
  ; APP_EXECUTABLE_FILENAME, not PRODUCT_FILENAME: electron-builder defines
  ; the latter WITHOUT the .exe suffix (common.nsh derives the former as
  ; "${PRODUCT_FILENAME}.exe"), so using it here yields a dead shortcut.
  CreateShortCut "$EXEDIR\cudaweb.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  DetailPrint "Created launcher: $EXEDIR\cudaweb.lnk"

!macroend

!macro customUnInstall
  ; An UPGRADE runs the old version's uninstaller too (electron-builder passes
  ; --updated). Everything below is for a real uninstall only: run on every
  ; upgrade it deleted the multi-gigabyte Python runtime - so the first launch
  ; of each new version re-downloaded it - plus the firewall rules and the
  ; desktop shortcut the new version had just been installed beside.
  ${ifNot} ${isUpdated}
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="cudaweb coordinator (31330)"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="cudaweb gateway (31331)"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="cudaweb data plane (31332)"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="cudaweb peer data plane (1717)"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="cudawebDC coordinator 31330"'

  DeleteRegKey HKCU "Software\cudaweb"
  Delete "$DESKTOP\cudaweb.lnk"
  ; $EXEDIR during an uninstall is $INSTDIR, not the folder the installer was
  ; run from, so the old line here never matched the shortcut it meant to
  ; remove. Delete both: the one beside the app, and the one on the desktop.
  Delete "$INSTDIR\cudaweb.lnk"

  ; The bundled Python environment - several gigabytes, rebuilt from scratch on
  ; the next install. Leaving it behind was most of what made an uninstall look
  ; like it had not worked: the app was gone, the disk space was not.
  RMDir /r "$APPDATA\cudaweb\runtime"
  RMDir "$APPDATA\cudaweb"

  ; Deliberately NOT removed: the document store under Local\cudaweb.
  ; Organization documents and chat attachments live on this machine and are
  ; served peer to peer, so for anything nobody else has fetched, that
  ; directory holds the ONLY copy. Uninstalling an app should not destroy the
  ; user's data; anyone who wants it gone can delete it deliberately.
  ${endIf}
!macroend
