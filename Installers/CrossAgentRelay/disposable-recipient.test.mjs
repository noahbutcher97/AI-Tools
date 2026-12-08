import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
const invoke = (args, env = process.env, cwd = undefined) => spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
  { encoding: "utf8", timeout: 60000, windowsHide: true, env, cwd });
// A Start that must be refused; if it was not, whatever it launched is stopped.
const refusedStart = (work, args, env = process.env, cwd = undefined) => {
  const r = invoke(["-Action", "Start", "-WorkDir", work, ...args], env, cwd);
  const state = path.join(path.resolve(cwd ?? ".", work), ".disposable-recipient.json");
  if (fs.existsSync(state)) invoke(["-Action", "Stop", "-WorkDir", path.dirname(state)], env);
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
// Denying OWNER RIGHTS read-control makes an entry's rules unreadable to its owner.
const unreadable = entry => icacls(entry, "/deny", "*S-1-3-4:(RC)");
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("stopping undoes exactly the access rules added during the run", { skip: !windows }, t => {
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

test("an entry unreadable at the snapshot is recorded as unknown and never changed", { skip: !windows }, t => {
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

test("an entry unreadable at the stop is reported and the rest are still restored", { skip: !windows }, t => {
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

test("start refuses an unsafe name, an unsafe folder or a folder that already holds files", { skip: !windows }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-work-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "existing"), "x");
  assert.notEqual(refusedStart(dir, ["-Kind", "claude"]), 0);
  assert.notEqual(refusedStart(path.join(dir, "new"), ["-Kind", "claude", "-Name", "bad name; rm"]), 0);
  assert.notEqual(refusedStart(path.join(dir, "50%done"), ["-Kind", "codex"]), 0);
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
test("a Claude recipient starts with no tools and is stopped by its own ID", { skip: !windows }, t => {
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
  const calls = fake.calls();
  const start = calls[0];
  assert.equal(start[start.indexOf("--tools") + 1], "", "an empty tool list, not a missing or literal value");
  assert.equal(start[start.indexOf("--tools") + 2], "--");
  assert.ok(start.includes("--strict-mcp-config"));
  assert.deepEqual(start.slice(0, 3), ["--bg", "-n", "guard-test"]);
  assert.deepEqual(calls.slice(1), [["stop", "0123abcd"], ["rm", "0123abcd"]]);
});

test("a failed Claude stop is reported as a failure, not as stopped", { skip: !windows }, t => {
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
});

// A: the recipient's thread. B: a thread whose rollout began elsewhere. C: a live
// thread that holds its lock open. D: a thread with no rollout yet, as when the
// recipient is stopped before Codex writes one. E: a lock from before the run.
const [UUID_A, UUID_B, UUID_C, UUID_D, UUID_E] = "abcde".split("").map(c => `01${c.repeat(6)}-${c.repeat(4)}-7${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`);

function codexFixture(t, { windowAlive }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-codex-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root"), codexHome = path.join(dir, "codex");
  const sessions = path.join(codexHome, "sessions", "2026", "12", "08"), locks = path.join(codexHome, "thread-writer-locks");
  for (const d of [work, root, sessions, locks]) fs.mkdirSync(d, { recursive: true });
  return { dir, work, root, codexHome, sessions, locks };
}

function startTree(t) {
  // A stand-in recipient window with one child, each printing its process ID.
  const child = `require("node:child_process").spawn(process.execPath, ["-e", "console.log(process.pid); setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "ignore"] });
    console.log(process.pid); setInterval(() => {}, 1000);`;
  const window = spawn(process.execPath, ["-e", child], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => { try { window.kill(); } catch {} });
  return new Promise(resolve => {
    let text = "";
    window.stdout.on("data", chunk => {
      text += chunk;
      const pids = text.trim().split(/\s+/).map(Number).filter(Boolean);
      if (pids.length >= 2) resolve({ window: window.pid, child: pids.find(pid => pid !== window.pid) });
    });
  });
}

function writeState(fx, windowId) {
  const snapshot = path.join(fx.dir, "snapshot.json");
  guard("-Action", "Snapshot", "-Root", fx.root, "-State", snapshot);
  const started = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    `(Get-CimInstance Win32_Process -Filter "ProcessId=${windowId}").CreationDate.ToString('o')`], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(path.join(fx.work, ".disposable-recipient.json"), JSON.stringify({ kind: "codex", name: "guard-test", root: fx.root,
    started, acl: JSON.parse(fs.readFileSync(snapshot, "utf8")), windowId, windowStarted: started || new Date().toISOString(),
    locksBefore: [`${UUID_E}.lock`] }));
  // Private, as Start creates it: protected rules for the user, SYSTEM and Administrators only.
  const sid = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "[Security.Principal.WindowsIdentity]::GetCurrent().User.Value"],
    { encoding: "utf8" }).stdout.trim();
  assert.match(sid, /^S-1-5-/);
  icacls(path.join(fx.work, ".disposable-recipient.json"), "/inheritance:r", "/grant:r", `*${sid}:(F)`, "*S-1-5-18:(F)", "*S-1-5-32-544:(F)");
  const rollout = (id, cwd) => fs.writeFileSync(path.join(fx.sessions, `rollout-2026-12-08T00-00-00-${id}.jsonl`),
    JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n");
  rollout(UUID_A, fx.work);
  rollout(UUID_B, path.join(fx.dir, "elsewhere"));
  for (const id of [UUID_A, UUID_B, UUID_C, UUID_D, UUID_E]) fs.writeFileSync(path.join(fx.locks, `${id}.lock`), "");
  fs.writeFileSync(path.join(fx.locks, ".coordination.lock"), "");
}

test("a Codex stop ends only the recipient's tree and removes only its own thread lock", { skip: !windows }, async t => {
  const fx = codexFixture(t, {});
  const tree = await startTree(t);
  const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => { try { bystander.kill(); } catch {} });
  writeState(fx, tree.window);
  const held = fs.openSync(path.join(fx.locks, `${UUID_C}.lock`), "r");
  t.after(() => fs.closeSync(held));
  const r = invoke(["-Action", "Stop", "-WorkDir", fx.work], { ...process.env, CODEX_HOME: fx.codexHome });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.deepEqual(result.stopped, ["node.exe", "node.exe"]);
  assert.deepEqual(result.locksRemoved.sort(), [`${UUID_A}.lock`, `${UUID_D}.lock`]);
  assert.deepEqual(fs.readdirSync(fx.locks).sort(), [".coordination.lock", `${UUID_B}.lock`, `${UUID_C}.lock`, `${UUID_E}.lock`]);
  assert.equal(alive(tree.window), false);
  assert.equal(alive(tree.child), false);
  assert.equal(alive(bystander.pid), true);
});

test("a Codex stop whose window is gone touches no process or lock", { skip: !windows }, async t => {
  const fx = codexFixture(t, {});
  const tree = await startTree(t);
  writeState(fx, tree.window);
  process.kill(tree.window);
  process.kill(tree.child);
  await new Promise(resolve => setTimeout(resolve, 500));
  const r = invoke(["-Action", "Stop", "-WorkDir", fx.work], { ...process.env, CODEX_HOME: fx.codexHome });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.deepEqual(result.stopped, []);
  assert.equal(typeof result.notFound, "string");
  assert.equal(fs.readdirSync(fx.locks).length, 6);
});

test("a state file someone else can write is refused before anything is stopped or changed", { skip: !windows }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(root);
  const fake = fakeClaude(dir);
  assert.equal(invoke(["-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Root", root], fake.env).status, 0);
  const stateFile = path.join(work, ".disposable-recipient.json");
  assert.doesNotMatch(spawnSync("icacls", [stateFile], { encoding: "utf8" }).stdout, /\(I\)|BUILTIN\\Users/);
  icacls(root, "/grant", USERS + ":(OI)(CI)R");
  icacls(stateFile, "/grant", USERS + ":(M)");
  const r = invoke(["-Action", "Stop", "-WorkDir", work], fake.env);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Someone else could have written the state file/);
  assert.deepEqual(fake.calls().slice(1), [], "no stop was sent");
  assert.match(spawnSync("icacls", [root], { encoding: "utf8" }).stdout, /BUILTIN\\Users/, "no rule was removed");
});

test("a Claude stop after a start that recorded no session says so and fails", { skip: !windows }, t => {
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
});
