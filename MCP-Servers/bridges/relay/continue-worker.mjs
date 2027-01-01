// Runs one closed session without a window, outliving the command that asked.
// It holds the session's lock for the whole run, so two messages never
// continue the same session at once.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BEAT_MS, heldLock, lockDir, runFile, waitedLately } from "./closed-session.mjs";
import { withWriter } from "./held-queue.mjs";
import { allInstalledAdapters } from "./installed-readers.mjs";
import { writeNewPrivateFile } from "./private-file.mjs";

const ERROR_TAIL = 2000;
// A program the session leaves running can hold its output open for hours.
const DRAIN_MS = 2000;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

async function record(profile, run, data) {
  const file = runFile(profile, run);
  const stage = file + "." + randomUUID() + ".tmp";
  await writeNewPrivateFile(stage, JSON.stringify({ v: 1, ...data }) + "\n");
  fs.renameSync(stage, file);
}

function prune(dir, now) {
  for (const name of fs.readdirSync(dir)) {
    if (!/^[0-9a-f-]{36}\.json(\.[0-9a-f-]{36}\.tmp)?$/.test(name)) continue;
    const file = path.join(dir, name);
    try { if (now - fs.lstatSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file); } catch { /* next time */ }
  }
}

// Relay speaks for another session here. The caller's own identity must not
// reach the continued one through the environment.
export function childEnvironment(adapters, env = process.env) {
  const drop = adapters.map(adapter => adapter.closed?.callerEnv).filter(Boolean);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !drop.some(pattern => pattern.test(name))));
}

export async function continueSession({ run, adapter: kind, id, cwd, text, args, model, effort, profile, messageId }, notify, {
  adapters = allInstalledAdapters, launch = spawn, options = {}, now = Date.now, drainMs = DRAIN_MS, beatMs = BEAT_MS } = {}) {
  const adapter = adapters.find(row => row.kind === kind);
  if (!adapter?.closed?.invocation) return notify("continue_unsupported");
  let locked = false, started = false, beat;
  try {
    await withWriter(lockDir(profile, kind, id), async () => {
      locked = true;
      const command = adapter.closed.invocation({ id, cwd, text, args, model, effort }, { ...options, profile });
      if (!command) return notify("launcher_unavailable");
      const base = { adapter: kind, id, worker: process.pid, startedAt: new Date(now()).toISOString() };
      await record(profile, run, { ...base, state: "running" });
      beat = setInterval(() => {
        const at = new Date();
        for (const file of [runFile(profile, run), heldLock(profile, kind, id)]) try { fs.utimesSync(file, at, at); } catch { /* next time */ }
      }, beatMs);
      prune(path.dirname(runFile(profile, run)), now());
      const withdraw = cause => { fs.rmSync(runFile(profile, run), { force: true }); notify(cause); };
      // Last look, right before the start: the window may have been opened since.
      const presence = adapter.closed.presence(id, options);
      if (presence !== "closed") return withdraw(presence === "running" ? "continuation_running" : "closed_unconfirmed");
      if (waitedLately(profile, kind, id)) return withdraw("closed_unconfirmed");
      let child;
      try {
        child = launch(command.command, command.args, { cwd, shell: false, windowsHide: true, stdio: ["pipe", "ignore", "pipe"],
          env: childEnvironment(adapters) });
      } catch { return withdraw("not_started"); }
      let errors = "";
      child.stderr.on("data", chunk => { errors = (errors + chunk).slice(-ERROR_TAIL); });
      child.stdin.on("error", () => {});
      const exit = await new Promise(resolve => {
        child.once("error", () => resolve(null));
        child.once("spawn", () => { started = true; notify("started"); child.stdin.end(command.stdin); });
        child.once("exit", (code, signal) => {
          const done = () => resolve({ code: code ?? signal ?? "unknown" });
          if (child.stderr.closed) return done();
          const timer = setTimeout(done, drainMs);
          child.stderr.once("close", () => { clearTimeout(timer); done(); });
        });
      });
      child.stderr.destroy();
      if (!exit) return withdraw("not_started");
      let arrived, opened;
      try { arrived = await adapter.closed.arrived?.(id, messageId, { ...options, profile }); } catch { arrived = false; }
      try { opened = adapter.closed.presence(id, options) === "open"; } catch { /* reads as not seen */ }
      await record(profile, run, { ...base, state: "finished", ...(arrived !== undefined && { arrived }), ...(opened && { opened }), endedAt: new Date(now()).toISOString(), exitCode: exit.code,
        ...(exit.code !== 0 && errors.trim() && { errors: errors.trim() }) });
    }, { waitMs: 1000 });
  } catch {
    // Once started, a lost final record reads as a run that was cut off.
    if (!started) notify(!locked && fs.existsSync(path.join(lockDir(profile, kind, id), ".writer")) ? "continuation_running" : "not_started");
  } finally { clearInterval(beat); }
}

if (process.send && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.once("message", job => {
    let told = false;
    continueSession(job, state => {
      if (told || !process.connected) return;
      told = true;
      process.send(state, () => { if (process.connected) process.disconnect(); });
    }).catch(() => { process.exitCode = 1; });
  });
}
