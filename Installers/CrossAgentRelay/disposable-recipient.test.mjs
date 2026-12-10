import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./Disposable-Recipient.ps1", import.meta.url));
const windows = process.platform === "win32";
const powershell = windows ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : null;
// Every call runs with stand-in claude and codex first on PATH, so a Start that
// should have been refused can never launch a real recipient. Measured on
// 2026-12-08: a mutated refusal check opened a real Codex window from a test.
const standIns = windows ? fs.mkdtempSync(path.join(os.tmpdir(), "guard-stand-ins-")) : null;
if (windows) for (const tool of ["claude", "codex"]) fs.writeFileSync(path.join(standIns, tool + ".cmd"), "@exit /b 0\r\n");
process.on("exit", () => { if (standIns) fs.rmSync(standIns, { recursive: true, force: true }); });
// Under any test-specific fake, which goes first on PATH.
if (windows) process.env.PATH = standIns + path.delimiter + process.env.PATH;
// Codex's lock folder too, unless a test gives its own.
if (windows) process.env.CODEX_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "guard-codex-home-"));
process.on("exit", () => { if (windows) fs.rmSync(process.env.CODEX_HOME, { recursive: true, force: true }); });
const invoke = (args, env = process.env, cwd = undefined) => spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
  { encoding: "utf8", timeout: 60000, windowsHide: true, env, cwd });
// Start and Stop keep state in the profile, so the suite runs only under the
// scratch-profile runner, never against a real profile.
const isolated = /\\\.ai-tools-test-runs\\runs\\run-[^\\]+$/i.test(process.env.USERPROFILE ?? "");
const skip = !windows || (!isolated && "run it through MCP-Servers/bridges/relay/fixtures/run-with-test-profile.mjs");
// Where the script keeps a recipient's state, as Get-StateFile computes it.
const stateFor = work => path.join(process.env.USERPROFILE, ".cross-agent-relay", "disposable-recipients",
  crypto.createHash("sha256").update(path.resolve(work).toLowerCase(), "utf8").digest("hex").slice(0, 32) + ".json");
// Creates an owner-only file with the relay's helper, as the script does.
const spool = fileURLToPath(new URL("../../MCP-Servers/bridges/relay/private-spool.ps1", import.meta.url));
const privateFile = file => assert.equal(spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", spool],
  { input: file, windowsHide: true }).status, 0);
// A Start that must be refused: it may write no state, and whatever it launched is stopped.
const refusedStart = (work, args, env = process.env, cwd = undefined) => {
  const r = invoke(["-Action", "Start", "-WorkDir", work, ...args], env, cwd);
  const full = path.resolve(cwd ?? ".", work);
  const wrote = fs.existsSync(stateFor(full));
  if (wrote) invoke(["-Action", "Stop", "-WorkDir", full], env);
  assert.equal(wrote, false, "a refused Start wrote recipient state");
  return r.status;
};
const guard = (...args) => {
  const r = invoke(args);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};
