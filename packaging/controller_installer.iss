; NARRALUME · 叙光 — 主控端 Windows 一键安装脚本 (Inno Setup)
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif

[Setup]
AppId={{8D4F7A21-6E3B-4B9E-A123-90C5E1F8A001}
AppName=叙光 NARRALUME 主控端
AppVersion={#MyAppVersion}
AppPublisher=NARRALUME STUDIO
DefaultDirName=D:\Narralume\Controller
DefaultGroupName=叙光 NARRALUME
DisableProgramGroupPage=yes
OutputDir=..\Releases\inno
OutputBaseFilename=Narralume-Controller-Setup-{#MyAppVersion}
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式（叙光 NARRALUME）"; GroupDescription: "快捷方式:"

[Files]
Source: "..\services\controller\dist\NarralumeController\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\叙光 NARRALUME 主控端"; Filename: "{app}\NarralumeController.exe"
Name: "{autodesktop}\叙光 NARRALUME"; Filename: "{app}\NarralumeController.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\NarralumeController.exe"; Description: "立即启动 叙光 NARRALUME"; Flags: nowait postinstall skipifsilent
