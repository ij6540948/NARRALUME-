; 叙光 算力机一键安装（Inno Setup）。填主控地址和配对码，装完常驻后台，开机自己接上主控。
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif

[Setup]
AppId={{8D4F7A21-6E3B-4B9E-A123-90C5E1F8A002}
AppName=叙光 算力机
AppVersion={#MyAppVersion}
AppPublisher=NARRALUME STUDIO
DefaultDirName={autopf}\Narralume\Worker
DefaultGroupName=叙光 NARRALUME
DisableProgramGroupPage=yes
OutputDir=..\Releases
OutputBaseFilename=Narralume-Worker-Setup-{#MyAppVersion}
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "chs"; MessagesFile: "..\runtime\innolang\ChineseSimplified.isl"

[Tasks]
Name: "engines"; Description: "装好后自动下载并装上本地视频引擎（只有带英伟达显卡的电脑需要，要联网，占地方较大）"

[Dirs]
Name: "{commonappdata}\Narralume\logs"; Permissions: users-modify

[Files]
Source: "..\services\worker\dist\NarralumeWorker\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\shotcut\Shotcut\*"; DestDir: "{app}\shotcut"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\llama\*"; DestDir: "{app}\llama"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\sdcpp\*"; DestDir: "{app}\sdcpp"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\video2x\*"; DestDir: "{app}\video2x"; Excludes: "*.lib,include,cmake,pkgconfig"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\runtime\aria2\*"; DestDir: "{app}\aria2"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist
Source: "..\runtime\iperf3\*"; DestDir: "{app}\iperf3"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist
Source: "..\runtime\rclone\*"; DestDir: "{app}\rclone"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist
Source: "..\runtime\librehardwaremonitor\*"; DestDir: "{app}\librehardwaremonitor"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-gpu.exe"; Flags: ignoreversion
Source: "services\narralume-gpu.xml"; DestDir: "{app}\services"; Flags: ignoreversion; AfterInstall: FillService

[INI]
Filename: "{app}\version-manifest.ini"; Section: "Release"; Key: "Version"; String: "{#MyAppVersion}"

[Run]
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在接到主控…"

[UninstallRun]
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "stop --no-elevate"; Flags: runhidden; RunOnceId: "StopGpu"
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "RemoveGpu"

[UninstallDelete]
; 非破坏卸载铁律（A24-13）：仅清理版本清单，严禁删除用户引擎目录、模型权重缓存（{commonappdata}\Narralume\engines）与任何用户工程/AssetVault 数据。
Type: files; Name: "{app}\version-manifest.ini"

[Code]
var
  ConsentPage: TInputOptionWizardPage;
  Link: TInputQueryWizardPage;
  Store: TInputDirWizardPage;

procedure InitializeWizard;
begin
  ConsentPage := CreateInputOptionPage(
    wpWelcome,
    '节点角色与隐私确认',
    '本机将作为叙光局域网算力节点运行，仅接受已配对主控的任务指令。',
    '配对完成后令牌将存入 Windows 系统凭据库，不再在配置文件保留明文配对码。',
    False,
    False
  );
  ConsentPage.Add('我已知晓并同意将本机接入叙光局域网集群');
  ConsentPage.Values[0] := False;

  Link := CreateInputQueryPage(ConsentPage.ID, '接到哪台主控', '在主控电脑上打开叙光，进“设置”里的“电脑和显卡”，就能看到配对码。', '');
  Link.Add('主控地址（主控电脑的局域网地址，留空将在局域网自动发现）：', False);
  Link.Add('配对码：', False);
  Link.Values[0] := GetPreviousData('Controller', ExpandConstant('{param:CONTROLLER|http://}'));
  Link.Values[1] := ExpandConstant('{param:CODE|}');
  if ExpandConstant('{param:CONTROLLER|}') <> '' then
    Link.Values[0] := ExpandConstant('{param:CONTROLLER}');
  Store := CreateInputDirPage(wpSelectTasks, '视频引擎和模型放在哪', '模型很大，选剩余空间最多的硬盘。', '引擎、模型和下载缓存都放在这个文件夹里：', False, '');
  Store.Add('');
  Store.Values[0] := GetPreviousData('Engines', ExpandConstant('{commonappdata}\Narralume\engines'));
  if ExpandConstant('{param:ENGINES|}') <> '' then
    Store.Values[0] := ExpandConstant('{param:ENGINES}');
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Controller', Link.Values[0]);
  SetPreviousData(PreviousDataKey, 'Engines', Store.Values[0]);
end;

function Address: String;
begin
  Result := RemoveBackslashUnlessRoot(Trim(Link.Values[0]));
  while (Length(Result) > 0) and (Result[Length(Result)] = '/') do
    SetLength(Result, Length(Result) - 1);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if (CurPageID = ConsentPage.ID) and (not WizardSilent) and (not ConsentPage.Values[0]) then
  begin
    MsgBox('请先勾选同意节点隐私与局域网运行说明，再继续安装。', mbInformation, MB_OK);
    Result := False;
    Exit;
  end;
  if CurPageID <> Link.ID then
    Exit;
  if (Address = '') or (Address = 'http:') or (Address = 'https:') then
    Exit;
  try
    DownloadTemporaryFile(Address + '/api/v1/health', 'health.json', '', nil);
  except
    Result := SuppressibleMsgBox('连不上这个主控。请确认主控电脑开着叙光、两台电脑在同一个网络、地址没有写错。' + #13#10#13#10 + '先不管它，继续安装吗？', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDYES) = IDYES;
  end;
end;

procedure FillService;
var
  Raw: AnsiString;
  Text, FileName, Auto: String;
begin
  FileName := ExpandConstant('{app}\services\narralume-gpu.xml');
  LoadStringFromFile(FileName, Raw);
  Text := UTF8Decode(Raw);
  if WizardIsTaskSelected('engines') then Auto := '1' else Auto := '0';
  StringChangeEx(Text, '@主控地址@', Address, True);
  StringChangeEx(Text, '@配对码@', Trim(Link.Values[1]), True);
  StringChangeEx(Text, '@自动装引擎@', Auto, True);
  StringChangeEx(Text, '@引擎目录@', Store.Values[0], True);
  SaveStringToFile(FileName, UTF8Encode(Text), False);
end;

// 升级时先停掉旧服务并保留上一可用版本（Worker.prev）；引擎和模型在另外的文件夹，不受影响
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  AppDir, PrevDir: String;
  Code: Integer;
begin
  Exec(ExpandConstant('{app}\services\narralume-gpu.exe'), 'stop --no-elevate', '', SW_HIDE, ewWaitUntilTerminated, Code);
  AppDir := ExpandConstant('{app}');
  PrevDir := ExpandConstant('{app}\..\Worker.prev');
  if FileExists(AppDir + '\NarralumeWorker.exe') then
  begin
    DelTree(PrevDir, True, True, True);
    ForceDirectories(PrevDir);
    Exec(ExpandConstant('{sys}\robocopy.exe'), '"' + AppDir + '" "' + PrevDir + '" NarralumeWorker.exe version-manifest.ini /R:1 /W:1 /NFL /NDL /NJH /NJS', '', SW_HIDE, ewWaitUntilTerminated, Code);
  end;
  Result := '';
end;

// 卸载默认保留引擎与模型目录；日志清理为可选项（/PURGELOGS=1）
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
    ShouldPurgeLogs := (MsgBox('是否同时清理算力机运行日志？' + #13#10 + '（默认“否”保留日志；您下载的引擎与模型文件夹始终保留。）', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES);
  if ShouldPurgeLogs then
    DelTree(ExpandConstant('{commonappdata}\Narralume\logs'), True, True, True);
end;
