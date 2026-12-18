; LabSync LAN — Single Unified Windows 10/11 Installer (Inno Setup)
; Installs TWO separate, lightweight Desktop apps + Auto-Start Background Agent + Auto Wi-Fi Service:
;   1) 'LabSync App'    -> Standalone app window for students/users (auto-connects to active LAN server, no browser needed)
;   2) 'LabSync Server' -> Starts the LAN Server on any PC (blocks duplicate servers automatically)
;   3) 'LabSync Agent'  -> Runs silently on Windows login, auto-connects & shows clickable Admin notifications

#define MyAppName "LabSync LAN"
#define MyAppVersion "1.1.0"
#define MyAppPublisher "Manas Shukla"

[Setup]
AppId={{8D4F6C2B-31A9-4E81-A7F5-9B2D1E5540A1}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
VersionInfoVersion=1.1.0.0
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription=LabSync LAN — Local Network File Share, Chat, Screen Share & Lab Control
VersionInfoProductName={#MyAppName}
DefaultDirName={autopf}\LabSync LAN
DefaultGroupName=LabSync LAN
DisableProgramGroupPage=yes
OutputDir=..\dist-installer
OutputBaseFilename=LabSync-Setup-Windows
SetupIconFile=labsync.ico
UninstallDisplayIcon={app}\LabSyncClientApp.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create Desktop shortcuts for LabSync App and LabSync Server"; GroupDescription: "Additional icons:"

[Files]
Source: "..\dist-win\LabSyncAgent.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist-win\LabSyncClientApp.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist-win\LabSyncServer.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist-win\LabSyncServerLauncher.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "labsync.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\LabSync LAN\LabSync App"; Filename: "{app}\LabSyncClientApp.exe"; IconFilename: "{app}\labsync.ico"
Name: "{autoprograms}\LabSync LAN\LabSync Server"; Filename: "{app}\LabSyncServerLauncher.exe"; IconFilename: "{app}\labsync.ico"
Name: "{autodesktop}\LabSync App"; Filename: "{app}\LabSyncClientApp.exe"; IconFilename: "{app}\labsync.ico"; Tasks: desktopicon
Name: "{autodesktop}\LabSync Server"; Filename: "{app}\LabSyncServerLauncher.exe"; IconFilename: "{app}\labsync.ico"; Tasks: desktopicon
Name: "{commonstartup}\LabSync Agent"; Filename: "{app}\LabSyncAgent.exe"; IconFilename: "{app}\labsync.ico"

[Run]
; Ensure Windows Wi-Fi AutoConfig service starts automatically on every boot
Filename: "sc"; Parameters: "config WlanSvc start= auto"; Flags: runhidden
Filename: "net"; Parameters: "start WlanSvc"; Flags: runhidden
; Allow LabSync LAN ports through Windows Firewall automatically
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""LabSync LAN HTTP"" dir=in action=allow protocol=TCP localport=3000"; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""LabSync LAN HTTPS"" dir=in action=allow protocol=TCP localport=3443"; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""LabSync LAN Auto-Discovery"" dir=in action=allow protocol=UDP localport=41234"; Flags: runhidden
; Start Lab PC Agent immediately after install
Filename: "{app}\LabSyncAgent.exe"; Description: "Start LabSync Agent in background now"; Flags: nowait postinstall runasoriginaluser
Filename: "{app}\LabSyncClientApp.exe"; Description: "Open LabSync App now"; Flags: nowait postinstall unchecked runasoriginaluser

[UninstallRun]
Filename: "taskkill"; Parameters: "/F /IM LabSyncAgent.exe"; Flags: runhidden; RunOnceId: "KillAgent"
Filename: "taskkill"; Parameters: "/F /IM LabSyncClientApp.exe"; Flags: runhidden; RunOnceId: "KillClientApp"
Filename: "taskkill"; Parameters: "/F /IM LabSyncServer.exe"; Flags: runhidden; RunOnceId: "KillServer"
Filename: "taskkill"; Parameters: "/F /IM LabSyncServerLauncher.exe"; Flags: runhidden; RunOnceId: "KillLauncher"

[Code]
var
  ConfigPage: TInputQueryWizardPage;

procedure InitializeWizard;
begin
  ConfigPage := CreateInputQueryPage(
    wpSelectDir,
    'Institute Lab Pairing Key',
    'Use the SAME Lab Key on all PCs in your institute so they auto-connect securely.',
    'This single installer adds BOTH "LabSync App" (for daily sharing/chat without opening a browser) and "LabSync Server" (for hosting on any PC).'
  );
  ConfigPage.Add('Institute Lab Key (keep same on all PCs):', False);
  ConfigPage.Add('Emergency Local Unlock PIN (for Screen Lock):', False);
  ConfigPage.Values[0] := 'ManasLab-2026-Key';
  ConfigPage.Values[1] := '246810';
end;

function EscapeJson(const S: string): string;
begin
  Result := S;
  StringChangeEx(Result, '\', '\\', True);
  StringChangeEx(Result, '"', '\"', True);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  CfgDir, CfgFile, LabKey, UnlockPin, JsonText: string;
begin
  if CurStep = ssPostInstall then
  begin
    LabKey := Trim(ConfigPage.Values[0]);
    if LabKey = '' then LabKey := 'ManasLab-2026-Key';
    UnlockPin := Trim(ConfigPage.Values[1]);
    if UnlockPin = '' then UnlockPin := '246810';

    CfgDir := ExpandConstant('{commonappdata}\LabSyncLAN');
    ForceDirectories(CfgDir);
    CfgFile := CfgDir + '\config.json';

    JsonText :=
      '{' + #13#10 +
      '  "server_url": "auto",' + #13#10 +
      '  "agent_secret": "' + EscapeJson(LabKey) + '",' + #13#10 +
      '  "pc_name": "",' + #13#10 +
      '  "verify_ssl": false,' + #13#10 +
      '  "emergency_unlock_pin": "' + EscapeJson(UnlockPin) + '",' + #13#10 +
      '  "thumbnail_interval_sec": 4' + #13#10 +
      '}' + #13#10;

    SaveStringToFile(CfgFile, JsonText, False);
  end;
end;
