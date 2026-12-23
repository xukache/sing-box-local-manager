param(
    [ValidateSet('status','enable','disable','run')][string]$Action = 'status',
    [Parameter(Mandatory=$true)][string]$NodePath,
    [Parameter(Mandatory=$true)][string]$LaunchPath
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    if ($Action -eq 'run') {
        Start-Process -FilePath $NodePath -ArgumentList @(('"' + $LaunchPath + '"'), '--no-open') -WindowStyle Hidden
        exit 0
    }
    $folder = [Environment]::GetFolderPath('Startup')
    if (!$folder) { throw 'Current-user Startup folder is unavailable.' }
    $shortcutPath = Join-Path $folder 'SingBoxLocalManager.lnk'
    $target = Join-Path $PSHOME 'powershell.exe'
    $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '" -Action run -NodePath "' + $NodePath + '" -LaunchPath "' + $LaunchPath + '"'
    $shell = New-Object -ComObject WScript.Shell
    $exists = Test-Path -LiteralPath $shortcutPath
    $owned = $false
    $sameLaunchSuffix = ' -LaunchPath "' + $LaunchPath + '"'
    if ($exists) {
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $exactMatch = $shortcut.TargetPath -eq $target -and $shortcut.Arguments -ceq $arguments
        $legacySameInstall = $shortcut.TargetPath -eq $target -and $shortcut.Arguments -like '*windows-startup.ps1"*' -and $shortcut.Arguments.EndsWith($sameLaunchSuffix, [System.StringComparison]::OrdinalIgnoreCase)
        $owned = $exactMatch -or $legacySameInstall
    }
    if ($Action -ne 'status' -and $exists -and !$owned) { throw 'Startup shortcut belongs to another installation.' }
    if ($Action -eq 'enable') {
        if (!(Test-Path -LiteralPath $NodePath) -or !(Test-Path -LiteralPath $LaunchPath)) { throw 'Startup executable or launcher is missing.' }
        $null = [System.IO.Directory]::CreateDirectory($folder)
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $target
        $shortcut.Arguments = $arguments
        $shortcut.WorkingDirectory = Split-Path -Parent $LaunchPath
        $shortcut.WindowStyle = 7
        $shortcut.Description = 'sing-box local manager'
        $shortcut.Save()
    }
    if ($Action -eq 'disable' -and $owned) { Remove-Item -LiteralPath $shortcutPath }
    $enabled = $false
    if (Test-Path -LiteralPath $shortcutPath) {
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $enabled = $shortcut.TargetPath -eq $target -and $shortcut.Arguments -ceq $arguments
    }
    if ($Action -eq 'enable' -and !$enabled) { throw 'Startup shortcut could not be verified.' }
    if ($Action -eq 'disable' -and $enabled) { throw 'Startup shortcut was not removed.' }
    @{ enabled=$enabled; path=$shortcutPath } | ConvertTo-Json -Compress
} catch {
    @{error=$_.Exception.Message} | ConvertTo-Json -Compress
    exit 1
}
