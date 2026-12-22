#Requires -Version 5.1
<##
    fdn-autosync-tray

    轻量单进程 Windows 托盘宿主：
    - 本进程负责托盘、菜单、调度、配置、状态和通知。
    - 每轮同步在本进程的后台 runspace 中执行；Node 只在 Sync 阶段按需启动。
    - 六阶段编排位于 round.ps1；不依赖旧的 Node 常驻协议。

    本文件必须保存为 UTF-8 with BOM，才能被 Windows PowerShell 5.1 正确读取中文。
##>
[CmdletBinding()]
param(
    [switch]$Install,
    [switch]$Uninstall,
    [switch]$NoTray,
    [switch]$VerboseLog,
    [switch]$TestMenu,
    [switch]$FromRestart
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# ----------------------------- 路径与运行时 -----------------------------
$script:LocalDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($script:LocalDir)) {
    $script:LocalDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$script:RepoRoot = (Resolve-Path (Join-Path $script:LocalDir '..\..\..')).Path
$script:ConfigPath = Join-Path $script:LocalDir 'config.json'
$script:StatePath = Join-Path $script:LocalDir 'state.json'
$script:RoundPath = Join-Path $script:LocalDir 'round.ps1'
$script:IconCompose = Join-Path $script:LocalDir 'icon-compose.ps1'
$script:RefreshSessionPath = Join-Path $script:RepoRoot 'scripts\auto-sync\tools\refresh-session.mjs'
$script:LogsDir = Join-Path $script:LocalDir 'logs'
$script:AssetsDir = Join-Path $script:LocalDir 'assets'
$script:CacheDir = Join-Path $script:LocalDir 'cache\icons'
$script:DefaultIconPath = Join-Path $script:AssetsDir 'default.ico'
$script:StartVbsPath = Join-Path $script:LocalDir 'start.vbs'
$script:StartupShortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'fdn-autosync-tray.lnk'
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:AppName = 'fdn-autosync-tray'
$script:VerboseLogging = [bool]$VerboseLog
$script:NoTrayMode = [bool]$NoTray

$script:Config = $null
$script:State = $null
$script:Running = $false
$script:Paused = $false
$script:Locked = $false
$script:NextRunAt = $null
$script:Runspace = $null
$script:WorkerRunspace = $null
$script:RunAsync = $null
$script:RunTimer = $null
$script:ScheduleTimer = $null
$script:NotifyIcon = $null
$script:ContextMenu = $null
$script:CurrentIcon = $null
$script:ExitRequested = $false
$script:RestartRequested = $false
$script:WakeCatchUp = $false
$script:RunNumber = 0
$script:InstanceMutex = $null
$script:InstanceMutexOwned = $false
$script:ToastReady = $null
$script:ToastAppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
$script:PowerModeSubscribed = $false
$script:LastIconCacheKey = ''
$script:LastLogCleanupDate = ''
$script:MenuClickHandler = $null
# 本次托盘进程启动以来的运行统计（菜单「详细状态」里「自此次启动」一行的数据源），
# 只存在于内存，不写 state.json；重启托盘即从零开始。
$script:SessionStats = [pscustomobject]@{ runs = 0; success = 0; 'up-to-date' = 0; 'expected-failure' = 0; failure = 0; 'internal-error' = 0 }

# ----------------------------- 小工具 -----------------------------
function Get-ConfigValue {
    param($Object, [string]$Path, $Default = $null)
    $value = $Object
    foreach ($part in $Path.Split('.')) {
        if ($null -eq $value) { return $Default }
        $property = $value.PSObject.Properties[$part]
        if ($null -eq $property) { return $Default }
        $value = $property.Value
    }
    if ($null -eq $value) { return $Default }
    return $value
}

function Set-ConfigValue {
    param($Object, [string]$Path, $Value)
    $parts = $Path.Split('.')
    $current = $Object
    for ($i = 0; $i -lt $parts.Count - 1; $i++) {
        $property = $current.PSObject.Properties[$parts[$i]]
        if ($null -eq $property -or $null -eq $property.Value) {
            $current | Add-Member -MemberType NoteProperty -Name $parts[$i] -Value ([pscustomobject]@{}) -Force
        }
        $current = $current.($parts[$i])
    }
    $leaf = $parts[-1]
    if ($null -eq $current.PSObject.Properties[$leaf]) {
        $current | Add-Member -MemberType NoteProperty -Name $leaf -Value $Value -Force
    }
    else { $current.($leaf) = $Value }
}

function Merge-ConfigDefaults {
    param($Target, $Defaults)
    $changed = $false
    foreach ($defaultProperty in $Defaults.PSObject.Properties) {
        $existing = $Target.PSObject.Properties[$defaultProperty.Name]
        if ($null -eq $existing) {
            $Target | Add-Member -MemberType NoteProperty -Name $defaultProperty.Name -Value $defaultProperty.Value -Force
            $changed = $true
            continue
        }
        if ($defaultProperty.Value -is [pscustomobject]) {
            if ($null -eq $existing.Value -or -not ($existing.Value -is [pscustomobject])) {
                $Target.($defaultProperty.Name) = $defaultProperty.Value
                $changed = $true
            }
            else { if (Merge-ConfigDefaults $existing.Value $defaultProperty.Value) { $changed = $true } }
        }
        elseif ($null -eq $existing.Value) {
            $Target.($defaultProperty.Name) = $defaultProperty.Value
            $changed = $true
        }
    }
    return $changed
}

function New-DefaultConfig {
    return [pscustomobject]@{
        version = 1
        runtime = [pscustomobject]@{ nodePath = ''; syncTimeoutMinutes = 120; pullTimeoutMinutes = 10; pushTimeoutMinutes = 5 }
        startup = [pscustomobject]@{ enabled = $false; runOnStart = $true }
        scheduler = [pscustomobject]@{ intervalMinutes = 10; catchUpOnWake = $true; expectedFailureRetryMinutes = 3 }
        wifi = [pscustomobject]@{ enabled = $false; ssid = ''; password = ''; useSavedFirst = $true; alwaysConnect = $false; skipOnFailure = $true; profileNameMode = 'random'; profileName = ''; disconnectAfter = $false; disconnectEvenOnFailure = $true; forgetOnDisconnect = $false }
        stages = [pscustomobject]@{
            check = [pscustomobject]@{ enabled = $true; attempts = 3; waitSeconds = 5 }
            pull = [pscustomobject]@{ enabled = $true; strategy = 'rebase' }
            sync = [pscustomobject]@{ enabled = $true; githubAttempts = 2 }
            commit = [pscustomobject]@{ enabled = $true; identityMode = 'gha'; userName = ''; userEmail = '' }
            push = [pscustomobject]@{ enabled = $true; skipIfDirty = $false }
        }
        credentials = [pscustomobject]@{ H1111_SESSION = ''; H1111_USER = ''; H1111_PASSWORD = ''; GH_TOKEN = ''; PUSH_TOKEN = '' }
        notifications = [pscustomobject]@{
            mode = 'standard'
            language = 'zh'
            standard = [pscustomobject]@{ success = $true; 'up-to-date' = $false; 'expected-failure' = $true; failure = $true; 'internal-error' = $true }
            cumulative = [pscustomobject]@{ everyRuns = 7; internalErrorMode = 'always' }
        }
        appearance = [pscustomobject]@{ iconPath = $null }
        logging = [pscustomobject]@{
            retentionDays = 90
            errorCapture = [pscustomobject]@{ enabled = $true; captureExpectedFailure = $true; captureOtherFailures = $true; followRetention = $true }
        }
        security = [pscustomobject]@{ lockPassword = '' }
        session = [pscustomobject]@{ autoUpdateDays = 0 }
    }
}

function Save-JsonAtomic {
    param([string]$Path, $Value)
    $directory = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
        [void](New-Item -ItemType Directory -Path $directory -Force)
    }
    $temporary = $Path + '.tmp-' + [guid]::NewGuid().ToString('N')
    try {
        [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 20), $script:Utf8NoBom)
        Move-Item -LiteralPath $temporary -Destination $Path -Force
    }
    finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
    }
}

function Get-SecretValues {
    $paths = @(
        'credentials.H1111_SESSION', 'credentials.H1111_USER', 'credentials.H1111_PASSWORD',
        'credentials.GH_TOKEN', 'credentials.PUSH_TOKEN', 'wifi.password', 'security.lockPassword'
    )
    $values = New-Object System.Collections.Generic.List[string]
    foreach ($path in $paths) {
        $value = [string](Get-ConfigValue $script:Config $path '')
        if ($value.Length -ge 3 -and -not $values.Contains($value)) { $values.Add($value) }
    }
    return $values
}

function Redact-Text {
    param([AllowNull()][string]$Text, [int]$MaxLength = 2500)
    if ($null -eq $Text) { return '' }
    $value = $Text -replace '[\r\n\t]+', ' '
    foreach ($secret in (Get-SecretValues)) { $value = $value.Replace($secret, '***') }
    $value = [regex]::Replace($value, '(?i)(gh[pousr]_[A-Za-z0-9_]{12,})', '***')
    $value = [regex]::Replace($value, '(?i)(Bearer\s+)[A-Za-z0-9._~+/-]+=*', '$1***')
    $value = [regex]::Replace($value, '(?i)(https?://)[^/@\s:]+:[^/@\s]+@', '$1***@')
    if ($value.Length -gt $MaxLength) { return $value.Substring(0, $MaxLength) + '…' }
    return $value
}

function Write-Log {
    param([string]$Text, [ValidateSet('DEBUG', 'INFO', 'WARN', 'ERROR')][string]$Level = 'INFO')
    if ($Level -eq 'DEBUG' -and -not $script:VerboseLogging) { return }
    try {
        $now = Get-Date
        $folder = Join-Path (Join-Path (Join-Path (Join-Path $script:LogsDir $now.ToString('yyyy')) $now.ToString('MM')) $now.ToString('dd')) ''
        [void][IO.Directory]::CreateDirectory($folder)
        $path = Join-Path $folder 'tray.log'
        $stamp = $now.ToString('yyyy-MM-dd HH:mm:ss.fff', [Globalization.CultureInfo]::InvariantCulture)
        $line = '[{0}] [{1}] [{2}] {3}' -f $stamp, $Level, $script:AppName, (Redact-Text $Text)
        [IO.File]::AppendAllText($path, $line + "`r`n", $script:Utf8NoBom)
    }
    catch { }
}

function Show-ErrorMessage {
    param([string]$Text)
    Write-Log $Text 'ERROR'
    if ($script:NoTrayMode) { return }
    try {
        [void][Windows.Forms.MessageBox]::Show((Redact-Text $Text 1200), $script:AppName, [Windows.Forms.MessageBoxButtons]::OK, [Windows.Forms.MessageBoxIcon]::Error)
    }
    catch { }
}

function Format-NextRun {
    if ($null -eq $script:NextRunAt) {
        if ($script:Running) { return '本轮结束后安排' }
        if ($script:Paused) { return '未安排（已暂停）' }
        return '未安排'
    }
    return ([datetime]$script:NextRunAt).ToString('yyyy-MM-dd HH:mm:ss')
}

function Format-HHmm {
    param($Value)
    if ($null -eq $Value) { return '' }
    try { return ([datetime]$Value).ToString('HH:mm') } catch { return '' }
}

