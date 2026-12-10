<#
.SYNOPSIS
Starts and stops a disposable Claude Code or Codex recipient for relay live checks.
Records the access rules on the profile's top-level entries first, and on stop
removes any rule added while the recipient ran.

.DESCRIPTION
Measured on 2026-12-08: a Codex session started in a read-only sandbox made
Codex's Windows sandbox add an inheritable read grant to top-level profile
entries, which broke the relay test runner. A recipient started here cannot
leave such a change behind unreported.

  Start      -Kind claude|codex -WorkDir DIR [-Name NAME] [-Mode MODE]
  Stop       -WorkDir DIR [-ReportOnly]
  CheckTrust -Kind claude|codex -WorkDir DIR
  Snapshot   -Root DIR -State FILE     (records rules; used by Start and by tests)
  Restore    -Root DIR -State FILE [-ReportOnly]

Run it with Windows PowerShell (powershell.exe), from a checkout: it uses the
relay's private-file helper. For example:

  powershell.exe -NoProfile -ExecutionPolicy Bypass -File Disposable-Recipient.ps1 -Action Start -Kind claude -WorkDir D:\checks\one
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File Disposable-Recipient.ps1 -Action Stop -WorkDir D:\checks\one
 WorkDir must be a new or empty folder that the recipient's tool already trusts
(use -Action CheckTrust -Kind claude|codex -WorkDir DIR to check beforehand).
The recipient's state is kept outside it, in an owner-only folder under
.cross-agent-relay in your profile, and Stop refuses state anyone else could
have written. Stop stops only that recipient, removes added rules and prints a
JSON report; it exits 1 if anything could not be stopped or restored, and keeps
the state so Stop can be run again (except notStarted and incomplete, which
clear the state, and stateLeft, where stopping and restoring succeeded but the
state could not be deleted); on exit 0 the state and Codex launch.cmd are
removed and a new Start may reuse the folder once it is empty. In the report,
stopped is the short ID Start printed for a Claude session, the first eight
characters of its sessionId in claude agents --json, which then no longer
lists it; for Codex it names the window's processes that were ended. Under acl:
removed lists added rules that were removed, trustedKept lists pre-existing
rules kept unchanged, restored lists pre-existing rules re-applied after being
replaced, vanished lists entries absent at Stop, unknown lists entries
unreadable at Start and left untouched, newEntries lists entries created during
the run, and failed lists entries whose rules could not be read or written;
empty removed and failed lists mean nothing was added or left broken.
Starting twice in one WorkDir is refused until Stop has run. -ReportOnly
leaves access rules as they are and keeps the state; Stop still stops the
recipient. Snapshot and Restore also take only a state file in a folder only
you can write.

Limits. Only explicit rules on the root and the entries directly in it are
compared. A rule added by anything else while the recipient ran, such as your
own sandboxed Codex, is removed too. A change to whether an entry inherits from
its parent is not detected, and an entry replaced during the run is compared
with the old one. Writing an entry's rules makes Windows recompute inherited
rules below it, which is how an inheritable grant is undone; a failure partway
is reported under failed. Entries whose rules could not be read at Start are
reported under unknown and never changed. Stop also refuses when anyone else
could write a folder above the state, such as a sandbox's write grant on
.cross-agent-relay; remove that grant by hand, then run Stop again. WorkDir is
matched as spelled, so an 8.3 short name or a junction to it finds no state.
If the clock is set back while a Codex recipient runs, Stop may not see a
recipient process that no window leads to; stop such a run by hand.