const icacls = (...args) => {
  const r = spawnSync("icacls", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
};
const USERS = "*S-1-5-32-545";
// Denying Everyone and OWNER RIGHTS read-control makes an entry's rules
// unreadable on a normal user account. Elevated built-in administrator tokens
// (e.g. hosted Windows CI runners) can still read entries denied this way; we
// probe once so non-elevated runs still execute all deny tests.
const unreadable = entry => icacls(entry, "/deny", "*S-1-1-0:(RC)", "/deny", "*S-1-3-4:(RC)");
const aclDenyBypassed = (() => {
  if (skip) return false;
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-acl-probe-"));
  const sub = path.join(probeDir, "sub");
  fs.mkdirSync(sub);
  try {
    const denied = spawnSync("icacls", [sub, "/deny", "*S-1-1-0:(RC)", "/deny", "*S-1-3-4:(RC)"], { encoding: "utf8" });
    if (denied.status !== 0) return false;
    const check = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      "try { (Get-Item -LiteralPath $env:PROBE -Force).GetAccessControl('Access') | Out-Null; exit 0 } catch { exit 1 }"],
      { encoding: "utf8", windowsHide: true, env: { ...process.env, PROBE: sub } });
    return check.status === 0;
  } finally {
    fs.rmSync(probeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
})();
const skipAclDeny = skip || (aclDenyBypassed && "elevated administrator account can still read entries denied to Everyone and OWNER RIGHTS");
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("stopping undoes exactly the access rules added during the run", { skip }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-root-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "folder"), file = path.join(root, "file.txt"), kept = path.join(root, "kept"), replaced = path.join(root, "replaced");
  fs.mkdirSync(folder); fs.writeFileSync(file, "x"); fs.mkdirSync(kept); fs.mkdirSync(replaced);
  // Rules that predate the run stay, whatever happens to them later.
  for (const entry of [folder, kept, replaced]) icacls(entry, "/grant", USERS + ":(OI)(CI)R");
  const state = path.join(root, "..", path.basename(root) + ".state.json");
  t.after(() => fs.rmSync(state, { force: true }));
  guard("-Action", "Snapshot", "-Root", root, "-State", state);
  const before = JSON.parse(fs.readFileSync(state, "utf8"));

  // What a sandbox setup does to top-level entries, plus unrelated changes.
  icacls(folder, "/grant", USERS + ":(OI)(CI)RX");
  icacls(file, "/grant", USERS + ":R");
  icacls(kept, "/remove:g", USERS);
  // Removed for its own reasons, then a different grant: not a merge.
  icacls(replaced, "/remove:g", USERS);
  icacls(replaced, "/grant", USERS + ":R");
  fs.mkdirSync(path.join(root, "created-during-run"));

  const preview = JSON.parse(guard("-Action", "Restore", "-Root", root, "-State", state, "-ReportOnly"));
  assert.deepEqual(preview.removed.map(e => path.basename(e.path)).sort(), ["file.txt", "folder", "replaced"]);
  assert.ok(preview.removed.every(e => e.rule.startsWith("S-1-5-32-545|")));
  guard("-Action", "Snapshot", "-Root", root, "-State", state + ".2");
  const unchanged = JSON.parse(fs.readFileSync(state + ".2", "utf8"));
  t.after(() => fs.rmSync(state + ".2", { force: true }));
  assert.notDeepEqual(unchanged[folder], before[folder], "a report-only run changes nothing");

  const report = JSON.parse(guard("-Action", "Restore", "-Root", root, "-State", state));
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.removed.map(e => path.basename(e.path)).sort(), ["file.txt", "folder", "replaced"]);
  assert.deepEqual(report.newEntries.map(p => path.basename(p)), ["created-during-run"]);
  assert.deepEqual(report.vanished.map(e => path.basename(e.path)).sort(), ["kept", "replaced"]);
  // icacls merged the run's broader grant into the folder's recorded rule.
  assert.deepEqual(report.restored.map(e => path.basename(e.path)), ["folder"]);
  guard("-Action", "Snapshot", "-Root", root, "-State", state + ".2");
  const after = JSON.parse(fs.readFileSync(state + ".2", "utf8"));
  for (const entry of [root, folder]) assert.equal(after[entry], before[entry], entry);
  // Rewriting the file's rules can make the owner's inherited rule explicit;
  // that one is kept and reported, and only the other account's grant goes.
  assert.doesNotMatch(after[file], /S-1-5-32-545/);
  assert.ok(report.trustedKept.every(e => path.basename(e.path) === "file.txt"));
  for (const entry of [kept, replaced]) {
    assert.doesNotMatch(after[entry], /S-1-5-32-545/, "a rule removed during the run is reported, not recreated");
  }
});

test("an entry unreadable at the snapshot is recorded as unknown and never changed", { skip: skipAclDeny }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-unknown-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const shared = path.join(root, "shared"), hidden = path.join(root, "hidden");
  fs.mkdirSync(shared); fs.mkdirSync(hidden);
  icacls(shared, "/grant", USERS + ":(OI)(CI)R");
  unreadable(hidden);
  const state = path.join(root, "..", path.basename(root) + ".state.json");
  t.after(() => fs.rmSync(state, { force: true }));
  guard("-Action", "Snapshot", "-Root", root, "-State", state);
  const recorded = JSON.parse(fs.readFileSync(state, "utf8"));
  assert.equal(recorded[hidden], null);
  // As if shared had been unreadable at the start and readable at the stop.
  recorded[shared] = null;
  fs.writeFileSync(state, JSON.stringify(recorded));
  const report = JSON.parse(guard("-Action", "Restore", "-Root", root, "-State", state));
  assert.deepEqual(report.unknown.map(p => path.basename(p)).sort(), ["hidden", "shared"]);
  assert.deepEqual(report.removed, []);
  const rules = spawnSync("icacls", [shared], { encoding: "utf8" }).stdout;
  assert.match(rules, /BUILTIN\\Users:\(OI\)\(CI\)\(R\)/);
});

test("an entry unreadable at the stop is reported and the rest are still restored", { skip: skipAclDeny }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-partial-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = path.join(root, "a"), second = path.join(root, "b");
  fs.mkdirSync(first); fs.mkdirSync(second);
  const state = path.join(root, "..", path.basename(root) + ".state.json");
  t.after(() => fs.rmSync(state, { force: true }));
  guard("-Action", "Snapshot", "-Root", root, "-State", state);
  for (const entry of [first, second]) icacls(entry, "/grant", USERS + ":(OI)(CI)R");
  unreadable(first);
  const r = invoke(["-Action", "Restore", "-Root", root, "-State", state]);
  assert.equal(r.status, 1, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.deepEqual(report.failed.map(e => path.basename(e.path)), ["a"]);
  assert.deepEqual(report.removed.map(e => path.basename(e.path)), ["b"]);
  assert.doesNotMatch(spawnSync("icacls", [second], { encoding: "utf8" }).stdout, /BUILTIN\\Users/);
});

test("start refuses an unsafe name, an unsafe folder or a folder that already holds files", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-work-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "existing"), "x");
  assert.notEqual(refusedStart(dir, ["-Kind", "claude"]), 0);
  assert.notEqual(refusedStart(path.join(dir, "new"), ["-Kind", "claude", "-Name", "bad name; rm"]), 0);
  assert.notEqual(refusedStart(path.join(dir, "50%done"), ["-Kind", "codex"]), 0);
  assert.notEqual(refusedStart(path.join(dir, "a[b]"), ["-Kind", "codex"]), 0);
  assert.equal(fs.existsSync(path.join(dir, "new")), false);
  assert.equal(fs.existsSync(path.join(dir, "50%done")), false);
  // A relative folder is checked as the full path it resolves to.
  const odd = path.join(dir, "50%x");
  fs.mkdirSync(odd);
  assert.notEqual(refusedStart("rel", ["-Kind", "codex"], process.env, odd), 0);
  assert.equal(fs.existsSync(path.join(odd, "rel")), false);
});

