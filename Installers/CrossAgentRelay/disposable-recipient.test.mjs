import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./Disposable-Recipient.ps1", import.meta.url));
const windows = process.platform === "win32";
const powershell = windows ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : null;
const guard = (...args) => {
  const r = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
    { encoding: "utf8", timeout: 60000, windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};
const icacls = (...args) => {
  const r = spawnSync("icacls", args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
};
const USERS = "*S-1-5-32-545";

test("stopping undoes exactly the access rules added during the run", { skip: !windows }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "guard-root-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "folder"), file = path.join(root, "file.txt"), kept = path.join(root, "kept");
  fs.mkdirSync(folder); fs.writeFileSync(file, "x"); fs.mkdirSync(kept);
  // Rules that predate the run stay, whatever happens to them later.
  icacls(folder, "/grant", USERS + ":(OI)(CI)R");
  icacls(kept, "/grant", USERS + ":(OI)(CI)R");
  const state = path.join(root, "..", path.basename(root) + ".state.json");
  t.after(() => fs.rmSync(state, { force: true }));
  guard("-Action", "Snapshot", "-Root", root, "-State", state);
  const before = JSON.parse(fs.readFileSync(state, "utf8"));

  // What a sandbox setup does to top-level entries, plus unrelated changes.
  icacls(folder, "/grant", USERS + ":(OI)(CI)RX");
  icacls(file, "/grant", USERS + ":R");
  icacls(kept, "/remove:g", USERS);
  fs.mkdirSync(path.join(root, "created-during-run"));

  const preview = JSON.parse(guard("-Action", "Restore", "-Root", root, "-State", state, "-ReportOnly"));
  assert.deepEqual(preview.removed.map(e => path.basename(e.path)).sort(), ["file.txt", "folder"]);
  assert.ok(preview.removed.every(e => e.rule.startsWith("S-1-5-32-545|")));
  guard("-Action", "Snapshot", "-Root", root, "-State", state + ".2");
  const unchanged = JSON.parse(fs.readFileSync(state + ".2", "utf8"));
  t.after(() => fs.rmSync(state + ".2", { force: true }));
  assert.notDeepEqual(unchanged[folder], before[folder], "a report-only run changes nothing");

  const report = JSON.parse(guard("-Action", "Restore", "-Root", root, "-State", state));
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.removed.map(e => path.basename(e.path)).sort(), ["file.txt", "folder"]);
  assert.deepEqual(report.newEntries.map(p => path.basename(p)), ["created-during-run"]);
  assert.deepEqual(report.vanished.map(e => path.basename(e.path)), ["kept"]);
  // icacls merged the run's broader grant into the folder's recorded rule.
  assert.deepEqual(report.restored.map(e => path.basename(e.path)), ["folder"]);
  guard("-Action", "Snapshot", "-Root", root, "-State", state + ".2");
  const after = JSON.parse(fs.readFileSync(state + ".2", "utf8"));
  for (const entry of [root, folder]) assert.equal(after[entry], before[entry], entry);
  // Rewriting the file's rules can make the owner's inherited rule explicit;
  // that one is kept and reported, and only the other account's grant goes.
  assert.doesNotMatch(after[file], /S-1-5-32-545/);
  assert.ok(report.trustedKept.every(e => path.basename(e.path) === "file.txt"));
  assert.doesNotMatch(after[kept], /S-1-5-32-545/, "a rule removed during the run is reported, not recreated");
});

test("start refuses an unsafe name or a folder that already holds files", { skip: !windows }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-work-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "existing"), "x");
  const run = (...args) => spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
    { encoding: "utf8", timeout: 60000, windowsHide: true });
  assert.notEqual(run("-Action", "Start", "-Kind", "claude", "-WorkDir", dir).status, 0);
  assert.notEqual(run("-Action", "Start", "-Kind", "claude", "-WorkDir", path.join(dir, "new"), "-Name", "bad name; rm").status, 0);
  assert.equal(fs.existsSync(path.join(dir, "new", ".disposable-recipient.json")), false);
});

// The recipient gets an empty tool list and no MCP servers. Measured on
// 2026-12-08: with the owner's MCP servers loaded, a no-tools recipient's first
// request exceeded the context limit, and it never answered.
test("a Claude recipient starts with no tools and is stopped by its own ID", { skip: !windows }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin"), log = path.join(dir, "calls.jsonl"), work = path.join(dir, "work"), root = path.join(dir, "root");
  fs.mkdirSync(bin); fs.mkdirSync(root);
  fs.writeFileSync(path.join(bin, "argv.cjs"), `require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
    if (process.argv[2] === "--bg") console.log("Started. Stop it with: claude stop 0123abcd");`);
  fs.writeFileSync(path.join(bin, "claude.cmd"), `@"${process.execPath}" "%~dp0argv.cjs" %*\r\n`);
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH };
  const run = (...args) => {
    const r = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
      { encoding: "utf8", timeout: 60000, windowsHide: true, env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(run("-Action", "Start", "-Kind", "claude", "-WorkDir", work, "-Name", "guard-test", "-Root", root).shortId, "0123abcd");
  const stopped = run("-Action", "Stop", "-WorkDir", work);
  assert.equal(stopped.stopped, "0123abcd");
  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const start = calls[0];
  assert.equal(start[start.indexOf("--tools") + 1], "", "an empty tool list, not a missing or literal value");
  assert.equal(start[start.indexOf("--tools") + 2], "--");
  assert.ok(start.includes("--strict-mcp-config"));
  assert.deepEqual(start.slice(0, 3), ["--bg", "-n", "guard-test"]);
  assert.deepEqual(calls.slice(1), [["stop", "0123abcd"], ["rm", "0123abcd"]]);
});
