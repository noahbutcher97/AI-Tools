// Finds what a listing cannot see, so it never reads as the whole machine when
// it is not: clients with no reader, agents under another Windows account, and
// a running Codex whose idle threads are not listed. Remove an EXECUTABLES
// entry when that client gets a reader.
import { execFile } from "node:child_process";
import path from "node:path";

const EXECUTABLES = {
  "antigravity": "Antigravity desktop app",
  "cursor": "Cursor",
  "cursor-agent": "Cursor",
  "gemini": "Gemini CLI",
  "grok": "Grok",
  "grok bot": "Grok Bot",
  "hermes": "Hermes",
  "opencode": "opencode",
};

// Clients that run inside a script host are recognized by their install path or
// module name. A shell that merely mentions one does not count.
const SCRIPT_HOSTS = new Set(["node", "bun", "python", "pythonw"]);
const SCRIPTS = [
  [/[\\/]node_modules[\\/]@google[\\/]gemini-cli[\\/]/i, "Gemini CLI"],
  [/[\\/]node_modules[\\/]opencode(-ai)?[\\/]/i, "opencode"],
  [/[\\/]cursor-agent[\\/]/i, "Cursor"],
  [/\s-m\s+hermes_cli\b/i, "Hermes"],
];

// Clients that do have a reader. Those readers see only this account's files.
const READ = { claude: "Claude Code", codex: "Codex", agy: "Antigravity CLI" };

const base = name => String(name ?? "").toLowerCase().replace(/\.exe$/, "");
const sorted = set => [...set].sort((a, b) => a.localeCompare(b, "en"));

// mine: true, false, or null when Windows would not say. Unknown is not
// assumed to be this account.
export function scanClients(processes) {
  const noReader = new Set();
  const otherAccounts = new Set();
  let codexRunning = false;
  for (const { name, commandLine, mine } of processes) {
    const exe = base(name);
    if (Object.hasOwn(EXECUTABLES, exe)) noReader.add(EXECUTABLES[exe]);
    if (Object.hasOwn(READ, exe)) {
      if (mine !== true) otherAccounts.add(READ[exe]);
      else if (exe === "codex") codexRunning = true;
    }
    if (!SCRIPT_HOSTS.has(exe) || !commandLine) continue;
    for (const [pattern, label] of SCRIPTS) if (pattern.test(commandLine)) noReader.add(label);
  }
  return { noReader: sorted(noReader), otherAccounts: sorted(otherAccounts), codexRunning };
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
$agents='claude.exe','codex.exe','agy.exe'
@(Get-CimInstance Win32_Process | ForEach-Object {
  $mine=$null
  if ($agents -contains $_.Name) { $mine=[RelayOwner]::IsMine([uint32]$_.ProcessId) }
  [pscustomobject]@{ name=$_.Name; commandLine=$_.CommandLine; mine=$mine }
}) | ConvertTo-Json -Compress`;

export function runningUnreadClients() {
  if (process.platform !== "win32") return Promise.reject(new Error("process check needs Windows"));
  const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve, reject) => {
    execFile(shell, ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(new Error("process check failed"));
        try {
          resolve(scanClients([JSON.parse(stdout)].flat()));
        } catch {
          reject(new Error("process check failed"));
        }
      });
  });
}