function fakeClaude(dir) {
  const bin = path.join(dir, "bin"), log = path.join(dir, "calls.jsonl");
  fs.mkdirSync(bin);
  // Writes a warning on stderr when starting, as a real tool may, and fails a
  // stop when asked to.
  fs.writeFileSync(path.join(bin, "argv.cjs"), `require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
    if (process.argv[2] === "--bg" && !process.env.FAKE_NO_SESSION) { console.error("warning: example"); console.log("Started. Stop it with: claude stop 0123abcd"); }
    if (process.argv[2] === "stop" && process.env.FAKE_STOP_FAILS) process.exitCode = 1;`);
  fs.writeFileSync(path.join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0argv.cjs" %*\r\n`);
  const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  return { env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH }, calls };
}

// The recipient gets an empty tool list and no MCP servers. Measured on
// 2026-12-08: with the owner's MCP servers loaded, a no-tools recipient's first
// request exceeded the context limit, and it never answered.
test("a Claude recipient starts with no tools and is stopped by its own ID", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(root);
  const fake = fakeClaude(dir);
  const run = (...args) => {
    const r = invoke(args, fake.env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(run("-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Name", "guard-test", "-Root", root).shortId, "0123abcd");
  const stopped = run("-Action", "Stop", "-WorkDir", work);
  assert.equal(stopped.stopped, "0123abcd");
  assert.equal(fs.existsSync(stateFor(work)), false, "state is removed after a clean stop");
  const calls = fake.calls();
  const start = calls[0];
  assert.equal(start[start.indexOf("--tools") + 1], "", "an empty tool list, not a missing or literal value");
  assert.equal(start[start.indexOf("--tools") + 2], "--");
  assert.ok(start.includes("--strict-mcp-config"));
  assert.deepEqual(start.slice(0, 3), ["--bg", "-n", "guard-test"]);
  assert.deepEqual(calls.slice(1), [["stop", "0123abcd"], ["rm", "0123abcd"]]);
});

// Measured on 2026-12-08: from a console on the UTF-8 code page, as an
// interactive shell may be, a path piped to the private-file helper arrived
// with a byte-order mark and every Start was refused.
test("start and stop work from a console on the UTF-8 code page", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-utf8-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(root);
  const fake = fakeClaude(dir);
  const viaUtf8 = args => spawnSync(process.env.ComSpec, ["/d", "/s", "/c",
    `"chcp 65001 >nul && "${powershell}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}" ${args.join(" ")}"`],
    { encoding: "utf8", timeout: 60000, windowsHide: true, windowsVerbatimArguments: true, env: fake.env });
  const start = viaUtf8(["-Action", "Start", "-Kind", "claude", "-WorkDir", `"${work}"`, "-Root", `"${root}"`]);
  assert.equal(start.status, 0, start.stdout + start.stderr);
  const stop = viaUtf8(["-Action", "Stop", "-WorkDir", `"${work}"`]);
  assert.equal(stop.status, 0, stop.stdout + stop.stderr);
  assert.equal(fs.existsSync(stateFor(work)), false);
});

test("a failed Claude stop is reported as a failure, not as stopped", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-claude-fail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(root);
  const fake = fakeClaude(dir);
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  const r = invoke(["-Action", "Stop", "-WorkDir", work], { ...fake.env, FAKE_STOP_FAILS: "1" });
  assert.equal(r.status, 1, r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.stopped, undefined);
  assert.equal(typeof result.stopFailed, "string");
  assert.deepEqual(fake.calls().slice(1), [["stop", "0123abcd"]], "no removal after a failed stop");
  assert.equal(fs.existsSync(stateFor(work)), true, "state is kept so Stop can be run again");
  const again = invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env);
  assert.notEqual(again.status, 0, "a second Start in the same WorkDir is refused");
  assert.match(again.stderr, /never stopped/);
  assert.equal(fake.calls().length, 2, "nothing was launched");
  assert.equal(invoke(["-Action", "Stop", "-WorkDir", work], fake.env).status, 0);
});

// A: the recipient's thread. B: a thread whose rollout began elsewhere. C: a live
// thread of another session, whose rollout began elsewhere and which holds its
// lock open. D: a thread with no rollout yet, as when the recipient is stopped
// before Codex writes one. E: a lock from before the run.
const [UUID_A, UUID_B, UUID_C, UUID_D, UUID_E] = "abcde".split("").map(c => `01${c.repeat(6)}-${c.repeat(4)}-7${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`);

