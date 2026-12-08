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

  Start    -Kind claude|codex -WorkDir DIR [-Name NAME] [-Mode MODE]
  Stop     -WorkDir DIR [-ReportOnly]
  Snapshot -Root DIR -State FILE     (records rules; used by Start and by tests)
  Restore  -Root DIR -State FILE [-ReportOnly]

Run it with Windows PowerShell (powershell.exe), from a checkout: it uses the
relay's private-file helper. WorkDir must be a new or empty folder that the
recipient's tool already trusts. The recipient's state is kept outside it, in
an owner-only folder under .cross-agent-relay in your profile, and Stop refuses
state anyone else could have written. Stop stops only that recipient, removes
added rules and prints a JSON report; it exits 1 if anything could not be
stopped or restored, and keeps the state so Stop can be run again. -ReportOnly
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
#>
param(
    [Parameter(Mandatory)][ValidateSet('Start', 'Stop', 'Snapshot', 'Restore')][string]$Action,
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

function Write-Json($value, [string]$Path) {
    [IO.File]::WriteAllText($Path, ($value | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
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
    # A redirected stdin writer adds a byte-order mark on a UTF-8 console
    # (measured), so stdin is a file holding exactly those bytes. Others may
    # write in the temp folder, so the file is created in one step with rules
    # for you alone, and held open without sharing deletion until the helper is
    # done: nobody else may write it, and nobody can replace or delete it. The
    # redirect opens it only if writes are shared too (measured).
    $pathFile = Join-Path ([IO.Path]::GetTempPath()) ('disposable-recipient-' + [guid]::NewGuid().ToString('n'))
    $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetOwner($owner)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'Allow'))
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes($Path)
    $code = $null
    $writer = [IO.FileStream]::new($pathFile, 'CreateNew', [Security.AccessControl.FileSystemRights]::Write, 'ReadWrite', 4096, 'None', $acl)
    try {
        $writer.Write($bytes, 0, $bytes.Length)
        $writer.Flush($true)
        $helper = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Spool`"" `
            -RedirectStandardInput $pathFile -NoNewWindow -Wait -PassThru
        $code = $helper.ExitCode
    } finally { $writer.Dispose(); Remove-Item -LiteralPath $pathFile -Force -ErrorAction SilentlyContinue }
    if ($code -ne 0) { throw 'Someone else could have written the state file; nothing was stopped or changed.' }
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
function Get-RolloutCwd([string]$Id, [datetime]$Since) {
    $sessions = Join-Path (Get-CodexHome) 'sessions'
    if (-not (Test-Path -LiteralPath $sessions)) { return $null }
    $file = Get-ChildItem -LiteralPath $sessions -Recurse -File -Filter "rollout-*$Id.jsonl" | Where-Object { $_.LastWriteTime -ge $Since } | Select-Object -First 1
    if (-not $file) { return $null }
    try { $meta = (Get-Content -LiteralPath $file.FullName -TotalCount 1) | ConvertFrom-Json } catch { return '' }
    if ($meta.type -eq 'session_meta') { [string]$meta.payload.cwd } else { '' }
}

switch ($Action) {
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
        if ($WorkDir -match '[%''"^!&|<>]') { throw 'Use a WorkDir without % '' " ^ ! & | < or >.' }
        $stateFile = Get-StateFile $WorkDir
        if (Test-Path -LiteralPath $stateFile) { throw 'A recipient started in this WorkDir was never stopped; run Stop first.' }
        New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
        if (@(Get-ChildItem -LiteralPath $WorkDir -Force).Count) { throw 'WorkDir must be new or empty.' }
        # Created before the snapshot, so a state folder new to the profile is in it,
        # and written before launch, so Stop can restore even if the launch half fails.
        Assert-PrivateFile $stateFile
        # Nothing has been launched yet, so a failure here takes the state with it.
        try {
            $record = [ordered]@{ kind = $Kind; name = $Name; root = $Root; started = (Get-Date).ToString('o'); acl = (Save-Snapshot $Root) }
            Write-Json $record $stateFile
        } catch { Remove-Item -LiteralPath $stateFile -Force -ErrorAction SilentlyContinue; throw }
        $prompt = 'You are a disposable test recipient for relay delivery checks. Reply only: ready.'
        if ($Kind -eq 'claude') {
            # An empty --tools value disables every tool. Windows PowerShell before
            # 7.3 drops an empty argument to a native program, so it gets a quoted one.
            # No MCP servers either: measured on 2026-12-08, the owner's servers and
            # connectors made a no-tools session's first request exceed the context limit.
            $noTools = if ($PSVersionTable.PSVersion -lt [version]'7.3') { '""' } else { '' }
            Push-Location $WorkDir
            try { $run = Invoke-Native { claude --bg -n $Name --model haiku --effort low --permission-mode $Mode --strict-mcp-config --tools $noTools -- $prompt } }
            finally { Pop-Location }
            $short = [regex]::Match($run.output, 'claude stop ([0-9a-f]{8})').Groups[1].Value
            if (-not $short) { throw "Claude did not report a background session (exit $($run.code)): $($run.output)" }
            $record.shortId = $short
        } else {
            # Codex also starts the helpers of the owner's plugins and hooks; Stop ends
            # them with the recipient, as they are its descendants.
            $record.locksBefore = @(Get-ThreadLocks | ForEach-Object { $_.Name })
            $key = $WorkDir.ToLowerInvariant()
            $launch = @('@echo off', "title $Name (disposable relay test recipient)",
                ('codex --sandbox read-only --ask-for-approval never -c model_reasoning_effort="low" -c "projects.''{0}''.trust_level=\"trusted\"" "{1}"' -f $key, $prompt))
            [IO.File]::WriteAllLines((Join-Path $WorkDir 'launch.cmd'), $launch)
            $window = Start-Process -FilePath cmd.exe -ArgumentList '/k', (Join-Path $WorkDir 'launch.cmd') -WorkingDirectory $WorkDir -PassThru
            $record.windowId = $window.Id
            $record.windowStarted = (Get-CimInstance Win32_Process -Filter "ProcessId=$($window.Id)").CreationDate.ToString('o')
        }
        Write-Json $record $stateFile
        $record.Remove('acl')
        $record | ConvertTo-Json -Depth 4
    }
    'Stop' {
        if (-not $WorkDir) { throw 'Stop needs -WorkDir.' }
        $WorkDir = Get-FullDir $WorkDir
        $stateFile = Get-StateFile $WorkDir
        if (-not (Test-Path -LiteralPath $stateFile -PathType Leaf)) {
            throw 'No recipient was started in this WorkDir, as spelled; use the spelling Start was given. Nothing was stopped or changed.'
        }
        Assert-PrivateFile $stateFile
        $record = try { Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json } catch { $null }
        if ($null -eq $record -or $null -eq $record.acl) {
            # Start writes the whole record before it launches anything, so an
            # incomplete one means Start was cut off with nothing launched.
            Remove-Item -LiteralPath $stateFile -Force
            [ordered]@{ incomplete = 'Start was cut off before it launched anything; its state was removed.' } | ConvertTo-Json
            exit 1
        }
        $result = [ordered]@{ kind = $record.kind; name = $record.name }
        $exit = 0
        # Set when Stop should be run again: a recipient or a rule it could not handle.
        $retry = $false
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
            $window = $null
            if ($record.windowId) {
                $since = [datetime]::Parse($record.windowStarted)
                $window = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$record.windowId)"
            }
            if ($window -and [Math]::Abs(($window.CreationDate - $since).TotalSeconds) -lt 0.05) {
                foreach ($p in Get-Descendants $window | Sort-Object CreationDate -Descending) {
                    switch (Stop-Listed $p) {
                        'stopped' { $result.stopped += $p.Name }
                        'running' { $result.stillRunning += $p.Name; $exit = 1; $retry = $true }
                        'unverified' { $result.unverified += $p.Name; $exit = 1; $retry = $true }
                    }
                }
                # The recipient's own writer locks: thread locks that appeared during the
                # run, that nothing holds open now it has stopped, and whose rollout, if
                # any, began in WorkDir. Never Codex's coordination lock or a live thread's.
                if (-not $result.stillRunning.Count -and -not $result.unverified.Count) {
                    foreach ($lock in Get-ThreadLocks) {
                        if (@($record.locksBefore) -contains $lock.Name -or $lock.CreationTime -lt $since.AddSeconds(-1)) { continue }
                        if (Test-Held $lock.FullName) { continue }
                        $cwd = Get-RolloutCwd $lock.BaseName $since
                        if ($null -ne $cwd -and -not [string]::Equals($cwd, $WorkDir, [StringComparison]::OrdinalIgnoreCase)) { continue }
                        try { Remove-Item -LiteralPath $lock.FullName -Force; $result.locksRemoved += $lock.Name } catch {}
                    }
                }
            } else {
                $result.notFound = 'The recipient window is not running; no process or lock was touched.'
                # Locks it may have left, which the relay would still list as live.
                if ($record.windowId) {
                    $result.locksLeft = @(Get-ThreadLocks | Where-Object { @($record.locksBefore) -notcontains $_.Name -and $_.CreationTime -ge $since.AddSeconds(-1) } |
                        ForEach-Object { $_.Name })
                }
            }
        }
        $result.acl = Restore-Snapshot $record.root $record.acl (-not $ReportOnly)
        if ($result.acl.failed.Count) { $exit = 1; $retry = $true }
        # Kept while a recipient or a rule is left to handle, or after a report-only
        # stop, so Stop can finish later. A recipient that never reported a session
        # cannot be stopped from here; its state goes, and the report says so.
        if (-not $retry -and -not $ReportOnly) { Remove-Item -LiteralPath $stateFile -Force }
        $result | ConvertTo-Json -Depth 6
        exit $exit
    }
}
