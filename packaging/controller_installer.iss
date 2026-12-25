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

[Components]
Name: "core"; Description: "叙光主控与数据库、任务调度（必需）"; Types: full compact custom; Flags: fixed
Name: "worker"; Description: "本机执行服务（合成成片、转码代理、质量检查）"; Types: full compact custom
Name: "canvas"; Description: "分镜画布与三维预演服务（Toonflow）"; Types: full custom
Name: "flows"; Description: "可视化工作流编排服务（n8n）"; Types: full custom

[Dirs]
Name: "{commonappdata}\Narralume\data"; Permissions: users-modify
Name: "{commonappdata}\Narralume\data\canvas"; Permissions: users-modify
Name: "{commonappdata}\Narralume\data\flows"
Name: "{commonappdata}\Narralume\data\inbox"; Permissions: users-modify
Name: "{commonappdata}\Narralume\secrets"; Permissions: admins-full
Name: "{commonappdata}\Narralume\postgres"; Permissions: networkservice-full admins-full
Name: "{commonappdata}\Narralume\logs"; Permissions: users-modify

[Files]
Source: "..\services\controller\dist\NarralumeController\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: core
Source: "..\services\worker\dist\NarralumeWorker\*"; DestDir: "{app}\worker"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: worker
Source: "..\runtime\shotcut\Shotcut\*"; DestDir: "{app}\shotcut"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: core
Source: "..\runtime\temporal\temporal-server.exe"; DestDir: "{app}\temporal"; Flags: ignoreversion; Components: core
Source: "..\runtime\temporal\temporal-sql-tool.exe"; DestDir: "{app}\temporal"; Flags: ignoreversion; Components: core
Source: "..\runtime\postgres\pgsql\bin\*"; DestDir: "{app}\postgres\bin"; Excludes: "stackbuilder.exe,wx*.dll,*.lib"; Flags: ignoreversion; Components: core
Source: "..\runtime\postgres\pgsql\lib\*"; DestDir: "{app}\postgres\lib"; Excludes: "*.lib"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: core
Source: "..\runtime\postgres\pgsql\share\*"; DestDir: "{app}\postgres\share"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: core
Source: "..\runtime\postgres\pgsql\server_license.txt"; DestDir: "{app}\postgres"; Flags: ignoreversion; Components: core
Source: "..\runtime\restic\restic_0.20.0_windows_amd64.exe"; DestDir: "{app}\restic"; DestName: "restic.exe"; Flags: ignoreversion; Components: core
Source: "..\runtime\aria2\*"; DestDir: "{app}\aria2"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist; Components: core
Source: "..\runtime\iperf3\*"; DestDir: "{app}\iperf3"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist; Components: core
Source: "..\runtime\rclone\*"; DestDir: "{app}\rclone"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist; Components: core
Source: "..\runtime\gitleaks\*"; DestDir: "{app}\gitleaks"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist; Components: core
Source: "..\scripts\narralume-ctl.ps1"; DestDir: "{app}\scripts"; Flags: ignoreversion; Components: core
Source: "..\config\temporal-server.yaml"; DestDir: "{app}\config"; Flags: ignoreversion; Components: core
Source: "..\config\temporal-dynamic.yaml"; DestDir: "{app}\config"; Flags: ignoreversion; Components: core
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-temporal.exe"; Flags: ignoreversion; Components: core
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-worker.exe"; Flags: ignoreversion; Components: worker
Source: "..\vendor\toonflow\build\*"; DestDir: "{app}\canvas\build"; Excludes: "multiTenant,multiTenantDev"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: canvas
Source: "..\runtime\bun\bun-windows-x64\bun.exe"; DestDir: "{app}\canvas"; Flags: ignoreversion; Components: canvas
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-canvas.exe"; Flags: ignoreversion; Components: canvas
Source: "..\apps\hypit\*"; DestDir: "{app}\hypit"; Flags: ignoreversion recursesubdirs createallsubdirs; Components: core
Source: "..\runtime\node\node-v24.22.1-win-x64\node.exe"; DestDir: "{app}\node"; Flags: ignoreversion; Components: core
Source: "..\apps\flows\nodes\*"; DestDir: "{app}\flows\nodes"; Flags: ignoreversion; Components: flows
Source: "..\runtime\flows\flows.7z"; DestDir: "{app}\flows"; Flags: ignoreversion; Components: flows
Source: "..\runtime\sevenzip\7zr.exe"; DestDir: "{app}\flows"; Flags: ignoreversion; Components: flows
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-flows.exe"; Flags: ignoreversion; Components: flows
Source: "services\narralume-flows.xml"; DestDir: "{app}\services"; Flags: ignoreversion; Components: flows
Source: "services\narralume-canvas.xml"; DestDir: "{app}\services"; Flags: ignoreversion; Components: canvas
Source: "services\narralume-temporal.xml"; DestDir: "{app}\services"; Flags: ignoreversion; Components: core
Source: "services\narralume-worker.xml"; DestDir: "{app}\services"; Flags: ignoreversion; Components: worker