// One cleanup closes every window the test registered, then removes the folder:
// a window still using the folder would make the removal throw, and node:test
// skips the hooks after one that throws.
function codexFixture(t, { windowAlive }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-codex-"));
  const windows = [];
  t.after(() => {
    for (const pid of windows) spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
    // And any window running from this folder that a failure kept from being registered.
    spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:FIXTURE) } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }"],
      { stdio: "ignore", env: { ...process.env, FIXTURE: dir } });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const work = path.join(dir, "work"), root = path.join(dir, "root"), codexHome = path.join(dir, "codex");
  const sessions = path.join(codexHome, "sessions", "2026", "12", "08"), locks = path.join(codexHome, "thread-writer-locks");
  for (const d of [work, root, sessions, locks]) fs.mkdirSync(d, { recursive: true });
  return { dir, work, root, codexHome, sessions, locks, closeLater: pid => windows.push(pid) };
}

// A stand-in recipient window, made as Start makes it: cmd.exe running WorkDir's
// launch file, here starting one child that records its process ID.
async function startTree(fx, t) {
  const pidFile = path.join(fx.dir, "child.pid");
  fs.writeFileSync(path.join(fx.work, "launch.cmd"),
    `@"${process.execPath}" -e "require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)" "${pidFile}"\r\n`);
  const window = spawn(process.env.ComSpec, ["/k", `"${path.join(fx.work, "launch.cmd")}"`],
    // An open stdin, as a console has: at end of input, cmd /k would exit by itself.
    { stdio: ["pipe", "ignore", "ignore"], windowsHide: true, windowsVerbatimArguments: true });
  fx.closeLater(window.pid);
  for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise(resolve => setTimeout(resolve, 100));
  return { window: window.pid, child: Number(fs.readFileSync(pidFile, "utf8")) };
}

