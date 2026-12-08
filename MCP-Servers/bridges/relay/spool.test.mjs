import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sendMessage } from "./client.mjs";
import { recoveryFixture } from "./fixtures/private-spool.mjs";

const body = "Synthetic recovery fixture.\nSecond line.";

function fail(root, file) {
  return sendMessage({ to: "fixture", message: body, claudeSessionsDir: root, codexHome: root, spoolPath: file });
}

function grantRead(file, directory = false) {
  if (process.platform === "win32") {
    execFileSync(path.join(process.env.SystemRoot, "System32", "icacls.exe"), [file, "/grant", "*S-1-1-0:R"]);
  } else {
    fs.chmodSync(file, directory ? 0o755 : 0o644);
  }
}

test("a new private spool confines recovery to its owner", async () => {
  const root = recoveryFixture();
  const dir = path.join(root, "private");
  const file = path.join(dir, "spool.log");
  const result = await fail(root, file);
  assert.equal(result.spoolError, null);
  assert.ok(fs.readFileSync(file, "utf8").includes(body));
  assert.ok(!JSON.stringify(result).includes(root));
  if (process.platform === "win32") {
    const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const check = [
      "$ErrorActionPreference='Stop'",
      "$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules')",
      "$user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
      "foreach($p in @($env:RELAY_TEST_PRIVATE,(Split-Path $env:RELAY_TEST_PRIVATE))) {",
      "$acl=Get-Acl -LiteralPath $p",
      "if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $user) {exit 1}",
      "foreach($r in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) { if ($r.IdentityReference.Value -ne $user) { exit 1 } }",
      "}",
    ].join("\n");
    execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", check], { env: { ...process.env, RELAY_TEST_PRIVATE: file } });
  } else {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
});

test("unavailable storage reports no recovery and leaves the temporary directory empty", async t => {
  const root = recoveryFixture();
  const temp = path.join(root, "temp");
  fs.mkdirSync(temp);
  t.mock.method(os, "tmpdir", () => temp);
  const blocker = path.join(root, "blocker");
  fs.writeFileSync(blocker, "fixture");
  const result = await fail(root, path.join(blocker, "spool.log"));
  assert.equal(result.spooled, null);
  assert.match(result.spoolError, /did not save a recoverable copy/);
  assert.ok(!JSON.stringify(result).includes(root));
  assert.ok(!JSON.stringify(result).includes(body));
  assert.deepEqual(fs.readdirSync(temp), []);
});

for (const mode of ["readable directory", "readable file", "hard link", "redirected ancestor"]) {
  test("private recovery refuses a " + mode, async () => {
    const root = recoveryFixture();
    const dir = path.join(root, "private");
    const file = path.join(dir, "spool.log");
    assert.equal((await fail(root, file)).spoolState, "saved");
    if (mode === "readable directory" || mode === "redirected ancestor") fs.unlinkSync(file);
    if (mode === "readable directory") grantRead(dir, true);
    if (mode === "readable file") {
      fs.writeFileSync(file, "before", { mode: 0o600 });
      grantRead(file);
    }
    if (mode === "hard link") {
      const source = path.join(root, "original");
      fs.writeFileSync(file, "before");
      fs.linkSync(file, source);
    }
    let candidate = file;
    if (mode === "redirected ancestor") {
      const link = path.join(root, "link");
      fs.symlinkSync(dir, link, process.platform === "win32" ? "junction" : "dir");
      candidate = path.join(link, "spool.log");
    }
    const result = await fail(root, candidate);
    assert.equal(result.spooled, null);
    if (["hard link", "readable file"].includes(mode)) assert.equal(fs.readFileSync(file, "utf8"), "before");
    else assert.equal(fs.existsSync(file), false);
  });
}

for (const [object, name, sid, permission] of [
  ["file", "SYSTEM", "S-1-5-18", "R"],
  ["file", "Administrators", "S-1-5-32-544", "W"],
  ["file", "TrustedInstaller", "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", "R"],
  ["directory", "SYSTEM", "S-1-5-18", "R"],
]) {
  test(`an existing recovery ${object} with an extra grant for ${name} refuses another append`, {
    skip: process.platform !== "win32",
  }, async () => {
    const root = recoveryFixture();
    const file = path.join(root, "private", "spool.log");
    assert.equal((await fail(root, file)).spoolError, null);
    const original = fs.readFileSync(file, "utf8");
    const changed = object === "file" ? file : path.dirname(file);
    execFileSync(path.join(process.env.SystemRoot, "System32", "icacls.exe"),
      [changed, "/grant", `*${sid}:${permission}`]);
    const result = await fail(root, file);
    assert.equal(result.spooled, null);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  });
}

// Doctor, ping and peer setup create ~/.cross-agent-relay with ordinary
// inherited access before any send fails. On Windows that directory carries
// the profile's SYSTEM and Administrators grants; mkdir's mode is ignored there.
// The default recovery copy must still be saved privately in that state.
test("the default recovery copy is saved when the shared state directory already exists", async t => {
  const home = recoveryFixture();
  if (process.platform === "win32") {
    // An ordinary profile grants SYSTEM and Administrators; the test profile does not.
    execFileSync(path.join(process.env.SystemRoot, "System32", "icacls.exe"),
      [home, "/grant", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"], { stdio: "ignore" });
  }
  const state = path.join(home, ".cross-agent-relay");
  fs.mkdirSync(state, { mode: 0o755 });
  // umask may narrow mkdir's mode; the shared directory must be readable by others.
  if (process.platform !== "win32") fs.chmodSync(state, 0o755);
  fs.writeFileSync(path.join(state, "peers.json"), "{}");
  t.mock.method(os, "homedir", () => home);
  const saved = process.env.RELAY_SPOOL;
  delete process.env.RELAY_SPOOL;
  try {
    const result = await sendMessage({ to: "fixture", message: body, claudeSessionsDir: home, codexHome: home });
    assert.equal(result.spoolState, "saved", result.spoolError);
    assert.equal(result.spooled, "~/.cross-agent-relay/recovery/spool.log");
    assert.ok(fs.readFileSync(path.join(state, "recovery", "spool.log"), "utf8").includes(body));
    assert.equal(fs.existsSync(path.join(state, "spool.log")), false);
    // Negative control: the earlier default, directly in the shared directory.
    const earlier = await sendMessage({ to: "fixture", message: body, claudeSessionsDir: home, codexHome: home,
      spoolPath: path.join(state, "spool.log") });
    assert.equal(earlier.spoolState, "unavailable");
    assert.equal(fs.existsSync(path.join(state, "spool.log")), false);
  } finally {
    if (saved === undefined) delete process.env.RELAY_SPOOL; else process.env.RELAY_SPOOL = saved;
  }
});

test("a stalled Windows permission check frees the event loop and ends without retaining the body", {
  skip: process.platform !== "win32", timeout: 20000,
}, async () => {
  const root = recoveryFixture();
  for (const name of ["client.mjs", "identity.mjs", "delivery-protocol.mjs", "provider-process.mjs"]) {
    fs.copyFileSync(new URL(name, import.meta.url), path.join(root, name));
  }
  const file = path.join(root, "spool.log");
  const pidFile = file + ".pid";
  fs.writeFileSync(path.join(root, "private-spool.ps1"),
    '$Path=[Console]::In.ReadToEnd()\n[IO.File]::WriteAllText($Path + ".pid", [string]$PID)\n[Threading.Thread]::Sleep(30000)');
  const client = await import(pathToFileURL(path.join(root, "client.mjs")));
  const options = { to: "fixture", message: body, claudeSessionsDir: root, codexHome: root, spoolPath: file };
  const dryRun = await client.sendMessage({ ...options, dryRun: true });
  assert.equal(dryRun.cause, "target_not_found");
  assert.equal(fs.existsSync(pidFile), false);
  let pidWhileRunning;
  const poll = setInterval(() => {
    if (fs.existsSync(pidFile)) pidWhileRunning = Number(fs.readFileSync(pidFile, "utf8"));
  }, 50);
  try {
    const result = await client.sendMessage(options);
    assert.equal(result.spooled, null);
    assert.match(result.spoolError, /did not save a recoverable copy/);
    assert.ok(pidWhileRunning > 0);
    assert.throws(() => process.kill(pidWhileRunning, 0), { code: "ESRCH" });
    assert.equal(fs.existsSync(file), false);
  } finally { clearInterval(poll); }
});
