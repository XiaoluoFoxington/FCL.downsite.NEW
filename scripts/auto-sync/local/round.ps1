#Requires -Version 5.1
<#
Single-process tray worker. Dot-sourced into a private runspace owned by tray.ps1.
No separate PowerShell/Node daemon or protocol; Node is launched only for sync.mjs.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Root,
    [Parameter(Mandatory = $true)][string]$LocalDir,
    [string]$ConfigJson = '',
    [string]$ConfigBase64 = '',
    [Parameter(Mandatory = $true)][string]$RunId
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Get-ConfigPathValue {
    param($Object, [string]$Path, $Default = $null)
    $current = $Object
    foreach ($part in $Path.Split('.')) {
        if ($null -eq $current) { return $Default }
        $property = $current.PSObject.Properties[$part]
        if ($null -eq $property) { return $Default }
        $current = $property.Value
    }
    if ($null -eq $current) { return $Default }
    return $current
}

function Get-SafeArrayProperty {
    param($Object, [string]$Name)
    $value = Get-ConfigPathValue $Object $Name $null
    if ($null -eq $value) { return ,([object[]]@()) }
    return ,([object[]]@($value))
}

function ConvertTo-SafeLogText {
    param([AllowNull()][string]$Text, $Config, [int]$MaxLength = 2000)
    if ($null -eq $Text) { return '' }
    $value = $Text -replace '[\r\n\t]+', ' '
    $secretPaths = @(
        'credentials.H1111_SESSION', 'credentials.H1111_USER', 'credentials.H1111_PASSWORD',
        'credentials.GH_TOKEN', 'credentials.PUSH_TOKEN', 'wifi.password', 'security.lockPassword'
    )
    foreach ($path in $secretPaths) {
        $secret = [string](Get-ConfigPathValue $Config $path '')
        if ($secret.Length -gt 0) { $value = $value.Replace($secret, '***') }
    }
    $value = [regex]::Replace($value, '(?i)(gh[pousr]_[A-Za-z0-9_]{12,})', '***')
    $value = [regex]::Replace($value, '(?i)(Bearer\s+)[A-Za-z0-9._~+/-]+=*', '$1***')
    $value = [regex]::Replace($value, '(?i)(https?://)[^/@\s:]+:[^/@\s]+@', '$1***@')
    if ($value.Length -gt $MaxLength) { $value = $value.Substring(0, $MaxLength) + '…' }
    return $value
}