function writeState(fx, started) {
  const snapshot = path.join(fx.dir, "snapshot.json");
  guard("-Action", "Snapshot", "-Root", fx.root, "-State", snapshot);
  const state = stateFor(fx.work);
  privateFile(state);
  fs.writeFileSync(state, JSON.stringify({ kind: "codex", name: "guard-test", root: fx.root,
    started, acl: JSON.parse(fs.readFileSync(snapshot, "utf8")), locksBefore: [`${UUID_E}.lock`] }));
  const rollout = (id, cwd) => fs.writeFileSync(path.join(fx.sessions, `rollout-2026-12-08T00-00-00-${id}.jsonl`),
    JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n");
  rollout(UUID_A, fx.work);
  rollout(UUID_B, path.join(fx.dir, "elsewhere"));
  rollout(UUID_C, path.join(fx.dir, "another session"));
  // C is an older thread resumed during the run: its rollout was last written before it.
  const old = new Date(Date.now() - 3600000);
  fs.utimesSync(fs.readdirSync(fx.sessions).map(name => path.join(fx.sessions, name)).find(file => file.endsWith(`${UUID_C}.jsonl`)), old, old);
  for (const id of [UUID_A, UUID_B, UUID_C, UUID_D, UUID_E]) fs.writeFileSync(path.join(fx.locks, `${id}.lock`), "");
  fs.writeFileSync(path.join(fx.locks, ".coordination.lock"), "");
}
const now = () => new Date(Date.now() - 50).toISOString();
const codexStop = fx => invoke(["-Action", "Stop", "-WorkDir", fx.work], { ...process.env, CODEX_HOME: fx.codexHome });

test("a Codex stop ends only the recipient's tree and removes only its own thread lock", { skip }, async t => {
  const fx = codexFixture(t, {});
  const started = now();
  const tree = await startTree(fx, t);
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => { try { bystander.kill(); } catch {} });
  // Another window of yours, started during the run, running another launch file.
  const other = path.join(fx.dir, "other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "launch.cmd"), "@echo off\r\n");
  const otherWindow = spawn(process.env.ComSpec, ["/k", `"${path.join(other, "launch.cmd")}"`],
    { stdio: ["pipe", "ignore", "ignore"], windowsHide: true, windowsVerbatimArguments: true });
  fx.closeLater(otherWindow.pid);
  // And one built so that its command line ends with the recipient's.
  const crafted = spawn(process.env.ComSpec, ["/d", "/k", "rem", "/k", `"${path.join(fx.work, "launch.cmd")}"`],
    { stdio: ["pipe", "ignore", "ignore"], windowsHide: true, windowsVerbatimArguments: true });
  fx.closeLater(crafted.pid);
  writeState(fx, started);
  const held = fs.openSync(path.join(fx.locks, `${UUID_C}.lock`), "r");
  t.after(() => fs.closeSync(held));
  const r = codexStop(fx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.ok(result.stopped.includes("node.exe"), r.stdout);
  assert.equal(alive(otherWindow.pid), true, "a window running another launch file is left alone");
  assert.equal(alive(crafted.pid), true, "a command line that only ends like the recipient's is left alone");
  assert.deepEqual(result.locksRemoved.sort(), [`${UUID_A}.lock`, `${UUID_D}.lock`]);
  assert.deepEqual(fs.readdirSync(fx.locks).sort(), [".coordination.lock", `${UUID_B}.lock`, `${UUID_C}.lock`, `${UUID_E}.lock`]);
  assert.equal(alive(tree.window), false);
  assert.equal(alive(tree.child), false);
  assert.equal(alive(bystander.pid), true);
  assert.equal(fs.existsSync(stateFor(fx.work)), false);
});

test("a Codex stop whose window is gone touches no process and removes only stale locks of its own", { skip }, async t => {
  const fx = codexFixture(t, {});
  const started = now();
  const tree = await startTree(fx, t);
  writeState(fx, started);
  spawnSync("taskkill", ["/T", "/F", "/PID", String(tree.window)], { stdio: "ignore" });
  await new Promise(resolve => setTimeout(resolve, 500));
  const r = codexStop(fx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.deepEqual(result.stopped, []);
  assert.equal(typeof result.notFound, "string");
  assert.deepEqual(result.locksRemoved.sort(), [`${UUID_A}.lock`, `${UUID_D}.lock`]);
  assert.deepEqual(fs.readdirSync(fx.locks).sort(), [".coordination.lock", `${UUID_B}.lock`, `${UUID_C}.lock`, `${UUID_E}.lock`]);
});

// Measured: a live Codex holds its thread lock open. A process of the recipient
// whose parent has exited is reached by no window, but its lock shows it.
test("a held lock of the recipient's fails the stop and keeps the state until it is released", { skip }, async t => {
  const fx = codexFixture(t, {});
  writeState(fx, now());
  let held = fs.openSync(path.join(fx.locks, `${UUID_D}.lock`), "r");
  t.after(() => { if (held !== null) fs.closeSync(held); });
  const r = codexStop(fx);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.deepEqual(result.stillHeld, [`${UUID_D}.lock`]);
  assert.deepEqual(result.locksRemoved, [], "no lock is removed while one is held");
  assert.equal(fs.existsSync(stateFor(fx.work)), true);
  fs.closeSync(held);
  held = null;
  const again = codexStop(fx);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(fs.existsSync(stateFor(fx.work)), false);
});

// Its ID says when the thread was created; its rollout is compressed, as about
// half are, and cannot be read.
test("a held lock of a thread created before Start, resumed during the run, does not fail the stop", { skip }, t => {
  const fx = codexFixture(t, {});
  writeState(fx, now());
  const hex = (Date.now() - 3600000).toString(16).padStart(12, "0");
  const older = `${hex.slice(0, 8)}-${hex.slice(8)}-7fff-8fff-ffffffffffff`;
  fs.writeFileSync(path.join(fx.sessions, `rollout-2026-12-08T00-00-00-${older}.jsonl.zst`), "not readable here");
  fs.writeFileSync(path.join(fx.locks, `${older}.lock`), "");
  let held = fs.openSync(path.join(fx.locks, `${older}.lock`), "r");
  t.after(() => { if (held !== null) fs.closeSync(held); });
  const r = codexStop(fx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.deepEqual(result.stillHeld, []);
  assert.ok(!result.locksRemoved.includes(`${older}.lock`));
  assert.ok(fs.existsSync(path.join(fx.locks, `${older}.lock`)));
  fs.closeSync(held);
  held = null;
});

// A time no date can hold is read as no time, not as an error that ends Stop
// before it restores.
test("a thread ID with a time past the year 9999 does not stop the restore", { skip }, t => {
  const fx = codexFixture(t, {});
  writeState(fx, now());
  fs.writeFileSync(path.join(fx.locks, "ffffffff-ffff-7abc-8abc-ffffffffffff.lock"), "");
  const r = codexStop(fx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(JSON.parse(r.stdout).acl, r.stdout);
  assert.equal(fs.existsSync(stateFor(fx.work)), false);
});

// A thread created now: its ID time does not rule it out.
const newThread = tail => { const hex = Date.now().toString(16).padStart(12, "0"); return `${hex.slice(0, 8)}-${hex.slice(8)}-7aaa-8aaa-${tail.repeat(12)}`; };

// An error while reading whose a lock is never makes it someone else's, and
// never ends Stop before it restores.
test("a sessions folder that cannot be listed keeps unheld locks, fails on held ones and still restores", { skip: skipAclDeny }, t => {
  const fx = codexFixture(t, {});
  writeState(fx, now());
  const loose = newThread("1"), kept = newThread("2");
  for (const id of [loose, kept]) fs.writeFileSync(path.join(fx.locks, `${id}.lock`), "");
  let held = fs.openSync(path.join(fx.locks, `${kept}.lock`), "r");
  const closed = path.join(fx.codexHome, "sessions", "2025");
  fs.mkdirSync(closed);
  assert.equal(spawnSync("icacls", [closed, "/deny", "*S-1-1-0:(RD)"]).status, 0);
  let r, released;
  try {
    r = codexStop(fx);
    fs.closeSync(held);
    held = null;
    released = codexStop(fx);
  } finally {
    spawnSync("icacls", [closed, "/remove:d", "*S-1-1-0"]);
    if (held !== null) fs.closeSync(held);
  }
  // Once nothing is held, Stop finishes and still removes no lock it cannot place.
  assert.equal(released.status, 0, released.stdout + released.stderr);
  assert.deepEqual(JSON.parse(released.stdout).locksRemoved, []);
  assert.ok(fs.existsSync(path.join(fx.locks, `${kept}.lock`)));
  assert.equal(fs.existsSync(stateFor(fx.work)), false);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.deepEqual(result.stillHeld, [`${kept}.lock`]);
  // The fixture's locks A to D are unreadable too; none is removed.
  assert.ok(result.locksUnknown.includes(`${loose}.lock`), r.stdout);
  assert.equal(result.lockErrors.length, result.stillHeld.length + result.locksUnknown.length, r.stdout);
  assert.deepEqual(result.locksRemoved, []);
  assert.deepEqual(result.acl.failed, []);
  assert.ok(fs.existsSync(path.join(fx.locks, `${loose}.lock`)), "an unheld lock of unknown owner is kept");
});

// One caught mid-write, one whose first line is not the session's metadata.
test("a held lock whose rollout cannot be read as the session's counts as the recipient's", { skip }, t => {
  const fx = codexFixture(t, {});
  writeState(fx, now());
  const cut = newThread("3"), other = newThread("4");
  fs.writeFileSync(path.join(fx.sessions, `rollout-2026-12-08T00-00-00-${cut}.jsonl`), '{"type":"session_me');
  fs.writeFileSync(path.join(fx.sessions, `rollout-2026-12-08T00-00-00-${other}.jsonl`), '{"type":"event_msg","payload":{}}\n');
  const held = [cut, other].map(id => { fs.writeFileSync(path.join(fx.locks, `${id}.lock`), ""); return fs.openSync(path.join(fx.locks, `${id}.lock`), "r"); });
  let open = true;
  t.after(() => { if (open) held.forEach(fd => fs.closeSync(fd)); });
  const r = codexStop(fx);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).stillHeld.sort(), [`${cut}.lock`, `${other}.lock`].sort());
  assert.equal(fs.existsSync(stateFor(fx.work)), true);
  held.forEach(fd => fs.closeSync(fd));
  open = false;
});

test("a window running the same launch file from before Start is left alone and fails the stop", { skip }, async t => {
  const fx = codexFixture(t, {});
  const tree = await startTree(fx, t);
  await new Promise(resolve => setTimeout(resolve, 1100));
  writeState(fx, now());
  const r = codexStop(fx);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(typeof JSON.parse(r.stdout).olderWindows, "string");
  assert.equal(alive(tree.window), true);
  assert.equal(alive(tree.child), true);
  assert.equal(fs.existsSync(stateFor(fx.work)), true);
});

// Start writes nothing after the launch, so a Start cut off at any point after
// it leaves state from which Stop still finds the window.
test("a Codex recipient started in a folder with a space is found and stopped", { skip }, t => {
  const fx = codexFixture(t, {});
  const work = path.join(fx.dir, "new work");
  const start = invoke(["-Action", "Start", "-Kind", "codex", "-WorkDir", work, "-Root", fx.root], { ...process.env, CODEX_HOME: fx.codexHome });
  assert.equal(start.status, 0, start.stdout + start.stderr);
  const window = JSON.parse(start.stdout).windowId;
  fx.closeLater(window);
  const r = invoke(["-Action", "Stop", "-WorkDir", work], { ...process.env, CODEX_HOME: fx.codexHome });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // Found by its command line; ending its console host may end the window first.
  const result = JSON.parse(r.stdout);
  assert.equal(result.notFound, undefined, r.stdout);
  assert.ok(result.stopped.length > 0, r.stdout);
  assert.equal(alive(window), false);
  assert.equal(fs.existsSync(stateFor(work)), false);
});

test("a state path with non-ASCII characters reaches the helper unchanged", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-\u00e9\u00df-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "root"), state = path.join(dir, "\u00e9tat.json");
  fs.mkdirSync(root);
  const before = fs.readdirSync(os.tmpdir());
  guard("-Action", "Snapshot", "-Root", root, "-State", state);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["root", "\u00e9tat.json"]);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter(name => !before.includes(name)), [], "no folder under another spelling");
  assert.equal(typeof JSON.parse(fs.readFileSync(state, "utf8")), "object");
});