If Stop keeps failing on an error that does not clear, finish by hand: close
the recipient's window and end its processes, check that the report shows the
rules restored, then delete the state file named in the error or found under
.cross-agent-relay\disposable-recipients. If Stop refuses the state as not a
record Start wrote, it changed nothing and gives no report: check the explicit
rules on your profile's top-level entries yourself, for example with Get-Acl,
and remove grants you did not make before deleting the state.
#>
param(
    [Parameter(Mandatory)][ValidateSet('Start', 'Stop', 'CheckTrust', 'Snapshot', 'Restore')][string]$Action,
    [ValidateSet('claude', 'codex')][string]$Kind,
    [string]$WorkDir,
    [string]$Name = 'relay-disposable',
    [string]$Mode = 'auto',
    [string]$Root = $env:USERPROFILE,
    [string]$State,
    [switch]$ReportOnly
)
$ErrorActionPreference = 'Stop'

function Get-RuleKey($rule) {
    $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
    '{0}|{1}|{2}|{3}|{4}' -f $sid, [int]$rule.FileSystemRights, $rule.AccessControlType, [int]$rule.InheritanceFlags, [int]$rule.PropagationFlags
}

function Get-ExplicitRules([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    $acl = $item.GetAccessControl('Access')
    @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | ForEach-Object { Get-RuleKey $_ })
}

# The root itself and every entry directly in it. Links are recorded by their
# own rules and never followed.
function Get-Entries([string]$Base) {
    @((Get-Item -LiteralPath $Base -Force).FullName) + @(Get-ChildItem -LiteralPath $Base -Force | ForEach-Object { $_.FullName })
}

# One string per entry, so an empty rule list survives the JSON round trip;
# null marks an entry whose rules could not be read.
function Save-Snapshot([string]$Base) {
    $rules = [ordered]@{}
    foreach ($path in Get-Entries $Base) {
        try { $rules[$path] = (@(Get-ExplicitRules $path) -join "`n") } catch { $rules[$path] = $null }
    }
    $rules
}

# A recorded rule was merged into the run's grant for the same account when the
# type and flags match and the added rights include all the recorded ones.
function Test-Merged([string]$Recorded, [string]$Added) {
    $a = $Recorded.Split('|'); $b = $Added.Split('|')
    $a[0] -eq $b[0] -and $a[2] -eq $b[2] -and $a[3] -eq $b[3] -and $a[4] -eq $b[4] -and
        (([int]$a[1] -band [int]$b[1]) -eq [int]$a[1])
}

function Restore-Entry([string]$Path, [string[]]$Before, [bool]$Apply, $Report, [string[]]$Trusted) {
    $item = Get-Item -LiteralPath $Path -Force
    $acl = $item.GetAccessControl('Access')
    $added = @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) |
        Where-Object { $Before -notcontains (Get-RuleKey $_) })
    $addedKeys = @(); $removed = @(); $restored = @()
    foreach ($rule in $added) {
        $entry = [ordered]@{ path = $Path; rule = (Get-RuleKey $rule) }
        # Rewriting rules can make the owner's inherited rule explicit; never touch
        # the owner, SYSTEM or Administrators.
        if ($Trusted -contains $rule.IdentityReference.Value) { $Report.trustedKept += $entry; continue }
        $removed += $entry
        $addedKeys += $entry.rule
        if ($Apply) { [void]$acl.RemoveAccessRuleSpecific($rule) }
    }
    $current = @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | ForEach-Object { Get-RuleKey $_ })
    foreach ($key in $Before) {
        if ($current -contains $key) { continue }
        if (@($addedKeys | Where-Object { Test-Merged $key $_ }).Count) {
            if ($Apply) {
                $p = $key.Split('|')
                $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                    [Security.Principal.SecurityIdentifier]::new($p[0]), [Security.AccessControl.FileSystemRights][int]$p[1],
                    [Security.AccessControl.InheritanceFlags][int]$p[3], [Security.AccessControl.PropagationFlags][int]$p[4],
                    [Security.AccessControl.AccessControlType]$p[2]))
            }
            $restored += [ordered]@{ path = $Path; rule = $key }
        } else {
            $Report.vanished += [ordered]@{ path = $Path; rule = $key }
        }
    }
    # Reported only once written, so a failed write is listed under failed alone.
    if ($Apply -and $addedKeys.Count) { $item.SetAccessControl($acl) }
    $Report.removed += $removed
    $Report.restored += $restored
}

