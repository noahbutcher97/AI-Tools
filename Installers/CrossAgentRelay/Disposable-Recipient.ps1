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

  Start   -Kind claude|codex -WorkDir DIR [-Name NAME] [-Mode MODE]
  Stop    -WorkDir DIR
  Snapshot -Root DIR -State FILE     (records rules; used by Start and by tests)
  Restore  -Root DIR -State FILE [-ReportOnly]

Run it with Windows PowerShell (powershell.exe). WorkDir must be a new or empty folder that the recipient's tool already trusts.
Start writes the recipient's state there; Stop reads it, stops only that
recipient, removes added rules and prints a JSON report.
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

function Save-Snapshot([string]$Base) {
    $rules = [ordered]@{}
    foreach ($path in Get-Entries $Base) {
        # One string per entry: an empty rule list survives the JSON round trip.
        try { $rules[$path] = (@(Get-ExplicitRules $path) -join "`n") } catch { $rules[$path] = $null }
    }
    $rules
}

# Removes exactly the explicit rules that are present now but were not recorded.
# Rules that disappeared are reported, never recreated. A rewrite of an entry's
# rules can turn the owner's inherited rule into an explicit one, so rules for
# the owner, SYSTEM and Administrators are only reported, never removed.
function Restore-Snapshot([string]$Base, $Recorded, [bool]$Apply) {
    $report = [ordered]@{ removed = @(); restored = @(); trustedKept = @(); failed = @(); vanished = @(); newEntries = @() }
    $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')
    $known = @{}
    foreach ($property in $Recorded.PSObject.Properties) {
        $known[$property.Name] = @(([string]$property.Value).Split("`n") | Where-Object { $_ })
    }
    foreach ($path in Get-Entries $Base) {
        if (-not $known.ContainsKey($path)) { $report.newEntries += $path; continue }
        $before = $known[$path]
        $item = Get-Item -LiteralPath $path -Force
        $acl = $item.GetAccessControl('Access')
        $added = @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) |
            Where-Object { $before -notcontains (Get-RuleKey $_) })
        $removedHere = 0
        $replacedSids = @()
        foreach ($rule in @($added)) {
            $entry = [ordered]@{ path = $path; rule = (Get-RuleKey $rule) }
            if ($trusted -contains $rule.IdentityReference.Value) { $report.trustedKept += $entry; continue }
            if (-not $Apply) { $report.removed += $entry; continue }
            [void]$acl.RemoveAccessRuleSpecific($rule)
            $report.removed += $entry
            $replacedSids += $rule.IdentityReference.Value
            $removedHere++
        }
        # A grant to an account that already had a rule is merged into it, so
        # the recorded rule for that account is put back. Other recorded rules
        # that are gone are reported only.
        $current = @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) | ForEach-Object { Get-RuleKey $_ })
        foreach ($key in $before) {
            if ($current -contains $key) { continue }
            $parts = $key.Split('|')
            if ($Apply -and $replacedSids -contains $parts[0]) {
                $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                    [Security.Principal.SecurityIdentifier]::new($parts[0]), [Security.AccessControl.FileSystemRights][int]$parts[1],
                    [Security.AccessControl.InheritanceFlags][int]$parts[3], [Security.AccessControl.PropagationFlags][int]$parts[4],
                    [Security.AccessControl.AccessControlType]$parts[2]))
                $report.restored += [ordered]@{ path = $path; rule = $key }
            } else {
                $report.vanished += [ordered]@{ path = $path; rule = $key }
            }
        }
        if ($Apply -and $removedHere) {
            try { $item.SetAccessControl($acl) }
            catch { $report.failed += [ordered]@{ path = $path; error = $_.Exception.Message } }
        }
    }
    $report
}