test("a state file someone else can write is refused before anything is stopped or changed", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(root);
  const fake = fakeClaude(dir);
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  const stateFile = stateFor(work);
  assert.deepEqual(fs.readdirSync(work), [], "nothing is kept in WorkDir");
  assert.doesNotMatch(spawnSync("icacls", [stateFile], { encoding: "utf8" }).stdout, /\(I\)|BUILTIN\\Users/);
  icacls(root, "/grant", USERS + ":(OI)(CI)R");
  // Writable by others: first the file, then, once that is undone, its folder.
  for (const [entry, rule] of [[stateFile, ":(M)"], [path.dirname(stateFile), ":(OI)(CI)(M)"]]) {
    icacls(entry, "/grant", USERS + rule);
    const r = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Someone else could have written the state file/);
    icacls(entry, "/remove:g", USERS);
  }
  assert.deepEqual(fake.calls().slice(1), [], "no stop was sent");
  assert.match(spawnSync("icacls", [root], { encoding: "utf8" }).stdout, /BUILTIN\\Users/, "no rule was removed");
  // Private again, the same state is accepted and the recipient stopped.
  assert.equal(invoke(["-Action", "Stop", "-WorkDir", work], fake.env).status, 0);
});

test("restore refuses a state file someone else can write", { skip }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-restore-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "..", path.basename(root) + ".state.json");
  t.after(() => fs.rmSync(state, { force: true }));
  guard("-Action", "Snapshot", "-Root", root, "-State", state);
  icacls(state, "/grant", USERS + ":(M)");
  const r = invoke(["-Action", "Restore", "-Root", root, "-State", state]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Someone else could have written the state file/);
});