[INI]
Filename: "{app}\叙光.url"; Section: "InternetShortcut"; Key: "URL"; String: "http://127.0.0.1:8000"
Filename: "{app}\version-manifest.ini"; Section: "Release"; Key: "Version"; String: "{#MyAppVersion}"

[Icons]
Name: "{group}\叙光 NARRALUME"; Filename: "{app}\叙光.url"; IconFilename: "{app}\NarralumeController.exe"
Name: "{group}\启动叙光全部服务"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-ExecutionPolicy Bypass -File ""{app}\scripts\narralume-ctl.ps1"" -Action start"
Name: "{group}\安全停止叙光全部服务"; Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-ExecutionPolicy Bypass -File ""{app}\scripts\narralume-ctl.ps1"" -Action stop"
Name: "{autodesktop}\叙光 NARRALUME"; Filename: "{app}\叙光.url"; IconFilename: "{app}\NarralumeController.exe"

[Run]
; 收紧凭据目录与数据库口令权限，禁止普通用户读取 secrets 与 postgres\key
Filename: "{sys}\icacls.exe"; Parameters: """{commonappdata}\Narralume\secrets"" /inheritance:r /grant:r ""*S-1-5-32-544:(OI)(CI)F"" ""*S-1-5-18:(OI)(CI)F"""; Flags: runhidden
Filename: "{sys}\icacls.exe"; Parameters: """{commonappdata}\Narralume\postgres"" /inheritance:r /grant:r ""*S-1-5-32-544:(OI)(CI)F"" ""*S-1-5-18:(OI)(CI)F"" ""NT AUTHORITY\NetworkService:(OI)(CI)F"""; Flags: runhidden
; 只对局域网放行：8000 是叙光，17233 是给算力机派活的调度
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Narralume"""; Flags: runhidden
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Narralume"" dir=in action=allow protocol=TCP localport=8000,17233 remoteip=localsubnet"; Flags: runhidden
Filename: "{app}\NarralumeController.exe"; Parameters: "--database install"; Flags: runhidden; StatusMsg: "正在准备数据库…"
Filename: "{app}\services\narralume-temporal.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\services\narralume-worker.exe"; Parameters: "install"; Flags: runhidden; Components: worker
Filename: "{app}\services\narralume-canvas.exe"; Parameters: "install"; Flags: runhidden; Components: canvas
Filename: "{app}\flows\7zr.exe"; Parameters: "x -y -bd -o""{app}\flows"" ""{app}\flows\flows.7z"""; Flags: runhidden; StatusMsg: "正在放好工作流…"; Components: flows
Filename: "{app}\services\narralume-flows.exe"; Parameters: "install"; Flags: runhidden; Components: flows
; 使用 Windows 计划任务按当前用户登录自启，兼顾用户级 AI 客户端登录态与崩溃自恢复
Filename: "{sys}\schtasks.exe"; Parameters: "/Create /F /TN ""NarralumeController"" /SC ONLOGON /TR ""\""{app}\NarralumeController.exe\"" --no-browser"" /RL LIMITED"; Flags: runhidden
Filename: "{app}\services\narralume-temporal.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动任务调度…"
Filename: "{app}\services\narralume-worker.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动本机执行…"; Components: worker
Filename: "{app}\services\narralume-canvas.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动画布…"; Components: canvas
Filename: "{app}\services\narralume-flows.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在启动工作流…"; Components: flows
Filename: "{app}\NarralumeController.exe"; Parameters: "--no-browser"; Flags: nowait runasoriginaluser; StatusMsg: "正在启动叙光…"
Filename: "http://127.0.0.1:8000"; Description: "打开叙光"; Flags: shellexec postinstall skipifsilent

