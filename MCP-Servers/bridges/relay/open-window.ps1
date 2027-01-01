# Opens one program in its own console window, minimized and without taking the
# focus. The command line arrives as JSON on stdin.
$ErrorActionPreference = 'Stop'
try {
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    $job = [Console]::In.ReadToEnd() | ConvertFrom-Json
    # A service or an SSH session has no desktop: the window would open unseen.
    if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 3 }
    # Windows starts it, not this process, so it outlives the sender and gets the
    # person's own environment instead of the sender's.
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]7 }
    $made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $job.commandLine; CurrentDirectory = $job.cwd; ProcessStartupInformation = $startup }
    if ($made.ReturnValue -ne 0) { exit 1 }
    exit 0
} catch {
    exit 1
}