test("a Claude stop after a start that recorded no session says so and fails", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-nosession-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(root);
  const fake = fakeClaude(dir);
  const env = { ...fake.env, FAKE_NO_SESSION: "1" };
  assert.notEqual(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], env).status, 0);
  const r = invoke(["-Action", "Stop", "-WorkDir", work], env);
  assert.equal(r.status, 1, r.stderr);
  assert.match(JSON.parse(r.stdout).notStarted, /no session ID/);
  // Nothing is left for Stop to do, so the state goes and the folder can be used again.
  assert.equal(fs.existsSync(stateFor(work)), false);
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  assert.equal(invoke(["-Action", "Stop", "-WorkDir", work], fake.env).status, 0);
});

test("a stop that cannot restore a rule keeps the state, and a second stop finishes", { skip: skipAclDeny }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-retry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root"), entry = path.join(root, "a");
  fs.mkdirSync(entry, { recursive: true });
  const fake = fakeClaude(dir);
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  icacls(entry, "/grant", USERS + ":(OI)(CI)R");
  unreadable(entry);
  const first = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(first.status, 1, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout).acl.failed.map(e => path.basename(e.path)), ["a"]);
  assert.equal(fs.existsSync(stateFor(work)), true, "state is kept for another stop");
  // Readable again: the deny also removed the owner's right to change rules,
  // so the entry is made anew, as it was at the start.
  fs.rmSync(entry, { recursive: true });
  fs.mkdirSync(entry);
  const second = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.deepEqual(JSON.parse(second.stdout).acl.failed, []);
  assert.equal(fs.existsSync(stateFor(work)), false);
});

test("a start that fails before launching leaves no state, and cut-off state is cleared", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-failed-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), fake = fakeClaude(dir);
  const failed = invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", path.join(dir, "missing")], fake.env);
  assert.notEqual(failed.status, 0);
  assert.equal(fs.existsSync(stateFor(work)), false, "no state after a failed snapshot");
  assert.throws(() => fake.calls(), "nothing was launched");
  // As if Start had been killed after creating its state and before writing it.
  privateFile(stateFor(work));
  const r = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(r.status, 1, r.stderr);
  assert.match(JSON.parse(r.stdout).incomplete, /before it launched anything/);
  assert.equal(fs.existsSync(stateFor(work)), false);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith("disposable-recipient-")), [], "no path handoff file is left");
});

// A .next file never outlives its state, so Stop's advice to rename one can
// only meet a Start cut off inside the swap.
test("a .next file goes with a failed Start and with a finished Stop", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-next-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root"), fake = fakeClaude(dir), state = stateFor(work);
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(state + ".next", { recursive: true, force: true }));
  // Saving the record fails: its .next path is taken by an empty folder.
  privateFile(state);
  fs.rmSync(state);
  fs.mkdirSync(state + ".next");
  const failed = invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env);
  assert.notEqual(failed.status, 0, failed.stdout + failed.stderr);
  assert.equal(fs.existsSync(state), false);
  assert.equal(fs.existsSync(state + ".next"), false);
  assert.throws(() => fake.calls(), "nothing was launched");
  // A stray .next beside a finished recipient's state goes with it.
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  fs.writeFileSync(state + ".next", "{}");
  const r = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(state), false);
  assert.equal(fs.existsSync(state + ".next"), false);
});

// Only an empty state means Start was cut off. Any other state Stop cannot use
// may hold the only record of the rules to restore: it is kept.
test("a state that cannot be read, or that Start did not write, is kept and nothing is changed", { skip }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-unread-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), state = stateFor(work);
  fs.mkdirSync(work);
  t.after(() => fs.rmSync(state, { force: true }));
  privateFile(state);
  for (const text of ['{"kind":"codex","acl":', '{"kind":"codex"}']) {
    fs.writeFileSync(state, text);
    const r = invoke(["-Action", "Stop", "-WorkDir", work]);
    assert.notEqual(r.status, 0, text);
    assert.match(r.stderr, /not a record Start wrote/, text);
    assert.equal(fs.readFileSync(state, "utf8"), text, "kept as it was");
  }
  // Held open by another program that lets others delete it but not read it.
  const holder = spawn(powershell, ["-NoProfile", "-Command",
    "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Delete'); 'open'; [void][Console]::In.ReadLine(); $f.Close()"],
    { env: { ...process.env, HELD: state }, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => holder.kill());
  await new Promise(resolve => holder.stdout.once("data", resolve));
  const r = invoke(["-Action", "Stop", "-WorkDir", work]);
  holder.stdin.end();
  await new Promise(resolve => holder.once("exit", resolve));
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout.includes("incomplete"), false, r.stdout);
  assert.equal(fs.existsSync(state), true, "a state that could not be read is kept");
  // Cut off inside the swap: the record is only in the .next file.
  fs.writeFileSync(state + ".next", '{"kind":"codex"}');
  fs.rmSync(state);
  t.after(() => fs.rmSync(state + ".next", { force: true }));
  const swapped = invoke(["-Action", "Stop", "-WorkDir", work]);
  assert.notEqual(swapped.status, 0);
  // PowerShell wraps long messages on stderr.
  assert.match(swapped.stderr.replace(/\r?\n/g, ""), /record should be in .*\.next\. Rename it/);
  assert.equal(fs.existsSync(state + ".next"), true);
});