# Removes exactly the explicit rules present now that were not recorded. Rules
# that disappeared are reported, never recreated, unless the run's grant was
# merged into them. Each entry is handled on its own, so one failure does not
# leave the rest unrestored.
function Restore-Snapshot([string]$Base, $Recorded, [bool]$Apply) {
    $report = [ordered]@{ removed = @(); restored = @(); trustedKept = @(); unknown = @(); failed = @(); vanished = @(); newEntries = @() }
    $known = @{}
    foreach ($property in $Recorded.PSObject.Properties) {
        $known[$property.Name] = if ($null -eq $property.Value) { $null } else { ,@(([string]$property.Value).Split("`n") | Where-Object { $_ }) }
    }
    foreach ($path in Get-Entries $Base) {
        if (-not $known.ContainsKey($path)) { $report.newEntries += $path; continue }
        if ($null -eq $known[$path]) { $report.unknown += $path; continue }
        try { Restore-Entry $path $known[$path] $Apply $report $Trusted }
        catch { $report.failed += [ordered]@{ path = $path; error = $_.Exception.Message } }
    }
    $report
}

# Written whole or not at all: a file beside it is swapped in, in one step. The
# target must exist; Assert-PrivateFile creates it.
function Write-Json($value, [string]$Path) {
    $next = "$Path.next"
    [IO.File]::WriteAllText($next, ($value | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
    [IO.File]::Replace($next, $Path, [NullString]::Value)
}

# Rules for these are never removed: rewriting an entry's rules can make an
# inherited rule for the user explicit.
$Trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')

# State names the folder whose rules Stop changes and the processes it ends,
# so it lives in an owner-only folder, never in WorkDir, where others may be
# able to write or swap folders. The relay's helper creates each file in one
# step with owner-only rules, and refuses a file or folder at any level that
# anyone else could write, or a link.
$Spool = Join-Path $PSScriptRoot '..\..\MCP-Servers\bridges\relay\private-spool.ps1'
function Get-FullDir([string]$Dir) {
    [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dir)).TrimEnd('\')
}
function Get-StateFile([string]$Dir) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Dir.ToLowerInvariant()))[0..15] | ForEach-Object { $_.ToString('x2') })
    Join-Path $env:USERPROFILE ".cross-agent-relay\disposable-recipients\$hash.json"
}
# Creates the file if it is missing; throws unless the file and its folder are private.
function Assert-PrivateFile([string]$Path) {
    # The helper reads the path from stdin as UTF-8, with no mark or line ending.
    # The bytes go straight to the pipe, so no encoding can change them. On a
    # UTF-8 console the stdin writer would first add a byte-order mark
    # (measured), so it is started with the same code page and no mark. A mark
    # left by any other route makes the helper refuse, never check another path.
    $info = [Diagnostics.ProcessStartInfo]::new((Join-Path $PSHOME 'powershell.exe'), "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Spool`"")
    $info.UseShellExecute = $false; $info.RedirectStandardInput = $true; $info.CreateNoWindow = $true
    $saved = [Console]::InputEncoding
    $marked = $saved.GetPreamble().Length -gt 0
    if ($marked) { [Console]::InputEncoding = [Text.UTF8Encoding]::new($false) }
    try { $helper = [Diagnostics.Process]::Start($info) } finally { if ($marked) { [Console]::InputEncoding = $saved } }
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($Path)
    $helper.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $helper.StandardInput.Close()
    $helper.WaitForExit()
    if ($helper.ExitCode -ne 0) { throw 'Someone else could have written the state file; nothing was stopped or changed.' }
}

# A native command whose stderr output must not stop this script.
function Invoke-Native([scriptblock]$Call) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $Call 2>&1 | ForEach-Object { "$_" } | Out-String
        [pscustomobject]@{ code = $LASTEXITCODE; output = $output.Trim() }
    } finally { $ErrorActionPreference = $saved }
}