function Get-StatusLines {
    $lines = @(('自启动后已同步{0}次' -f [int]$script:State.totalRuns))
    if ($null -ne $script:State.lastRun) {
        $finished = Format-HHmm (Get-ConfigValue $script:State.lastRun 'finishedAt' $null)
        if ($finished) { $lines += ('上次在' + $finished) }
        $status = [string](Get-ConfigValue $script:State.lastRun 'status' '未知')
        $label = switch ($status) {
            'success' { '上次成功' }
            'up-to-date' { '上次已是最新' }
            'expected-failure' { '上次预期失败' }
            'failure' { '上次失败' }
            'internal-error' { '上次内部错误' }
            default { '上次' + $status }
        }
        $lines += $label
    }
    $nextText = if ($null -ne $script:NextRunAt) { Format-HHmm $script:NextRunAt }
    elseif ($script:Running) { '本轮结束后安排' }
    elseif ($script:Paused) { '未安排（已暂停）' }
    else { '未安排' }
    $lines += ('下次在' + $nextText)
    return $lines
}

# ----------------------------- 单实例 -----------------------------
function Get-InstanceMutexName {
    $bytes = [Text.Encoding]::UTF8.GetBytes($script:RepoRoot.ToLowerInvariant())
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $digest = $hash.ComputeHash($bytes) }
    finally { $hash.Dispose() }
    return 'Local\fdn-autosync-tray-' + (($digest | ForEach-Object { $_.ToString('x2') }) -join '')
}

function Acquire-InstanceMutex {
    if ($Install -or $Uninstall) { return $true }
    try {
        $created = $false
        $script:InstanceMutex = New-Object Threading.Mutex($true, (Get-InstanceMutexName), [ref]$created)
        if (-not $created) {
            try { $script:InstanceMutex.Dispose() } catch { }
            $script:InstanceMutex = $null
            return $false
        }
        $script:InstanceMutexOwned = $true
        return $true
    }
    catch {
        Write-Log ('无法创建单实例互斥体：' + $_.Exception.Message) 'ERROR'
        return $false
    }
}

function Release-InstanceMutex {
    if ($script:InstanceMutexOwned -and $null -ne $script:InstanceMutex) {
        try { [void]$script:InstanceMutex.ReleaseMutex() } catch { }
    }
    if ($null -ne $script:InstanceMutex) { try { $script:InstanceMutex.Dispose() } catch { } }
    $script:InstanceMutex = $null
    $script:InstanceMutexOwned = $false
}

# ----------------------------- 配置与状态 -----------------------------
function Read-JsonUtf8File {
    # config.json / state.json 都按 UTF-8（含或不含 BOM）读取。
    # 不能用 Get-Content 默认编码：PS 5.1 对无 BOM 文件按系统 ANSI（中文系统是 GBK）解码，
    # 手工编辑过的 UTF-8 中文会被读成乱码，甚至吞掉 JSON 结构字符导致整份文件解析失败。
    param([string]$Path)
    return ([IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop)
}

function Repair-MojibakeText {
    # 「UTF-8 字节被按 GBK 解码」造成的乱码可以无损还原；只在能完整往返时才修复。
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text) -or $Text.Length -lt 2) { return $Text }
    try {
        $gbk = [Text.Encoding]::GetEncoding(936)
        $candidate = [Text.Encoding]::UTF8.GetString($gbk.GetBytes($Text))
        if ($candidate -eq $Text -or $candidate.Contains([char]0xFFFD)) { return $Text }
        $roundTrip = $gbk.GetString([Text.Encoding]::UTF8.GetBytes($candidate))
        if ($roundTrip -ne $Text) { return $Text }
        return $candidate
    }
    catch { return $Text }
}

function Load-Config {
    if (-not (Test-Path -LiteralPath $script:ConfigPath -PathType Leaf)) {
        $script:Config = New-DefaultConfig
        Save-JsonAtomic $script:ConfigPath $script:Config
        return
    }
    try {
        $script:Config = Read-JsonUtf8File $script:ConfigPath
        $defaultsChanged = [bool](Merge-ConfigDefaults $script:Config (New-DefaultConfig))
        $identityName = [string](Get-ConfigValue $script:Config 'stages.commit.userName' '')
        $repairedName = Repair-MojibakeText $identityName
        if ($repairedName -ne $identityName) {
            Set-ConfigValue $script:Config 'stages.commit.userName' $repairedName
            $defaultsChanged = $true
            Write-Log '已自动修复乱码的自定义 commit 用户名'
        }
        if ($defaultsChanged) { Save-JsonAtomic $script:ConfigPath $script:Config }
    }
    catch {
        $backup = $script:ConfigPath + '.corrupt-' + (Get-Date).ToString('yyyyMMdd-HHmmss')
        try { Copy-Item -LiteralPath $script:ConfigPath -Destination $backup -Force } catch { }
        throw ('配置文件格式错误；原文件已尽量备份到 ' + $backup)
    }
}

function New-DefaultState {
    return [pscustomobject]@{
        version = 1
        locked = $false
        paused = $false
        totalRuns = 0
        lastRun = $null
        nextRunAt = $null
        stats = [pscustomobject]@{ success = 0; 'up-to-date' = 0; 'expected-failure' = 0; failure = 0; 'internal-error' = 0 }
        notification = [pscustomobject]@{ pendingRuns = 0; success = 0; 'up-to-date' = 0; 'expected-failure' = 0; failure = 0; 'internal-error' = 0 }
        sessionAutoUpdate = [pscustomobject]@{ lastFailAt = $null }
    }
}

function Load-State {
    $script:State = New-DefaultState
    $script:State.totalRuns = 0
    if (Test-Path -LiteralPath $script:StatePath -PathType Leaf) {
        try {
            $raw = Read-JsonUtf8File $script:StatePath
            foreach ($property in @('lastRun', 'nextRunAt')) {
                if ($null -ne $raw.PSObject.Properties[$property]) { $script:State.$property = $raw.$property }
            }
            if ($null -ne $raw.PSObject.Properties['stats']) { $script:State.stats = $raw.stats }
            elseif ($null -ne $raw.PSObject.Properties['counts']) { $script:State.stats = $raw.counts }
            if ($null -ne $raw.PSObject.Properties['notification']) { $script:State.notification = $raw.notification }
            if ($null -ne $raw.PSObject.Properties['sessionAutoUpdate']) { $script:State.sessionAutoUpdate = $raw.sessionAutoUpdate }
            $defaults = New-DefaultState
            if ($null -eq $script:State.stats -or -not ($script:State.stats -is [pscustomobject])) { $script:State.stats = $defaults.stats }
            else { [void](Merge-ConfigDefaults $script:State.stats $defaults.stats) }
            if ($null -eq $script:State.notification -or -not ($script:State.notification -is [pscustomobject])) { $script:State.notification = $defaults.notification }
            else { [void](Merge-ConfigDefaults $script:State.notification $defaults.notification) }
            if ($null -eq $script:State.sessionAutoUpdate -or -not ($script:State.sessionAutoUpdate -is [pscustomobject])) { $script:State.sessionAutoUpdate = $defaults.sessionAutoUpdate }
            else { [void](Merge-ConfigDefaults $script:State.sessionAutoUpdate $defaults.sessionAutoUpdate) }
            $script:Locked = [bool](Get-ConfigValue $raw 'locked' $false)
            $script:Paused = [bool](Get-ConfigValue $raw 'paused' $false)
        }
        catch {
            $backup = $script:StatePath + '.corrupt-' + (Get-Date).ToString('yyyyMMdd-HHmmss')
            try { Copy-Item -LiteralPath $script:StatePath -Destination $backup -Force } catch { }
            Write-Log ('状态文件损坏，已恢复默认：' + $_.Exception.Message) 'ERROR'
        }
    }
    $script:State.locked = $script:Locked
    $script:State.paused = $script:Paused
}

function Save-State {
    $script:State.locked = $script:Locked
    $script:State.paused = $script:Paused
    $script:State.nextRunAt = if ($null -eq $script:NextRunAt) { $null } else { ([datetime]$script:NextRunAt).ToString('o') }
    try { Save-JsonAtomic $script:StatePath $script:State } catch { Write-Log ('保存状态失败：' + $_.Exception.Message) 'ERROR' }
}

function Save-Config {
    try { Save-JsonAtomic $script:ConfigPath $script:Config; return $true }
    catch { Show-ErrorMessage ('保存配置失败：' + $_.Exception.Message); return $false }
}

function Set-ConfigText {
    param([string]$Path, [string]$Title, [string]$Label, [switch]$Password)
    $old = [string](Get-ConfigValue $script:Config $Path '')
    $value = Show-TextInput $Title $Label $old $Password
    if ($null -ne $value) { Set-ConfigValue $script:Config $Path $value; Save-Config | Out-Null; Build-TrayMenu }
}

function Set-ConfigNumber {
    param([string]$Path, [string]$Title, [string]$Label, [int]$Min = 1, [int]$Max = 1440)
    $old = [string](Get-ConfigValue $script:Config $Path $Min)
    $value = Show-TextInput $Title $Label $old
    if ($null -eq $value) { return }
    $number = 0
    if (-not [int]::TryParse($value, [ref]$number) -or $number -lt $Min -or $number -gt $Max) { Show-ErrorMessage ("请输入 {0} 到 {1} 之间的整数" -f $Min, $Max); return }
    Set-ConfigValue $script:Config $Path $number
    Save-Config | Out-Null
    if ($Path -eq 'scheduler.intervalMinutes' -and -not $script:Running -and -not $script:Paused) {
        $script:NextRunAt = (Get-Date).AddMinutes($number)
        if ($null -ne $script:ScheduleTimer) { $script:ScheduleTimer.Start() }
        Save-State
    }
    elseif ($Path -eq 'logging.retentionDays') {
        $script:LastLogCleanupDate = ''
        Invoke-LogRetentionCleanup
    }
    Build-TrayMenu
}

function Toggle-Config {
    param([string]$Path)
    Set-ConfigValue $script:Config $Path (-not [bool](Get-ConfigValue $script:Config $Path $false))
    Save-Config | Out-Null
    Build-TrayMenu
}

function Set-ConfigEnum {
    param([string]$Path, [string]$Value)
    Set-ConfigValue $script:Config $Path $Value
    Save-Config | Out-Null
    Build-TrayMenu
}

# ----------------------------- WinForms 输入与路径 -----------------------------
function Show-TextInput {
    param([string]$Title, [string]$Label, [string]$Value = '', [bool]$Password = $false)
    $form = New-Object Windows.Forms.Form
    try {
        $form.Text = $Title
        $form.Width = 460
        $form.Height = 155
        $form.StartPosition = 'CenterScreen'
        $form.FormBorderStyle = 'FixedDialog'
        $form.MaximizeBox = $false
        $form.MinimizeBox = $false
        $labelControl = New-Object Windows.Forms.Label
        $labelControl.Text = $Label
        $labelControl.Left = 12
        $labelControl.Top = 15
        $labelControl.AutoSize = $true
        $text = New-Object Windows.Forms.TextBox
        $text.Left = 12
        $text.Top = 42
        $text.Width = 420
        $text.Text = $Value
        $text.UseSystemPasswordChar = $Password
        $ok = New-Object Windows.Forms.Button
        $ok.Text = '确定'
        $ok.Left = 265
        $ok.Top = 78
        $ok.Width = 80
        $ok.DialogResult = [Windows.Forms.DialogResult]::OK
        $cancel = New-Object Windows.Forms.Button
        $cancel.Text = '取消'
        $cancel.Left = 352
        $cancel.Top = 78
        $cancel.Width = 80
        $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
        $form.Controls.AddRange(@($labelControl, $text, $ok, $cancel))
        $form.AcceptButton = $ok
        $form.CancelButton = $cancel
        if ($form.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) { return $text.Text }
        return $null
    }
    finally { $form.Dispose() }
}