// The backstop covers both kinds: a Claude stop that cannot run claude at all
// still restores, and keeps the state for another try.
test("a Claude stop with no claude command still restores the rules and keeps the state", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-noclaude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root"), entry = path.join(root, "entry"), fake = fakeClaude(dir);
  fs.mkdirSync(entry, { recursive: true });
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  icacls(entry, "/grant", USERS + ":(OI)(CI)R");
  // No claude anywhere: neither the stand-ins nor a real one can run.
  const bare = { ...fake.env, PATH: [path.join(process.env.SystemRoot, "System32"), process.env.SystemRoot].join(path.delimiter) };
  const r = invoke(["-Action", "Stop", "-WorkDir", work], bare);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.match(result.error, /Stopping the recipient failed/);
  assert.deepEqual(result.acl.failed, []);
  assert.deepEqual(result.acl.removed.map(e => path.basename(e.path)), ["entry"]);
  assert.equal(fs.existsSync(stateFor(work)), true);
  assert.equal(fake.calls().length, 1, "only the launch reached claude");
  assert.equal(invoke(["-Action", "Stop", "-WorkDir", work], fake.env).status, 0);
  assert.equal(fs.existsSync(stateFor(work)), false);
});

test("a root missing at the stop is reported and the state is kept", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-noroot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root"), fake = fakeClaude(dir);
  fs.mkdirSync(path.join(root, "entry"), { recursive: true });
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  fs.renameSync(root, root + "-away");
  const r = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.stopped, "0123abcd", "the recipient was still stopped");
  assert.match(result.aclError, /No rule was restored/);
  assert.equal(fs.existsSync(stateFor(work)), true);
  fs.renameSync(root + "-away", root);
  assert.equal(invoke(["-Action", "Stop", "-WorkDir", work], fake.env).status, 0);
  assert.equal(fs.existsSync(stateFor(work)), false);
});

test("a finished Codex stop removes its launch.cmd so WorkDir can be reused", { skip }, t => {
  const fx = codexFixture(t, {});
  writeState(fx, now());
  fs.writeFileSync(path.join(fx.work, "launch.cmd"), "@echo off\r\n");
  const r = codexStop(fx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).launchRemoved, true);
  assert.equal(fs.existsSync(path.join(fx.work, "launch.cmd")), false);
  assert.deepEqual(fs.readdirSync(fx.work), []);
});

test("a locked .next at stop keeps the state file intact instead of leaving only .next", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-nextlock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root"), fake = fakeClaude(dir), state = stateFor(work);
  fs.mkdirSync(root);
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  // A non-empty folder at .next makes Remove-Item -Force (without -Recurse) fail,
  // matching a .next that cannot be deleted at Stop.
  fs.mkdirSync(state + ".next");
  fs.writeFileSync(path.join(state + ".next", "hold"), "x");
  t.after(() => fs.rmSync(state + ".next", { recursive: true, force: true }));
  const r = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(JSON.parse(r.stdout).stateLeft, /could not be removed/);
  assert.equal(fs.existsSync(state), true, "state stays while .next cannot be removed");
  assert.equal(fs.existsSync(state + ".next"), true);
  fs.rmSync(state + ".next", { recursive: true, force: true });
  const second = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(fs.existsSync(state), false);
  assert.equal(fs.existsSync(state + ".next"), false);
});

test("CheckTrust verifies whether WorkDir is trusted for codex and claude", { skip }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-trust-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), codexHome = path.join(dir, "codex");
  fs.mkdirSync(work); fs.mkdirSync(codexHome);
  const env = { ...process.env, CODEX_HOME: codexHome };
  const beforeCodex = invoke(["-Action", "CheckTrust", "-Kind", "codex", "-WorkDir", work], env);
  assert.equal(beforeCodex.status, 1);
  assert.equal(JSON.parse(beforeCodex.stdout).trusted, false);
  fs.writeFileSync(path.join(codexHome, "config.toml"), `[projects.'${work.toLowerCase()}']\ntrust_level = "trusted"\n`);
  const afterCodex = invoke(["-Action", "CheckTrust", "-Kind", "codex", "-WorkDir", work], env);
  assert.equal(afterCodex.status, 0, afterCodex.stdout + afterCodex.stderr);
  assert.equal(JSON.parse(afterCodex.stdout).trusted, true);

  const claudeJson = path.join(process.env.USERPROFILE, ".claude.json");
  t.after(() => fs.rmSync(claudeJson, { force: true }));
  const beforeClaude = invoke(["-Action", "CheckTrust", "-Kind", "claude", "-WorkDir", work], env);
  assert.equal(beforeClaude.status, 1);
  assert.equal(JSON.parse(beforeClaude.stdout).trusted, false);
  fs.writeFileSync(claudeJson, JSON.stringify({ projects: { [work.replaceAll("\\", "/")]: { hasTrustDialogAccepted: true } } }));
  const afterClaude = invoke(["-Action", "CheckTrust", "-Kind", "claude", "-WorkDir", work], env);
  assert.equal(afterClaude.status, 0, afterClaude.stdout + afterClaude.stderr);
  assert.equal(JSON.parse(afterClaude.stdout).trusted, true);
});
