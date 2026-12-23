; 叙光 NARRALUME 主控一键安装（Inno Setup）。后台常驻用 WinSW，任务调度用 Temporal 官方服务端。
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif

[Setup]
AppId={{8D4F7A21-6E3B-4B9E-A123-90C5E1F8A001}
AppName=叙光 NARRALUME
AppVersion={#MyAppVersion}
AppPublisher=NARRALUME STUDIO
DefaultDirName={autopf}\Narralume\Controller
DefaultGroupName=叙光 NARRALUME
DisableProgramGroupPage=yes
OutputDir=..\Releases
OutputBaseFilename=Narralume-Controller-Setup-{#MyAppVersion}
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "chs"; MessagesFile: "..\runtime\innolang\ChineseSimplified.isl"

[Dirs]
Name: "{commonappdata}\Narralume\data"; Permissions: users-modify
Name: "{commonappdata}\Narralume\data\canvas"; Permissions: users-modify
Name: "{commonappdata}\Narralume\data\flows"
Name: "{commonappdata}\Narralume\data\inbox"; Permissions: users-modify
Name: "{commonappdata}\Narralume\postgres"; Permissions: networkservice-full users-modify
Name: "{commonappdata}\Narralume\logs"; Permissions: users-modify

[Files]
Source: "..\services\controller\dist\NarralumeController\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\services\worker\dist\NarralumeWorker\*"; DestDir: "{app}\worker"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\shotcut\Shotcut\*"; DestDir: "{app}\shotcut"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\temporal\temporal-server.exe"; DestDir: "{app}\temporal"; Flags: ignoreversion
Source: "..\runtime\temporal\temporal-sql-tool.exe"; DestDir: "{app}\temporal"; Flags: ignoreversion
Source: "..\runtime\postgres\pgsql\bin\*"; DestDir: "{app}\postgres\bin"; Excludes: "stackbuilder.exe,wx*.dll,*.lib"; Flags: ignoreversion
Source: "..\runtime\postgres\pgsql\lib\*"; DestDir: "{app}\postgres\lib"; Excludes: "*.lib"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\postgres\pgsql\share\*"; DestDir: "{app}\postgres\share"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\postgres\pgsql\server_license.txt"; DestDir: "{app}\postgres"; Flags: ignoreversion
Source: "..\runtime\restic\restic_0.20.0_windows_amd64.exe"; DestDir: "{app}\restic"; DestName: "restic.exe"; Flags: ignoreversion
Source: "..\config\temporal-server.yaml"; DestDir: "{app}\config"; Flags: ignoreversion
Source: "..\config\temporal-dynamic.yaml"; DestDir: "{app}\config"; Flags: ignoreversion
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-temporal.exe"; Flags: ignoreversion
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-worker.exe"; Flags: ignoreversion
Source: "..\vendor\toonflow\build\*"; DestDir: "{app}\canvas\build"; Excludes: "multiTenant,multiTenantDev"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\bun\bun-windows-x64\bun.exe"; DestDir: "{app}\canvas"; Flags: ignoreversion
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-canvas.exe"; Flags: ignoreversion
Source: "..\apps\hypit\*"; DestDir: "{app}\hypit"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\node\node-v24.22.1-win-x64\node.exe"; DestDir: "{app}\node"; Flags: ignoreversion
Source: "..\apps\flows\nodes\*"; DestDir: "{app}\flows\nodes"; Flags: ignoreversion
Source: "..\runtime\flows\flows.7z"; DestDir: "{app}\flows"; Flags: ignoreversion
Source: "..\runtime\sevenzip\7zr.exe"; DestDir: "{app}\flows"; Flags: ignoreversion
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-flows.exe"; Flags: ignoreversion
Source: "services\narralume-flows.xml"; DestDir: "{app}\services"; Flags: ignoreversion
Source: "services\narralume-canvas.xml"; DestDir: "{app}\services"; Flags: ignoreversion
Source: "services\narralume-temporal.xml"; DestDir: "{app}\services"; Flags: ignoreversion
Source: "services\narralume-worker.xml"; DestDir: "{app}\services"; Flags: ignoreversion

[INI]
Filename: "{app}\叙光.url"; Section: "InternetShortcut"; Key: "URL"; String: "http://127.0.0.1:8000"

[Icons]
Name: "{group}\叙光 NARRALUME"; Filename: "{app}\叙光.url"; IconFilename: "{app}\NarralumeController.exe"
Name: "{autodesktop}\叙光 NARRALUME"; Filename: "{app}\叙光.url"; IconFilename: "{app}\NarralumeController.exe"

; 主控用当前用户身份运行，才能用到用户自己登录的 AI 订阅客户端
Name: "{autostartup}\叙光 NARRALUME"; Filename: "{app}\NarralumeController.exe"; Parameters: "--no-browser"

[Run]
; 只对局域网放行：8000 是叙光，17233 是给算力机派活的调度
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Narralume"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Narralume"" dir=in action=allow protocol=TCP localport=8000,17233 remoteip=localsubnet"; Flags: runhidden
Filename: "{app}\NarralumeController.exe"; Parameters: "--database install"; Flags: runhidden; StatusMsg: "正在准备数据库…"
Filename: "{app}\services\narralume-temporal.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\services\narralume-worker.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\services\narralume-canvas.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\flows\7zr.exe"; Parameters: "x -y -bd -o""{app}\flows"" ""{app}\flows\flows.7z"""; Flags: runhidden; StatusMsg: "正在放好工作流…"
Filename: "{app}\services\narralume-flows.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\services\narralume-temporal.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动任务调度…"
Filename: "{app}\services\narralume-worker.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动本机执行…"
Filename: "{app}\services\narralume-canvas.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动画布…"
Filename: "{app}\services\narralume-flows.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动工作流…"
Filename: "{app}\NarralumeController.exe"; Parameters: "--no-browser"; Flags: nowait runasoriginaluser; StatusMsg: "正在启动叙光…"
Filename: "http://127.0.0.1:8000"; Description: "打开叙光"; Flags: shellexec postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Narralume"""; Flags: runhidden; RunOnceId: "Firewall"
Filename: "{sys}\taskkill.exe"; Parameters: "/f /im NarralumeController.exe"; Flags: runhidden; RunOnceId: "StopController"
Filename: "{app}\services\narralume-worker.exe"; Parameters: "stop --no-elevate"; Flags: runhidden; RunOnceId: "StopWorker"
Filename: "{app}\services\narralume-canvas.exe"; Parameters: "stop --no-elevate"; Flags: runhidden; RunOnceId: "StopCanvas"
Filename: "{app}\services\narralume-flows.exe"; Parameters: "stop --no-elevate"; Flags: runhidden; RunOnceId: "StopFlows"
Filename: "{app}\services\narralume-temporal.exe"; Parameters: "stop --no-elevate"; Flags: runhidden; RunOnceId: "StopTemporal"
Filename: "{app}\services\narralume-worker.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "RemoveWorker"
Filename: "{app}\services\narralume-canvas.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "RemoveCanvas"
Filename: "{app}\services\narralume-flows.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "RemoveFlows"
Filename: "{app}\services\narralume-temporal.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "RemoveTemporal"
Filename: "{app}\NarralumeController.exe"; Parameters: "--database uninstall"; Flags: runhidden; RunOnceId: "RemoveDatabase"

[UninstallDelete]
Type: files; Name: "{app}\叙光.url"
Type: filesandordirs; Name: "{app}\flows"

[Code]
// 升级时先停掉旧服务，文件才能替换；项目和素材在 ProgramData，不受影响
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{app}\services\narralume-flows.exe'), 'stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  DelTree(ExpandConstant('{app}\flows\node_modules'), True, True, True);
  Exec(ExpandConstant('{app}\services\narralume-canvas.exe'), 'stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{app}\services\narralume-worker.exe'), 'stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/f /im NarralumeController.exe', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{app}\services\narralume-temporal.exe'), 'stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\net.exe'), 'stop NarralumeDatabase', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;