function Open-Path { param([string]$Path) if (Test-Path -LiteralPath $Path) { Start-Process -FilePath 'explorer.exe' -ArgumentList @($Path) } else { Show-ErrorMessage ('路径不存在：' + $Path) } }

function Get-TodayLogsDir {
    $now = Get-Date
    $folder = Join-Path (Join-Path (Join-Path (Join-Path $script:LogsDir $now.ToString('yyyy')) $now.ToString('MM')) $now.ToString('dd')) ''
    if (-not (Test-Path -LiteralPath $folder -PathType Container)) {
        [void][IO.Directory]::CreateDirectory($folder)
    }
    return $folder
}

function Open-TodayLogsDir {
    try { Open-Path (Get-TodayLogsDir) }
    catch { Show-ErrorMessage ('无法打开今日日志目录：' + $_.Exception.Message) }
}

function Install-StartupShortcut {
    $shell = $null
    $shortcut = $null
    try {
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($script:StartupShortcutPath)
        $shortcut.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
        $shortcut.Arguments = '"' + $script:StartVbsPath + '"'
        $shortcut.WorkingDirectory = $script:LocalDir
        $shortcut.Description = 'fdn-autosync-tray 自动同步'
        $shortcut.Save()
        Set-ConfigValue $script:Config 'startup.enabled' $true
        Save-Config | Out-Null
    }
    catch { Show-ErrorMessage ('创建开机自启动失败：' + $_.Exception.Message) }
    finally {
        if ($null -ne $shortcut) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut) } catch { } }
        if ($null -ne $shell) { try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell) } catch { } }
    }
}

function Remove-StartupShortcut {
    if (Test-Path -LiteralPath $script:StartupShortcutPath) { Remove-Item -LiteralPath $script:StartupShortcutPath -Force }
    Set-ConfigValue $script:Config 'startup.enabled' $false
    Save-Config | Out-Null
}

function Select-IconFile {
    $dialog = New-Object Windows.Forms.OpenFileDialog
    try {
        $dialog.Filter = '图片|*.png;*.bmp;*.ico|所有文件|*.*'
        if ($dialog.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return }
        $extension = [IO.Path]::GetExtension($dialog.FileName).ToLowerInvariant()
        $target = Join-Path $script:AssetsDir ('user-icon' + $extension)
        [void][IO.Directory]::CreateDirectory($script:AssetsDir)
        Copy-Item -LiteralPath $dialog.FileName -Destination $target -Force
        Set-ConfigValue $script:Config 'appearance.iconPath' ('assets/user-icon' + $extension)
        $script:LastIconCacheKey = ''
        if (Save-Config) { Update-TrayIcon -ForceRebuild }
    }
    catch { Show-ErrorMessage ('复制托盘底图失败：' + $_.Exception.Message) }
    finally { $dialog.Dispose() }
}

function Reset-IconFile {
    Set-ConfigValue $script:Config 'appearance.iconPath' $null
    Save-Config | Out-Null
    $script:LastIconCacheKey = ''
    Update-TrayIcon -ForceRebuild
}

# ----------------------------- 菜单 -----------------------------
function Invoke-MenuItemAction {
    param($Tag)
    if ($null -eq $Tag) { return }
    switch ([string]$Tag.Kind) {
        'toggle' { Toggle-Config ([string]$Tag.Path) }
        'radio' { Set-ConfigEnum ([string]$Tag.Path) ([string]$Tag.Value) }
        'text' { Set-ConfigText ([string]$Tag.Path) ([string]$Tag.Title) ([string]$Tag.Label) -Password:([bool]$Tag.Password) }
        'number' { Set-ConfigNumber ([string]$Tag.Path) ([string]$Tag.Title) ([string]$Tag.Label) ([int]$Tag.Min) ([int]$Tag.Max) }
        'startup' { Toggle-Startup }
        'select-icon' { Select-IconFile }
        'reset-icon' { Reset-IconFile }
        'sync-now' { Start-SyncRound }
        'toggle-pause' { Toggle-Pause }
        'lock' { Lock-Tray }
        'unlock' { Unlock-Tray }
        'open-path' { Open-Path ([string]$Tag.Path) }
        'open-today-logs' { Open-TodayLogsDir }
        'restart' { Request-Shutdown $true }
        'exit' { Request-Shutdown $false }
    }
}

$script:MenuClickHandler = [EventHandler]{
    param($sender, $e)
    if ($null -ne $sender) { Invoke-MenuItemAction $sender.Tag }
}

function Add-MenuControl {
    param($Menu, $Control)
    if ($Menu -is [Windows.Forms.ContextMenuStrip]) { [void]$Menu.Items.Add($Control) }
    elseif ($Menu -is [Windows.Forms.ToolStripItem]) { [void]$Menu.DropDownItems.Add($Control) }
    else { throw '菜单容器类型不受支持' }
}

function New-MenuItem {
    param($Menu, [string]$Text, $ActionTag = $null, [bool]$Enabled = $true, [bool]$Checked = $false)
    $item = New-Object Windows.Forms.ToolStripMenuItem
    $item.Text = $Text
    $item.Enabled = $Enabled
    $item.Checked = $Checked
    if ($null -ne $ActionTag) {
        $item.Tag = $ActionTag
        $item.Add_Click($script:MenuClickHandler)
    }
    Add-MenuControl $Menu $item
    return $item
}

function New-InfoItem { param($Menu, [string]$Text) [void](New-MenuItem $Menu $Text $null $false $false) }
function Add-Separator { param($Menu) Add-MenuControl $Menu (New-Object Windows.Forms.ToolStripSeparator) }

function Add-ConfigToggle {
    param($Menu, [string]$Text, [string]$Path, [bool]$Invert = $false)
    $checked = [bool](Get-ConfigValue $script:Config $Path $false)
    if ($Invert) { $checked = -not $checked }
    [void](New-MenuItem $Menu $Text @{ Kind = 'toggle'; Path = $Path } $true $checked)
}

function Add-ConfigRadio {
    param($Menu, [string]$Text, [string]$Path, [string]$Value)
    $checked = ([string](Get-ConfigValue $script:Config $Path '') -eq $Value)
    [void](New-MenuItem $Menu $Text @{ Kind = 'radio'; Path = $Path; Value = $Value } $true $checked)
}

function Format-ConfigPreview {
    param([string]$Path, [bool]$Password = $false, [string]$Unit = '', [string]$EmptyText = '未设定', [string]$ZeroText = '')
    $raw = Get-ConfigValue $script:Config $Path ''
    if ($Password) {
        $text = [string]$raw
        if ([string]::IsNullOrEmpty($text)) { return $EmptyText }
        return '已设定'
    }
    if ($Unit) {
        $num = 0
        if (-not [int]::TryParse([string]$raw, [ref]$num)) { $num = 0 }
        if ($ZeroText -and $num -eq 0) { return $ZeroText }
        return ([string]$num + $Unit)
    }
    $text = ([string]$raw).Trim()
    if ([string]::IsNullOrEmpty($text)) { return $EmptyText }
    if ($text.Length -gt 24) { return $text.Substring(0, 23) + '…' }
    return $text
}

function Add-TextConfigItem {
    param($Menu, [string]$LabelBase, [string]$Path, [string]$Title, [string]$Label, [bool]$Password = $false, [string]$EmptyText = '未设定')
    $preview = Format-ConfigPreview -Path $Path -Password $Password -EmptyText $EmptyText
    $text = '{0}({1})…' -f $LabelBase, $preview
    $tag = @{ Kind = 'text'; Path = $Path; Title = $Title; Label = $Label; Password = $Password }
    [void](New-MenuItem $Menu $text $tag)
}

function Add-NumberConfigItem {
    param($Menu, [string]$LabelBase, [string]$Path, [string]$Title, [string]$Label, [int]$Min = 1, [int]$Max = 1440, [string]$Unit = '', [string]$ZeroText = '')
    $preview = Format-ConfigPreview -Path $Path -Unit $Unit -ZeroText $ZeroText
    $text = '{0}({1})…' -f $LabelBase, $preview
    $tag = @{ Kind = 'number'; Path = $Path; Title = $Title; Label = $Label; Min = $Min; Max = $Max }
    [void](New-MenuItem $Menu $text $tag)
}

function Toggle-Startup {
    if (Test-Path -LiteralPath $script:StartupShortcutPath) { Remove-StartupShortcut }
    else { Install-StartupShortcut }
    Build-TrayMenu
}

function New-SubMenu {
    param($Menu, [string]$Text)
    $item = New-Object Windows.Forms.ToolStripMenuItem
    $item.Text = $Text
    Add-MenuControl $Menu $item
    return $item
}

