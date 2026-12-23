# Замер на Windows x64. Все параметры уходят в run.mjs и перекрывают значения ниже:
#   powershell -ExecutionPolicy Bypass -File experiments\performance\run-windows-x64.ps1
#   ... run-windows-x64.ps1 --profile 4k
#   ... run-windows-x64.ps1 --exe "$env:LOCALAPPDATA\Programs\InnerLight\InnerLight.exe" --label win-release
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')

function Stop-Run($why) { Write-Host "ОСТАНОВКА: $why" -ForegroundColor Red; exit 2 }
if ($env:OS -ne 'Windows_NT') { Stop-Run 'это сценарий для Windows' }
if ((Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture -ne 9) { Stop-Run 'нужен процессор x64 (на ARM замер x64-сборки шёл бы через эмуляцию)' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-Run 'нет Node.js (нужен 22 или новее, x64)' }
if ((node -p "process.arch") -ne 'x64') { Stop-Run 'Node.js не x64' }
if ([int](node -p "process.versions.node.split('.')[0]") -lt 22) { Stop-Run "нужен Node.js 22 или новее, а здесь $(node -v)" }
$battery = Get-CimInstance Win32_Battery | Select-Object -First 1
if ($battery -and $battery.BatteryStatus -eq 1) { Write-Warning 'Компьютер работает от батареи — подключите питание' }

$build = $true
$tag = (git rev-parse --short HEAD 2>$null)
if (-not $tag) { $tag = 'nogit' }
foreach ($x in $args) {
  if ($x -like '--exe*') { $build = $false; $tag = 'installed' }
  elseif ($x -like '--app*') { $build = $false; $tag = 'other' }
  elseif ($x -eq '--help') { $build = $false }
}

if (-not (Test-Path node_modules)) { npm ci; if ($LASTEXITCODE) { Stop-Run 'npm ci не прошёл' } }
if ($build) { npm run app:build; if ($LASTEXITCODE) { Stop-Run 'сборка не прошла' } }

# экран и система не засыпают, пока идёт замер
Add-Type -Namespace Perf -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void][Perf.Power]::SetThreadExecutionState([uint32]2147483651)
try {
  node experiments/performance/run.mjs --profile full --label "win-x64-$tag-$(Get-Date -Format 'MMdd-HHmm')" @args
  $code = $LASTEXITCODE
} finally {
  [void][Perf.Power]::SetThreadExecutionState([uint32]2147483648)
}
exit $code
