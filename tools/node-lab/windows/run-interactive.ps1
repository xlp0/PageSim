param(
  [Parameter(Mandatory = $true)]
  [string]$Command,
  [Parameter(Mandatory = $false)]
  [string]$WorkDir = (Get-Location).Path,
  [Parameter(Mandatory = $false)]
  [string]$LogPath = "",
  [Parameter(Mandatory = $false)]
  [int]$TimeoutSeconds = 1800
)

$ErrorActionPreference = "Stop"

$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$taskName = "TKN-Lab-$stamp-$PID"
if ([string]::IsNullOrWhiteSpace($LogPath)) {
  $LogPath = Join-Path $env:TEMP "$taskName.log"
}
$logDir = Split-Path -Parent $LogPath
if ($logDir -and -not (Test-Path $logDir)) {
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

$wrapperPath = Join-Path $env:TEMP "$taskName.ps1"
$brokerDir = Join-Path $env:TEMP "$taskName-fw"
New-Item -ItemType Directory -Path $brokerDir -Force | Out-Null
$exitPath = "$LogPath.exit"
if (Test-Path $exitPath) { Remove-Item $exitPath -Force }
if (Test-Path $LogPath) { Remove-Item $LogPath -Force }

$escapedWorkDir = $WorkDir.Replace("'", "''")
$escapedLog = $LogPath.Replace("'", "''")
$escapedExit = $exitPath.Replace("'", "''")
$escapedBroker = $brokerDir.Replace("'", "''")

$wrapperBody = @"
`$ErrorActionPreference = 'Continue'
`$env:NODE_LAB_WIN_FIREWALL_BROKER_DIR = '$escapedBroker'
Set-Location '$escapedWorkDir'
try {
  & {
$Command
  } *>&1 | Out-File -FilePath '$escapedLog' -Encoding utf8
  `$code = if (`$null -ne `$LASTEXITCODE) { [int]`$LASTEXITCODE } else { 0 }
} catch {
  `$_ | Out-String | Out-File -FilePath '$escapedLog' -Append -Encoding utf8
  `$code = 1
}
Set-Content -Path '$escapedExit' -Value `$code -Encoding ascii
exit `$code
"@
Set-Content -Path $wrapperPath -Value $wrapperBody -Encoding utf8

$activeRules = [System.Collections.Generic.HashSet[string]]::new()

function Invoke-FirewallBroker {
  $reqPath = Join-Path $brokerDir "request.json"
  if (-not (Test-Path $reqPath)) { return }
  $replyPath = Join-Path $brokerDir "reply.json"
  $replyTmp = Join-Path $brokerDir "reply.tmp"
  $req = $null
  try {
    $req = Get-Content -Path $reqPath -Raw | ConvertFrom-Json
  } catch {
    return
  }
  Remove-Item -Path $reqPath -Force -ErrorAction SilentlyContinue
  $reply = @{ id = $req.id; ok = $false; error = "" }
  try {
    $ruleName = [string]$req.ruleName
    if ($ruleName -notmatch '^TKN-Offline-Block-[A-Za-z0-9-]+$') {
      throw "Invalid firewall rule name: $ruleName"
    }
    if ($req.action -eq "add") {
      $program = [string]$req.program
      if ($program -notmatch '\.exe$' -or -not (Test-Path -Path $program -PathType Leaf)) {
        throw "Invalid executable path for firewall rule: $program"
      }
      New-NetFirewallRule -DisplayName $ruleName -Direction Outbound -Action Block -Program $program -RemoteAddress '0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','::/128','::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' | Out-Null
      $r = Get-NetFirewallRule -DisplayName $ruleName
      if (-not $r -or $r.Enabled -ne 'True') { throw 'Windows Firewall block rule not active' }
      [void]$activeRules.Add($ruleName)
      $reply.ok = $true
    } elseif ($req.action -eq "remove") {
      Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
      [void]$activeRules.Remove($ruleName)
      $reply.ok = $true
    } else {
      throw "Unknown broker action: $($req.action)"
    }
  } catch {
    $reply.error = $_ | Out-String
  }
  [System.IO.File]::WriteAllText($replyTmp, ($reply | ConvertTo-Json -Compress), [System.Text.UTF8Encoding]::new($false))
  Move-Item -Path $replyTmp -Destination $replyPath -Force
}

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$wrapperPath`""
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds $TimeoutSeconds)

try {
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    Invoke-FirewallBroker
    $info = Get-ScheduledTask -TaskName $taskName
    if ($info.State -ne "Running") {
      Invoke-FirewallBroker
      break
    }
    Start-Sleep -Milliseconds 200
  }
  if ((Get-ScheduledTask -TaskName $taskName).State -eq "Running") {
    Stop-ScheduledTask -TaskName $taskName
    throw "Scheduled task $taskName timed out after $TimeoutSeconds seconds"
  }
} finally {
  foreach ($r in @($activeRules)) {
    Remove-NetFirewallRule -DisplayName $r -ErrorAction SilentlyContinue
  }
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item $wrapperPath -Force -ErrorAction SilentlyContinue
  Remove-Item $brokerDir -Recurse -Force -ErrorAction SilentlyContinue
}

$exitCode = 1
if (Test-Path $exitPath) {
  $raw = (Get-Content $exitPath -Raw).Trim()
  if ($raw -match '^-?\d+$') {
    $exitCode = [int]$raw
  }
  Remove-Item $exitPath -Force -ErrorAction SilentlyContinue
}
if (Test-Path $LogPath) {
  Get-Content $LogPath
}
Write-Output "LOG_PATH=$LogPath"
exit $exitCode