function Build-ConfigMenu {
    param($Menu)
    $configRoot = New-SubMenu $Menu '配置'

    # ================= 调度与启动 =================
    # 代码实际执行位置：全部在 tray.ps1、round 外 —— 开机自启 / 启动后同步一次在
    # Initialize-Tray，间隔与重试在调度计时器和 Finish-SyncRound，唤醒补跑在电源事件，
    # 会话自动更新在每轮 Start-SyncRound 开始前（打包配置快照之前）。
    # 这些不属于 round.ps1 的任何阶段，按用户要求单独成组。
    $scheduling = New-SubMenu $configRoot '调度与启动'
    $startupChecked = Test-Path -LiteralPath $script:StartupShortcutPath
    [void](New-MenuItem $scheduling '开机自启' @{ Kind = 'startup' } $true $startupChecked)
    Add-ConfigToggle $scheduling '启动后同步一次' 'startup.runOnStart'
    Add-NumberConfigItem $scheduling '设定间隔' 'scheduler.intervalMinutes' '同步间隔' '分钟' 1 1440 'min'
    Add-NumberConfigItem $scheduling '设定预期失败重试' 'scheduler.expectedFailureRetryMinutes' '预期失败重试间隔' '分钟（0 = 关闭，用正常间隔）' 0 60 'min' '关闭'
    Add-ConfigToggle $scheduling '唤醒后补跑' 'scheduler.catchUpOnWake'
    $sessionMenu = New-SubMenu $scheduling '会话自动更新'
    # H1111_SESSION 剩余寿命降到阈值以下时，自动复用 tools/refresh-session.mjs 从本机
    # Firefox 提取新登录态写回配置；关闭（0）则完全不干预。失败有 24 小时冷却。
    Add-ConfigRadio $sessionMenu '关闭' 'session.autoUpdateDays' '0'
    Add-ConfigRadio $sessionMenu '剩 30 天时' 'session.autoUpdateDays' '30'
    Add-ConfigRadio $sessionMenu '剩 10 天时' 'session.autoUpdateDays' '10'
    Add-ConfigRadio $sessionMenu '剩 1 天时' 'session.autoUpdateDays' '1'

    # ================= 托盘外观 =================
    # 纯 UI（图标选择与合成），不参与同步流程。
    $appearance = New-SubMenu $configRoot '托盘外观'
    $icon = New-SubMenu $appearance '图标'
    [void](New-MenuItem $icon '选择图片…' @{ Kind = 'select-icon' })
    [void](New-MenuItem $icon '重置' @{ Kind = 'reset-icon' })

    # ================= 准备阶段 =================
    # round.ps1：Start-WifiPreparation（连 WiFi 之后才做 GH 检查，check 已独立成阶段）。
    $prepare = New-SubMenu $configRoot '准备阶段'
    $wifi = New-SubMenu $prepare '无网时连指定WiFi'
    Add-ConfigToggle $wifi '总开关' 'wifi.enabled'
    Add-TextConfigItem $wifi '设定SSID' 'wifi.ssid' 'WiFi SSID' 'SSID'
    Add-TextConfigItem $wifi '设定密码' 'wifi.password' 'WiFi 密码' '密码' $true
    Add-ConfigToggle $wifi '优先使用已保存密码' 'wifi.useSavedFirst'
    Add-ConfigToggle $wifi '不检查网络，总是连' 'wifi.alwaysConnect'
    Add-ConfigToggle $wifi '失败时跳过整次' 'wifi.skipOnFailure'
    $profileName = New-SubMenu $wifi '配置文件名'
    Add-ConfigRadio $profileName '随机' 'wifi.profileNameMode' 'random'
    Add-ConfigRadio $profileName '跟随SSID' 'wifi.profileNameMode' 'ssid'
    Add-ConfigRadio $profileName '自定义' 'wifi.profileNameMode' 'custom'
    Add-TextConfigItem $profileName '设定自定义名称' 'wifi.profileName' 'WiFi 配置文件名' '配置文件名（仅自定义模式生效）' $false '随机'

    # ================= check阶段 =================
    # round.ps1 的独立阶段（GitHub 可达性探测）；原先收在「准备阶段」下属于历史包袱。
    $check = New-SubMenu $configRoot 'check阶段'
    Add-ConfigToggle $check '总开关' 'stages.check.enabled'
    Add-NumberConfigItem $check '设定尝试次数' 'stages.check.attempts' 'GitHub 检查尝试次数' '次数' 1 10 '次'
    Add-NumberConfigItem $check '设定尝试间隔' 'stages.check.waitSeconds' 'GitHub 检查重试间隔' '秒' 0 60 '秒' '不等待'

    # ================= pull阶段 =================
    $pull = New-SubMenu $configRoot 'pull阶段'
    Add-ConfigToggle $pull '跳过此阶段' 'stages.pull.enabled' $true
    $rebase = New-SubMenu $pull '变基模式'
    Add-ConfigRadio $rebase 'rebase' 'stages.pull.strategy' 'rebase'
    Add-ConfigRadio $rebase 'ff-only' 'stages.pull.strategy' 'ff-only'
    Add-NumberConfigItem $pull '设定超时' 'runtime.pullTimeoutMinutes' 'Pull 阶段超时' '分钟' 1 1440 'min'

    # ================= sync阶段 =================
    # round.ps1：Invoke-NodeSync —— node.exe 的查找就发生在这里，Node.js 路径归本阶段。
    $sync = New-SubMenu $configRoot 'sync阶段'
    Add-ConfigToggle $sync '跳过此阶段' 'stages.sync.enabled' $true
    Add-NumberConfigItem $sync '设定GitHub拉取尝试次数' 'stages.sync.githubAttempts' 'GitHub 拉取尝试次数' '次数（含首次，1 = 不重试）' 1 20 '次'
    Add-TextConfigItem $sync '设定Node.js路径' 'runtime.nodePath' 'Node.js 路径' 'node.exe 路径（留空自动查找）' $false '自动'
    Add-TextConfigItem $sync '设定H1111_SESSION' 'credentials.H1111_SESSION' 'H1111_SESSION' '会话 Cookie' $true
    Add-TextConfigItem $sync '设定H1111_USER' 'credentials.H1111_USER' 'H1111_USER' '用户名'
    Add-TextConfigItem $sync '设定H1111_PASSWORD' 'credentials.H1111_PASSWORD' 'H1111_PASSWORD' '密码' $true
    Add-TextConfigItem $sync '设定GH_TOKEN' 'credentials.GH_TOKEN' 'GH_TOKEN' '只读 Token' $true
    Add-NumberConfigItem $sync '设定超时' 'runtime.syncTimeoutMinutes' 'Sync 阶段超时' '分钟' 1 1440 'min'

    # ================= commit阶段 =================
    $commit = New-SubMenu $configRoot 'commit阶段'
    Add-ConfigToggle $commit '跳过此阶段' 'stages.commit.enabled' $true
    $identity = New-SubMenu $commit 'git身份'
    Add-ConfigRadio $identity 'GHA' 'stages.commit.identityMode' 'gha'
    Add-ConfigRadio $identity '默认' 'stages.commit.identityMode' 'default'
    Add-ConfigRadio $identity '自定义' 'stages.commit.identityMode' 'custom'
    Add-TextConfigItem $identity '设定自定义用户名' 'stages.commit.userName' 'Git 用户名' '用户名'
    Add-TextConfigItem $identity '设定自定义邮箱' 'stages.commit.userEmail' 'Git 邮箱' '邮箱'

    # ================= push阶段 =================
    $push = New-SubMenu $configRoot 'push阶段'
    Add-ConfigToggle $push '跳过此阶段' 'stages.push.enabled' $true
    Add-ConfigToggle $push '有未提交改动时跳过此阶段' 'stages.push.skipIfDirty'
    Add-TextConfigItem $push '设定PUSH_TOKEN' 'credentials.PUSH_TOKEN' 'PUSH_TOKEN' '推送 Token' $true
    Add-NumberConfigItem $push '设定超时' 'runtime.pushTimeoutMinutes' 'Push 阶段超时' '分钟' 1 1440 'min'

    # ================= 结束阶段 =================
    # 断开 WiFi 在 round.ps1 的 finally（Complete-WifiPreparation）；通知在托盘收到
    # 本轮结果后弹出；失败日志捕获在 round 末尾（Save-ErrorCaptureLog）—— 均为收尾动作。
    $finish = New-SubMenu $configRoot '结束阶段'
    $disconnect = New-SubMenu $finish '断开指定WiFi'
    Add-ConfigToggle $disconnect '同步后断开指定WiFi' 'wifi.disconnectAfter'
    Add-ConfigToggle $disconnect '失败时也断开' 'wifi.disconnectEvenOnFailure'
    Add-ConfigToggle $disconnect '并忘记' 'wifi.forgetOnDisconnect'
    $notifications = New-SubMenu $finish '通知'
    Add-ConfigRadio $notifications '标准模式' 'notifications.mode' 'standard'
    $standard = New-SubMenu $notifications '标准模式设置'
    Add-ConfigToggle $standard '成功' 'notifications.standard.success'
    Add-ConfigToggle $standard '已是最新' 'notifications.standard.up-to-date'
    Add-ConfigToggle $standard '预期失败' 'notifications.standard.expected-failure'
    Add-ConfigToggle $standard '失败' 'notifications.standard.failure'
    Add-ConfigToggle $standard '内部错误' 'notifications.standard.internal-error'
    Add-ConfigRadio $notifications '累积模式' 'notifications.mode' 'cumulative'
    $cumulative = New-SubMenu $notifications '累积模式设置'
    Add-NumberConfigItem $cumulative '设定次数' 'notifications.cumulative.everyRuns' '累积通知次数' '次数' 1 100 '次'
    $internal = New-SubMenu $cumulative '内部错误处理'
    Add-ConfigRadio $internal '总是弹出' 'notifications.cumulative.internalErrorMode' 'always'
    Add-ConfigRadio $internal '不弹出' 'notifications.cumulative.internalErrorMode' 'never'
    $language = New-SubMenu $notifications '通知语言'
    Add-ConfigRadio $language '中文' 'notifications.language' 'zh'
    Add-ConfigRadio $language 'English' 'notifications.language' 'en'
    $errorCapture = New-SubMenu $finish '失败日志捕获'
    Add-ConfigToggle $errorCapture '总开关' 'logging.errorCapture.enabled'
    Add-ConfigToggle $errorCapture '捕获预期失败' 'logging.errorCapture.captureExpectedFailure'
    Add-ConfigToggle $errorCapture '捕获其他失败' 'logging.errorCapture.captureOtherFailures'
    Add-ConfigToggle $errorCapture '跟随日志保留天数清理' 'logging.errorCapture.followRetention'

    # ================= 杂项 =================
    # 日志保留清理在托盘侧定期执行（启动时与每轮结束后）；锁定密码只作用于托盘菜单。
    $misc = New-SubMenu $configRoot '杂项'
    Add-NumberConfigItem $misc '设定日志保留天数' 'logging.retentionDays' '日志保留天数' '天数（0 = 永久）' 0 3650 '天' '永久'
    Add-TextConfigItem $misc '设定锁定密码' 'security.lockPassword' '锁定密码' '密码' $true
}

function Convert-MenuItemToTree {
    param($Item)
    if ($Item -is [Windows.Forms.ToolStripSeparator]) { return '---' }
    $children = @()
    foreach ($child in $Item.DropDownItems) { $children += ,(Convert-MenuItemToTree $child) }
    if ($children.Count -eq 0) { return [string]$Item.Text }
    return [pscustomobject]@{ Text = [string]$Item.Text; Children = $children }
}

function Get-TrayMenuTree {
    $tree = @()
    foreach ($item in $script:ContextMenu.Items) { $tree += ,(Convert-MenuItemToTree $item) }
    return $tree
}