# The recipient's process tree: each child must have started after its parent,
# so a process whose parent ID was reused by the recipient is not included.
function Get-Descendants($Window) {
    $all = @(Get-CimInstance Win32_Process)
    $found = @($Window); $queue = [Collections.Queue]::new(); $queue.Enqueue($Window)
    while ($queue.Count) {
        $parent = $queue.Dequeue()
        foreach ($p in $all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.ProcessId -ne $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate }) {
            if ($found.ProcessId -notcontains $p.ProcessId) { $found += $p; $queue.Enqueue($p) }
        }
    }
    $found
}

# Kills a listed process only if the live process with that ID started when the
# listing said. Its handle is opened first, which pins the ID until the kill. A
# process whose start time cannot be read, such as an elevated one, is reported
# as unverified rather than skipped. Measured: both start times agree within 1 ms.
function Stop-Listed($Listed) {
    try { $live = Get-Process -Id $Listed.ProcessId -ErrorAction Stop } catch { return 'gone' }
    try { $null = $live.Handle; $started = $live.StartTime } catch { $started = $null }
    if ($null -eq $started) {
        # Measured: children often exit between the listing and this check once
        # their parent is killed. Only a process still there is unverified.
        $again = Get-CimInstance Win32_Process -Filter "ProcessId=$($Listed.ProcessId)"
        if ($again -and $again.CreationDate -eq $Listed.CreationDate) { return 'unverified' } else { return 'gone' }
    }
    if ([Math]::Abs(($started - $Listed.CreationDate).TotalSeconds) -ge 0.05) { return 'gone' }
    try { $live.Kill(); [void]$live.WaitForExit(5000) } catch {}
    if ($live.HasExited) { 'stopped' } else { 'running' }
}

function Get-CodexHome { if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' } }

$ThreadLock = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$'
function Get-ThreadLocks { @(Get-ChildItem -LiteralPath (Join-Path (Get-CodexHome) 'thread-writer-locks') -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match $ThreadLock }) }

# Measured on 2026-12-08: a live Codex keeps its thread's writer lock open, so
# an exclusive open fails, and its rollout can appear seconds later.
function Test-Held([string]$Path) {
    try { $handle = [IO.File]::Open($Path, 'Open', 'Read', 'None'); $handle.Close(); $false } catch { $true }
}

# The cwd a thread's rollout began in, or null when it has no rollout yet.
# When a thread was created, in UTC, from its ID: Codex thread IDs are UUIDv7,
# whose first 48 bits are milliseconds since 1970 (measured against live runs).
# Null for any other kind of ID.
function Get-ThreadCreated([string]$Id) {
    if ($Id -notmatch '^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-') { return $null }
    $ms = [Convert]::ToInt64($Matches[1] + $Matches[2], 16)
    # Past the year 9999 the conversion throws, which would end Stop before it restores.
    if ($ms -gt [DateTimeOffset]::MaxValue.ToUnixTimeMilliseconds()) { return $null }
    [DateTimeOffset]::FromUnixTimeMilliseconds($ms).UtcDateTime
}

