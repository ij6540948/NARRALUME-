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
Source: "..\runtime\winsw\WinSW-x64.exe"; DestDir: "{app}\services"; DestName: "narralume-gpu.exe"; Flags: ignoreversion
Source: "services\narralume-gpu.xml"; DestDir: "{app}\services"; Flags: ignoreversion; AfterInstall: FillService

[Run]
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "install"; Flags: runhidden
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "start"; Flags: runhidden; StatusMsg: "正在接到主控…"

[UninstallRun]
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "stop --no-elevate"; Flags: runhidden; RunOnceId: "StopGpu"
Filename: "{app}\services\narralume-gpu.exe"; Parameters: "uninstall"; Flags: runhidden; RunOnceId: "RemoveGpu"

[Code]
var
  Link: TInputQueryWizardPage;
  Store: TInputDirWizardPage;

procedure InitializeWizard;
begin
  Link := CreateInputQueryPage(wpWelcome, '接到哪台主控', '在主控电脑上打开叙光，进“设置”里的“电脑和显卡”，就能看到配对码。', '');
  Link.Add('主控地址（主控电脑的局域网地址，例如 http://192.168.1.10:8000）：', False);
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

// 当场试一下能不能连上主控，免得装完才发现地址写错
function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID <> Link.ID then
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

// 升级时先停掉旧服务，文件才能替换；引擎和模型在另外的文件夹，不受影响
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Exec(ExpandConstant('{app}\services\narralume-gpu.exe'), 'stop', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;