function Get-SessionInfoLines {
    $lines = @()
    $raw = ([string](Get-ConfigValue $script:Config 'credentials.H1111_SESSION' '')).Trim()
    if ([string]::IsNullOrEmpty($raw)) {
        $lines += 'SESSION：未设定'
    }
    else {
        $issued = Get-SessionIssuedAt $raw
        if ($null -eq $issued) {
            $lines += ('SESSION：已设定（共 {0} 字符），但无法解析签发时间' -f $raw.Length)
        }
        else {
            $expires = [double]$issued + 5184000
            $nowSec = [double][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            $secondsLeft = $expires - $nowSec
            $fmt = {
                param([double]$Sec)
                [DateTimeOffset]::FromUnixTimeSeconds([long]$Sec).ToOffset([TimeSpan]::FromHours(8)).ToString('yyyy-MM-dd HH:mm', [Globalization.CultureInfo]::InvariantCulture)
            }
            $issuedText = & $fmt $issued
            $expiresText = & $fmt $expires
            if ($secondsLeft -ge 0) { $remainText = ('剩余 {0:N1} 天' -f ($secondsLeft / 86400.0)) }
            else { $remainText = ('已过期 {0:N1} 天' -f ([math]::Abs($secondsLeft) / 86400.0)) }
            $fingerprint = if ($raw.Length -le 16) { $raw.Substring(0, [math]::Min(4, $raw.Length)) + '…' } else { $raw.Substring(0, 6) + '…' + $raw.Substring($raw.Length - 6) }
            $lines += ('SESSION：{0}（签发 {1}｜到期 {2}，按 60 天有效期推算）' -f $remainText, $issuedText, $expiresText)
            $lines += ('SESSION 指纹：{0}（共 {1} 字符）' -f $fingerprint, $raw.Length)
        }
    }
    $autoDays = 0
    if (-not [int]::TryParse([string](Get-ConfigValue $script:Config 'session.autoUpdateDays' 0), [ref]$autoDays)) { $autoDays = 0 }
    $autoText = if ($autoDays -le 0) { '关闭' } else { ('剩余 ≤ {0} 天时自动更新' -f $autoDays) }
    $failAt = ''
    if ($null -ne $script:State.sessionAutoUpdate) { $failAt = [string](Get-ConfigValue $script:State.sessionAutoUpdate 'lastFailAt' '') }
    if ($failAt) { $autoText += ('；上次失败 ' + $failAt + '（24 小时内不再尝试）') }
    $lines += ('SESSION 自动更新：' + $autoText)
    return $lines
}

function Add-DetailSubMenu {
    param($Menu)
    $detail = New-SubMenu $Menu '详细状态'
    New-InfoItem $detail ('累计：成功 {0}｜最新 {1}｜预期失败 {2}｜失败 {3}｜内部错误 {4}' -f [int]$script:State.stats.success, [int]$script:State.stats.'up-to-date', [int]$script:State.stats.'expected-failure', [int]$script:State.stats.failure, [int]$script:State.stats.'internal-error')
    New-InfoItem $detail ('自此次启动：成功 {0}｜最新 {1}｜预期失败 {2}｜失败 {3}｜内部错误 {4}（共 {5} 轮）' -f [int]$script:SessionStats.success, [int]$script:SessionStats.'up-to-date', [int]$script:SessionStats.'expected-failure', [int]$script:SessionStats.failure, [int]$script:SessionStats.'internal-error', [int]$script:SessionStats.runs)
    if ($null -ne $script:State.notification) {
        $notif = $script:State.notification
        $notifLine = '自上次通知：成功 {0}｜最新 {1}｜预期失败 {2}｜失败 {3}｜内部错误 {4}' -f [int]$notif.success, [int]$notif.'up-to-date', [int]$notif.'expected-failure', [int]$notif.failure, [int]$notif.'internal-error'
        if ([string](Get-ConfigValue $script:Config 'notifications.mode' 'standard') -eq 'cumulative') {
            $every = [math]::Max(1, [int](Get-ConfigValue $script:Config 'notifications.cumulative.everyRuns' 7))
            $notifLine += ('（{0}/{1}）' -f [int]$notif.pendingRuns, $every)
        }
        New-InfoItem $detail $notifLine
    }
    Add-Separator $detail
    foreach ($line in @(Get-SessionInfoLines)) { New-InfoItem $detail $line }
    if (-not [string]::IsNullOrWhiteSpace([string](Get-ConfigValue $script:Config 'credentials.GH_TOKEN' ''))) {
        New-InfoItem $detail 'GitHub Token：已设定'
    }
    else {
        New-InfoItem $detail 'GitHub Token：未设定（匿名限额 60 次/时，可能限流）'
    }
    if ($null -eq $script:State.lastRun) {
        Add-Separator $detail
        New-InfoItem $detail '尚无同步记录'
        return
    }
    Add-Separator $detail
    $msg = Redact-Text ([string](Get-ConfigValue $script:State.lastRun 'message' '')) 72
    if ($msg) { New-InfoItem $detail ('上次消息：' + $msg) }
    $durationMs = [int](Get-ConfigValue $script:State.lastRun 'durationMs' 0)
    if ($durationMs -gt 0) { New-InfoItem $detail ('上次耗时：{0:N1} 秒' -f ($durationMs / 1000.0)) }
    $stats = Get-ConfigValue $script:State.lastRun 'stats' $null
    if ($null -ne $stats) {
        $commitText = if ([bool](Get-ConfigValue $script:State.lastRun 'committed' $false)) { '已提交' } else { '未提交' }
        $pushText = if ([bool](Get-ConfigValue $script:State.lastRun 'pushed' $false)) { '已推送' } else { '未推送' }
        New-InfoItem $detail ('上次同步：{0} 个资源，{1} 个版本（{2}，{3}）' -f [int](Get-ConfigValue $stats 'resources' 0), [int](Get-ConfigValue $stats 'versions' 0), $commitText, $pushText)
    }
    $lastStages = @(Get-ConfigValue $script:State.lastRun 'stages' @())
    if ($lastStages.Count -gt 0) {
        Add-Separator $detail
        New-InfoItem $detail '最近一轮阶段：'
        foreach ($stage in $lastStages) {
            $sName = Redact-Text ([string](Get-ConfigValue $stage 'name' '')) 24
            $sStatus = Redact-Text ([string](Get-ConfigValue $stage 'status' '')) 16
            $sMsg = Redact-Text ([string](Get-ConfigValue $stage 'message' '')) 64
            New-InfoItem $detail ('  {0}：{1} · {2}' -f $sName, $sStatus, $sMsg)
        }
    }
    $warnings = @(Get-ConfigValue $script:State.lastRun 'warnings' @())
    if ($warnings.Count -gt 0) {
        Add-Separator $detail
        New-InfoItem $detail '最近一轮警告：'
        foreach ($w in $warnings) {
            New-InfoItem $detail ('  ' + (Redact-Text ([string]$w) 72))
        }
    }
}

function Clear-MenuItems {
    param($Collection)
    if ($null -eq $Collection) { return }
    $items = @()
    foreach ($it in $Collection) { $items += $it }
    $Collection.Clear()
    foreach ($it in $items) {
        if ($it -is [Windows.Forms.ToolStripDropDownItem] -and $it.HasDropDownItems) {
            Clear-MenuItems $it.DropDownItems
        }
        if ($it -is [Windows.Forms.ToolStripItem]) {
            try { $it.Remove_Click($script:MenuClickHandler) } catch { }
            $it.Tag = $null
        }
        try { $it.Dispose() } catch { }
    }
}

function Build-TrayMenu {
    param([switch]$Force)
    if ($null -eq $script:ContextMenu) { return }
    if (-not $Force -and $script:ContextMenu.Visible) { return }
    $menu = $script:ContextMenu
    Clear-MenuItems $menu.Items
    $title = $script:AppName
    if ($script:Locked) { $title += '（已锁定）' }
    New-InfoItem $menu $title
    Add-Separator $menu
    foreach ($line in (Get-StatusLines)) { New-InfoItem $menu $line }
    Add-Separator $menu

    if ($script:Locked) {
        Add-DetailSubMenu $menu
        [void](New-MenuItem $menu '立即同步' @{ Kind = 'sync-now' } (-not $script:Running))
        [void](New-MenuItem $menu '解锁' @{ Kind = 'unlock' })
        [void](New-MenuItem $menu '浏览日志文件夹' @{ Kind = 'open-today-logs' })
        Update-TrayTooltip
        return
    }

    Add-DetailSubMenu $menu
    [void](New-MenuItem $menu '立即同步' @{ Kind = 'sync-now' } (-not $script:Running))
    $pauseText = if ($script:Paused) { '恢复自动同步' } else { '暂停自动同步' }
    [void](New-MenuItem $menu $pauseText @{ Kind = 'toggle-pause' })
    [void](New-MenuItem $menu '锁定' @{ Kind = 'lock' })
    Add-Separator $menu

    $browse = New-SubMenu $menu '浏览'
    [void](New-MenuItem $browse '配置文件' @{ Kind = 'open-path'; Path = $script:ConfigPath })
    [void](New-MenuItem $browse '日志文件夹' @{ Kind = 'open-today-logs' })
    Add-Separator $menu
    Build-ConfigMenu $menu
    Add-Separator $menu
    [void](New-MenuItem $menu '重启' @{ Kind = 'restart' })
    [void](New-MenuItem $menu '退出' @{ Kind = 'exit' })
    Update-TrayTooltip
}

# ----------------------------- 图标与通知 -----------------------------
function Get-BadgeName {
    if ($script:Running) { return 'running' }
    if ($script:Paused) { return 'paused' }
    if ($null -eq $script:State.lastRun) { return 'none' }
    switch ([string]$script:State.lastRun.status) {
        'success' { return 'success' }
        'up-to-date' { return 'up-to-date' }
        'expected-failure' { return 'expected-failure' }
        default { return 'failure' }
    }
}

function Get-BaseIconFingerprint {
    param([string]$BasePath)
    try {
        $info = [IO.FileInfo]::new($BasePath)
        $raw = '{0}|{1}|{2}' -f $info.FullName.ToLowerInvariant(), $info.Length, $info.LastWriteTimeUtc.Ticks
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($raw)) }
        finally { $sha.Dispose() }
        return (($bytes[0..7] | ForEach-Object { $_.ToString('x2') }) -join '')
    }
    catch { return 'default' }
}