# Whose a thread lock that appeared during the run is: own, other, or unknown
# when its rollout cannot be read. A thread created before this Start is not the
# recipient's, whatever its lock or rollout shows: a resumed thread gets a new
# lock, and about half of rollouts are compressed and unreadable here (both
# measured). A thread with no rollout yet counts as the recipient's. Otherwise
# the folder in its rollout's first line decides; it is fixed when the thread is
# created, so a rollout of any age counts. An error is the caller's to handle:
# it never makes a lock someone else's.
function Get-LockOwner($Lock, [datetime]$SinceUtc) {
    $created = Get-ThreadCreated $Lock.BaseName
    if ($null -ne $created -and $created -lt $SinceUtc.AddSeconds(-5)) { return 'other' }
    $sessions = Join-Path (Get-CodexHome) 'sessions'
    if (-not (Test-Path -LiteralPath $sessions)) { return 'own' }
    $file = Get-ChildItem -LiteralPath $sessions -Recurse -File -Filter "rollout-*$($Lock.BaseName).jsonl" -ErrorAction Stop | Select-Object -First 1
    if (-not $file) { return 'own' }
    $meta = (Get-Content -LiteralPath $file.FullName -TotalCount 1 -ErrorAction Stop) | ConvertFrom-Json -ErrorAction Stop
    if ($meta.type -ne 'session_meta' -or -not $meta.payload.cwd) { return 'unknown' }
    if ([string]::Equals([string]$meta.payload.cwd, $WorkDir, [StringComparison]::OrdinalIgnoreCase)) { 'own' } else { 'other' }
}

