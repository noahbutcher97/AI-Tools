// Report clients without readers and sessions outside this account's inventory.
import { execFile } from "node:child_process";
import path from "node:path";
import { builtinAdapters } from "./builtin-adapters.mjs";
import { installedReaders } from "./installed-readers.mjs";
import { clientSignatures, executableName } from "./unlisted-clients.mjs";

const SCRIPT_HOSTS = new Set(["node", "bun", "python", "pythonw"]);
const sorted = set => [...set].sort((a, b) => a.localeCompare(b, "en"));

// Unknown ownership is never assumed to be this account.
export function scanClients(processes, additionalAdapters = installedReaders) {
  const { readers, unlisted } = clientSignatures([...builtinAdapters, ...additionalAdapters]);
  const noReader = new Set();
  const otherAccounts = new Set();
  const runningReaders = new Set();
  for (const { name, commandLine, mine } of processes) {
    const exe = executableName(name);
    const reader = readers.get(exe);
    if (reader) {
      if (mine !== true) otherAccounts.add(reader.capabilities.processSignatures.label);
      else runningReaders.add(reader.kind);
    }
    for (const client of unlisted) {
      if (client.executables.includes(exe) ||
          (commandLine && SCRIPT_HOSTS.has(exe) && client.script?.test(commandLine))) noReader.add(client.label);
    }
  }
  return { noReader: sorted(noReader), otherAccounts: sorted(otherAccounts), runningReaders: sorted(runningReaders) };
}

// A process's owner is read from its token. WMI's GetOwner took about a second
// per process over SSH (measured 33 s for 33). Windows refuses the token of
// another account's process to a normal user, which reads as unknown.
// Command lines can carry secrets: they are matched here and never returned.
const SCRIPT = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='Stop'
# A failed compile ends the check: unknown owners would read as other accounts.
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Security.Principal;
public static class RelayOwner {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static readonly SecurityIdentifier Me = WindowsIdentity.GetCurrent().User;
  public static object IsMine(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return null;
    try {
      IntPtr t;
      if (!OpenProcessToken(p, 0x0008, out t)) return null;
      try { using (var id = new WindowsIdentity(t)) return id.User.Equals(Me); }
      finally { CloseHandle(t); }
    } finally { CloseHandle(p); }
  }
}
'@
$agents=$env:RELAY_READER_IMAGES -split ','
@(Get-CimInstance Win32_Process | ForEach-Object {
  $mine=$null
  if ($agents -contains $_.Name) { $mine=[RelayOwner]::IsMine([uint32]$_.ProcessId) }
  [pscustomobject]@{ name=$_.Name; commandLine=$_.CommandLine; mine=$mine }
}) | ConvertTo-Json -Compress`;

export function runningUnreadClients(additionalAdapters = installedReaders) {
  if (process.platform !== "win32") return Promise.reject(new Error("process check needs Windows"));
  const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { readers } = clientSignatures([...builtinAdapters, ...additionalAdapters]);
  const images = [...readers.keys()].filter(name => /^[a-z0-9._-]+$/i.test(name)).map(name => name + ".exe").join(",");
  return new Promise((resolve, reject) => {
    execFile(shell, ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { env: { ...process.env, RELAY_READER_IMAGES: images }, windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(new Error("process check failed"));
        try {
          resolve(scanClients([JSON.parse(stdout)].flat(), additionalAdapters));
        } catch {
          reject(new Error("process check failed"));
        }
      });
  });
}
