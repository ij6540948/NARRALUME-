; NARRALUME · 叙光 — 算力机 Windows 一键安装脚本 (6x16GB RTX 50系 / RTX 3050 8GB)
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif

[Setup]
AppId={{8D4F7A21-6E3B-4B9E-A123-90C5E1F8A002}
AppName=叙光 NARRALUME 算力机 Worker
AppVersion={#MyAppVersion}
AppPublisher=NARRALUME STUDIO
DefaultDirName=D:\Narralume\Worker
DefaultGroupName=叙光 NARRALUME 算力机
DisableProgramGroupPage=yes
OutputDir=..\Releases\inno
OutputBaseFilename=Narralume-Worker-Setup-{#MyAppVersion}
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式（叙光算力节点）"; GroupDescription: "快捷方式:"

[Files]
Source: "..\services\worker\dist\NarralumeWorker\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\叙光 NARRALUME 算力机"; Filename: "{app}\NarralumeWorker.exe"
Name: "{autodesktop}\叙光算力机 Worker"; Filename: "{app}\NarralumeWorker.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\NarralumeWorker.exe"; Description: "启动显卡识别与主控配对向导"; Flags: nowait postinstall skipifsilent
