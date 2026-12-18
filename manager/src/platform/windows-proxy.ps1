param(
    [ValidateSet('status','enable','restore')][string]$Action = 'status',
    [Parameter(Mandatory=$true)][string]$Journal,
    [int]$Port = 2334,
    [string]$Bypass = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$registryPath = 'Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$names = @('ProxyEnable','ProxyServer','ProxyOverride','AutoConfigURL','AutoDetect')

function Read-Values {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($registryPath, $false)
    if ($null -eq $key) { throw 'Windows Internet Settings is unavailable.' }
    try {
        $values = [ordered]@{}
        $existing = $key.GetValueNames()
        foreach ($name in $names) {
            $found = $existing -contains $name
            $values[$name] = [ordered]@{
                exists = $found
                kind = if ($found) { $key.GetValueKind($name).ToString() } else { 'String' }
                value = if ($found) { $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { $null }
            }
        }
        return $values
    } finally { $key.Dispose() }
}
function Write-Values($values) {
    # .NET also requires the writable permission-check mode for SetValue.
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($registryPath, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [System.Security.AccessControl.RegistryRights]::SetValue)
    if ($null -eq $key) { throw 'Current-user proxy settings cannot be changed.' }
    try {
        foreach ($name in $names) {
            $entry = $values[$name]
            if ($entry.exists) {
                $kind = [System.Enum]::Parse([Microsoft.Win32.RegistryValueKind], [string]$entry.kind)
                $value = if ($entry.kind -eq 'DWord') { [int]$entry.value } else { $entry.value }
                $key.SetValue($name, $value, $kind)
            } else { $key.DeleteValue($name, $false) }
        }
    } finally { $key.Dispose() }
}
function Notify-Windows {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ManagerWinInet {
    [DllImport("wininet.dll", SetLastError=true)]
    public static extern bool InternetSetOption(IntPtr h, int option, IntPtr buffer, int length);
}
'@
    $changed = [ManagerWinInet]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)
    $refreshed = [ManagerWinInet]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)
    if (!$changed -or !$refreshed) { throw 'Windows could not refresh proxy settings.' }
}
function Read-Journal {
    if (!(Test-Path -LiteralPath $Journal)) { return $null }
    $raw = Get-Content -Raw -Encoding UTF8 -LiteralPath $Journal | ConvertFrom-Json
    if ($raw.schema -ne 1) { throw 'Unrecognized proxy recovery record.' }
    $record = @{before=@{};expected=@{};phase=if ($raw.phase -eq 'applying') {'applying'} else {'active'}}
    if ($null -ne $raw.previousExpected) { $record.previousExpected = @{} }
    foreach ($name in $names) {
        $groups = @('before','expected')
        if ($record.ContainsKey('previousExpected')) { $groups += 'previousExpected' }
        foreach ($group in $groups) {
            $entry = $raw.$group.$name
            if ($null -eq $entry -or $entry.kind -notin @('String','ExpandString','DWord')) { throw 'Invalid proxy recovery record.' }
            $record[$group][$name] = @{exists=[bool]$entry.exists;kind=[string]$entry.kind;value=$entry.value}
        }
    }
    return $record
}
function Values-Match($actual,$expected) {
    foreach ($name in $names) {
        # WinINET may remove AutoDetect=0 while refreshing the settings.
        if ($name -eq 'AutoDetect') {
            $actualOff = !$actual[$name].exists -or ($actual[$name].kind -eq 'DWord' -and [int]$actual[$name].value -eq 0)
            $expectedOff = !$expected[$name].exists -or ($expected[$name].kind -eq 'DWord' -and [int]$expected[$name].value -eq 0)
            if ($actualOff -and $expectedOff) { continue }
        }
        if ($actual[$name].exists -ne $expected[$name].exists) { return $false }
        if ($actual[$name].exists -and ($actual[$name].kind -ne $expected[$name].kind -or [string]$actual[$name].value -cne [string]$expected[$name].value)) { return $false }
    }
    return $true
}
function Write-Journal($record) {
    $temporary = $Journal + '.tmp'
    [System.IO.File]::WriteAllText($temporary, ($record | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))
    if (Test-Path -LiteralPath $Journal) { [System.IO.File]::Replace($temporary, $Journal, [NullString]::Value) }
    else { [System.IO.File]::Move($temporary, $Journal) }
}
function Is-Partial-Application($actual,$record) {
    if ($record.phase -ne 'applying') { return $false }
    foreach ($name in $names) {
        $a = $actual[$name]
        $old = if ($record.ContainsKey('previousExpected')) { $record.previousExpected[$name] } else { $record.before[$name] }
        $new = $record.expected[$name]
        $isOld = $a.exists -eq $old.exists -and (!$a.exists -or ($a.kind -eq $old.kind -and [string]$a.value -ceq [string]$old.value))
        $isNew = $a.exists -eq $new.exists -and (!$a.exists -or ($a.kind -eq $new.kind -and [string]$a.value -ceq [string]$new.value))
        if (!$isOld -and !$isNew) { return $false }
    }
    return $true
}
function Restore-Proxy {
    $record = Read-Journal
    if ($null -eq $record) { return @{restored=$false;conflict=$false} }
    $actual = Read-Values
    if (Values-Match $actual $record.before) {
        Remove-Item -LiteralPath $Journal
        return @{restored=$false;conflict=$false}
    }
    if (!(Values-Match $actual $record.expected) -and !(Is-Partial-Application $actual $record)) {
        Remove-Item -LiteralPath $Journal
        return @{restored=$false;conflict=$true}
    }
    Write-Values $record.before
    Notify-Windows
    Remove-Item -LiteralPath $Journal
    return @{restored=$true;conflict=$false}
}
try {
    $result = @{}
    if ($Action -eq 'restore') { $result = Restore-Proxy }
    if ($Action -eq 'enable') {
        if ($Port -lt 1 -or $Port -gt 65535) { throw 'Invalid proxy port.' }
        if ($Bypass -and ($Bypass.Split(';') | Where-Object { $_.Length -gt 255 -or $_ -notmatch '^(\*\.)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$' })) { throw 'Invalid bypass domains.' }
        $record = Read-Journal
        if ($null -ne $record -and !(Values-Match (Read-Values) $record.expected)) {
            throw 'Proxy settings were changed externally. Restore the recovery record before enabling again.'
        }
        $before = if ($null -eq $record) { Read-Values } else { $record.before }
        $previousExpected = if ($null -eq $record) { $null } else { $record.expected }
        $expected = [ordered]@{
            ProxyEnable = @{exists=$true;kind='DWord';value=1}
            ProxyServer = @{exists=$true;kind='String';value="http=127.0.0.1:$Port;https=127.0.0.1:$Port"}
            ProxyOverride = @{exists=$true;kind='String';value=('<local>;localhost;127.*;[::1]' + $(if ($Bypass) { ';' + $Bypass } else { '' }))}
            AutoConfigURL = @{exists=$false;kind='String';value=$null}
            AutoDetect = @{exists=$true;kind='DWord';value=0}
        }
        if ($null -eq $record -or !(Values-Match (Read-Values) $expected)) {
            $record = @{schema=1;phase='applying';before=$before;expected=$expected}
            if ($null -ne $previousExpected) { $record.previousExpected = $previousExpected }
            $null = [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($Journal))
            Write-Journal $record
            try {
                Write-Values $expected
                Notify-Windows
                if (!(Values-Match (Read-Values) $expected)) { throw 'Windows proxy settings could not be verified after applying.' }
                $record.phase = 'active'
                $record.Remove('previousExpected')
                Write-Journal $record
            } catch {
                $applyError = $_
                try { $null = Restore-Proxy }
                catch { throw ($applyError.Exception.Message + '; Proxy recovery failed: ' + $_.Exception.Message) }
                throw $applyError
            }
        }
    }
    $current = Read-Values
    $record = Read-Journal
    $result.enabled = $current.ProxyEnable.exists -and [int]$current.ProxyEnable.value -eq 1
    $result.server = if ($current.ProxyServer.exists) { [string]$current.ProxyServer.value } else { '' }
    $result.owned = $null -ne $record -and (Values-Match $current $record.expected)
    $result.recoveryPending = $null -ne $record
    $result | ConvertTo-Json -Compress
} catch {
    @{error=$_.Exception.Message} | ConvertTo-Json -Compress
    exit 1
}