[UninstallRun]
Filename: "{sys}\schtasks.exe"; Parameters: "/Delete /F /TN ""NarralumeController"""; Flags: runhidden; RunOnceId: "RemoveStartupTask"
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Narralume"""; Flags: runhidden; RunOnceId: "Firewall"
Filename: "{app}\NarralumeController.exe"; Parameters: "--stop-graceful"; Flags: runhidden; RunOnceId: "GracefulStopController"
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
; 非破坏卸载铁律（A24-13）：仅清理程序快捷方式、版本清单与 n8n 运行时解压文件；
; 严禁删除用户工程数据、AssetVault（{commonappdata}\Narralume\data）、数据库（{commonappdata}\Narralume\postgres）与模型缓存目录。
Type: files; Name: "{app}\叙光.url"
Type: files; Name: "{app}\version-manifest.ini"
Type: filesandordirs; Name: "{app}\flows"

[Code]
var
  ConsentPage: TInputOptionWizardPage;

procedure InitializeWizard;
begin
  ConsentPage := CreateInputOptionPage(
    wpWelcome,
    '使用与数据隐私确认',
    '叙光默认完全在本地与您配置的局域网节点运行。',
    '您的项目、素材、数据库和配对令牌不会自动上传至公网；外部 AI 订阅或平台发布仅在您明确授权并操作后才会发起。请勾选确认后继续：',
    False,
    False
  );
  ConsentPage.Add('我已知晓并同意上述本地运行与隐私说明');
  ConsentPage.Values[0] := False;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = ConsentPage.ID) and (not WizardSilent) and (not ConsentPage.Values[0]) then
  begin
    MsgBox('请先勾选同意本地运行与数据隐私说明，再继续安装。', mbInformation, MB_OK);
    Result := False;
  end;
end;

procedure BackupPreviousVersion;
var
  AppDir, PrevDir: String;
  Code: Integer;
begin
  AppDir := ExpandConstant('{app}');
  PrevDir := ExpandConstant('{app}\..\Controller.prev');
  if FileExists(AppDir + '\NarralumeController.exe') then
  begin
    DelTree(PrevDir, True, True, True);
    ForceDirectories(PrevDir);
    Exec(ExpandConstant('{sys}\robocopy.exe'), '"' + AppDir + '" "' + PrevDir + '" NarralumeController.exe version-manifest.ini /R:1 /W:1 /NFL /NDL /NJH /NJS', '', SW_HIDE, ewWaitUntilTerminated, Code);
    if DirExists(AppDir + '\_internal') then
      Exec(ExpandConstant('{sys}\robocopy.exe'), '"' + AppDir + '\_internal" "' + PrevDir + '\_internal" /E /R:1 /W:1 /NFL /NDL /NJH /NJS', '', SW_HIDE, ewWaitUntilTerminated, Code);
  end;
end;

// 升级时先优雅停机并保留上一可用版本（Controller.prev），失败可回滚；项目与素材在 ProgramData 不受影响
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  if FileExists(ExpandConstant('{app}\NarralumeController.exe')) then
    Exec(ExpandConstant('{app}\NarralumeController.exe'), '--stop-graceful', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{app}\services\narralume-flows.exe'), 'stop --no-elevate', '', SW_HIDE, ewWaitUntilTerminated, Code);
  DelTree(ExpandConstant('{app}\flows\node_modules'), True, True, True);
  Exec(ExpandConstant('{app}\services\narralume-canvas.exe'), 'stop --no-elevate', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{app}\services\narralume-worker.exe'), 'stop --no-elevate', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{app}\services\narralume-temporal.exe'), 'stop --no-elevate', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Exec(ExpandConstant('{sys}\net.exe'), 'stop NarralumeDatabase', '', SW_HIDE, ewWaitUntilTerminated, Code);
  BackupPreviousVersion;
  Result := '';
end;

// 卸载默认保留项目、数据库和模型；清理日志为可选项（静默模式通过 /PURGELOGS=1 控制）
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ShouldPurgeLogs: Boolean;
  PurgeParam: String;
begin
  if CurUninstallStep <> usPostUninstall then
    Exit;
  PurgeParam := ExpandConstant('{param:PURGELOGS|0}');
  if UninstallSilent then
    ShouldPurgeLogs := (PurgeParam = '1')
  else
    ShouldPurgeLogs := (MsgBox('是否同时清理叙光的运行日志文件？' + #13#10 + '（默认“否”保留日志；无论选择哪一项，您的项目、素材、数据库和模型都会完整保留。）', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES);
  if ShouldPurgeLogs then
    DelTree(ExpandConstant('{commonappdata}\Narralume\logs'), True, True, True);
end;