function Clear-IconCache {
    if (-not (Test-Path -LiteralPath $script:CacheDir -PathType Container)) { return }
    try {
        foreach ($entry in (Get-ChildItem -LiteralPath $script:CacheDir -Force -ErrorAction SilentlyContinue)) {
            Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    catch { }
}

function Update-TrayIcon {
    param([switch]$ForceRebuild)
    if ($null -eq $script:NotifyIcon -or -not (Test-Path -LiteralPath $script:IconCompose -PathType Leaf)) { return }
    $base = $script:DefaultIconPath
    $relative = [string](Get-ConfigValue $script:Config 'appearance.iconPath' '')
    if ($relative) {
        $custom = Join-Path $script:LocalDir ($relative -replace '/', '\')
        if (Test-Path -LiteralPath $custom -PathType Leaf) { $base = $custom }
    }
    $badge = Get-BadgeName
    $fp = Get-BaseIconFingerprint $base
    # -v2：icon-compose.ps1 修复了预期失败（warn）三角形挖空不闭合的问题，
    # 输出内容变了，旧缓存必须一次性失效重建；以后再改合成逻辑就继续升版本号。
    $cacheKey = $fp + '-' + $badge + '-v2'
    if (-not $ForceRebuild -and $cacheKey -eq $script:LastIconCacheKey -and $null -ne $script:CurrentIcon) { return }
    $outDir = Join-Path $script:CacheDir $cacheKey
    $ico = Join-Path $outDir 'tray.ico'
    $newIcon = $null
    try {
        if ($ForceRebuild) { Clear-IconCache }
        if ($ForceRebuild -or -not (Test-Path -LiteralPath $ico -PathType Leaf)) {
            [void][IO.Directory]::CreateDirectory($outDir)
            $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script:IconCompose -Base $base -Badge $badge -OutDir $outDir -OutIco $ico 2>&1
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $ico -PathType Leaf)) { throw (($output | Out-String).Trim()) }
        }
        $bytes = [IO.File]::ReadAllBytes($ico)
        $ms = New-Object IO.MemoryStream(,$bytes)
        try { $newIcon = New-Object Drawing.Icon($ms) }
        finally { $ms.Dispose() }
        $old = $script:CurrentIcon
        $script:NotifyIcon.Icon = $newIcon
        $script:CurrentIcon = $newIcon
        $newIcon = $null
        $script:LastIconCacheKey = $cacheKey
        if ($null -ne $old) { try { $old.Dispose() } catch { } }
    }
    catch {
        if ($null -ne $newIcon) { try { $newIcon.Dispose() } catch { } }
        Write-Log ('图标更新失败：' + $_.Exception.Message) 'WARN'
    }
}

function Update-TrayTooltip {
    if ($null -eq $script:NotifyIcon) { return }
    $parts = @($script:AppName)
    if ($script:Running) { $parts += '同步中…' }
    elseif ($script:Paused) { $parts += '已暂停' }
    elseif ($null -ne $script:State.lastRun) {
        $status = [string](Get-ConfigValue $script:State.lastRun 'status' '')
        $label = switch ($status) {
            'success' { '成功' }
            'up-to-date' { '已是最新' }
            'expected-failure' { '预期失败' }
            'failure' { '失败' }
            'internal-error' { '内部错误' }
            default { '' }
        }
        if ($label) { $parts += ('上次' + $label) }
    }
    if (-not $script:Running -and -not $script:Paused -and $null -ne $script:NextRunAt) {
        $next = Format-HHmm $script:NextRunAt
        if ($next) { $parts += ('下次 ' + $next) }
    }
    $text = $parts -join ' · '
    if ($text.Length -gt 63) { $text = $text.Substring(0, 62) + '…' }
    try { $script:NotifyIcon.Text = $text } catch { }
}

function Test-ToastAvailable {
    if ($null -ne $script:ToastReady) { return $script:ToastReady }
    $script:ToastReady = $false
    try {
        [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
        [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
        $script:ToastReady = $true
    }
    catch {
        Write-Log ('WinRT Toast 不可用，将退化为气泡提示：' + $_.Exception.Message) 'WARN'
        $script:ToastReady = $false
    }
    return $script:ToastReady
}

function Send-TrayNotification {
    param([string]$Title, [string]$Text, [string]$Kind = 'Info')
    $safeTitle = Redact-Text $Title 120
    $safeText = Redact-Text $Text 800
    if (Test-ToastAvailable) {
        try {
            $escTitle = [Security.SecurityElement]::Escape($safeTitle)
            $escText = [Security.SecurityElement]::Escape($safeText)
            $xml = '<toast><visual><binding template="ToastGeneric"><text>' + $escTitle + '</text><text>' + $escText + '</text></binding></visual></toast>'
            $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
            $doc.LoadXml($xml)
            $toast = New-Object Windows.UI.Notifications.ToastNotification $doc
            $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($script:ToastAppId)
            $notifier.Show($toast)
            Write-Log ('通知已发送（Toast）：' + $safeTitle + ' / ' + $safeText)
            return $true
        }
        catch {
            Write-Log ('WinRT Toast 发送失败，退化为气泡：' + $_.Exception.Message) 'WARN'
        }
    }
    if ($null -eq $script:NotifyIcon) { return $false }
    $iconKind = [Windows.Forms.ToolTipIcon]::Info
    if ($Kind -eq 'Error') { $iconKind = [Windows.Forms.ToolTipIcon]::Error }
    elseif ($Kind -eq 'Warning') { $iconKind = [Windows.Forms.ToolTipIcon]::Warning }
    $body = $safeText
    if ($body.Length -gt 250) { $body = $body.Substring(0, 250) + '…' }
    try {
        $script:NotifyIcon.ShowBalloonTip(8000, $safeTitle, $body, $iconKind)
        Write-Log ('通知已发送（Balloon）：' + $safeTitle + ' / ' + $body)
        return $true
    }
    catch {
        Write-Log ('气泡通知发送失败：' + $_.Exception.Message) 'WARN'
        return $false
    }
}

function Get-NotificationLanguage {
    return [string](Get-ConfigValue $script:Config 'notifications.language' 'zh')
}

function Get-NotificationString {
    # 通知文案的中英文取值表。托盘菜单与日志保持中文；只有弹出的通知按语言切换，
    # 用于让周围看不懂英文的人无法一眼读懂通知内容。
    param([string]$Key)
    $english = ((Get-NotificationLanguage) -eq 'en')
    switch ($Key) {
        'TitleBase' { if ($english) { 'Auto Sync' } else { '自动同步' } }
        'Suffix.success' { if ($english) { ': Success' } else { '：成功' } }
        'Suffix.up-to-date' { if ($english) { ': Up to Date' } else { '：已是最新' } }
        'Suffix.expected-failure' { if ($english) { ': Expected Failure' } else { '：预期失败' } }
        'Suffix.failure' { if ($english) { ': Failed' } else { '：失败' } }
        'Suffix.internal-error' { if ($english) { ': Internal Error' } else { '：内部错误' } }
        'StatsSuffix' { if ($english) { '; synced {0} resources ({1} versions).' } else { '；同步了 {0} 个资源，共 {1} 个版本。' } }
        'SummaryTitle' { if ($english) { 'Auto Sync: Run Summary' } else { '自动同步：运行汇总' } }
        'SummaryText' {
            if ($english) { '{0} runs since last notification: {1} succeeded, {2} up-to-date, {3} expected failures, {4} failed, {5} internal errors.' }
            else { '自上次通知后共 {0} 次：成功 {1} 次，已是最新 {2} 次，预期失败 {3} 次，失败 {4} 次，内部错误 {5} 次。' }
        }
        'InternalAlertTitle' { if ($english) { 'Auto Sync: Internal Error' } else { '自动同步：内部错误' } }
        'ExpectedFailureBody' {
            if ($english) { 'GitHub is temporarily unreachable while the network is up (likely intermittent blocking). This round was skipped and will be retried soon.' }
            else { '' }
        }
        'RestartAfterRun' { if ($english) { 'The tray will restart after the current sync finishes.' } else { '当前同步结束后重启托盘' } }
        'ExitAfterRun' { if ($english) { 'The tray will exit after the current sync finishes.' } else { '当前同步结束后退出托盘' } }
        default { '' }
    }
}

function Show-Notification {
    param($Result)
    if ($script:NoTrayMode -or $null -eq $script:NotifyIcon) { return }
    $status = [string]$Result.status
    $mode = [string](Get-ConfigValue $script:Config 'notifications.mode' 'standard')
    $show = $false
    $title = Get-NotificationString 'TitleBase'
    $text = [string]$Result.message
    $kind = 'Info'
    $resetCumulative = $false

    $notification = $script:State.notification
    $notification.pendingRuns = [int]$notification.pendingRuns + 1
    if ($null -eq $notification.PSObject.Properties[$status]) { $notification | Add-Member NoteProperty $status 0 }
    $notification.$status = [int]$notification.$status + 1

    if ($mode -eq 'standard') {
        $show = [bool](Get-ConfigValue $script:Config ('notifications.standard.' + $status) $false)
        $resetCumulative = $show
        switch ($status) {
            'success' { $title += (Get-NotificationString 'Suffix.success') }
            'up-to-date' { $title += (Get-NotificationString 'Suffix.up-to-date') }
            'expected-failure' { $title += (Get-NotificationString 'Suffix.expected-failure'); $kind = 'Warning' }
            'failure' { $title += (Get-NotificationString 'Suffix.failure'); $kind = 'Warning' }
            default { $title += (Get-NotificationString 'Suffix.internal-error'); $kind = 'Error' }
        }
        # 英文模式下，预期失败的正文是脚本生成的中文，直接换成整句英文；其余状态保留原始消息
        # （多为 git/网络报错，本就偏英文），只把统计后缀换成英文。
        if ($status -eq 'expected-failure' -and ((Get-NotificationLanguage) -eq 'en')) {
            $englishBody = Get-NotificationString 'ExpectedFailureBody'
            if ($englishBody) { $text = $englishBody }
        }
        if ($Result.stats) { $text += ((Get-NotificationString 'StatsSuffix') -f $Result.stats.resources, $Result.stats.versions) }
    }
    else {
        $every = [math]::Max(1, [int](Get-ConfigValue $script:Config 'notifications.cumulative.everyRuns' 7))
        $internalAlert = ($status -eq 'internal-error' -and [string](Get-ConfigValue $script:Config 'notifications.cumulative.internalErrorMode' 'always') -eq 'always')
        if ($internalAlert) {
            [void](Send-TrayNotification ((Get-NotificationString 'TitleBase') + (Get-NotificationString 'Suffix.internal-error')) $text 'Error')
        }
        if ($notification.pendingRuns -ge $every) {
            $show = $true
            $resetCumulative = $true
            $title = Get-NotificationString 'SummaryTitle'
            $text = (Get-NotificationString 'SummaryText') -f `
                $notification.pendingRuns, $notification.success, $notification.'up-to-date', `
                $notification.'expected-failure', $notification.failure, $notification.'internal-error'
        }
    }
    Save-State

    if ($show) {
        $sent = Send-TrayNotification $title $text $kind
        if ($sent -and $resetCumulative) {
            $notification = $script:State.notification
            $notification.pendingRuns = 0
            $notification.success = 0
            $notification.'up-to-date' = 0
            $notification.'expected-failure' = 0
            $notification.failure = 0
            $notification.'internal-error' = 0
            Save-State
        }
    }
}

function Invoke-LogRetentionCleanup {
    $days = [int](Get-ConfigValue $script:Config 'logging.retentionDays' 90)
    if ($days -le 0) { return }
    $todayKey = (Get-Date).ToString('yyyy-MM-dd')
    if ($script:LastLogCleanupDate -eq $todayKey) { return }
    $script:LastLogCleanupDate = $todayKey
    if (-not (Test-Path -LiteralPath $script:LogsDir -PathType Container)) { return }
    $cutoff = (Get-Date).Date.AddDays(-$days)
    try {
        foreach ($yearDir in (Get-ChildItem -LiteralPath $script:LogsDir -Directory -ErrorAction SilentlyContinue)) {
            if ($yearDir.Name -notmatch '^\d{4}$') { continue }
            foreach ($monthDir in (Get-ChildItem -LiteralPath $yearDir.FullName -Directory -ErrorAction SilentlyContinue)) {
                if ($monthDir.Name -notmatch '^\d{2}$') { continue }
                foreach ($dayDir in (Get-ChildItem -LiteralPath $monthDir.FullName -Directory -ErrorAction SilentlyContinue)) {
                    if ($dayDir.Name -notmatch '^\d{2}$') { continue }
                    [datetime]$dirDate = [datetime]::MinValue
                    if ([datetime]::TryParseExact(($yearDir.Name + '-' + $monthDir.Name + '-' + $dayDir.Name), 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$dirDate)) {
                        if ($dirDate -lt $cutoff) {
                            Remove-Item -LiteralPath $dayDir.FullName -Recurse -Force -ErrorAction SilentlyContinue
                        }
                    }
                }
                if (@(Get-ChildItem -LiteralPath $monthDir.FullName -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                    Remove-Item -LiteralPath $monthDir.FullName -Force -ErrorAction SilentlyContinue
                }
            }
            if (@(Get-ChildItem -LiteralPath $yearDir.FullName -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                Remove-Item -LiteralPath $yearDir.FullName -Force -ErrorAction SilentlyContinue
            }
        }
    }
    catch { Write-Log ('清理过期日志失败：' + $_.Exception.Message) 'WARN' }
}

function Invoke-MemoryTrim {
    try {
        [GC]::Collect()
        [GC]::WaitForPendingFinalizers()
        [GC]::Collect()
        if (-not ('FdnNativeMemory' -as [type])) {
            Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class FdnNativeMemory { [DllImport("kernel32.dll")] public static extern bool SetProcessWorkingSetSize(IntPtr proc, IntPtr min, IntPtr max); }' -ErrorAction SilentlyContinue
        }
        if ('FdnNativeMemory' -as [type]) {
            $proc = [Diagnostics.Process]::GetCurrentProcess()
            try { [void][FdnNativeMemory]::SetProcessWorkingSetSize($proc.Handle, [IntPtr](-1), [IntPtr](-1)) }
            finally { $proc.Dispose() }
        }
    }
    catch { }
}

function Protect-Result {
    param($Result)
    if ($null -eq $Result) { throw '同步没有返回结构化结果' }
    $status = [string]$Result.status
    if ($status -notin @('success', 'up-to-date', 'expected-failure', 'failure', 'internal-error')) { $status = 'internal-error' }
    $safe = [ordered]@{
        status = $status
        startedAt = [string](Get-ConfigValue $Result 'startedAt' '')
        finishedAt = [string](Get-ConfigValue $Result 'finishedAt' '')
        durationMs = [int][math]::Max(0, [int](Get-ConfigValue $Result 'durationMs' 0))
        message = Redact-Text ([string](Get-ConfigValue $Result 'message' '')) 1200
        stats = $null
        error = $null
        stages = @()
        warnings = @()
        committed = [bool](Get-ConfigValue $Result 'committed' $false)
        pushed = [bool](Get-ConfigValue $Result 'pushed' $false)
    }
    $stats = Get-ConfigValue $Result 'stats' $null
    if ($null -ne $stats) {
        $safe.stats = [pscustomobject]@{
            resources = [int][math]::Max(0, [int](Get-ConfigValue $stats 'resources' 0))
            versions = [int][math]::Max(0, [int](Get-ConfigValue $stats 'versions' 0))
        }
    }
    $error = Get-ConfigValue $Result 'error' $null
    if ($null -ne $error) {
        $safe.error = [pscustomobject]@{
            stage = Redact-Text ([string](Get-ConfigValue $error 'stage' '')) 120
            code = Redact-Text ([string](Get-ConfigValue $error 'code' '')) 120
            message = Redact-Text ([string](Get-ConfigValue $error 'message' '')) 800
        }
    }
    $stages = Get-ConfigValue $Result 'stages' @()
    foreach ($stage in @($stages)) {
        $safe.stages += [pscustomobject]@{
            name = Redact-Text ([string](Get-ConfigValue $stage 'name' '')) 120
            status = Redact-Text ([string](Get-ConfigValue $stage 'status' '')) 80
            message = Redact-Text ([string](Get-ConfigValue $stage 'message' '')) 800
        }
    }
    foreach ($warning in @(Get-ConfigValue $Result 'warnings' @())) { $safe.warnings += Redact-Text ([string]$warning) 600 }
    return [pscustomobject]$safe
}

# ----------------------------- 调度与同步 -----------------------------
function Toggle-Pause {
    $script:Paused = -not $script:Paused
    if ($script:Paused) { $script:NextRunAt = $null; $script:ScheduleTimer.Stop() }
    elseif (-not $script:Running) { $script:NextRunAt = (Get-Date).AddMinutes([int](Get-ConfigValue $script:Config 'scheduler.intervalMinutes' 10)); $script:ScheduleTimer.Start() }
    Save-State
    Build-TrayMenu
    Update-TrayIcon
}

function Get-WorkerRunspace {
    if ($null -ne $script:WorkerRunspace) {
        try {
            if ($script:WorkerRunspace.RunspaceStateInfo.State -eq [Management.Automation.Runspaces.RunspaceState]::Opened) {
                return $script:WorkerRunspace
            }
        }
        catch { }
        try { $script:WorkerRunspace.Close() } catch { }
        try { $script:WorkerRunspace.Dispose() } catch { }
        $script:WorkerRunspace = $null
    }
    $rs = [Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace()
    $rs.ApartmentState = [Threading.ApartmentState]::MTA
    $rs.ThreadOptions = [Management.Automation.Runspaces.PSThreadOptions]::ReuseThread
    $rs.Open()
    $script:WorkerRunspace = $rs
    return $rs
}

function Dispose-WorkerRunspace {
    if ($null -ne $script:WorkerRunspace) {
        try { $script:WorkerRunspace.Close() } catch { }
        try { $script:WorkerRunspace.Dispose() } catch { }
        $script:WorkerRunspace = $null
    }
}

function Get-SessionIssuedAt {
    # 从 cloudreve-session 的值解出签发时间（Unix 秒）。
    # 结构：base64url("<签发秒>|<载荷>|<HMAC>")，与 scripts/auto-sync/session.mjs 的
    # decodeSessionIssuedAt 同口径（10 位十进制时间戳、双分隔符校验；TTL 固定 60 天）。
    param([string]$Value)
    $v = ([string]$Value).Trim()
    # 与 session.mjs 的 normalizeSession 同口径：先按分号挑出 cloudreve-session 段，
    # 再剥前缀（否则「cloudreve-session=xxx; other=yyy」会把分号后内容一起带上）。
    if ($v.Contains(';')) {
        foreach ($part in ($v -split ';')) {
            $t = $part.Trim()
            if ($t -match '(?i)^cloudreve-session\s*=\s*(.+)$') { $v = $Matches[1].Trim(); break }
        }
    }
    elseif ($v -match '(?i)^cloudreve-session\s*=\s*(.+)$') { $v = $Matches[1].Trim() }
    if ($v.Length -lt 60) { return $null }
    $b64 = $v.Replace('-', '+').Replace('_', '/')
    switch ($b64.Length % 4) {
        2 { $b64 += '==' }
        3 { $b64 += '=' }
        0 { }
        default { return $null }   # 余 1：非法 base64
    }
    try { $bytes = [Convert]::FromBase64String($b64) } catch { return $null }
    $sep = -1
    for ($i = 0; $i -lt $bytes.Length; $i++) { if ($bytes[$i] -eq 0x7c) { $sep = $i; break } }
    if ($sep -le 0) { return $null }
    $second = -1
    for ($i = $sep + 1; $i -lt $bytes.Length; $i++) { if ($bytes[$i] -eq 0x7c) { $second = $i; break } }
    if ($second -le $sep + 1 -or $second -ge $bytes.Length - 1) { return $null }
    $text = [Text.Encoding]::ASCII.GetString($bytes, 0, $sep)
    if ($text -notmatch '^\d{10}$') { return $null }
    $ts = [double]$text
    if ($ts -lt 1262304000 -or $ts -gt 4102444800) { return $null }
    return $ts
}

function Invoke-SessionAutoUpdate {
    # 会话自动更新：credentials.H1111_SESSION 剩余寿命 ≤ session.autoUpdateDays（天）阈值时，
    # 直接复用 scripts/auto-sync/tools/refresh-session.mjs（它自己会逐 profile 实测验活，
    # 拿到的必然是登录态）从本机 Firefox 提取新会话，写回 config.json，本轮同步随即用新值。
    # 失败（没 Firefox / 没登录态 / 超时）时记 24 小时冷却：期间不再反复尝试，
    # 让同步按原样用旧会话跑 —— 该报错就报错；等用户在浏览器重新登录后自动恢复。
    # 注意：本函数在 UI 线程同步执行（仅触发的轮次会阻塞几秒到一两分钟），换来的
    # 是新会话能赶在本轮配置快照之前写好，worker 无需感知。
    $days = 0
    if (-not [int]::TryParse([string](Get-ConfigValue $script:Config 'session.autoUpdateDays' 0), [ref]$days)) { return }
    if ($days -le 0) { return }
    $failAtText = ''
    if ($null -ne $script:State.sessionAutoUpdate) { $failAtText = [string]$script:State.sessionAutoUpdate.lastFailAt }
    if ($failAtText) {
        try {
            if (((Get-Date) - [datetime]$failAtText).TotalHours -lt 24) {
                Write-Log '会话自动更新：上次尝试失败未满 24 小时（冷却中），本轮跳过' 'DEBUG'
                return
            }
        }
        catch { }
    }
    $issued = Get-SessionIssuedAt ([string](Get-ConfigValue $script:Config 'credentials.H1111_SESSION' ''))
    if ($null -ne $issued) {
        $daysLeft = (($issued + 5184000) - [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) / 86400.0
        if ($daysLeft -gt $days) { return }
        Write-Log ('会话自动更新：会话剩余 {0:N1} 天 ≤ 阈值 {1} 天，尝试自动更新' -f $daysLeft, $days)
    }
    else { Write-Log '会话自动更新：当前会话缺失或无法解析，尝试自动更新' }

    $nodePath = [string](Get-ConfigValue $script:Config 'runtime.nodePath' '')
    if ([string]::IsNullOrWhiteSpace($nodePath)) { $nodePath = (Get-Command node.exe -ErrorAction Stop).Source }
    if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) { throw '配置的 Node.js 路径不存在' }
    if (-not (Test-Path -LiteralPath $script:RefreshSessionPath -PathType Leaf)) { throw '找不到 tools/refresh-session.mjs' }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodePath
    $psi.Arguments = '"' + $script:RefreshSessionPath + '" --no-copy'
    $psi.WorkingDirectory = $script:RepoRoot
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $psi.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    $outTask = $null
    $errTask = $null
    try {
        if (-not $process.Start()) { throw '无法启动 node.exe' }
        $outTask = $process.StandardOutput.ReadToEndAsync()
        $errTask = $process.StandardError.ReadToEndAsync()
        # refresh-session 对每个 profile 各有 20 秒验活超时，多 profile 时可能较慢，放宽到 120 秒
        if (-not $process.WaitForExit(120000)) {
            try { $process.Kill() } catch { }
            throw '会话自动更新超时（120 秒）'
        }
        $stdout = [string]$outTask.Result
        $stderr = [string]$errTask.Result
        if ($process.ExitCode -ne 0) {
            $lastLine = (($stderr + "`n" + $stdout) -split "`r?`n" | Where-Object { $_ -match '\S' } | Select-Object -Last 1)
            $detail = Redact-Text ([string]$lastLine) 300
            if ($detail) { throw ('refresh-session 失败（退出码 ' + $process.ExitCode + '）：' + $detail) }
            throw ('refresh-session 失败（退出码 ' + $process.ExitCode + '）')
        }
        # 从 stdout 提取会话值：refresh-session 只把完整值单独打一行（纯 base64url 字符），
        # 其余行（指纹等）都是打码过的，按特征匹配不会误取。
        $cookie = ''
        foreach ($line in ($stdout -split "`r?`n")) {
            $t = $line.Trim()
            if ($t -match '(?i)^cloudreve-session\s*=\s*(.+)$') { $t = $Matches[1].Trim() }
            if ($t.Length -ge 60 -and $t -match '^[A-Za-z0-9_-]+$') { $cookie = $t; break }
        }
        if (-not $cookie) { throw 'refresh-session 输出里没有可识别的会话值' }
        if ($null -eq (Get-SessionIssuedAt $cookie)) { throw '提取到的会话值无法解析签发时间，拒绝写入' }
        Set-ConfigValue $script:Config 'credentials.H1111_SESSION' $cookie
        if (-not (Save-Config)) { throw '写回 config.json 失败' }
        $script:State.sessionAutoUpdate.lastFailAt = $null
        Save-State
        $masked = $cookie.Substring(0, 6) + '…' + $cookie.Substring($cookie.Length - 6) + '（共 ' + $cookie.Length + ' 字符）'
        Write-Log ('会话自动更新：✅ 已更新会话 ' + $masked)
        Build-TrayMenu
    }
    catch {
        $script:State.sessionAutoUpdate.lastFailAt = (Get-Date).ToString('o')
        Save-State
        Write-Log ('会话自动更新：❌ ' + $_.Exception.Message + '；24 小时内不再尝试，同步按原样继续') 'WARN'
    }
    finally { $process.Dispose() }
}

function Start-SyncRound {
    if ($script:Running -or $script:ExitRequested) { return }
    # 会话自动更新必须在打包配置快照之前执行，保证本轮 worker 用上新会话；
    # 它内部已吞掉全部失败（记冷却、照旧同步），这里再兜一层防意外异常炸掉启动流程。
    try { Invoke-SessionAutoUpdate } catch { Write-Log ('会话自动更新异常（忽略，继续同步）：' + $_.Exception.Message) 'WARN' }
    $power = $null
    try {
        $configSnapshot = $script:Config | ConvertTo-Json -Depth 20 -Compress
        $configBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($configSnapshot))
        $script:RunNumber++
        $script:Running = $true
        $script:NextRunAt = $null
        if ($null -ne $script:ScheduleTimer) { $script:ScheduleTimer.Stop() }
        Build-TrayMenu
        Update-TrayIcon
        $power = [PowerShell]::Create()
        $power.Runspace = Get-WorkerRunspace
        [void]$power.AddCommand($script:RoundPath)
        [void]$power.AddParameter('Root', $script:RepoRoot)
        [void]$power.AddParameter('LocalDir', $script:LocalDir)
        [void]$power.AddParameter('ConfigBase64', $configBase64)
        [void]$power.AddParameter('RunId', [string]$script:RunNumber)
        $script:Runspace = $power
        $script:RunAsync = $power.BeginInvoke()
        $script:RunTimer.Start()
        Write-Log '开始同步'
    }
    catch {
        if ($null -ne $script:RunTimer) { $script:RunTimer.Stop() }
        if ($null -ne $power) { try { $power.Dispose() } catch { } }
        $script:Runspace = $null
        $script:RunAsync = $null
        $script:Running = $false
        if ($script:NoTrayMode) { $script:ExitRequested = $true }
        elseif (-not $script:Paused) {
            # 启动失败也必须重新排程，否则定时器已停、NextRunAt 为空，自动同步会永久停摆。
            $script:NextRunAt = (Get-Date).AddMinutes([int](Get-ConfigValue $script:Config 'scheduler.intervalMinutes' 10))
            $script:ScheduleTimer.Start()
        }
        Write-Log ('无法启动同步 runspace：' + $_.Exception.Message) 'ERROR'
        Show-ErrorMessage ('无法启动同步：' + $_.Exception.Message)
        try { Build-TrayMenu; Update-TrayIcon } catch { }
    }
}

function Finish-SyncRound {
    if ($null -eq $script:Runspace -or $null -eq $script:RunAsync) { return }
    try {
        $objects = @($script:Runspace.EndInvoke($script:RunAsync))
        $rawResult = $objects | Select-Object -Last 1
        $result = Protect-Result $rawResult
        $script:State.totalRuns = [int]$script:State.totalRuns + 1
        $key = [string]$result.status
        if ($null -eq $script:State.stats.PSObject.Properties[$key]) { $key = 'internal-error' }
        $script:State.stats.$key = [int]$script:State.stats.$key + 1
        if ($null -eq $script:SessionStats.PSObject.Properties[$key]) { $key = 'internal-error' }
        $script:SessionStats.$key = [int]$script:SessionStats.$key + 1
        $script:SessionStats.runs = [int]$script:SessionStats.runs + 1
        $script:State.lastRun = $result
        Show-Notification $result
        Write-Log ('同步结束：' + $result.status + '；' + $result.message)
    }
    catch { Show-ErrorMessage ('同步结果处理失败：' + $_.Exception.Message) }
    finally {
        $script:RunTimer.Stop()
        if ($null -ne $script:Runspace) {
            try { $script:Runspace.Dispose() } catch { }
        }
        $script:Runspace = $null
        $script:RunAsync = $null
        $script:Running = $false
        if ($script:NoTrayMode) { $script:ExitRequested = $true }
        elseif (-not $script:Paused -and -not $script:ExitRequested) {
            # 预期失败（GH 被间歇性阻断）通常几分钟后就恢复：按配置用更短的重试间隔，
            # 而不是干等完整同步间隔；设 0（关闭）或普通结果仍走正常间隔。
            $interval = [int](Get-ConfigValue $script:Config 'scheduler.intervalMinutes' 10)
            if ([string]$script:State.lastRun.status -eq 'expected-failure') {
                $retryMinutes = [int](Get-ConfigValue $script:Config 'scheduler.expectedFailureRetryMinutes' 3)
                if ($retryMinutes -gt 0) { $interval = $retryMinutes }
            }
            $script:NextRunAt = (Get-Date).AddMinutes($interval)
            $script:ScheduleTimer.Start()
        }
        Invoke-LogRetentionCleanup
        Save-State
        Build-TrayMenu
        Update-TrayIcon
        Invoke-MemoryTrim
        if ($script:ExitRequested -and $null -eq $script:Runspace -and -not $script:NoTrayMode) { [Windows.Forms.Application]::Exit() }
    }
}

function Request-Shutdown {
    param([bool]$Restart)
    $script:RestartRequested = $Restart
    $script:ExitRequested = $true
    $script:ScheduleTimer.Stop()
    if ($script:Running) {
        $msg = if ($Restart) { Get-NotificationString 'RestartAfterRun' } else { Get-NotificationString 'ExitAfterRun' }
        [void](Send-TrayNotification (Get-NotificationString 'TitleBase') $msg 'Info')
        return
    }
    if (-not $script:NoTrayMode) { [Windows.Forms.Application]::Exit() }
}

function Lock-Tray {
    $password = [string](Get-ConfigValue $script:Config 'security.lockPassword' '')
    if (-not $password) { Show-ErrorMessage '请先在“杂项 → 设定锁定密码”中设置密码'; return }
    $script:Locked = $true
    Save-State
    Build-TrayMenu
    Update-TrayIcon
}

function Unlock-Tray {
    $value = Show-TextInput '解锁' '锁定密码' '' $true
    if ($null -eq $value) { return }
    if ($value -ne [string](Get-ConfigValue $script:Config 'security.lockPassword' '')) { Show-ErrorMessage '密码错误'; return }
    $script:Locked = $false
    Save-State
    Build-TrayMenu
    Update-TrayIcon
}

# ----------------------------- 启动与收尾 -----------------------------
function Initialize-Tray {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    Add-Type -AssemblyName System.Drawing -ErrorAction Stop
    [Windows.Forms.Application]::EnableVisualStyles()

    if (-not $TestMenu -and -not (Acquire-InstanceMutex)) { return $false }
    if ($TestMenu) {
        # 只读地构造菜单树，使用内存默认配置，绝不读写用户的 config.json / state.json
        $script:Config = New-DefaultConfig
        $script:State = New-DefaultState
        $script:ContextMenu = New-Object Windows.Forms.ContextMenuStrip
        try {
            Build-TrayMenu
            $json = Get-TrayMenuTree | ConvertTo-Json -Depth 20 -Compress
            # 必须直接写控制台：若走管道输出，会污染 Initialize-Tray 的返回值，
            # 导致主流程误判为“初始化成功”并进入 Application.Run() 挂死。
            [Console]::Out.WriteLine($json)
            [Console]::Out.Flush()
        }
        finally { $script:ContextMenu.Dispose(); $script:ContextMenu = $null }
        return $false
    }
    Load-Config
    Load-State
    if (-not (Test-Path -LiteralPath $script:RoundPath -PathType Leaf)) { throw '找不到 round.ps1' }
    [void][IO.Directory]::CreateDirectory($script:LogsDir)

    if ($Install) { Install-StartupShortcut; return $false }
    if ($Uninstall) { Remove-StartupShortcut; return $false }

    $script:ScheduleTimer = New-Object Windows.Forms.Timer
    $script:ScheduleTimer.Interval = 5000
    $script:ScheduleTimer.Add_Tick({
        if ($script:Running -or $script:Paused) { return }
        # WakeCatchUp 由后台线程的唤醒监听置位，只能在这里（UI 线程）消费：
        # $true = 补跑；'reschedule' = 不补跑，从唤醒时刻重新排一个完整间隔。
        if ($script:WakeCatchUp -eq 'reschedule') {
            $script:WakeCatchUp = $false
            $script:NextRunAt = (Get-Date).AddMinutes([int](Get-ConfigValue $script:Config 'scheduler.intervalMinutes' 10))
            Save-State
            return
        }
        if ($script:WakeCatchUp -or ($null -ne $script:NextRunAt -and (Get-Date) -ge [datetime]$script:NextRunAt)) {
            if ($script:WakeCatchUp) { Write-Log '系统唤醒且已错过计划时间，立即补跑一轮' }
            $script:WakeCatchUp = $false
            $script:ScheduleTimer.Stop()
            Start-SyncRound
        }
    })
    $script:RunTimer = New-Object Windows.Forms.Timer
    $script:RunTimer.Interval = 500
    $script:RunTimer.Add_Tick({ if ($null -ne $script:Runspace -and $script:RunAsync.IsCompleted) { Finish-SyncRound } })

    if ($script:NoTrayMode) {
        # 无托盘模式用于联调：只执行一轮并在结果收回后退出，不常驻调度。
        if ($script:Paused) { $script:ExitRequested = $true }
        else { Start-SyncRound }
        return $true
    }

    $script:NotifyIcon = New-Object Windows.Forms.NotifyIcon
    $script:NotifyIcon.Text = $script:AppName
    $script:ContextMenu = New-Object Windows.Forms.ContextMenuStrip
    $script:NotifyIcon.ContextMenuStrip = $script:ContextMenu
    $script:NotifyIcon.Visible = $true
    $script:ContextMenu.Add_Opening({ Build-TrayMenu -Force })

    try {
        $script:PowerModeHandler = [Microsoft.Win32.PowerModeChangedEventHandler]{
            param($sender, $e)
            if ($e.Mode -ne [Microsoft.Win32.PowerModes]::Resume) { return }
            if ($script:Paused -or $script:Running -or $script:ExitRequested) { return }
            # SystemEvents 在后台线程触发，绝不能在这里直接碰 WinForms Timer / 菜单 / 图标；
            # 只置标记，由 UI 线程的 ScheduleTimer tick（最多 5 秒内）统一处理。
            $script:WakeCatchUp = [bool](Get-ConfigValue $script:Config 'scheduler.catchUpOnWake' $true)
            if (-not $script:WakeCatchUp) { $script:WakeCatchUp = 'reschedule' }
        }
        [Microsoft.Win32.SystemEvents]::add_PowerModeChanged($script:PowerModeHandler)
        $script:PowerModeSubscribed = $true
    }
    catch { Write-Log ('注册休眠唤醒监听失败：' + $_.Exception.Message) 'WARN' }

    Invoke-LogRetentionCleanup
    Build-TrayMenu
    Update-TrayIcon
    if (-not $script:Paused -and -not $FromRestart -and [bool](Get-ConfigValue $script:Config 'startup.runOnStart' $true)) {
        Start-SyncRound
    }
    elseif (-not $script:Paused) {
        $script:NextRunAt = (Get-Date).AddMinutes([int](Get-ConfigValue $script:Config 'scheduler.intervalMinutes' 10))
        $script:ScheduleTimer.Start()
    }
    Invoke-MemoryTrim
    return $true
}

try {
    if (-not (Initialize-Tray)) { exit 0 }
    if ($script:NoTrayMode) {
        while (-not $script:ExitRequested) {
            Start-Sleep -Milliseconds 200
            if ($null -ne $script:Runspace -and $script:RunAsync.IsCompleted) { Finish-SyncRound }
        }
    }
    else {
        [Windows.Forms.Application]::Run()
    }
}
catch {
    Write-Log ('托盘启动失败：' + $_.Exception.Message) 'ERROR'
    Show-ErrorMessage ('托盘启动失败：' + $_.Exception.Message)
}
finally {
    if ($script:PowerModeSubscribed -and $null -ne $script:PowerModeHandler) {
        try { [Microsoft.Win32.SystemEvents]::remove_PowerModeChanged($script:PowerModeHandler) } catch { }
    }
    if ($null -ne $script:ScheduleTimer) { $script:ScheduleTimer.Dispose() }
    if ($null -ne $script:RunTimer) { $script:RunTimer.Dispose() }
    Dispose-WorkerRunspace
    if ($null -ne $script:NotifyIcon) { $script:NotifyIcon.Visible = $false; $script:NotifyIcon.Icon = $null; $script:NotifyIcon.Dispose() }
    if ($null -ne $script:ContextMenu) { Clear-MenuItems $script:ContextMenu.Items; $script:ContextMenu.Dispose() }
    if ($null -ne $script:CurrentIcon) { $script:CurrentIcon.Dispose(); $script:CurrentIcon = $null }
    Release-InstanceMutex
    if ($script:RestartRequested) {
        try { Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList @('"' + $script:StartVbsPath + '"', '/from-restart') -WorkingDirectory $script:LocalDir } catch { }
    }
}
