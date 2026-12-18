// Owner-confined private file creation, append, and typed failure classification.
// Never includes file paths or raw OS errors in SpoolError messages.
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

import { runProvider } from "./provider-process.mjs";

const SPOOL_REASONS = Object.freeze([
  "prepare_failed",
  "unsafe_file",
  "write_failed",
  "uncertain",
]);

export class SpoolError extends Error {
  constructor(reason) {
    const valid = SPOOL_REASONS.includes(reason) ? reason : "write_failed";
    super(valid);
    this.name = "SpoolError";
    this.reason = valid;
  }
}

// Verify each ancestor before using or creating its children. In a sticky
// shared directory only trusted owners may replace the next checked entry.
export function preparePosixSpool(file) {
  try {
    if (process.platform === "win32" || !path.isAbsolute(file)) throw new SpoolError("prepare_failed");
    const uid = process.getuid();
    const parent = path.dirname(file);
    const directories = [parent];
    while (directories[0] !== "/") directories.unshift(path.dirname(directories[0]));
    for (const dir of directories) {
      let stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (!stat) {
        try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (err) { if (err.code !== "EEXIST") throw err; }
        stat = fs.lstatSync(dir);
      }
      if (stat.isSymbolicLink()) throw new SpoolError("unsafe_file");
      if (!stat.isDirectory()) throw new SpoolError("prepare_failed");
      if ((stat.uid !== 0 && stat.uid !== uid) ||
          ((stat.mode & 0o022) && !(stat.mode & 0o1000)) ||
          (dir === parent && (stat.uid !== uid || (stat.mode & 0o077)))) {
        throw new SpoolError("unsafe_file");
      }
    }
    try {
      fs.closeSync(fs.openSync(file, "wx", 0o600));
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  } catch (err) {
    if (err instanceof SpoolError) throw err;
    throw new SpoolError("prepare_failed");
  }
}

export async function preparePrivateFile(file) {
  try {
    if (typeof file !== "string" || !path.isAbsolute(file)) throw new SpoolError("prepare_failed");
    file = path.normalize(file);
    const windows = process.platform === "win32";
    if (windows) {
      // The helper checks native DACLs and creates new objects with protected
      // ACLs. It receives only the path. Exit code 2 identifies an ACL, owner,
      // or reparse-point violation; any other non-zero exit is prepare_failed.
      const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const helper = fileURLToPath(new URL("./private-spool.ps1", import.meta.url));
      const result = await runProvider(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper], {
        stdin: file, timeoutMs: 5000, maxBytes: 4096,
        env: { SystemRoot: process.env.SystemRoot, PSModulePath: path.join(path.dirname(shell), "Modules") },
      });
      if (result.code === 2) throw new SpoolError("unsafe_file");
      if (result.code !== 0) throw new SpoolError("prepare_failed");
    } else {
      preparePosixSpool(file);
    }
    return { file, windows };
  } catch (err) {
    if (err instanceof SpoolError) throw err;
    throw new SpoolError("prepare_failed");
  }
}

async function writePrivateFile(file, content, append) {
  const { file: normalized, windows } = await preparePrivateFile(file);
  let writeStarted = false;
  try {
    const unsafe = stat => !stat.isFile() || stat.nlink !== 1n || (!append && stat.size !== 0n);
    const before = fs.lstatSync(normalized, { bigint: true });
    if (unsafe(before)) throw new SpoolError("unsafe_file");
    const { O_APPEND, O_RDWR, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    const fd = fs.openSync(normalized, O_RDWR | (append ? O_APPEND : 0) | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      if (unsafe(stat) || stat.ino !== before.ino || stat.dev !== before.dev ||
          (!windows && (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o777n) !== 0o600n))) {
        throw new SpoolError("unsafe_file");
      }
      writeStarted = true;
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    if (err instanceof SpoolError) throw err;
    // Rollback by length could discard another sender's concurrent append.
    if (writeStarted) {
      // Acknowledgement callers check the append status. Staging callers
      // publish by rename on success, so a partial new file must reject.
      if (append) return "uncertain";
      throw new SpoolError("uncertain");
    }
    throw new SpoolError("write_failed");
  }
  return "saved";
}

export function appendPrivateFile(file, block) {
  return writePrivateFile(file, block, true);
}

export function writeNewPrivateFile(file, content) {
  return writePrivateFile(file, content, false);
}