function Write-Json($value, [string]$Path) {
    [IO.File]::WriteAllText($Path, ($value | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
}

# Processes started by the recipient: descendants of its window process that
# were created after it, so a reused process ID cannot pull in another program.
function Get-Descendants([int]$RootId, [datetime]$Since) {
    $all = @(Get-CimInstance Win32_Process)
    $found = @(); $queue = [Collections.Queue]::new(); $queue.Enqueue($RootId)
    while ($queue.Count) {
        $parent = $queue.Dequeue()
        foreach ($p in $all | Where-Object { $_.ParentProcessId -eq $parent -and $_.CreationDate -ge $Since.AddSeconds(-1) -and $_.ProcessId -ne $parent }) {
            if ($found.ProcessId -notcontains $p.ProcessId) { $found += $p; $queue.Enqueue([int]$p.ProcessId) }
        }
    }
    $found
}

switch ($Action) {
    'Snapshot' {
        Write-Json (Save-Snapshot $Root) $State
    }
    'Restore' {
        $recorded = Get-Content -LiteralPath $State -Raw | ConvertFrom-Json
        Restore-Snapshot $Root $recorded (-not $ReportOnly) | ConvertTo-Json -Depth 6
    }
    'Start' {
        if (-not $Kind -or -not $WorkDir) { throw 'Start needs -Kind and -WorkDir.' }
        if ($Name -notmatch '^[A-Za-z0-9-]{1,40}$') { throw 'Use a name of letters, digits and dashes.' }
        New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
        $WorkDir = (Resolve-Path -LiteralPath $WorkDir).Path
        if (@(Get-ChildItem -LiteralPath $WorkDir -Force).Count) { throw 'WorkDir must be new or empty.' }
        $stateFile = Join-Path $WorkDir '.disposable-recipient.json'
        $record = [ordered]@{ kind = $Kind; name = $Name; root = $Root; started = (Get-Date).ToString('o'); acl = (Save-Snapshot $Root) }
        $prompt = 'You are a disposable test recipient for relay delivery checks. Reply only: ready.'
        # Codex also starts the helpers of the owner's plugins and hooks; Stop ends
        # them with the recipient, as they are its descendants.
        if ($Kind -eq 'claude') {
            Push-Location $WorkDir
            # An empty --tools value disables every tool. Windows PowerShell before
            # 7.3 drops an empty argument to a native program, so it gets a quoted one.
            # No MCP servers either: measured on 2026-12-08, the owner's servers and
            # connectors made a no-tools session's first request exceed the context limit.
            $noTools = if ($PSVersionTable.PSVersion -lt [version]'7.3') { '""' } else { '' }
            try { $out = & claude --bg -n $Name --model haiku --effort low --permission-mode $Mode --strict-mcp-config --tools $noTools -- $prompt 2>&1 | Out-String }
            finally { Pop-Location }
            $short = [regex]::Match($out, 'claude stop ([0-9a-f]{8})').Groups[1].Value
            if (-not $short) { throw "Claude did not report a background session: $out" }
            $record.shortId = $short
        } else {
            $codexHome = Join-Path $env:USERPROFILE '.codex'
            $record.locksBefore = @(Get-ChildItem -LiteralPath (Join-Path $codexHome 'thread-writer-locks') -Filter *.lock -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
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
        $stateFile = Join-Path $WorkDir '.disposable-recipient.json'
        $record = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        $result = [ordered]@{ kind = $record.kind; name = $record.name }
        if ($record.kind -eq 'claude') {
            & claude stop $record.shortId 2>&1 | Out-Null
            & claude rm $record.shortId 2>&1 | Out-Null
            $result.stopped = $record.shortId
        } else {
            $since = [datetime]::Parse($record.windowStarted)
            $window = Get-CimInstance Win32_Process -Filter "ProcessId=$($record.windowId)"
            $tree = @()
            if ($window -and [Math]::Abs(($window.CreationDate - $since).TotalSeconds) -lt 1) { $tree = @($window) + @(Get-Descendants $record.windowId $since) }
            foreach ($p in $tree | Sort-Object CreationDate -Descending) { try { Stop-Process -Id $p.ProcessId -Force } catch {} }
            $result.stopped = @($tree | ForEach-Object { $_.Name })
            Start-Sleep -Seconds 2
            # A lock the stopped recipient created and no longer holds.
            $locks = Join-Path $env:USERPROFILE '.codex\thread-writer-locks'
            $result.locksRemoved = @()
            foreach ($lock in Get-ChildItem -LiteralPath $locks -Filter *.lock -ErrorAction SilentlyContinue) {
                if (@($record.locksBefore) -contains $lock.Name -or $lock.CreationTime -lt $since) { continue }
                try { Remove-Item -LiteralPath $lock.FullName -Force; $result.locksRemoved += $lock.Name } catch {}
            }
        }
        $result.acl = Restore-Snapshot $record.root $record.acl (-not $ReportOnly)
        $result | ConvertTo-Json -Depth 6
    }
}
