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
$exitPath = "$LogPath.exit"
if (Test-Path $exitPath) { Remove-Item $exitPath -Force }
if (Test-Path $LogPath) { Remove-Item $LogPath -Force }

$escapedWorkDir = $WorkDir.Replace("'", "''")
$escapedLog = $LogPath.Replace("'", "''")
$escapedExit = $exitPath.Replace("'", "''")

$wrapperBody = @"
`$ErrorActionPreference = 'Continue'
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

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$wrapperPath`""
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Seconds $TimeoutSeconds)

try {
  Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $info = Get-ScheduledTask -TaskName $taskName
    if ($info.State -ne "Running") {
      break
    }
    Start-Sleep -Milliseconds 500
  }
  if ((Get-ScheduledTask -TaskName $taskName).State -eq "Running") {
    Stop-ScheduledTask -TaskName $taskName
    throw "Scheduled task $taskName timed out after $TimeoutSeconds seconds"
  }
} finally {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item $wrapperPath -Force -ErrorAction SilentlyContinue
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