switch ($Action) {
    'CheckTrust' {
        if (-not $Kind -or -not $WorkDir) { throw 'CheckTrust needs -Kind and -WorkDir.' }
        $WorkDir = Get-FullDir $WorkDir
        $trusted = $false
        if ($Kind -eq 'codex') {
            $configPath = Join-Path (Get-CodexHome) 'config.toml'
            if (Test-Path -LiteralPath $configPath -PathType Leaf) {
                $raw = [IO.File]::ReadAllText($configPath)
                $key = $WorkDir.ToLowerInvariant()
                $escaped = [regex]::Escape($key)
                $m = [regex]::Match($raw, "(?m)^\[projects\.(?:'$escaped'|`"$escaped`")\]\r?\n([\s\S]*?)(?=^\[|\z)")
                if ($m.Success -and $m.Groups[1].Value -match '(?m)^\s*trust_level\s*=\s*[''"]trusted[''"]\s*$') {
                    $trusted = $true
                }
            }
        } else {
            $configPath = Join-Path $env:USERPROFILE '.claude.json'
            if (Test-Path -LiteralPath $configPath -PathType Leaf) {
                try {
                    $cfg = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
                    if ($cfg -and $cfg.projects) {
                        $normTarget = $WorkDir.Replace('\', '/').TrimEnd('/').ToLowerInvariant()
                        foreach ($prop in $cfg.projects.PSObject.Properties) {
                            $normKey = $prop.Name.Replace('\', '/').TrimEnd('/').ToLowerInvariant()
                            if ($normKey -eq $normTarget -and $prop.Value.hasTrustDialogAccepted -eq $true) {
                                $trusted = $true
                                break
                            }
                        }
                    }
                } catch {}
            }
        }
        [ordered]@{ kind = $Kind; workDir = $WorkDir; trusted = $trusted; configPath = $configPath } | ConvertTo-Json -Depth 3
        if (-not $trusted) { exit 1 }
        exit 0
    }
    'Snapshot' {
        $State = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($State))
        Assert-PrivateFile $State
        Write-Json (Save-Snapshot $Root) $State
    }
    'Restore' {
        $State = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($State))
        if (-not (Test-Path -LiteralPath $State -PathType Leaf)) { throw 'No state file there.' }
        Assert-PrivateFile $State
        $recorded = Get-Content -LiteralPath $State -Raw | ConvertFrom-Json
        $report = Restore-Snapshot $Root $recorded (-not $ReportOnly)
        $report | ConvertTo-Json -Depth 6
        if ($report.failed.Count) { exit 1 }
    }
    'Start' {
        if (-not $Kind -or -not $WorkDir) { throw 'Start needs -Kind and -WorkDir.' }
        if ($Name -notmatch '^[A-Za-z0-9-]{1,40}$') { throw 'Use a name of letters, digits and dashes.' }
        # The full folder path goes into a cmd line and a TOML key.
        $WorkDir = Get-FullDir $WorkDir
        # PowerShell also reads [ and ] in a path as a wildcard.
        if ($WorkDir -match '[%''"^!&|<>\[\]]') { throw 'Use a WorkDir without % '' " ^ ! & | < > [ or ].' }
        $stateFile = Get-StateFile $WorkDir
        if (Test-Path -LiteralPath $stateFile) { throw 'A recipient started in this WorkDir was never stopped; run Stop first.' }
        New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
        if (@(Get-ChildItem -LiteralPath $WorkDir -Force).Count) { throw 'WorkDir must be new or empty.' }
        # Created before the snapshot, so a state folder new to the profile is in it,
        # and written before launch, so Stop can restore even if the launch half fails.
        Assert-PrivateFile $stateFile
        # Everything Stop needs is written before the launch, so a Start cut off at
        # any later point leaves complete state. Nothing has been launched yet, so a
        # failure here takes the state with it.
        $launchFile = Join-Path $WorkDir 'launch.cmd'
        try {
            $record = [ordered]@{ kind = $Kind; name = $Name; root = $Root; started = (Get-Date).ToString('o'); acl = (Save-Snapshot $Root) }
            if ($Kind -eq 'codex') { $record.locksBefore = @(Get-ThreadLocks | ForEach-Object { $_.Name }) }
            Write-Json $record $stateFile
        } catch {
            # A .next never outlives its state, so one found later without it can
            # only be from a Start cut off inside the swap.
            Remove-Item -LiteralPath $stateFile, "$stateFile.next" -Force -ErrorAction SilentlyContinue; throw
        }
        $prompt = 'You are a disposable test recipient for relay delivery checks. Reply only: ready.'
        if ($Kind -eq 'claude') {
            # An empty --tools value disables every tool. Windows PowerShell before
            # 7.3 drops an empty argument to a native program, so it gets a quoted one.
            # No MCP servers either: measured on 2026-12-08, the owner's servers and
            # connectors made a no-tools session's first request exceed the context limit.
            $noTools = if ($PSVersionTable.PSVersion -lt [version]'7.3') { '""' } else { '' }
            Push-Location -LiteralPath $WorkDir
            try { $run = Invoke-Native { claude --bg -n $Name --model haiku --effort low --permission-mode $Mode --strict-mcp-config --tools $noTools -- $prompt } }
            finally { Pop-Location }
            $short = [regex]::Match($run.output, 'claude stop ([0-9a-f]{8})').Groups[1].Value
            if (-not $short) { throw "Claude did not report a background session (exit $($run.code)): $($run.output)" }
            $record.shortId = $short
            Write-Json $record $stateFile
        } else {
            # Codex also starts the helpers of the owner's plugins and hooks; Stop ends
            # them with the recipient, as they are its descendants. Stop finds the window
            # by its command line, so nothing about it needs recording after launch.
            $key = $WorkDir.ToLowerInvariant()
            $launch = @('@echo off', "title $Name (disposable relay test recipient)",
                ('codex --sandbox read-only --ask-for-approval never -c model_reasoning_effort="low" -c "projects.''{0}''.trust_level=\"trusted\"" "{1}"' -f $key, $prompt))
            [IO.File]::WriteAllLines($launchFile, $launch)
            $window = Start-Process -FilePath cmd.exe -ArgumentList "/k `"$launchFile`"" -WorkingDirectory $WorkDir -PassThru
            $record.windowId = $window.Id
        }
        $record.Remove('acl')
        $record | ConvertTo-Json -Depth 4
    }
    'Stop' {
        if (-not $WorkDir) { throw 'Stop needs -WorkDir.' }
        $WorkDir = Get-FullDir $WorkDir
        $stateFile = Get-StateFile $WorkDir
        if (-not (Test-Path -LiteralPath $stateFile -PathType Leaf)) {
            if (Test-Path -LiteralPath "$stateFile.next" -PathType Leaf) {
                throw "Start was interrupted or failed while saving its state; the record should be in $stateFile.next. Rename it to $(Split-Path -Leaf $stateFile), then run Stop again; if Stop then refuses it as not a record Start wrote, nothing was launched and both can be deleted. Nothing was stopped or changed."
            }
            throw 'No recipient was started in this WorkDir, as spelled; use the spelling Start was given. Nothing was stopped or changed.'
        }
        Assert-PrivateFile $stateFile
        # Start creates the state empty, then replaces it whole with the record
        # before it launches anything: only an empty state means Start was cut off.
        # Any other state that cannot be read is kept and nothing is changed, since
        # it may hold the only record of the rules to restore.
        try { $text = [IO.File]::ReadAllText($stateFile) }
        catch { throw "The state could not be read, so nothing was stopped or changed; run Stop again once nothing else has it open. $($_.Exception.Message)" }
        if (-not $text.Trim()) {
            if (Test-Path -LiteralPath "$stateFile.next") { Remove-Item -LiteralPath "$stateFile.next" -Force -ErrorAction SilentlyContinue }
            if (-not (Test-Path -LiteralPath "$stateFile.next")) { Remove-Item -LiteralPath $stateFile -Force -ErrorAction SilentlyContinue }
            $gone = -not (Test-Path -LiteralPath $stateFile) -and -not (Test-Path -LiteralPath "$stateFile.next")
            [ordered]@{ incomplete = 'Start was cut off before it launched anything; ' + $(if ($gone) { 'its state was removed.' } else { 'its state could not be removed; run Stop again.' }) } | ConvertTo-Json
            exit 1
        }
        try { $record = $text | ConvertFrom-Json } catch { $record = $null }
        if ($null -eq $record -or $null -eq $record.acl -or -not $record.root) {
            throw "The state at $stateFile is not a record Start wrote, so it was kept and nothing was stopped or changed."
        }
        $result = [ordered]@{ kind = $record.kind; name = $record.name }
        $exit = 0
        # Set when Stop should be run again: a recipient or a rule it could not handle.
        $retry = $false
        # Whatever goes wrong while finding and stopping the recipient, the rules
        # are still restored and the state is kept so Stop can be run again.
        try {
            if ($record.kind -eq 'claude') {
                if ($record.shortId) {
                    $stop = Invoke-Native { claude stop $record.shortId }
                    if ($stop.code -eq 0) {
                        $result.stopped = $record.shortId
                        $removed = Invoke-Native { claude rm $record.shortId }
                        if ($removed.code -ne 0) { $result.removeFailed = $removed.output }
                    } else { $result.stopFailed = $stop.output; $exit = 1; $retry = $true }
                } else {
                    $result.notStarted = "Start recorded no session ID; check claude agents for a session named $($record.name)."
                    $exit = 1
                }
            } else {
                $result.stopped = @(); $result.stillRunning = @(); $result.unverified = @(); $result.locksRemoved = @()
                $since = [datetime]::Parse($record.started)
                $sinceUtc = $since.ToUniversalTime()
                # The recipient's window, found from what only Start makes: cmd.exe
                # running exactly this WorkDir's launch file, as you, started after Start
                # began. Nothing written after the launch is needed to find it. Times are
                # compared in UTC, so a clock change cannot hide a window.
                $launchLine = '^\s*(?:"[^"]*\\cmd\.exe"|[^"\s]*cmd\.exe)\s+/k\s+"' + [regex]::Escape((Join-Path $WorkDir 'launch.cmd')) + '"\s*$'
                $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
                $mine = @(Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" | Where-Object {
                        # A window that closes before its owner is read is not counted.
                        $_.CommandLine -match $launchLine -and (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid -eq $me })
                $windows = @($mine | Where-Object { $_.CreationDate.ToUniversalTime() -ge $sinceUtc })
                if ($mine.Count -gt $windows.Count) {
                    $result.olderWindows = 'A window running this launch file started before this Start; it was not touched. Close it, then run Stop again.'
                    $exit = 1; $retry = $true
                }
                foreach ($window in $windows) {
                    foreach ($p in Get-Descendants $window | Sort-Object CreationDate -Descending) {
                        switch (Stop-Listed $p) {
                            'stopped' { $result.stopped += $p.Name }
                            'running' { $result.stillRunning += $p.Name; $exit = 1; $retry = $true }
                            'unverified' { $result.unverified += $p.Name; $exit = 1; $retry = $true }
                        }
                    }
                }
                if (-not $windows.Count) { $result.notFound = 'No recipient window is running; no process was touched.' }
                # A live Codex holds its thread lock open (measured). A held lock that may
                # be the recipient's means it may still run, perhaps as a process whose
                # parent has exited, which no window leads to: Stop fails and keeps the
                # state. The recipient's unheld locks are removed; one whose owner is
                # unknown is kept; never Codex's coordination lock.
                $result.stillHeld = @(); $result.locksUnknown = @(); $result.lockErrors = @()
                $candidates = @(foreach ($lock in @(Get-ThreadLocks | Where-Object { @($record.locksBefore) -notcontains $_.Name -and $_.CreationTimeUtc -ge $sinceUtc.AddSeconds(-1) })) {
                    try { $owner = Get-LockOwner $lock $sinceUtc }
                    catch { $result.lockErrors += "$($lock.Name): $($_.Exception.Message)"; $owner = 'unknown' }
                    if ($owner -ne 'other') { [pscustomobject]@{ lock = $lock; owner = $owner; held = (Test-Held $lock.FullName) } }
                })
                foreach ($c in $candidates) {
                    if ($c.held) { $result.stillHeld += $c.lock.Name }
                    elseif ($c.owner -eq 'unknown') { $result.locksUnknown += $c.lock.Name }
                }
                if ($result.stillHeld.Count) {
                    $result.stillHeldNote = 'Held by the recipient, or by a Codex thread created during the run in another session whose rollout is missing or unreadable (see lockErrors); run Stop again once that session has written one or closed.'
                    $exit = 1; $retry = $true
                }
                elseif (-not $retry) {
                    foreach ($c in @($candidates | Where-Object owner -eq 'own')) {
                        if (Test-Held $c.lock.FullName) { continue }
                        try { Remove-Item -LiteralPath $c.lock.FullName -Force; $result.locksRemoved += $c.lock.Name } catch {}
                    }
                }
            }
        } catch {
            $result.error = "Stopping the recipient failed: $($_.Exception.Message) Rules were still restored; run Stop again."
            $exit = 1; $retry = $true
        }
        try {
            $result.acl = Restore-Snapshot $record.root $record.acl (-not $ReportOnly)
            if ($result.acl.failed.Count) { $exit = 1; $retry = $true }
        } catch {
            $result.aclError = "No rule was restored: $($_.Exception.Message) The state was kept; run Stop again once $($record.root) can be read."
            $exit = 1; $retry = $true
        }
        # Kept while a recipient or a rule is left to handle, or after a report-only
        # stop, so Stop can finish later. A recipient that never reported a session
        # cannot be stopped from here; its state goes, and the report says so.
        if (-not $retry -and -not $ReportOnly) {
            if ($record.kind -eq 'codex') {
                $launchFile = Join-Path $WorkDir 'launch.cmd'
                if (Test-Path -LiteralPath $launchFile -PathType Leaf) {
                    try { Remove-Item -LiteralPath $launchFile -Force; $result.launchRemoved = $true } catch {}
                }
            }
            try {
                if (Test-Path -LiteralPath "$stateFile.next") { Remove-Item -LiteralPath "$stateFile.next" -Force }
                Remove-Item -LiteralPath $stateFile -Force
            }
            catch { $result.stateLeft = "Done, but the state could not be removed: $($_.Exception.Message)"; $exit = 1 }
        }
        $result | ConvertTo-Json -Depth 6
        exit $exit
    }
}
