<#
.SYNOPSIS
  Registra o "chat2md sync" diário no Agendador de Tarefas do Windows.

.DESCRIPTION
  Os caminhos são calculados a partir da pasta deste script. Se uma tarefa com
  o mesmo nome já existir, ela é substituída. Use -WhatIf para só ver o que
  seria feito.

.EXAMPLE
  .\scripts\register-task.ps1 -WhatIf

.EXAMPLE
  .\scripts\register-task.ps1 -At 21:30
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    # Horário da execução diária.
    [datetime]$At = '23:00',

    [ValidateNotNullOrEmpty()]
    [string]$TaskName = 'chat2md sync'
)

$ErrorActionPreference = 'Stop'

$root   = Split-Path -Parent $PSScriptRoot
$cli    = Join-Path $root 'dist\cli.js'
$config = Join-Path $root 'chat2md.config.json'
$logDir = Join-Path $env:LOCALAPPDATA 'chat2md'
$log    = Join-Path $logDir 'sync.log'

$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty Source
if (-not $node) { throw 'Node.js não encontrado no PATH.' }
if (-not (Test-Path -LiteralPath $cli)) { throw "Não encontrei $cli. Rode 'npm run build' antes." }
if (-not (Test-Path -LiteralPath $config)) {
    throw "Não encontrei $config. Copie chat2md.config.example.json e ajuste."
}

# Com /s, o cmd remove só o primeiro e o último par de aspas, e os caminhos com
# espaço continuam entre aspas.
$arguments = '/d /s /c ""{0}" "{1}" sync >> "{2}" 2>&1"' -f $node, $cli, $log

# O chat2md procura o chat2md.config.json na pasta de trabalho.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" `
    -Argument $arguments -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -Daily -At $At

# Interactive: só roda com o usuário conectado, porque o Chrome abre uma janela.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" `
    -LogonType Interactive -RunLevel Limited

# StartWhenAvailable: roda depois, se o PC estava desligado no horário.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)

Write-Host "Tarefa:   $TaskName (todo dia às $($At.ToString('HH:mm')))"
Write-Host "Comando:  cmd.exe $arguments"
Write-Host "Pasta:    $root"
Write-Host "Log:      $log"

if ($PSCmdlet.ShouldProcess($TaskName, 'Registrar tarefa agendada')) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
        -Principal $principal -Settings $settings -Force | Out-Null
    Write-Host 'Tarefa registrada.'
}
