// Opens a program in its own minimized window, for a session that keeps its
// memory only when it is continued in one. Windows only.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runProvider } from "./provider-process.mjs";

// One argument, the way Windows programs split their command line.
export const quoteArgument = arg => /^[^\s"]+$/.test(arg) ? arg
  : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

// "started", "no_desktop", "not_started" or "unknown". Started says nothing yet about the
// session: the caller looks for it.
export async function openMinimized({ command, args, cwd }, { env = process.env, run = runProvider } = {}) {
  const SystemRoot = env.SystemRoot ?? "C:\\Windows";
  const system = path.win32.join(SystemRoot, "System32"), shell = path.win32.join(system, "WindowsPowerShell", "v1.0");
  const helper = fileURLToPath(new URL("./open-window.ps1", import.meta.url));
  // Named, because the default terminal may be one that ignores "minimized".
  const commandLine = [path.win32.join(system, "conhost.exe"), command, ...args].map(quoteArgument).join(" ");
  try {
    const { code } = await run(path.win32.join(shell, "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper],
      // Its own modules only: a sender under PowerShell 7 would pass on ones that it can't load.
      { stdin: JSON.stringify({ commandLine, cwd }), env: { SystemRoot, PSModulePath: path.win32.join(shell, "Modules") }, timeoutMs: 15000, maxBytes: 16384 });
    return code === 0 ? "started" : code === 3 ? "no_desktop" : "not_started";
  } catch { return "unknown"; }
}
