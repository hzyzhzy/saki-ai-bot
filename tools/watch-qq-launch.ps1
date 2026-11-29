# QQ 拉起探测 —— 长时间盯着"到底是谁在拉 QQ / 谁在弹登录窗"
#
# 背景（2026-11-29 23:59）：三个号被腾讯踢下线，QQ 登录窗反复弹。
# 已排除：bot 的重连（只连 ws）、provider.watch 自愈（只跑 SnowLuma 的 vbs）。
# 还差一条：**QQ 进程到底是被谁拉起来的** —— 父进程往往在 1 秒内就退出
#   （`cmd /c start` / vbs / explorer 都这样），所以只能高频轮询去抓。
#
# 记什么：
#   1. **所有新出现的进程**（PID / 名字 / 父 PID / 父命令行 / 自己命令行）——
#      这样能看到 QQ 出现前那一两秒有什么 launcher 起来了
#   2. QQ 进程的出现 / 消失（带窗口标题）
#   3. 每 10 秒一次状态：端口 3001/3002/3003/5600/5099、SnowLuma 进程数、bot 进程数
#
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\watch-qq-launch.ps1 -Minutes 90
# 日志：logs\qq-watch-<时间戳>.log

param(
  [int]$Minutes = 90,
  [int]$IntervalMs = 1000,
  [string]$LogFile = ''
)

$ErrorActionPreference = 'Continue'

if (-not $LogFile) {
  $LogFile = Join-Path (Get-Location) ('logs\qq-watch-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
}

function Log {
  param([string]$Msg)
  $line = (Get-Date -Format 'HH:mm:ss.fff') + ' ' + $Msg
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

# 已知进程（PID → 名字），用来找"新出现的"
$known = @{}
$deadline = (Get-Date).AddMinutes($Minutes)
$lastStatus = [datetime]::MinValue
$selfPid = $PID

Log ("=== 开始探测：${Minutes} 分钟 / 每 ${IntervalMs}ms 采一次 ===")
Log ("=== 本进程 PID=$selfPid，日志=$LogFile ===")

# 先把当前已有的进程全部登记（不算"新出现"）
Get-Process | ForEach-Object { $known[[int]$_.Id] = $_.ProcessName }

while ((Get-Date) -lt $deadline) {
  try {
    $now = @{}
    Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $now[[int]$_.Id] = $_.ProcessName }

    # ── 新出现的进程 ──
    foreach ($id in $now.Keys) {
      if ($known.ContainsKey($id)) { continue }
      $name = $now[$id]
      $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
      if (-not $cim) { Log ("[新进程] PID=$id Name=$name（已退出，查不到详情）"); continue }

      # ⚠️ 静音**我们自己的**噪音：DSH 的 subprocess runner、这个探测脚本本身、
      #    以及任何命令行里带 `qq-ai-bot` 的 pwsh（那是我在查东西时起的）
      #    —— 它们每秒都在变，不滤掉日志全是自己
      $cl = ''
      if ($cim.CommandLine) { $cl = [string]$cim.CommandLine }
      if ($cl -match 'dsh-subprocess-local' -or $cl -match 'watch-qq-launch' -or $cl -match 'DeepSeekHarness\\dsh\\node_modules') { continue }

      $isQQ = ($name -match '^QQ') -or ($cim.Name -match '^QQ')

      $self = ''
      if ($cim.CommandLine) { $self = ($cim.CommandLine -replace '\s+', ' ') }
      Log ("[新进程] PID=$id Name=$($cim.Name) 起于=$($cim.CreationDate) 父=$($cim.ParentProcessId) Path=$($cim.ExecutablePath)")
      if ($self) { Log ("          命令行: " + $self.Substring(0, [Math]::Min(300, $self.Length))) }

      # 父进程（经常已经退出了 —— 那就只能记到 PID）
      $par = Get-CimInstance Win32_Process -Filter "ProcessId=$($cim.ParentProcessId)" -ErrorAction SilentlyContinue
      if ($par) {
        $pc = ''
        if ($par.CommandLine) { $pc = ($par.CommandLine -replace '\s+', ' ') }
        Log ("          父: PID=$($par.ProcessId) Name=$($par.Name) 起于=$($par.CreationDate)")
        if ($pc) { Log ("          父命令行: " + $pc.Substring(0, [Math]::Min(300, $pc.Length))) }
        $gp = Get-CimInstance Win32_Process -Filter "ProcessId=$($par.ParentProcessId)" -ErrorAction SilentlyContinue
        if ($gp) {
          $gc = ''
          if ($gp.CommandLine) { $gc = ($gp.CommandLine -replace '\s+', ' ') }
          Log ("          祖父: PID=$($gp.ProcessId) Name=$($gp.Name)")
          if ($gc) { Log ("          祖命令行: " + $gc.Substring(0, [Math]::Min(300, $gc.Length))) }
        }
      }
      else {
        Log ("          父 PID=$($cim.ParentProcessId) 已退出（命令行抓不到 —— 这就是要盯的线索）")
      }

      if ($isQQ) {
        Log ("          ★★ 这是 QQ 相关进程 ★★")
      }
    }

    # ── 消失的进程 ──
    foreach ($id in @($known.Keys)) {
      if (-not $now.ContainsKey($id)) {
        $n = $known[$id]
        if ($n -match '^QQ') { Log ("[消失] QQ PID=$id Name=$n") }
      }
    }

    $known = $now

    # ── 每 10 秒一次状态 ──
    if (((Get-Date) - $lastStatus).TotalSeconds -ge 10) {
      $lastStatus = Get-Date
      $ports = @()
      foreach ($pt in 3001, 3002, 3003, 5600, 5099) {
        $r = Get-NetTCPConnection -LocalPort $pt -State Listen -ErrorAction SilentlyContinue
        if ($r) { $ports += "$pt=听" } else { $ports += "$pt=无" }
      }
      $slN = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -like 'C:\SnowLuma*' }).Count
      # ⚠️ 数 bot 要排掉 DSH 自己的 runner（它的命令行里也带 `qq-ai-bot` 这个路径，
      #    每次我在这个目录跑命令都会命中 ⇒ 会数出假的 bot=1/2）
      $botN = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -like '*qq-ai-bot*' -and $_.CommandLine -notlike '*dsh-subprocess-local*'
      }).Count
      $qqN = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^QQ' }).Count
      Log ("[状态] 端口 " + ($ports -join ' ') + " | SL=$slN | bot=$botN | QQ=$qqN")

      $titles = @()
      Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^QQ' -and $_.MainWindowTitle } | ForEach-Object {
        $titles += ("$($_.Id):" + $_.MainWindowTitle)
      }
      if ($titles.Count -gt 0) { Log ("[QQ窗口] " + ($titles -join ' | ')) }
    }
  }
  catch {
    Log ("[出错] " + $_.Exception.Message)
  }

  Start-Sleep -Milliseconds $IntervalMs
}

Log '=== 探测结束 ==='
