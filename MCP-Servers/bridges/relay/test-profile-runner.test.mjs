import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const runner = fileURLToPath(new URL("./fixtures/run-with-test-profile.mjs", import.meta.url));
const invoke = args => spawnSync(process.execPath, [runner, ...args], { encoding: "utf8", timeout: 20000 });

test("help and invalid invocations allocate no profile", () => {
  assert.match(invoke(["--help"]).stdout, /Usage:/);
  const invalid = invoke(["--cleanup", "old-run"]);
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /Disposable test profile:/);
});

test("successful and failing children retain their status and clean only their own profile", t => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "runner-sentinel-"));
  t.after(() => fs.rmSync(outside, { recursive: true }));
  const sentinel = path.join(outside, "keep");
  fs.writeFileSync(sentinel, "unchanged");
  const profiles = new Set();
  for (const code of [0, 7]) {
    const child = invoke(["--", "node", "-e", `
      const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
      const profile = os.homedir();
      fs.writeFileSync(path.join(os.tmpdir(), "file"), "fixture");
      fs.symlinkSync(process.argv[1], path.join(profile, "link"), "junction");
      console.log(JSON.stringify({ profile, tmp: os.tmpdir(), args: process.argv.slice(2) }));
      process.exitCode = Number(process.argv[3]);
    `, outside, "literal argument with spaces", String(code)]);
    assert.equal(child.status, code, child.stderr);
    const data = JSON.parse(child.stdout);
    assert.equal(path.dirname(data.tmp), data.profile);
    assert.deepEqual(data.args, ["literal argument with spaces", String(code)]);
    profiles.add(data.profile);
    assert.equal(fs.existsSync(data.profile), false);
    assert.equal(fs.readFileSync(sentinel, "utf8"), "unchanged");
  }
  assert.equal(profiles.size, 2);
});

test("a replaced profile is reported and its replacement survives", t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "runner-replacement-"));
  t.after(() => fs.rmSync(parent, { recursive: true }));
  const child = invoke(["--", "node", "-e", `
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const profile = os.homedir(), moved = path.join(process.argv[1], "original");
    fs.renameSync(profile, moved);
    fs.symlinkSync(moved, profile, "junction");
    console.log(JSON.stringify(profile));
  `, parent]);
  assert.equal(child.status, 1, child.stderr);
  const link = JSON.parse(child.stdout);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  t.after(() => fs.unlinkSync(link));
  assert.ok(child.stderr.includes(link));
  assert.match(child.stderr, /redirected|changed/);
  assert.ok(fs.existsSync(path.join(parent, "original", "tmp")));
});

test("termination waits for the child to finish before removing its profile", { skip: process.platform === "win32", timeout: 10000 }, async () => {
  const runnerProcess = spawn(process.execPath, [runner, "--", "node", "-e", `
    const fs = require("node:fs"), os = require("node:os");
    process.on("SIGTERM", () => setTimeout(() => {
      console.log(fs.existsSync(os.homedir()) ? "flushed" : "lost");
      process.exit(0);
    }, 30));
    console.log("ready");
    setTimeout(() => process.exit(9), 2500);
  `], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "", diagnostic = "";
  runnerProcess.stderr.on("data", chunk => { diagnostic += chunk; });
  runnerProcess.stdout.on("data", chunk => {
    output += chunk;
    if (output.trim() === "ready") runnerProcess.kill("SIGTERM");
  });
  const status = await new Promise((resolve, reject) => {
    runnerProcess.once("error", reject);
    runnerProcess.once("close", (code, signal) => resolve({ code, signal }));
  });
  const profile = diagnostic.match(/^Disposable test profile: (.+)$/m)?.[1];
  assert.ok(profile);
  assert.match(output, /flushed/);
  assert.deepEqual(status, { code: 143, signal: null });
  assert.equal(fs.existsSync(profile), false);
});

test("the private run folder sits below the top-level test folder", () => {
  const child = invoke(["--", "node", "-e", "console.log(JSON.stringify(require('node:os').homedir()))"]);
  assert.equal(child.status, 0, child.stderr);
  const profile = JSON.parse(child.stdout);
  assert.equal(path.basename(path.dirname(profile)), "runs");
  assert.equal(path.basename(path.dirname(path.dirname(profile))), ".ai-tools-test-runs");
});

// Measured on 2026-12-08: Codex's Windows sandbox added an inheritable read
// grant to top-level profile folders, and the runner then refused to start.
// The private folder one level down, created protected, is unaffected.
test("a read grant on the parent refuses a private folder there but not one level down", { skip: process.platform !== "win32" ||
  !os.tmpdir().includes(".ai-tools-test-runs") ? "needs Windows under the test-profile runner" : false }, t => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "grant-parent-"));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const granted = spawnSync("icacls", [top, "/grant", "*S-1-5-32-545:(OI)(CI)RX"], { encoding: "utf8" });
  assert.equal(granted.status, 0, granted.stdout + granted.stderr);
  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const helper = fileURLToPath(new URL("./private-spool.ps1", import.meta.url));
  const check = file => spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper],
    { input: file, timeout: 15000, windowsHide: true }).status;
  assert.notEqual(check(path.join(top, ".private")), 0);
  assert.equal(check(path.join(top, "runs", ".private")), 0);
});