function Write-RoundLog {
    param([string]$Message, [string]$Level = 'INFO')
    $now = Get-Date
    $folder = Join-Path (Join-Path (Join-Path (Join-Path $LocalDir 'logs') $now.ToString('yyyy')) $now.ToString('MM')) $now.ToString('dd')
    [void][System.IO.Directory]::CreateDirectory($folder)
    $line = '[' + $now.ToString('yyyy-MM-dd HH:mm:ss.fff', [Globalization.CultureInfo]::InvariantCulture) + '] [' + $Level + '] ' + (ConvertTo-SafeLogText $Message $script:RoundConfig)
    [System.IO.File]::AppendAllText((Join-Path $folder 'run.log'), $line + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

# ------------------------- 每轮独立运行日志 -------------------------
# run.log 是所有轮共用的聚合日志；run-<轮次>-<时刻>.log 才是「本轮专属」的完整运行日志：
# 除阶段结论外，还写入 node sync.mjs 的完整 stdout/stderr（此前 stdout 直接被丢弃，事后无法追查）。
# 文件落在同一天的日期目录里，随保留天数清理一起回收。
$script:RunLogPath = ''
$script:RunLogUtf8 = New-Object System.Text.UTF8Encoding($false)

function Start-RunLog {
    param([string]$RunId)
    $now = Get-Date
    $folder = Join-Path (Join-Path (Join-Path (Join-Path $LocalDir 'logs') $now.ToString('yyyy')) $now.ToString('MM')) $now.ToString('dd')
    [void][System.IO.Directory]::CreateDirectory($folder)
    # 不再用托盘内会归零的 RunId：按开始时刻命名，重启托盘后仍能按文件名自然排序；
    # 极端情况下同一秒内启动两轮时追加序号避免覆盖。
    $base = 'run-' + $now.ToString('HHmmss')
    $path = Join-Path $folder ($base + '.log')
    $seq = 2
    while (Test-Path -LiteralPath $path) {
        $path = Join-Path $folder ($base + '-' + $seq + '.log')
        $seq++
    }
    $script:RunLogPath = $path
}

function Write-RunLog {
    param([string]$Message)
    if (-not $script:RunLogPath) { return }
    try {
        $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff', [Globalization.CultureInfo]::InvariantCulture)
        [System.IO.File]::AppendAllText($script:RunLogPath, '[' + $stamp + '] ' + (ConvertTo-SafeLogText $Message $script:RoundConfig) + "`r`n", $script:RunLogUtf8)
    }
    catch { }
}

function Write-RunLogBlock {
    # 整段原文落盘（逐行脱敏但保留换行结构），用于 node stdout/stderr 这类多行输出。
    param([string]$Text)
    if (-not $script:RunLogPath -or [string]::IsNullOrEmpty($Text)) { return }
    try {
        $lines = $Text -split "`r?`n"
        $parts = New-Object System.Collections.Generic.List[string]
        foreach ($line in $lines) { $parts.Add((ConvertTo-SafeLogText $line $script:RoundConfig 4000)) }
        [System.IO.File]::AppendAllText($script:RunLogPath, (($parts -join "`r`n")) + "`r`n", $script:RunLogUtf8)
    }
    catch { }
}

function ConvertTo-WindowsArgument {
    param([AllowEmptyString()][string]$Value)
    if ($Value.Length -gt 0 -and $Value -notmatch '[\s"]') { return $Value }
    $builder = New-Object System.Text.StringBuilder
    [void]$builder.Append('"')
    $slashes = 0
    for ($i = 0; $i -lt $Value.Length; $i++) {
        $char = $Value[$i]
        if ($char -eq [char]92) { $slashes++; continue }
        if ($char -eq [char]34) {
            if ($slashes -gt 0) { [void]$builder.Append(('\' * (2 * $slashes))) }
            [void]$builder.Append('\"')
            $slashes = 0
            continue
        }
        if ($slashes -gt 0) { [void]$builder.Append(('\' * $slashes)); $slashes = 0 }
        [void]$builder.Append($char)
    }
    if ($slashes -gt 0) { [void]$builder.Append(('\' * (2 * $slashes))) }
    [void]$builder.Append('"')
    return $builder.ToString()
}

function Invoke-ExternalCommand {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [hashtable]$Environment = @{},
        [int]$TimeoutMs = 120000,
        [switch]$KillProcessTree
    )
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $FilePath
    $info.Arguments = (($Arguments | ForEach-Object { ConvertTo-WindowsArgument ([string]$_) }) -join ' ')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $info.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
    foreach ($key in $Environment.Keys) { $info.EnvironmentVariables[[string]$key] = [string]$Environment[$key] }

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $info
    $stdoutTask = $null
    $stderrTask = $null
    try {
        if (-not $process.Start()) { throw '无法启动子进程' }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutMs)) {
            if ($KillProcessTree) {
                try {
                    $killer = Start-Process -FilePath (Join-Path $env:WINDIR 'System32\taskkill.exe') -ArgumentList @('/PID', [string]$process.Id, '/T', '/F') -WindowStyle Hidden -PassThru
                    [void]$killer.WaitForExit(10000)
                }
                catch { try { $process.Kill() } catch { } }
            }
            else { try { $process.Kill() } catch { } }
            try { [void]$process.WaitForExit(10000) } catch { }
            return [pscustomobject]@{ ExitCode = $null; TimedOut = $true; Stdout = ''; Stderr = '' }
        }
        $process.WaitForExit()
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            TimedOut = $false
            Stdout = [string]$stdoutTask.Result
            Stderr = [string]$stderrTask.Result
        }
    }
    finally { $process.Dispose() }
}

function Get-GitEnvironment {
    param([string]$Token = '')
    # 自动任务绝不等待交互式凭据；清掉继承的 askpass/SSH 与 GIT_CONFIG_*，
    # 再按本次命令临时注入 GitHub extraheader。
    $envMap = @{
        GIT_TERMINAL_PROMPT = '0'
        GIT_ASKPASS = ''
        SSH_ASKPASS = ''
        GIT_SSH_COMMAND = ''
        GIT_SSH = ''
        GIT_SSH_VARIANT = ''
        GCM_INTERACTIVE = 'Never'
        GCM_MODAL_PROMPT = '0'
        GIT_CONFIG_COUNT = '0'
        GIT_CONFIG_PARAMETERS = ''
    }
    if ([string]::IsNullOrWhiteSpace($Token)) { return $envMap }
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('x-access-token:' + $Token))
    # GIT_CONFIG_VALUE_N 不能是空串；只注入合法的 extraheader，credential.helper
    # 由 Invoke-GitRound 的 `-c credential.helper=` 临时关闭。
    $envMap['GIT_CONFIG_COUNT'] = '1'
    $envMap['GIT_CONFIG_KEY_0'] = 'http.https://github.com/.extraheader'
    $envMap['GIT_CONFIG_VALUE_0'] = 'AUTHORIZATION: basic ' + $basic
    return $envMap
}

function Invoke-GitRound {
    param([string[]]$Arguments, [string]$Token = '', [int]$TimeoutMs = 120000)
    $git = Get-Command git.exe -ErrorAction Stop
    # 通过合法的命令行配置关闭本机 credential.helper；环境变量只负责注入可解析的 extraheader。
    $gitArguments = @('-C', $Root, '-c', 'credential.helper=') + $Arguments
    $run = Invoke-ExternalCommand -FilePath $git.Source -Arguments $gitArguments -Environment (Get-GitEnvironment $Token) -TimeoutMs $TimeoutMs -KillProcessTree
    if ($run.TimedOut) { throw ('Git 命令超时：' + (($Arguments | Select-Object -First 2) -join ' ')) }
    $combined = (([string]$run.Stdout) + "`n" + ([string]$run.Stderr)).Trim()
    if ($run.ExitCode -ne 0) {
        $safe = ConvertTo-SafeLogText $combined $script:RoundConfig 900
        if (-not $safe) { $safe = 'Git 返回非零退出码' }
        throw ('Git ' + (($Arguments | Select-Object -First 2) -join ' ') + ' 失败：' + $safe)
    }
    return [pscustomobject]@{ Output = ([string]$run.Stdout).Trim(); Stderr = ([string]$run.Stderr).Trim() }
}

function Save-ErrorCaptureLog {
    # 失败轮日志自动捕获：把本轮专属 run-*.log 复制到当天独立的 error/ 文件夹。
    #   captureExpectedFailure = 是否捕获「预期失败」（GH 间歇性阻断等）
    #   captureOtherFailures   = 是否捕获其余失败（failure / internal-error）
    #   followRetention        = 跟随日志保留天数：true 时落在当天日志目录的 error/ 子文件夹，
    #                            随日志清理一起回收；false 时落在 LocalDir\error\<日期>\，永不清理。
    param([string]$Status)
    $capture = Get-ConfigPathValue $script:RoundConfig 'logging.errorCapture' $null
    if ($null -eq $capture) { return }
    if (-not [bool](Get-ConfigPathValue $capture 'enabled' $false)) { return }
    # 只有真正的失败状态才谈得上「捕获」。此前缺这道闸：captureOtherFailures 开着时，
    # 判定用的是「不是 expected-failure 就走其他失败分支」，于是 success / up-to-date
    # 的日志也被随手复制进 error/ —— 这就是「错误目录里混着成功和已最新」的来源。
    $isExpected = ($Status -eq 'expected-failure')
    $isOtherFailure = ($Status -eq 'failure' -or $Status -eq 'internal-error')
    if (-not $isExpected -and -not $isOtherFailure) { return }
    if ($isExpected -and -not [bool](Get-ConfigPathValue $capture 'captureExpectedFailure' $true)) { return }
    if ($isOtherFailure -and -not [bool](Get-ConfigPathValue $capture 'captureOtherFailures' $true)) { return }
    if (-not $script:RunLogPath -or -not (Test-Path -LiteralPath $script:RunLogPath -PathType Leaf)) { return }
    try {
        $now = Get-Date
        if ([bool](Get-ConfigPathValue $capture 'followRetention' $true)) {
            $folder = Join-Path (Join-Path (Join-Path (Join-Path (Join-Path $LocalDir 'logs') $now.ToString('yyyy')) $now.ToString('MM')) $now.ToString('dd')) 'error'
        }
        else {
            $folder = Join-Path (Join-Path $LocalDir 'error') $now.ToString('yyyy-MM-dd')
        }
        [void][IO.Directory]::CreateDirectory($folder)
        $target = Join-Path $folder (Split-Path -Leaf $script:RunLogPath)
        Copy-Item -LiteralPath $script:RunLogPath -Destination $target -Force
        Write-RunLog ('已捕获本轮日志到：' + $target)
    }
    catch { Write-RunLog ('捕获本轮日志失败：' + $_.Exception.Message) }
}

# ------------------------- 日志根目录总表（CSV） -------------------------
# 大总表固定放在日志根目录（LocalDir\logs\，不属于任何一天），每次自动同步结束后
# 追加一行本轮详细情况，跨天总览不用翻日期目录。日志保留清理只回收年/月/日子目录，
# 总表永久保留；写失败只记进本轮日志，不影响同步本身。
function ConvertTo-CsvField {
    # CSV 字段转义：含逗号 / 引号 / 换行时用双引号包裹并翻倍内部引号
    param([AllowNull()][string]$Value)
    if ($Value -match '[",\r\n]') { return '"' + ($Value -replace '"', '""') + '"' }
    return $Value
}

function Add-SummaryCsvRow {
    param($Result, $Payload)
    try {
        $file = Join-Path (Join-Path $LocalDir 'logs') 'summary.csv'
        # CSV 要给人用 Excel/WPS 直接打开：必须带 BOM，否则无 BOM 的 UTF-8 会被按
        # ANSI/GBK 解码，中文全成乱码（日志文件自己读写才用无 BOM）。
        $utf8 = New-Object System.Text.UTF8Encoding($true)
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            $header = '结束时间,状态,用时ms,提交,推送,资源数,版本数,同步详情,结果消息,警告,阶段,本轮日志'
            [System.IO.File]::WriteAllText($file, $header + "`r`n", $utf8)
        }
        else {
            # 旧版总表是无 BOM 的 UTF-8：发现缺 BOM 就整体重写补上，避免 Excel 一直乱码
            $bytes = [System.IO.File]::ReadAllBytes($file)
            if ($bytes.Length -ge 3 -and ($bytes[0] -ne 0xEF -or $bytes[1] -ne 0xBB -or $bytes[2] -ne 0xBF)) {
                $text = [System.IO.File]::ReadAllText($file, (New-Object System.Text.UTF8Encoding($false)))
                [System.IO.File]::WriteAllText($file, $text, $utf8)
            }
        }
        # 同步详情：逐资源「id=N：同步 v1/v2；清理 v0」，无 payload（前序阶段失败）时留空
        $details = ''
        if ($null -ne $Payload) {
            $parts = @()
            foreach ($item in (Get-SafeArrayProperty $Payload 'items')) {
                if ($null -eq $item) { continue }
                $id = [string](Get-ConfigPathValue $item 'id' '')
                $versions = @((Get-SafeArrayProperty $item 'versions') | ForEach-Object { [string]$_ })
                $pruned = @((Get-SafeArrayProperty $item 'pruned') | ForEach-Object { [string]$_ })
                $desc = 'id=' + $id + '：'
                if ($versions.Count -gt 0) { $desc += '同步 ' + ($versions -join '/') } else { $desc += '无新版本' }
                if ($pruned.Count -gt 0) { $desc += '；清理 ' + ($pruned -join '/') }
                $parts += $desc
            }
            $details = $parts -join '；'
        }
        $stageParts = @()
        foreach ($stage in $Result.stages) {
            if ($null -ne $stage) { $stageParts += ([string]$stage.name + '=' + [string]$stage.status) }
        }
        $fields = @(
            (ConvertTo-CsvField $Result.finishedAt),
            (ConvertTo-CsvField $Result.status),
            (ConvertTo-CsvField ([string]$Result.durationMs)),
            (ConvertTo-CsvField ($(if ($Result.committed) { '是' } else { '否' }))),
            (ConvertTo-CsvField ($(if ($Result.pushed) { '是' } else { '否' }))),
            (ConvertTo-CsvField ($(if ($null -ne $Result.stats) { [string]$Result.stats.resources } else { '0' }))),
            (ConvertTo-CsvField ($(if ($null -ne $Result.stats) { [string]$Result.stats.versions } else { '0' }))),
            (ConvertTo-CsvField $details),
            (ConvertTo-CsvField $Result.message),
            (ConvertTo-CsvField ((@($Result.warnings) | ForEach-Object { [string]$_ }) -join '；')),
            (ConvertTo-CsvField ($stageParts -join '；')),
            (ConvertTo-CsvField $script:RunLogPath)
        )
        [System.IO.File]::AppendAllText($file, ($fields -join ',') + "`r`n", $utf8)
    }
    catch { Write-RunLog ('写入日志总表失败：' + $_.Exception.Message) }
}

function Test-GitUnsafeOperation {
    $gitDir = (Invoke-GitRound @('rev-parse', '--git-dir')).Output
    if (-not [System.IO.Path]::IsPathRooted($gitDir)) { $gitDir = Join-Path $Root $gitDir }
    foreach ($marker in @('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD')) {
        if (Test-Path -LiteralPath (Join-Path $gitDir $marker)) { return $true }
    }
    foreach ($folder in @('rebase-apply', 'rebase-merge')) {
        if (Test-Path -LiteralPath (Join-Path $gitDir $folder)) { return $true }
    }
    return $false
}

function Get-ConnectedSsid {
    try {
        $command = Get-Command netsh.exe -ErrorAction Stop
        $text = (& $command.Source wlan show interfaces 2>&1 | Out-String)
        $match = [regex]::Match($text, '(?im)^\s*SSID\s*:\s*(.*?)\s*$')
        if ($match.Success) { return $match.Groups[1].Value.Trim().Trim('"') }
    }
    catch { }
    return ''
}

function Test-TcpPort {
    param([string]$HostName, [int]$Port, [int]$TimeoutMs = 2000)
    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) { return $false }
        $client.EndConnect($async)
        return $true
    }
    catch { return $false }
    finally {
        if ($null -ne $client) { try { $client.Dispose() } catch { } }
    }
}

function Test-NetworkAvailable {
    # 「有没有网」绝不能拿 api.github.com 判断：GFW 间歇性阻断时 GitHub 的 TCP 也会失败，
    # 会把「有网但 GH 被墙」误判成「没网」，进而错误触发 WiFi 重连。这里依次探测国内
    # 高可用地址（阿里 DNS / 腾讯 DNS / 百度 443），任一连通即认为有网络连接。
    foreach ($target in @(@('223.5.5.5', 53), @('119.29.29.29', 53), @('www.baidu.com', 443))) {
        if (Test-TcpPort -HostName $target[0] -Port $target[1] -TimeoutMs 1500) { return $true }
    }
    return $false
}

function Test-GitHubReachable {
    param([int]$TimeoutMs = 8000)
    # GitHub 可达性必须验证到 HTTPS：GFW 常见形态是 TCP 三次握手放行、TLS 握手被 RST，
    # 只测 TCP 会把「被墙」误判成「可达」。
    if (-not (Test-TcpPort -HostName 'github.com' -Port 443 -TimeoutMs ([math]::Min(3000, $TimeoutMs)))) { return $false }
    try {
        # PowerShell 5.1 的默认 SecurityProtocol 可能不含 TLS 1.2，缺了就补上（只影响本进程）。
        $current = [Net.ServicePointManager]::SecurityProtocol
        if (($current -band [Net.SecurityProtocolType]::Tls12) -eq 0) {
            [Net.ServicePointManager]::SecurityProtocol = $current -bor [Net.SecurityProtocolType]::Tls12
        }
    }
    catch { }
    try {
        $request = [Net.HttpWebRequest]::Create('https://github.com/')
        $request.Method = 'HEAD'
        $request.Timeout = $TimeoutMs
        $request.ReadWriteTimeout = $TimeoutMs
        $request.AllowAutoRedirect = $false
        $request.UserAgent = 'fdn-autosync-tray'
        $response = $request.GetResponse()
        try { $response.Close() } catch { }
        return $true
    }
    catch {
        # 拿到任何 HTTP 响应（403/404/301 都算）就证明链路是通的；彻底连不上才判不可达。
        # 注意两个 PowerShell 5.1 的坑：
        #   1. 方法调用抛的异常被包装成 MethodInvocationException（原始 WebException 在
        #      InnerException 里），$_.Exception 本身没有 Response 属性；
        #   2. 本脚本开着 StrictMode 2.0，裸访问不存在的属性会抛 PropertyNotFoundException，
        #      让探测异常逃出 catch 块，把整轮炸成 internal-error。
        # 所以必须先解包再 -as 转型，绝不裸访问 .Response。
        $exception = $_.Exception
        if ($exception -isnot [Net.WebException] -and $null -ne $exception.InnerException) { $exception = $exception.InnerException }
        $webException = $exception -as [Net.WebException]
        if ($null -ne $webException -and $null -ne $webException.Response) {
            try { $webException.Response.Close() } catch { }
            return $true
        }
        Write-RunLog ('[check] 探测异常：' + $_.Exception.GetType().FullName + '：' + $_.Exception.Message)
        return $false
    }
}

function Test-TransientNetworkFailureMessage {
    # 判断 git / Node fetch 报错是否属于「网络传输层」失败（被 RST / DNS / 超时等）。
    # 只用于把「有网时的偶发网络失败」归类为预期失败；认证、合并冲突等错误绝不误判。
    param([string]$Message)
    if ([string]::IsNullOrEmpty($Message)) { return $false }
    return ($Message -match '(?i)unable to access|recv failure|connection was reset|connection refused|could not resolve host|failed to connect|could not connect|timed out|timeout|命令超时|请求超时|ssl(_| )?(read|write|connect)? ?error|network|fetch failed|UND_ERR|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|terminated|other side closed')
}

function Get-SavedWifiProfileName {
    param([string]$Ssid)
    $command = Get-Command netsh.exe -ErrorAction Stop
    $profiles = (& $command.Source wlan show profiles 2>&1 | Out-String)
    foreach ($line in ($profiles -split "`r?`n")) {
        $colon = $line.IndexOf(':')
        if ($colon -lt 0) { continue }
        $name = $line.Substring($colon + 1).Trim()
        if (-not $name) { continue }
        $detail = (& $command.Source wlan show profile name="$name" 2>&1 | Out-String)
        $ssidMatch = [regex]::Match($detail, '(?im)^\s*SSID\s+name\s*:\s*"?(.*?)"?\s*$')
        if ($ssidMatch.Success -and $ssidMatch.Groups[1].Value.Trim() -eq $Ssid) { return $name }
        if ($name -eq $Ssid) { return $name }
    }
    return ''
}

function Get-WifiProfileSsid {
    param([string]$ProfileName)
    if ([string]::IsNullOrWhiteSpace($ProfileName)) { return '' }
    try {
        $netsh = (Get-Command netsh.exe -ErrorAction Stop).Source
        $detail = (& $netsh wlan show profile name="$ProfileName" 2>&1 | Out-String)
        $ssidMatch = [regex]::Match($detail, '(?im)^\s*SSID\s+name\s*:\s*"?(.*?)"?\s*$')
        if ($ssidMatch.Success) { return $ssidMatch.Groups[1].Value.Trim().Trim('"') }
    }
    catch { }
    return ''
}

function Test-WifiProfileExists {
    param([string]$ProfileName)
    if ([string]::IsNullOrWhiteSpace($ProfileName)) { return $false }
    try {
        $netsh = (Get-Command netsh.exe -ErrorAction Stop).Source
        $profiles = (& $netsh wlan show profiles 2>&1 | Out-String)
        foreach ($line in ($profiles -split "`r?`n")) {
            $colon = $line.IndexOf(':')
            if ($colon -lt 0) { continue }
            $name = $line.Substring($colon + 1).Trim().Trim('"')
            if ($name -eq $ProfileName) { return $true }
        }
    }
    catch { }
    return $false
}

function Resolve-AutoSyncProfileName {
    # 脚本自建 WiFi 配置的命名策略：
    #   random（默认）→ fdn-autosync-<随机串>，本轮结束即删
    #   ssid          → 跟随 SSID，保留可复用
    #   custom        → 自定义名称（wifi.profileName），保留可复用
    param($Wifi, [string]$Ssid, [string]$Mode = '')
    if (-not $Mode) { $Mode = [string](Get-ConfigPathValue $Wifi 'profileNameMode' 'random') }
    if ($Mode -eq 'ssid' -and -not [string]::IsNullOrWhiteSpace($Ssid)) { return $Ssid }
    if ($Mode -eq 'custom') {
        $custom = ([string](Get-ConfigPathValue $Wifi 'profileName' '')).Trim()
        if ($custom) { return $custom }
        Write-RoundLog 'WiFi：已选择自定义配置文件名但名称为空，回退为随机命名' 'WARN'
    }
    return 'fdn-autosync-' + [guid]::NewGuid().ToString('N')
}

function Add-TemporaryWifiProfile {
    param([string]$Ssid, [string]$Password, [string]$ProfileName = '')
    $netsh = (Get-Command netsh.exe -ErrorAction Stop).Source
    if ([string]::IsNullOrWhiteSpace($ProfileName)) { $ProfileName = 'fdn-autosync-' + [guid]::NewGuid().ToString('N') }
    $safeSsid = [System.Security.SecurityElement]::Escape($Ssid)
    $safePassword = [System.Security.SecurityElement]::Escape($Password)
    $safeName = [System.Security.SecurityElement]::Escape($ProfileName)
    if (Test-WifiProfileExists $ProfileName) { $null = & $netsh wlan delete profile name="$ProfileName" 2>&1 }
    $xml = '<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>' + $safeName + '</name><SSIDConfig><SSID><name>' + $safeSsid + '</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>' + $safePassword + '</keyMaterial></sharedKey></security></MSM></WLANProfile>'
    $profilePath = Join-Path ([System.IO.Path]::GetTempPath()) ('fdn-wifi-' + [guid]::NewGuid().ToString('N') + '.xml')
    try {
        [System.IO.File]::WriteAllText($profilePath, $xml, (New-Object System.Text.UTF8Encoding($true)))
        $output = & $netsh wlan add profile filename=$profilePath user=current 2>&1
        if ($LASTEXITCODE -ne 0) { throw '无法安装临时 WiFi 配置' }
        return $ProfileName
    }
    finally { Remove-Item -LiteralPath $profilePath -Force -ErrorAction SilentlyContinue }
}

function Wait-ForWifiConnection {
    param([string]$Ssid, [int]$TimeoutSeconds = 35)
    $end = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        if ((Get-ConnectedSsid) -eq $Ssid -and (Test-NetworkAvailable)) { return $true }
        Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $end)
    return $false
}

function Remove-StaleAutoSyncWifiProfiles {
    # 上轮若被关机/断电/杀进程打断，finally 不执行，随机命名的 WiFi 配置会残留。
    # 每轮开始先扫一遍，把我们命名的残留配置清掉，保证自愈；
    # 但绝不能删当前正在使用的那个（例如用户手动连上了这个网络），否则会把人家的连接顶掉。
    $netsh = (Get-Command netsh.exe -ErrorAction Stop).Source
    $connectedSsid = Get-ConnectedSsid
    $profiles = (& $netsh wlan show profiles 2>&1 | Out-String)
    foreach ($line in ($profiles -split "`r?`n")) {
        $colon = $line.IndexOf(':')
        if ($colon -lt 0) { continue }
        $name = $line.Substring($colon + 1).Trim().Trim('"')
        if ($name -notlike 'fdn-autosync-*') { continue }
        if ($connectedSsid -and (Get-WifiProfileSsid $name) -eq $connectedSsid) {
            Write-RoundLog ('跳过清理正在使用的 WiFi 配置：' + $name) 'WARN'
            continue
        }
        try {
            $null = & $netsh wlan delete profile name="$name" 2>&1
            if ($LASTEXITCODE -eq 0) { Write-RoundLog ('已清理残留的临时 WiFi 配置：' + $name) 'WARN' }
        }
        catch { Write-RoundLog ('清理临时 WiFi 配置失败：' + $name) 'WARN' }
    }
}

function Start-WifiPreparation {
    param($Config)
    $wifi = Get-ConfigPathValue $Config 'wifi' ([pscustomobject]@{})
    $prepared = [pscustomobject]@{ ConnectedByUs = $false; CreatedProfile = $false; Ssid = ''; ProfileName = ''; StartedWithNetwork = $false; RetainProfile = $false }
    if (-not [bool](Get-ConfigPathValue $wifi 'enabled' $false)) { return $prepared }
    $ssid = [string](Get-ConfigPathValue $wifi 'ssid' '')
    if ([string]::IsNullOrWhiteSpace($ssid)) { throw 'WiFi 管理已启用但 SSID 为空' }
    # 记录本轮开始时的网络状态：开始时已有网（或已连着目标 WiFi）的话，
    # 结束阶段绝不自动断开/删除配置；只有「开始时无网、由本轮自动连上」才在结束后断开。
    $startedWithNetwork = Test-NetworkAvailable
    $prepared.StartedWithNetwork = $startedWithNetwork
    if (-not [bool](Get-ConfigPathValue $wifi 'alwaysConnect' $false) -and $startedWithNetwork) { return $prepared }
    if ((Get-ConnectedSsid) -eq $ssid) { return $prepared }

    $netsh = (Get-Command netsh.exe -ErrorAction Stop).Source
    $profileName = ''
    if ([bool](Get-ConfigPathValue $wifi 'useSavedFirst' $true)) {
        $profileName = Get-SavedWifiProfileName $ssid
        if ($profileName) { Write-RoundLog ('WiFi：使用已保存的配置「' + $profileName + '」连接') }
    }
    if (-not $profileName) { $profileName = $ssid }
    $connected = $false
    $output = & $netsh wlan connect name="$profileName" ssid="$ssid" 2>&1
    if ($LASTEXITCODE -eq 0) { $connected = Wait-ForWifiConnection $ssid 20 }
    else { Write-RoundLog ('WiFi：连接请求失败（netsh 退出码 ' + $LASTEXITCODE + '）') 'WARN' }
    if (-not $connected -and -not [string]::IsNullOrEmpty([string](Get-ConfigPathValue $wifi 'password' ''))) {
        $mode = [string](Get-ConfigPathValue $wifi 'profileNameMode' 'random')
        $retain = ($mode -eq 'ssid' -or $mode -eq 'custom')
        $desiredName = Resolve-AutoSyncProfileName $wifi $ssid $mode
        # 稳定命名（跟随 SSID / 自定义）：已有同名且 SSID 一致的配置先复用，不重复创建。
        if ($retain -and (Test-WifiProfileExists $desiredName)) {
            $existingSsid = Get-WifiProfileSsid $desiredName
            if ($existingSsid -and $existingSsid -ne $ssid) {
                Write-RoundLog ('WiFi：配置名「' + $desiredName + '」已被其他 SSID 占用，本轮改用随机配置名') 'WARN'
                $retain = $false
                $desiredName = 'fdn-autosync-' + [guid]::NewGuid().ToString('N')
            }
            else {
                Write-RoundLog ('WiFi：复用已有配置「' + $desiredName + '」连接')
                $profileName = $desiredName
                try {
                    $output = & $netsh wlan connect name="$desiredName" ssid="$ssid" 2>&1
                    if ($LASTEXITCODE -eq 0) { $connected = Wait-ForWifiConnection $ssid 25 }
                }
                catch { }
            }
        }
        if (-not $connected) {
            $temporaryProfileName = Add-TemporaryWifiProfile $ssid ([string](Get-ConfigPathValue $wifi 'password' '')) $desiredName
            $prepared.CreatedProfile = $true
            $prepared.RetainProfile = $retain
            $profileName = [string]$temporaryProfileName
            if ($retain) { Write-RoundLog ('WiFi：已保存配置不可用，改用配置「' + $profileName + '」连接（结束后保留可复用）') }
            else { Write-RoundLog ('WiFi：已保存配置不可用，改用临时配置「' + $profileName + '」连接（本轮结束即删）') }
            try {
                $output = & $netsh wlan connect name="$profileName" ssid="$ssid" 2>&1
                if ($LASTEXITCODE -eq 0) { $connected = Wait-ForWifiConnection $ssid 25 }
            }
            catch {
                # ErrorActionPreference=Stop 下 netsh 的 stderr 也可能抛 terminating error；
                # 无论如何先把本轮临时配置删掉再抛，防止残留。
                if ($prepared.CreatedProfile) {
                    $null = & $netsh wlan delete profile name="$profileName" 2>&1
                }
                throw
            }
        }
    }
    if (-not $connected) {
        if ($prepared.CreatedProfile) { $null = & $netsh wlan delete profile name="$profileName" 2>&1 }
        throw ('无法连接指定 WiFi 或联网检查未通过（SSID：' + $ssid + '）')
    }
    $prepared.ConnectedByUs = $true
    $prepared.Ssid = $ssid
    $prepared.ProfileName = $profileName
    return $prepared
}

function Complete-WifiPreparation {
    param($Config, $Prepared, [bool]$Failed)
    $wifi = Get-ConfigPathValue $Config 'wifi' ([pscustomobject]@{})
    $startedWithNetwork = [bool](Get-ConfigPathValue $Prepared 'StartedWithNetwork' $false)
    # 开始时就有网（含用户手动连上了目标 WiFi，或「总是连」强制切换过）：
    # 结束阶段保持开始时的网络现状 —— 不断开、不删除配置，避免把用户的连接顶掉。
    if ($startedWithNetwork) {
        if ($Prepared.ConnectedByUs -or $Prepared.CreatedProfile) {
            Write-RoundLog '结束阶段：开始时已有网络，保持网络现状，不执行断开与清理'
        }
        return
    }
    $retainProfile = [bool](Get-ConfigPathValue $Prepared 'RetainProfile' $false)
    $forgetOnDisconnect = [bool](Get-ConfigPathValue $wifi 'forgetOnDisconnect' $false)
    $netsh = (Get-Command netsh.exe -ErrorAction Stop).Source
    $shouldDisconnect = $Prepared.ConnectedByUs -and [bool](Get-ConfigPathValue $wifi 'disconnectAfter' $false) -and (-not $Failed -or [bool](Get-ConfigPathValue $wifi 'disconnectEvenOnFailure' $true))
    $disconnected = $false
    # 断开与删除必须互相独立：前者失败绝不能跳过后者的清理。
    if ($shouldDisconnect) {
        try {
            if ((Get-ConnectedSsid) -eq $Prepared.Ssid) {
                $null = & $netsh wlan disconnect 2>&1
                if ($LASTEXITCODE -ne 0) { Write-RoundLog '结束阶段断开 WiFi 失败' 'WARN' }
                else {
                    $disconnected = $true
                    Write-RoundLog ('结束阶段：已断开本轮连接的 WiFi（' + $Prepared.Ssid + '）')
                }
            }
            else { Write-RoundLog '结束阶段未断开：当前网络已不是本轮连接的 WiFi' 'WARN' }
        }
        catch { Write-RoundLog ('结束阶段断开 WiFi 失败：' + $_.Exception.Message) 'WARN' }
    }
    $deleteProfile = $false
    if ($Prepared.CreatedProfile) {
        if ($retainProfile) {
            # 跟随 SSID / 自定义命名：断开后保留配置以便下轮复用（除非显式勾了「并忘记」且断开成功）。
            if ($shouldDisconnect -and $forgetOnDisconnect -and $disconnected) { $deleteProfile = $true }
            else { Write-RoundLog ('结束阶段：已保留 WiFi 配置「' + $Prepared.ProfileName + '」') }
        }
        else { $deleteProfile = $true }
    }
    elseif ($shouldDisconnect -and $disconnected -and $forgetOnDisconnect) { $deleteProfile = $true }
    if ($deleteProfile) {
        try {
            $null = & $netsh wlan delete profile name="$($Prepared.ProfileName)" 2>&1
            if ($LASTEXITCODE -ne 0) { Write-RoundLog '结束阶段删除 WiFi 配置失败' 'WARN' }
            elseif ($retainProfile) { Write-RoundLog ('结束阶段：已按「并忘记」删除 WiFi 配置「' + $Prepared.ProfileName + '」') }
            else { Write-RoundLog ('结束阶段：已删除本轮临时 WiFi 配置「' + $Prepared.ProfileName + '」') }
        }
        catch { Write-RoundLog ('结束阶段删除 WiFi 配置失败：' + $_.Exception.Message) 'WARN' }
    }
}

function Invoke-NodeSync {
    param($Config)
    $runtime = Get-ConfigPathValue $Config 'runtime' ([pscustomobject]@{})
    $nodePath = [string](Get-ConfigPathValue $runtime 'nodePath' '')
    if ([string]::IsNullOrWhiteSpace($nodePath)) { $nodePath = (Get-Command node.exe -ErrorAction Stop).Source }
    if (-not (Test-Path -LiteralPath $nodePath -PathType Leaf)) { throw '配置的 Node.js 路径不存在' }
    $syncScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'sync.mjs'
    if (-not (Test-Path -LiteralPath $syncScript -PathType Leaf)) { throw '找不到共享同步入口 sync.mjs' }

    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('fdn-autosync-' + [guid]::NewGuid().ToString('N'))
    [void][System.IO.Directory]::CreateDirectory($tempDir)
    $resultFile = Join-Path $tempDir 'result.json'
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodePath
    $psi.Arguments = ConvertTo-WindowsArgument $syncScript
    $psi.WorkingDirectory = $Root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $false
    $psi.RedirectStandardError = $false
    $psi.EnvironmentVariables['LOCAL_SYNC_STEP_COMMIT'] = '0'
    $psi.EnvironmentVariables['LOCAL_SYNC_STEP_PUSH'] = '0'
    $psi.EnvironmentVariables['LOCAL_SYNC_RESULT_FILE'] = $resultFile
    # 本地运行日志里给 sync.mjs 的 stdout 每行加时间戳（GHA 不设此变量，行为不变）。
    $psi.EnvironmentVariables['AUTO_SYNC_LOG_TIMESTAMPS'] = '1'
    $githubAttempts = 0
    if (-not [int]::TryParse([string](Get-ConfigPathValue $Config 'stages.sync.githubAttempts' 2), [ref]$githubAttempts)) { $githubAttempts = 2 }
    if ($githubAttempts -gt 0) { $psi.EnvironmentVariables['AUTO_SYNC_GITHUB_ATTEMPTS'] = [string]$githubAttempts }
    $psi.EnvironmentVariables['H1111_SESSION'] = [string](Get-ConfigPathValue $Config 'credentials.H1111_SESSION' '')
    $psi.EnvironmentVariables['H1111_USER'] = [string](Get-ConfigPathValue $Config 'credentials.H1111_USER' '')
    $psi.EnvironmentVariables['H1111_PASSWORD'] = [string](Get-ConfigPathValue $Config 'credentials.H1111_PASSWORD' '')
    $psi.EnvironmentVariables['GH_TOKEN'] = [string](Get-ConfigPathValue $Config 'credentials.GH_TOKEN' '')
    foreach ($name in @('GITHUB_ACTIONS', 'GITHUB_OUTPUT', 'GITHUB_STEP_SUMMARY', 'GITHUB_REPOSITORY', 'GITHUB_REF_NAME', 'GITHUB_TOKEN')) { $psi.EnvironmentVariables[$name] = '' }
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    # 子进程输出必须显式按 UTF-8 解码：node/sync.mjs 输出 UTF-8，不指定时 .NET Framework
    # 会按系统 ANSI 代码页（中文系统 GBK）解码，stdout/stderr 全变乱码（结果文件不受影响，
    # 它是按 UTF-8 用 ReadAllText 读的）。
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
        $timeout = [math]::Max(1, [int](Get-ConfigPathValue $runtime 'syncTimeoutMinutes' 120)) * 60000
        if (-not $process.WaitForExit($timeout)) {
            try {
                $killer = Start-Process -FilePath (Join-Path $env:WINDIR 'System32\taskkill.exe') -ArgumentList @('/PID', [string]$process.Id, '/T', '/F') -WindowStyle Hidden -PassThru
                [void]$killer.WaitForExit(10000)
            }
            catch { try { $process.Kill() } catch { } }
            try { [void]$process.WaitForExit(10000) } catch { }
            throw ('同步超时（' + (Get-ConfigPathValue $runtime 'syncTimeoutMinutes' 120) + ' 分钟）')
        }
        $process.WaitForExit()
        $out = [string]$outTask.Result
        $err = [string]$errTask.Result
        Write-RunLog ('[sync] node 进程退出，退出码 ' + $process.ExitCode)
        # stdout 是 sync.mjs 的完整过程日志（树形缩进），此前直接丢弃，现在整段落入本轮运行日志；
        # stderr 只把非空行摘进 run.log，全文两份都在本轮运行日志里可查。
        if ($out) {
            Write-RunLog '[sync] ===== stdout 开始 ====='
            Write-RunLogBlock $out
            Write-RunLog '[sync] ===== stdout 结束 ====='
        }
        foreach ($line in ($err -split "`r?`n")) {
            if (-not [string]::IsNullOrWhiteSpace($line)) { Write-RoundLog ('[sync:stderr] ' + $line) }
        }
        if ($err) {
            Write-RunLog '[sync] ===== stderr 开始 ====='
            Write-RunLogBlock $err
            Write-RunLog '[sync] ===== stderr 结束 ====='
        }
        $payload = $null
        if (Test-Path -LiteralPath $resultFile -PathType Leaf) {
            try { $payload = [System.IO.File]::ReadAllText($resultFile, [Text.Encoding]::UTF8) | ConvertFrom-Json -ErrorAction Stop }
            catch { throw '共享同步结果文件格式无效' }
        }
        if ($process.ExitCode -ne 0) {
            $message = '共享同步失败（退出码 ' + $process.ExitCode + '）'
            $errors = Get-SafeArrayProperty $payload 'errors'
            if ($errors.Count -gt 0) { $message += '：' + (ConvertTo-SafeLogText ([string]$errors[0]) $Config 800) }
            return [pscustomobject]@{ Payload = $payload; Failure = $message; InternalError = $false }
        }
        if ($null -eq $payload -or $null -eq $payload.PSObject.Properties['ok'] -or $null -eq $payload.PSObject.Properties['items']) {
            return [pscustomobject]@{ Payload = $payload; Failure = '共享同步未生成完整结构化结果'; InternalError = $true }
        }
        if (-not [bool](Get-ConfigPathValue $payload 'ok' $false)) {
            $message = '共享同步报告有失败项'
            $errors = Get-SafeArrayProperty $payload 'errors'
            if ($errors.Count -gt 0) { $message += '：' + (ConvertTo-SafeLogText ([string]$errors[0]) $Config 800) }
            return [pscustomobject]@{ Payload = $payload; Failure = $message; InternalError = $false }
        }
        return [pscustomobject]@{ Payload = $payload; Failure = ''; InternalError = $false }
    }
    finally {
        $process.Dispose()
        Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Set-CommitIdentityArguments {
    param([System.Collections.Generic.List[string]]$Arguments, $Config)
    $mode = [string](Get-ConfigPathValue $Config 'stages.commit.identityMode' 'gha')
    switch ($mode) {
        'default' { }
        'custom' {
            $name = [string](Get-ConfigPathValue $Config 'stages.commit.userName' '')
            $email = [string](Get-ConfigPathValue $Config 'stages.commit.userEmail' '')
            if ($name) { $Arguments.Add('-c'); $Arguments.Add('user.name=' + $name) }
            if ($email) { $Arguments.Add('-c'); $Arguments.Add('user.email=' + $email) }
        }
        default {
            $Arguments.Add('-c'); $Arguments.Add('user.name=github-actions[bot]')
            $Arguments.Add('-c'); $Arguments.Add('user.email=github-actions[bot]@users.noreply.github.com')
        }
    }
}

function Invoke-CommitSyncData {
    param($Config, $Payload)
    $ids = New-Object System.Collections.Generic.List[string]
    foreach ($item in (Get-SafeArrayProperty $Payload 'items')) {
        if ($null -eq $item) { continue }
        $versions = Get-SafeArrayProperty $item 'versions'
        $pruned = Get-SafeArrayProperty $item 'pruned'
        $hasChanges = ($versions.Count -gt 0) -or ($pruned.Count -gt 0)
        $id = [string](Get-ConfigPathValue $item 'id' '')
        if ($hasChanges -and $id -match '^\d+$' -and -not $ids.Contains($id)) { [void]$ids.Add($id) }
    }
    if ($ids.Count -eq 0) { Write-RoundLog 'Commit：本轮没有同步数据变更'; return $false }
    $committed = $false
    foreach ($id in $ids) {
        $path = 'data/down/' + $id
        $null = Invoke-GitRound @('add', '-A', '--', $path)
        $diff = Invoke-ExternalCommand -FilePath (Get-Command git.exe -ErrorAction Stop).Source -Arguments (@('-C', $Root, 'diff', '--cached', '--quiet', '--', $path)) -Environment (Get-GitEnvironment '') -TimeoutMs 30000
        if ($diff.TimedOut) { throw '检查暂存区超时' }
        if ($diff.ExitCode -eq 0) { continue }
        if ($diff.ExitCode -ne 1) { throw '检查暂存区失败' }
        $versionList = @()
        foreach ($item in (Get-SafeArrayProperty $Payload 'items')) {
            if ([string](Get-ConfigPathValue $item 'id' '') -eq $id) {
                foreach ($v in (Get-SafeArrayProperty $item 'versions')) {
                    $versionList += [string]$v
                }
            }
        }
        $subject = '[LOCAL] 新增：内容：数据源：资源id-' + $id + '：' + (($versionList | Sort-Object -Unique) -join '&') + '呜~'
        $commitArgs = New-Object 'System.Collections.Generic.List[string]'
        Set-CommitIdentityArguments $commitArgs $Config
        $commitArgs.Add('commit'); $commitArgs.Add('--only'); $commitArgs.Add('-m'); $commitArgs.Add($subject); $commitArgs.Add('--'); $commitArgs.Add($path)
        $null = Invoke-GitRound -Arguments $commitArgs.ToArray()
        $committed = $true
        Write-RoundLog ('Commit：已提交资源 id=' + $id)
    }
    return $committed
}

function Get-UpstreamInfo {
    $branch = (Invoke-GitRound @('branch', '--show-current')).Output
    if (-not $branch) { throw '当前处于 detached HEAD，无法确定上游' }
    $remote = (Invoke-GitRound @('config', '--get', ('branch.' + $branch + '.remote'))).Output
    $merge = (Invoke-GitRound @('config', '--get', ('branch.' + $branch + '.merge'))).Output
    if (-not $remote -or -not $merge.StartsWith('refs/heads/')) { throw '当前分支上游不是可识别的远端跟踪分支' }
    $remoteBranch = $merge.Substring('refs/heads/'.Length)
    $url = (Invoke-GitRound @('remote', 'get-url', '--push', $remote)).Output
    return [pscustomobject]@{ Remote = $remote; Branch = $remoteBranch; Url = $url }
}

function Get-PushTokenForUpstream {
    param($Target = $null)
    if ($null -eq $Target) { $Target = Get-UpstreamInfo }
    $token = [string](Get-ConfigPathValue $script:RoundConfig 'credentials.PUSH_TOKEN' '')
    if ($token -and $Target.Url -match '^https://github[.]com/') { return $token }
    return ''
}

function Get-AheadCount {
    $text = (Invoke-GitRound @('rev-list', '--left-right', '--count', 'HEAD...@{upstream}')).Output
    $parts = $text -split '\s+'
    if ($parts.Count -lt 2 -or $parts[0] -notmatch '^\d+$') { throw '无法确定本地待推送提交数' }
    return [int]$parts[0]
}

function Invoke-AutoSyncRound {
    param([string]$RoundId)
    Start-RunLog $RoundId
    $result = [ordered]@{
        status = 'failure'; startedAt = (Get-Date).ToString('o'); finishedAt = ''; durationMs = 0
        message = ''; stats = $null; error = $null; stages = @(); warnings = @(); committed = $false; pushed = $false
    }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $prepared = [pscustomobject]@{ ConnectedByUs = $false; CreatedProfile = $false; Ssid = ''; ProfileName = ''; StartedWithNetwork = $false; RetainProfile = $false }
    $failed = $false
    $internalError = $false
    $expectedFailure = $false
    $syncPartialFailure = $false
    $syncFailureMessage = ''
    $skipRest = $false
    $payload = $null
    $stageList = New-Object System.Collections.ArrayList
    $mark = {
        param([string]$Name, [string]$Status, [string]$Text)
        [void]$stageList.Add([pscustomobject]@{ name = $Name; status = $Status; message = $Text })
        $line = '[' + $Name + '] ' + $Text
        Write-RoundLog $line $(if ($Status -eq 'failed') { 'ERROR' } elseif ($Status -eq 'skipped') { 'WARN' } else { 'INFO' })
        Write-RunLog $line
    }
    Write-RunLog ('===== fdn-autosync-tray 第 ' + $RoundId + ' 轮 =====')
    Write-RunLog ('开始时间：' + $result.startedAt)
    # PS 5.1 没有三元运算符，用小 scriptblock 做「开/关」映射。
    $onOff = { param($Value) if ([bool]$Value) { '开' } else { '关' } }
    $stageSwitch = 'pull={0}({1}) sync={2} commit={3}({4}) push={5} check={6} wifi={7}' -f `
        (& $onOff (Get-ConfigPathValue $script:RoundConfig 'stages.pull.enabled' $true)), `
        (Get-ConfigPathValue $script:RoundConfig 'stages.pull.strategy' 'rebase'), `
        (& $onOff (Get-ConfigPathValue $script:RoundConfig 'stages.sync.enabled' $true)), `
        (& $onOff (Get-ConfigPathValue $script:RoundConfig 'stages.commit.enabled' $true)), `
        (Get-ConfigPathValue $script:RoundConfig 'stages.commit.identityMode' 'gha'), `
        (& $onOff (Get-ConfigPathValue $script:RoundConfig 'stages.push.enabled' $true)), `
        (& $onOff (Get-ConfigPathValue $script:RoundConfig 'stages.check.enabled' $true)), `
        (& $onOff (Get-ConfigPathValue $script:RoundConfig 'wifi.enabled' $false))
    Write-RunLog ('阶段开关：' + $stageSwitch)

    try {
        # 必须先检查全仓库；脏树时不碰 WiFi、Pull、同步、Commit 或 Push。
        & $mark 'prepare' 'running' '检查工作区状态'
        $status = Invoke-GitRound @('status', '--porcelain', '--untracked-files=all')
        if ($status.Output) {
            $paths = @($status.Output -split "`r?`n" | Select-Object -First 8) -join '；'
            $message = '工作区有未提交改动，跳过本轮：' + $paths
            & $mark 'prepare' 'failed' $message
            $failed = $true; $skipRest = $true; $result.message = $message
        }
        elseif (Test-GitUnsafeOperation) {
            $message = 'Git 正处于未完成的 Merge/Rebase/Cherry-pick 等操作，跳过本轮'
            & $mark 'prepare' 'failed' $message
            $failed = $true; $skipRest = $true; $result.message = $message
        }
        else { & $mark 'prepare' 'ok' '工作区干净，继续本轮' }

        if (-not $skipRest) {
            try { Remove-StaleAutoSyncWifiProfiles }
            catch { $result.warnings += ('清理残留 WiFi 配置失败：' + $_.Exception.Message) }
            try { $prepared = Start-WifiPreparation $script:RoundConfig; & $mark 'wifi' 'ok' '联网准备完成' }
            catch {
                $wifiFailure = $_.Exception.Message
                if ([bool](Get-ConfigPathValue $script:RoundConfig 'wifi.skipOnFailure' $true)) {
                    $failed = $true; $skipRest = $true; $result.message = $wifiFailure
                    & $mark 'wifi' 'failed' $wifiFailure
                }
                else { $result.warnings += $wifiFailure; & $mark 'wifi' 'skipped' ($wifiFailure + '；配置允许继续同步') }
            }
        }

        if (-not $skipRest) {
            # GitHub 可达性检查（准备阶段：连接 WiFi 之后）：GFW 下 GH 间歇性可达，先探一轮，
            # 不可达就别让 pull/sync 撞半天超时才失败。
            #   有网但 GH 不可达 → 「预期失败」（新状态，托盘黄色警告三角，按配置可提前重试）；
            #   没网或探测异常   → 走普通 failure。
            if ([bool](Get-ConfigPathValue $script:RoundConfig 'stages.check.enabled' $true)) {
                $attempts = [math]::Max(1, [int](Get-ConfigPathValue $script:RoundConfig 'stages.check.attempts' 3))
                $waitSeconds = [math]::Max(0, [int](Get-ConfigPathValue $script:RoundConfig 'stages.check.waitSeconds' 5))
                $reachable = $false
                $networkUp = $false
                $attemptUsed = 0
                $probeMs = 0
                try {
                    for ($i = 1; $i -le $attempts; $i++) {
                        $attemptUsed = $i
                        $networkUp = Test-NetworkAvailable
                        $probe = [Diagnostics.Stopwatch]::StartNew()
                        $reachable = Test-GitHubReachable
                        $probe.Stop()
                        $probeMs = [int]$probe.ElapsedMilliseconds
                        Write-RunLog ('[check] 第 ' + $i + '/' + $attempts + ' 次尝试：GitHub ' + $(if ($reachable) { '可达' } else { '不可达' }) + '，网络连接' + $(if ($networkUp) { '正常' } else { '不可用' }) + '，耗时 ' + $probeMs + ' ms')
                        if ($reachable) { break }
                        if ($i -lt $attempts -and $waitSeconds -gt 0) { Start-Sleep -Seconds $waitSeconds }
                    }
                }
                catch {
                    # 探测流程自身出意外（StrictMode 属性访问、.NET 层异常等）时降级为
                    # 「不可达」处理，绝不让检查把整轮炸成 internal-error。
                    $checkFailure = $_.Exception.Message
                    Write-RunLog ('[check] 检查流程异常，按不可达处理：' + $_.Exception.GetType().FullName + '：' + $checkFailure)
                    $result.warnings += ('GitHub 检查异常：' + $checkFailure)
                    $reachable = $false
                    $networkUp = Test-NetworkAvailable
                }
                if ($reachable) {
                    & $mark 'check' 'ok' ('GitHub 可达（第 ' + $attemptUsed + ' 次尝试，耗时 ' + $probeMs + ' ms）')
                }
                else {
                    $failed = $true; $skipRest = $true
                    if ($networkUp) {
                        $expectedFailure = $true
                        $result.message = 'GitHub 不可达，但网络连接正常（预期失败，疑似间歇性阻断）；本轮跳过 pull/sync/commit/push'
                        & $mark 'check' 'failed' $result.message
                    }
                    else {
                        $result.message = 'GitHub 不可达，且当前没有可用的网络连接；本轮跳过 pull/sync/commit/push'
                        & $mark 'check' 'failed' $result.message
                    }
                }
            }
            else { & $mark 'check' 'skipped' 'GitHub 可达性检查已关闭' }
        }

        if (-not $skipRest) {
            if ([bool](Get-ConfigPathValue $script:RoundConfig 'stages.pull.enabled' $true)) {
                try {
                    $target = Get-UpstreamInfo
                    $token = Get-PushTokenForUpstream $target
                    $pullTimeout = [math]::Max(1, [int](Get-ConfigPathValue $script:RoundConfig 'runtime.pullTimeoutMinutes' 10)) * 60000
                    # check 探测通过 ≠ git 传输也能走通：GFW 间歇性阻断下，探测成功几十秒后
                    # git 实际传输时才被 RST 很常见。所以 fetch/pull 自身也按 check 的重试参数
                    # 多试几次；非网络类错误（认证、冲突等）不做无谓重试，直接失败。
                    $pullAttempts = [math]::Max(1, [int](Get-ConfigPathValue $script:RoundConfig 'stages.check.attempts' 3))
                    $pullWaitSeconds = [math]::Max(0, [int](Get-ConfigPathValue $script:RoundConfig 'stages.check.waitSeconds' 5))
                    $strategy = [string](Get-ConfigPathValue $script:RoundConfig 'stages.pull.strategy' 'rebase')
                    if ($strategy -eq 'ff-only') { $pullArg = '--ff-only' } else { $pullArg = '--rebase' }
                    for ($pullAttempt = 1; $pullAttempt -le $pullAttempts; $pullAttempt++) {
                        try {
                            $null = Invoke-GitRound @('fetch', $target.Remote) $token $pullTimeout
                            $null = Invoke-GitRound @('pull', $pullArg, $target.Remote, $target.Branch) $token $pullTimeout
                            break
                        }
                        catch {
                            if ($pullAttempt -ge $pullAttempts) { throw }
                            if (-not (Test-TransientNetworkFailureMessage $_.Exception.Message)) { throw }
                            Write-RoundLog ('[pull] 第 ' + $pullAttempt + '/' + $pullAttempts + ' 次尝试失败，' + $pullWaitSeconds + ' 秒后重试：' + $_.Exception.Message) 'WARN'
                            if ($pullWaitSeconds -gt 0) { Start-Sleep -Seconds $pullWaitSeconds }
                        }
                    }
                    & $mark 'pull' 'ok' ('Pull 完成（' + $strategy + '）')
                }
                catch {
                    $failed = $true; $skipRest = $true; $result.message = $_.Exception.Message
                    # 重试后仍是网络层失败且网络在线：与 check 阶段的「间歇性阻断」同源，
                    # 归类为预期失败，让托盘按更短的重试间隔尽快再来一轮。
                    if ((Test-TransientNetworkFailureMessage $result.message) -and (Test-NetworkAvailable)) { $expectedFailure = $true }
                    & $mark 'pull' 'failed' $result.message
                }
            }
            else { & $mark 'pull' 'skipped' 'Pull 阶段已关闭' }
        }

        if (-not $skipRest) {
            if ([bool](Get-ConfigPathValue $script:RoundConfig 'stages.sync.enabled' $true)) {
                try {
                    $sync = Invoke-NodeSync $script:RoundConfig
                    $payload = $sync.Payload
                    if ($sync.InternalError) { $internalError = $true; $failed = $true; $skipRest = $true; $result.message = $sync.Failure; & $mark 'sync' 'failed' $sync.Failure }
                    elseif ($sync.Failure) {
                        # GitHub 拉取被间歇性阻断时 Node 只报 fetch failed（传输层错误）。
                        # 若本机网络正常，则与 check/pull/push 阶段同口径归为「预期失败」，
                        # 让托盘按更短的预期失败间隔提前重试；若本机也没网仍记普通失败。
                        if ((Test-TransientNetworkFailureMessage $sync.Failure) -and (Test-NetworkAvailable)) {
                            $expectedFailure = $true
                            Write-RunLog '[sync] 判定为网络层失败且本机网络正常，本轮归类为预期失败'
                        }
                        # 退出码 1 只代表「存在失败项」，不代表本轮没产出：可能有部分资源已成功同步
                        # 并把版本 JSON / index.json 写进了工作区。此时必须继续走 Commit 把成功部分
                        # 提交掉，否则脏工作区会让后续每轮卡死在「工作区有未提交改动」。
                        # （本轮整体仍按 failure/expected-failure 处理，失败资源下一轮会再次尝试同步。）
                        $syncedItemCount = 0
                        if ($null -ne $payload) {
                            foreach ($item in (Get-SafeArrayProperty $payload 'items')) {
                                if ($null -eq $item) { continue }
                                $itemVersions = Get-SafeArrayProperty $item 'versions'
                                $itemPruned = Get-SafeArrayProperty $item 'pruned'
                                if ($itemVersions.Count -gt 0 -or $itemPruned.Count -gt 0) { $syncedItemCount++ }
                            }
                        }
                        if ($syncedItemCount -gt 0) {
                            $syncPartialFailure = $true
                            $syncFailureMessage = $sync.Failure
                            & $mark 'sync' 'failed' ($sync.Failure + '；已有 ' + $syncedItemCount + ' 个资源的同步结果写入工作区，本轮继续提交成功部分')
                        }
                        else { $failed = $true; $skipRest = $true; $result.message = $sync.Failure; & $mark 'sync' 'failed' $sync.Failure }
                    }
                    else { & $mark 'sync' 'ok' $(if ([bool](Get-ConfigPathValue $payload 'allLatest' $false)) { '所有软件已是最新' } else { '共享同步完成' }) }
                }
                catch { $internalError = $true; $failed = $true; $skipRest = $true; $result.message = $_.Exception.Message; & $mark 'sync' 'failed' $result.message }
            }
            else { & $mark 'sync' 'skipped' 'Sync 阶段已关闭' }
        }

        if ($skipRest) { & $mark 'commit' 'skipped' '前序阶段失败，跳过 Commit' }
        elseif (-not [bool](Get-ConfigPathValue $script:RoundConfig 'stages.commit.enabled' $true)) {
            & $mark 'commit' 'skipped' 'Commit 已关闭，本轮产物保留在工作区'
            & $mark 'push' 'skipped' 'Commit 被跳过，按要求不执行 Push'
            $skipRest = $true
            $result.message = 'Sync 完成，Commit 与 Push 均按设置跳过'
        }
        else {
            try {
                if ($null -ne $payload) { $result.committed = Invoke-CommitSyncData $script:RoundConfig $payload }
                & $mark 'commit' 'ok' $(if ($result.committed) { '同步数据提交完成' } else { '没有需要提交的新数据' })
            }
            catch { $failed = $true; $skipRest = $true; $result.message = $_.Exception.Message; & $mark 'commit' 'failed' $result.message }
        }

        # sync 部分成功的善后：无论 Commit 成败，本轮都要以 failure 收场，
        # 让失败资源下一轮重试；消息里带上 sync 阶段的原始失败原因。
        if ($syncPartialFailure) {
            $failed = $true
            if ($result.message -eq 'Sync 完成，Commit 与 Push 均按设置跳过') {
                $result.message = 'Sync 部分失败，Commit 与 Push 按设置跳过（产物留在工作区）：' + $syncFailureMessage
            }
            elseif (-not $result.message) {
                $result.message = if ($result.committed) { '共享同步部分失败（成功部分已提交，失败项下轮重试）：' + $syncFailureMessage }
                else { '共享同步部分失败（成功部分未提交）：' + $syncFailureMessage }
            }
            else { $result.message = $result.message + '；' + $syncFailureMessage }
        }

        if (-not $skipRest) {
            if (-not [bool](Get-ConfigPathValue $script:RoundConfig 'stages.push.enabled' $true)) {
                & $mark 'push' 'skipped' 'Push 阶段已关闭；本地提交保留，后续轮次可补推'
            }
            else {
                try {
                    $target = Get-UpstreamInfo
                    $aheadBefore = Get-AheadCount
                    if ($aheadBefore -le 0) {
                        & $mark 'push' 'skipped' '没有待推送的本地提交'
                    }
                    elseif ([bool](Get-ConfigPathValue $script:RoundConfig 'stages.push.skipIfDirty' $false) -and (Invoke-GitRound @('status', '--porcelain', '--untracked-files=all')).Output) {
                        & $mark 'push' 'skipped' '存在未提交改动，按设置跳过 Push'
                    }
                    else {
                        $token = Get-PushTokenForUpstream $target
                        $pushTimeout = [math]::Max(1, [int](Get-ConfigPathValue $script:RoundConfig 'runtime.pushTimeoutMinutes' 5)) * 60000
                        $null = Invoke-GitRound @('push', $target.Remote, ('HEAD:' + $target.Branch)) $token $pushTimeout
                        $aheadAfter = Get-AheadCount
                        if ($aheadAfter -gt 0) { throw ('Push 命令完成但仍有 ' + $aheadAfter + ' 个待推送提交') }
                        $result.pushed = $true
                        & $mark 'push' 'ok' ('已推送 ' + $aheadBefore + ' 个提交')
                    }
                }
                catch {
                    $failed = $true; $result.message = $_.Exception.Message
                    # 网络层失败且在线时按预期失败处理：本地提交仍保留，短间隔后自动补推。
                    if ((Test-TransientNetworkFailureMessage $result.message) -and (Test-NetworkAvailable)) { $expectedFailure = $true }
                    & $mark 'push' 'failed' $result.message
                }
            }
        }
    }
    catch {
        $internalError = $true; $failed = $true; $result.message = $_.Exception.Message
        & $mark 'internal' 'failed' $result.message
    }
    finally {
        try { Complete-WifiPreparation $script:RoundConfig $prepared $failed }
        catch { $result.warnings += ('结束阶段清理失败：' + $_.Exception.Message); Write-RoundLog $result.warnings[-1] 'WARN' }
        & $mark 'finish' 'ok' '本轮收尾完成'
    }

    $timer.Stop()
    $result.finishedAt = (Get-Date).ToString('o')
    $result.durationMs = $timer.ElapsedMilliseconds
    $result.stages = @($stageList.ToArray())
    if ($internalError) { $result.status = 'internal-error' }
    elseif ($expectedFailure) { $result.status = 'expected-failure' }
    elseif ($failed) { $result.status = 'failure' }
    elseif ($result.committed -or $result.pushed -or ($payload -and -not [bool](Get-ConfigPathValue $payload 'allLatest' $false))) { $result.status = 'success' }
    else { $result.status = 'up-to-date' }
    if (-not $result.message) {
        if ($result.status -eq 'success') { $result.message = '自动同步成功' }
        elseif ($result.status -eq 'up-to-date') { $result.message = '当前已是最新' }
        elseif ($result.status -eq 'expected-failure') { $result.message = 'GitHub 暂时不可达（预期失败）' }
        else { $result.message = '自动同步失败' }
    }
    Write-RunLog ('===== 本轮结束：' + $result.status + '，用时 ' + $result.durationMs + ' ms =====')
    Write-RunLog ('结果消息：' + $result.message)
    foreach ($warning in $result.warnings) { Write-RunLog ('警告：' + [string]$warning) }
    Save-ErrorCaptureLog $result.status
    if ($null -ne $payload) {
        $items = @()
        $versionTotal = 0
        foreach ($item in (Get-SafeArrayProperty $payload 'items')) {
            $itemVersions = Get-SafeArrayProperty $item 'versions'
            if ($itemVersions.Count -gt 0) {
                $items += $item
                $versionTotal += $itemVersions.Count
            }
        }
        if ($items.Count -gt 0) {
            $result.stats = [pscustomobject]@{ resources = $items.Count; versions = $versionTotal }
        }
    }
    Add-SummaryCsvRow -Result ([pscustomobject]$result) -Payload $payload
    return [pscustomobject]$result
}

$script:RoundConfig = $null
try {
    if ($ConfigBase64) { $ConfigJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ConfigBase64)) }
    if (-not $ConfigJson) { throw '缺少本轮配置快照' }
    $script:RoundConfig = $ConfigJson | ConvertFrom-Json -ErrorAction Stop
    Invoke-AutoSyncRound -RoundId $RunId
}
catch {
    [pscustomobject]@{
        status = 'internal-error'; startedAt = (Get-Date).ToString('o'); finishedAt = (Get-Date).ToString('o'); durationMs = 0
        message = (ConvertTo-SafeLogText $_.Exception.Message $script:RoundConfig); stats = $null
        error = $_.Exception.GetType().FullName; stages = @(); warnings = @(); committed = $false; pushed = $false
    }
}
