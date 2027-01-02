import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readAntigravityPresence } from "./antigravity-reader.mjs";
import { createAntigravityAdapter } from "./antigravity-adapter.mjs";
import { builtinAdapter } from "./builtin-adapters.mjs";
import { encodeProjectDir, locateClaudeSession, readClaudePresence } from "./claude-reader.mjs";
import { parseArgs } from "./client.mjs";
import { continuedStatus, continuing, createSessionSend, foreignPickup, heldLock, launchArgs, RUN_PREFIX, runFile, waitedLately, waitFile } from "./closed-session.mjs";
import { childEnvironment, continueSession } from "./continue-worker.mjs";
import { findExecutable, processStartTime } from "./relay-leaf.mjs";
import { addIndexedSession } from "./fixtures/session-index.mjs";
import { holdWriter, releaseWriter } from "./fixtures/writer-lock.mjs";
import { openMinimized, quoteArgument } from "./open-window.mjs";
import { createHeldQueue } from "./held-queue.mjs";
import { allInstalledAdapters, pickupHeldMessages } from "./installed-readers.mjs";
import { waitForHeldMessages } from "./wait-held.mjs";

let DatabaseSync;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch { /* skipped below */ }
const sqlite = { skip: DatabaseSync ? false : "node:sqlite unavailable" };
const id = "11111111-2222-4333-8444-555555555555";
const posix = { skip: process.platform === "win32" ? "the fake program is a script" : false };

function temp(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "relay-closed-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function until(check, ms = 10000) {
  const end = Date.now() + ms;
  return new Promise((resolve, reject) => {
    (function poll() {
      const value = check();
      if (value) return resolve(value);
      if (Date.now() > end) return reject(new Error("timed out"));
      setTimeout(poll, 25);
    })();
  });
}

// A saved Claude Code session whose window is closed.
function savedClaude(profile, { mode = "bypassPermissions" } = {}) {
  const cwd = path.join(profile, "work");
  fs.mkdirSync(cwd, { recursive: true });
  const folder = path.join(profile, ".claude", "projects", encodeProjectDir(cwd));
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(profile, ".claude", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(folder, id + ".jsonl"), [
    { type: "permission-mode", permissionMode: mode, sessionId: id },
    { type: "user", sessionId: id, cwd },
    { type: "user", sessionId: id, cwd: path.join(cwd, "elsewhere") },
  ].map(row => JSON.stringify(row) + "\n").join(""));
  return { cwd, register: (pid, extra = {}) => fs.writeFileSync(path.join(profile, ".claude", "sessions", pid + ".json"),
    JSON.stringify({ pid, sessionId: id, entrypoint: "cli", startedAt: Date.now(), ...extra })) };
}

const claudeOptions = profile => ({ profile, claudeSessionsDir: path.join(profile, ".claude", "sessions"), claudeProjectsDir: path.join(profile, ".claude", "projects") });

// A synthetic provider, so the core is tested without a real one.
function fixture(t, { presence = "closed", script, submit, start } = {}) {
  const profile = temp(t);
  const cwd = path.join(profile, "work");
  fs.mkdirSync(cwd);
  const state = { arrived: true, presence, opened: [], started: [] };
  const adapter = { kind: "sample", closed: {
    locate: async wanted => wanted === id ? { cwd } : null,
    presence: () => state.presence,
    callerEnv: /^SAMPLE_SESSION_ID$/, arrived: async () => state.arrived,
    ...(submit ? { submit } : { invocation: ({ text, args }) => ({ command: process.execPath, args: ["-e", script ?? "", "--", ...args], stdin: text }) }),
  } };
  const send = createSessionSend({ adapters: [adapter], profile, hostLabel: () => "host-a",
    open: async (selector, options) => { state.opened.push({ selector, options }); return { ok: true, state: "queued" }; },
    reserve: () => ({ handle: "local-proof.fixture", async reserve() {} }), settle: async result => result,
    start: start ?? (async job => {
      state.started.push(job);
      return new Promise(resolve => { state.run = continueSession(job, resolve, { adapters: [adapter] }); });
    }) });
  return { profile, cwd, state, adapter, send: (ifClosed, extra) => send({ id, adapter: "sample" }, { message: "hello", ifClosed, ...extra }) };
}

test("an open session gets the message through the ordinary route, whatever the choice", async t => {
  for (const choice of ["report", "hold", "continue"]) {
    const f = fixture(t, { presence: "open" });
    assert.equal((await f.send(choice, { allowDelegate: true })).state, "queued");
    assert.equal(f.state.opened[0].options.allowDelegate, true);
    assert.equal(f.state.opened[0].selector.adapter, "sample");
    assert.equal(f.state.started.length, 0);
  }
});

test("report says that the session is closed and sends nothing", async t => {
  const f = fixture(t);
  const result = await f.send("report");
  assert.deepEqual([result.ok, result.cause, result.closed, result.dispatch], [false, "session_closed", true, "not_submitted"]);
  assert.deepEqual([f.state.opened, f.state.started], [[], []]);
});

test("nothing is continued while the process may still be there", async t => {
  for (const [presence, cause] of [["unknown", "closed_unconfirmed"], ["running", "continuation_running"]]) {
    for (const choice of ["continue", "hold"]) {
      const f = fixture(t, { presence });
      assert.equal((await f.send(choice)).cause, cause);
      assert.equal(f.state.started.length, 0);
    }
  }
});

test("continue runs the session in its folder with the message as its prompt, and the receipt follows it to the end", async t => {
  const script = `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{require("fs").writeFileSync("seen.json",JSON.stringify({s,who:process.env.SAMPLE_SESSION_ID??null,args:process.argv.slice(1)}))})`;
  const f = fixture(t, { script });
  process.env.SAMPLE_SESSION_ID = "the-caller";
  t.after(() => { delete process.env.SAMPLE_SESSION_ID; });
  fs.mkdirSync(path.join(f.profile, ".cross-agent-relay"), { mode: 0o700 });
  fs.writeFileSync(path.join(f.profile, ".cross-agent-relay", "continue.json"),
    JSON.stringify({ rules: [{ adapter: "sample", under: f.cwd, args: ["--unattended"] }] }));
  const handles = [];
  const result = await f.send("continue", { onHandle: handle => handles.push(handle) });
  assert.deepEqual([result.ok, result.state, result.closed], [true, "continuing", true]);
  assert.deepEqual(handles, [result.handle]);
  await f.state.run;
  const seen = JSON.parse(fs.readFileSync(path.join(f.cwd, "seen.json"), "utf8"));
  assert.match(seen.s, /^RELAY-META .*\n\[cross-agent relay\]/);
  assert.match(seen.s, /"message":"hello"/);
  assert.deepEqual([seen.who, seen.args], [null, ["--unattended"]]);
  const status = continuedStatus(result.handle, { profile: f.profile });
  assert.deepEqual([status.ok, status.state, status.exitCode], [true, "delivered", 0]);
});

test("a failed run, a cut-off run and an unknown receipt are never reported as delivered", async t => {
  const f = fixture(t, { script: `console.error("no credit");process.exit(3)` });
  const { handle } = await f.send("continue");
  await f.state.run;
  const failed = continuedStatus(handle, { profile: f.profile });
  assert.deepEqual([failed.ok, failed.state, failed.exitCode], [false, "failed", 3]);
  assert.match(failed.detail, /no credit/);
  const file = runFile(f.profile, handle.slice(RUN_PREFIX.length));
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...record, state: "running" }));
  assert.equal(continuedStatus(handle, { profile: f.profile, alive: () => false }).state, "unknown");
  assert.equal(continuedStatus(handle, { profile: f.profile, alive: () => true }).state, "pending");
  assert.equal(continuedStatus(handle, { profile: f.profile, alive: () => true, bootTimeMs: Date.now() + 1000 }).state, "unknown");
  assert.equal(continuedStatus(handle, { profile: f.profile, alive: () => true, now: Date.now() + 180000, bootTimeMs: 0 }).state, "unknown", "another program can have the worker's process ID");
  assert.equal(continuedStatus(RUN_PREFIX + id, { profile: f.profile }).state, "proof_unavailable");
  assert.equal(continuedStatus(RUN_PREFIX + "../../x", { profile: f.profile }).state, "proof_unavailable");
});

test("a receipt says delivered only when the session's own record has the message, and tells of a window opened meanwhile", async t => {
  for (const [arrived, ok, state] of [[true, true, "delivered"], [undefined, true, "finished"], [false, false, "finished"]]) {
    const f = fixture(t);
    f.state.arrived = arrived;
    let looks = 0;
    f.adapter.closed.presence = () => looks++ < 2 ? "closed" : "open";
    const { handle } = await f.send("continue");
    await f.state.run;
    const status = continuedStatus(handle, { profile: f.profile });
    assert.deepEqual([status.ok, status.state], [ok, state]);
    assert.match(status.detail, /window was opened while it ran/);
  }
});

test("a program the session leaves behind doesn't keep its run open", async t => {
  // It runs outside the fixture: Windows can't remove a folder a program is still in.
  const f = fixture(t, { script: `require("child_process").spawn(process.execPath,["-e","setTimeout(()=>{},8000)"],{cwd:require("path").dirname(process.execPath),detached:true,stdio:["ignore","ignore","inherit"]}).unref()` });
  const { handle } = await f.send("continue");
  const began = Date.now();
  await f.state.run;
  assert.ok(Date.now() - began < 6000);
  assert.equal(continuedStatus(handle, { profile: f.profile }).state, "delivered");
});

test("a second message does not continue a session that is already being continued", async t => {
  const f = fixture(t, { script: `setTimeout(()=>{},2500)` });
  assert.equal((await f.send("continue")).state, "continuing");
  const first = f.state.run;
  const second = await f.send("continue");
  assert.deepEqual([second.ok, second.cause, second.dispatch], [false, "continuation_running", "not_submitted"]);
  await first;
  assert.equal((await f.send("continue")).state, "continuing");
  await f.state.run;
});

test("a window opened after the first check stops the start", async t => {
  const f = fixture(t, { script: `require("fs").writeFileSync("ran","")` });
  let looks = 0;
  f.adapter.closed.presence = () => looks++ ? "open" : "closed";
  const result = await f.send("continue");
  await f.state.run;
  assert.deepEqual([result.ok, result.cause, result.dispatch], [false, "closed_unconfirmed", "not_submitted"]);
  assert.equal(fs.existsSync(path.join(f.cwd, "ran")), false);
});

test("a program that can't start is reported as not sent, and a missing folder is refused", async t => {
  const f = fixture(t);
  f.adapter.closed.invocation = () => ({ command: path.join(f.cwd, "absent"), args: [], stdin: "" });
  assert.equal((await f.send("continue")).cause, "not_started");
  await f.state.run;
  fs.rmSync(f.cwd, { recursive: true });
  assert.equal((await f.send("continue")).cause, "folder_unavailable");
});

test("an unconfirmed start keeps its receipt and is not called unsent", async t => {
  const f = fixture(t, { start: async () => "unknown" });
  const result = await f.send("continue");
  assert.deepEqual([result.ok, result.cause, result.dispatch], [false, "unknown", "unknown"]);
  assert.ok(result.handle.startsWith(RUN_PREFIX));
});

test("a dry run starts, stores and reserves nothing", async t => {
  const f = fixture(t);
  for (const choice of ["continue", "hold"]) assert.equal((await f.send(choice, { dryRun: true, onHandle: () => assert.fail("reserved") })).state, "eligible");
  assert.equal(f.state.started.length, 0);
  assert.equal(fs.existsSync(path.join(f.profile, ".cross-agent-relay")), false);
});

test("requests that name no exact local session are refused", async t => {
  const f = fixture(t);
  assert.equal((await f.send("sometimes")).cause, "invalid_if_closed");
  const send = createSessionSend({ adapters: [f.adapter], profile: f.profile, hostLabel: () => "host-a" });
  const attempt = selector => send(selector, { message: "hello", ifClosed: "continue" }).then(result => result.cause);
  assert.equal(await attempt({ id: "a-name" }), "invalid_selector");
  assert.equal(await attempt({ id, host: "host-b" }), "nonlocal_host");
  assert.equal(await attempt({ id, adapter: "other" }), "continue_unsupported");
  assert.equal(await attempt({ id: id.replace("1111", "9999") }), "session_not_found");
});

test("launch arguments come from the most specific folder, and a bad settings file stops the send", async t => {
  const f = fixture(t);
  const file = path.join(f.profile, ".cross-agent-relay", "continue.json");
  fs.mkdirSync(path.dirname(file));
  const write = value => fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  const deep = path.join(f.cwd, "deep");
  write({ rules: [{ adapter: "sample", under: f.cwd, args: ["--wide"] }, { adapter: "sample", under: deep, args: ["--deep"] },
    { adapter: "other", under: deep, args: ["--other"] }] });
  assert.deepEqual(launchArgs(f.profile, "sample", path.join(deep, "x")), ["--deep"]);
  assert.deepEqual(launchArgs(f.profile, "sample", f.cwd), ["--wide"]);
  assert.deepEqual(launchArgs(f.profile, "sample", f.cwd + "-sibling"), []);
  write({ rules: [{ adapter: "sample", under: f.cwd, args: ["--wide"] }, { adapter: "sample", session: id, args: ["--own"] },
    { adapter: "other", session: id, args: ["--other"] }] });
  assert.deepEqual(launchArgs(f.profile, "sample", f.cwd, id), ["--own"], "a session's own rule wins over its folder's");
  assert.deepEqual(launchArgs(f.profile, "sample", f.cwd, "another"), ["--wide"], "and reaches no other session in that folder");
  assert.deepEqual(launchArgs(f.profile, "sample", f.cwd + "-sibling"), [], "a session rule needs a session");
  write({ rules: [{ adapter: "sample", session: id, args: [] }, { adapter: "sample", under: f.cwd, args: ["--wide"] }] });
  assert.deepEqual(launchArgs(f.profile, "sample", f.cwd, id), [], "an empty one takes the folder's away");
  const until = "2030-01-01T00:00:00Z";
  write({ rules: [{ adapter: "sample", session: id, until, args: ["--own"] }, { adapter: "sample", under: f.cwd, args: ["--wide"] }] });
  assert.deepEqual([-1, 0].map(ms => launchArgs(f.profile, "sample", f.cwd, id, Date.parse(until) + ms)), [["--own"], ["--wide"]], "a rule ends at its time");
  for (const bad of ["{", { rules: [{ adapter: "sample", session: id, until: "soon", args: [] }] }, { rules: [null] }, { rules: [{ adapter: "sample", session: "", args: [] }] }, { rules: [{ adapter: "sample", session: id, under: f.cwd, args: [] }] }, { rules: [{ adapter: "sample", under: "relative", args: [] }] }, { rules: [], extra: 1 }]) {
    write(bad);
    assert.equal((await f.send("continue")).cause, "settings_invalid");
  }
  assert.equal(f.state.started.length, 0);
});

test("a held message waits for a provider without a queue and is picked up once", async t => {
  const profile = temp(t);
  savedClaude(profile);
  const send = createSessionSend({ adapters: [builtinAdapter("claude")], profile, closedOptions: { ...claudeOptions(profile), now: Date.now() + 600000 } });
  const result = await send({ id }, { message: "for later", ifClosed: "hold" });
  assert.deepEqual([result.ok, result.state], [true, "held"]);
  const picked = await pickupHeldMessages({ adapter: "claude", id, profile });
  assert.equal(picked.messages.length, 1);
  assert.match(picked.messages[0].text, /for later/);
  assert.equal((await pickupHeldMessages({ adapter: "claude", id, profile })).messages.length, 0);
});

test("Claude presence follows the process, not the registry file it leaves behind", t => {
  const profile = temp(t);
  const { register } = savedClaude(profile);
  const look = (options = {}) => readClaudePresence(id, { ...claudeOptions(profile), now: Date.now() + 600000, bootTimeMs: 0, ...options });
  assert.equal(look(), "closed");
  assert.equal(look({ now: Date.now() }), "unknown", "written a moment ago, by something unregistered");
  register(4242);
  assert.equal(look({ alive: () => true }), "open");
  assert.equal(look({ alive: () => false }), "closed");
  register(4242, { startedAt: 1000 });
  assert.equal(look({ alive: () => true, bootTimeMs: 2000 }), "unknown", "the number was reused, or the clock was corrected");
  assert.equal(look({ alive: () => false, bootTimeMs: 2000 }), "closed");
  register(4242, { entrypoint: "sdk-cli" });
  assert.equal(look({ alive: () => true }), "running");
  register(4242, { sessionId: null });
  assert.equal(look({ alive: () => true }), "unknown");
  register(4242, { sessionId: "someone-else" });
  assert.equal(look({ alive: () => true }), "closed");
  fs.writeFileSync(path.join(profile, ".claude", "sessions", "77.json"), "{");
  assert.equal(look({ alive: pid => pid === 77 }), "unknown");
  assert.equal(look({ alive: () => false }), "closed");
  assert.equal(readClaudePresence(id, { claudeSessionsDir: path.join(profile, "absent") }), "unknown");
});

test("a Claude registry entry whose process number was reused reads as closed", t => {
  const profile = temp(t);
  const { register } = savedClaude(profile);
  const look = (startedOf, options = {}) => readClaudePresence(id, { ...claudeOptions(profile), now: Date.now() + 600000, bootTimeMs: 0, alive: () => true, startedOf, ...options });
  // Neighbouring values that a JavaScript number can't tell apart.
  const procStart = "134431330472083805";
  const other = "134431330472083806";
  for (const entry of [{}, { entrypoint: "sdk-cli" }, { sessionId: null }]) {
    register(4242, { procStart, ...entry });
    assert.equal(look(() => other), "closed", JSON.stringify(entry));
  }
  register(4242, { procStart });
  assert.equal(look(() => procStart), "open");
  assert.equal(look(() => null), "open", "a start time that can't be read proves nothing");
  register(4242, { procStart: "0" + procStart });
  assert.equal(look(() => procStart), "open", "the same time, written with a leading zero");
  assert.equal(look(() => other), "closed");
  register(4242, { procStart, startedAt: 1000 });
  assert.equal(look(() => procStart, { bootTimeMs: 2000 }), "unknown", "older than this boot stays undecided");
  assert.equal(look(() => other, { bootTimeMs: 2000 }), "closed");
  assert.equal(look(() => null, { bootTimeMs: 2000 }), "unknown");
  const unread = () => assert.fail("read a start time it can't use");
  for (const value of [undefined, null, "", "Sat Jan  2 08:00:00 2027", 134431330472083805]) {
    register(4242, { procStart: value });
    assert.equal(look(unread), "open", String(value));
  }
  register(4242, { procStart, sessionId: "someone-else" });
  assert.equal(look(unread), "closed");
});

test("a process start time is read exactly on Windows, and is null when it can't be", () => {
  assert.equal(processStartTime(0), null);
  assert.equal(processStartTime(-1), null);
  assert.equal(processStartTime("1; exit"), null);
  const mine = processStartTime(process.pid);
  if (process.platform !== "win32") return assert.equal(mine, null);
  assert.match(mine, /^\d{18}$/);
  assert.equal(processStartTime(process.pid), mine);
  const started = Number(BigInt(mine) / 10000n - 11644473600000n);
  assert.ok(Math.abs(started - (Date.now() - process.uptime() * 1000)) < 5000, String(started));
});

test("a Claude session is continued from the folder its transcript belongs to, in its own permission mode", async t => {
  const profile = temp(t);
  const bin = path.join(profile, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "claude.exe" : "claude"), "", { mode: 0o755 });
  for (const mode of ["bypassPermissions", "default"]) {
    const { cwd } = savedClaude(profile, { mode });
    assert.deepEqual(await locateClaudeSession(id, claudeOptions(profile)), { cwd });
    const { invocation } = builtinAdapter("claude").closed;
    const options = { ...claudeOptions(profile), pathValue: bin };
    const plain = invocation({ id, cwd, text: "body" }, options);
    assert.deepEqual([plain.args, plain.stdin], [["-p", "--resume", id, "--permission-mode", mode], "body"]);
    assert.deepEqual(invocation({ id, cwd, text: "body", args: ["--permission-mode", "plan"] }, options).args,
      ["-p", "--resume", id, "--permission-mode", "plan"]);
    assert.equal(invocation({ id, cwd, text: "body" }, { ...options, pathValue: "" }), null);
  }
  assert.equal(await locateClaudeSession(id.replace("1", "2"), claudeOptions(profile)), null);
});

test("Codex queues for a closed thread, resumes it when asked, and never reads a failed resume as success", sqlite, async t => {
  const profile = temp(t);
  const codexHome = path.join(profile, ".codex");
  const lock = path.join(codexHome, "thread-writer-locks", id + ".lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  addIndexedSession(DatabaseSync, codexHome, id, profile);
  const calls = [];
  let stderr = "";
  const closedOptions = { codexHome, runQueue: async (to, text, { resume }) => {
    calls.push({ to, resume });
    return { code: 0, stdout: `Queued message ${id} for thread ${to}.`, stderr };
  } };
  const send = createSessionSend({ adapters: [builtinAdapter("codex")], profile, closedOptions, open: async () => ({ state: "open route" }),
    reserve: () => ({ handle: "local-proof.x", async reserve() {} }), settle: async (result, handle) => ({ ...result, handle }) });
  const attempt = ifClosed => send({ id }, { message: "hello", ifClosed });
  // Codex continues a thread with the machine's default sandbox, so a restricted one would gain rights.
  for (const sandbox of [{ type: "managed" }, { type: "workspace-write" }, { type: "read-only" }, { type: "new-kind" }, null]) {
    addIndexedSession(DatabaseSync, codexHome, id, profile, "user", sandbox);
    assert.equal((await attempt("continue")).cause, "permissions_not_kept");
  }
  assert.deepEqual(calls, []);
  addIndexedSession(DatabaseSync, codexHome, id, profile, "user", { type: "danger-full-access" });
  assert.equal((await attempt("hold")).state, "held");
  assert.equal((await attempt("continue")).state, "continuing");
  assert.deepEqual(calls, [{ to: id, resume: false }, { to: id, resume: true }]);
  stderr = `Warning: message was queued, but could not resume thread ${id}: start a local daemon or specify a server with --remote`;
  const failed = await attempt("continue");
  assert.deepEqual([failed.ok, failed.cause, failed.dispatch], [false, "resume_failed", "accepted"]);
  const settings = path.join(profile, ".cross-agent-relay", "continue.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ rules: [{ adapter: "codex", under: profile, args: ["--sandbox", "read-only"] }] }));
  assert.equal((await attempt("continue")).cause, "settings_unsupported", "a rule that can't be applied is never ignored");
  fs.rmSync(settings);
  holdWriter(lock);
  assert.equal((await attempt("continue")).state, "open route");
  releaseWriter(lock);
  fs.rmSync(lock);
  addIndexedSession(DatabaseSync, codexHome, id, profile, "subagent");
  assert.equal((await attempt("continue")).cause, "target_not_addressable");
  assert.equal(calls.length, 3);
});

test("Antigravity continues only its CLI's own conversations, with the lock free", sqlite, async t => {
  const geminiHome = temp(t);
  const dir = path.join(geminiHome, "antigravity-cli");
  fs.mkdirSync(path.join(dir, "presence"), { recursive: true });
  const db = new DatabaseSync(path.join(dir, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries(conversation_id, title, status, not_fully_idle, workspace_uris, parent_conversation_id)");
  db.prepare("INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?)").run(id, "t", "IDLE", 0, JSON.stringify(["file:///" + (process.platform === "win32" ? "C:/work" : "work")]), null);
  db.close();
  const { closed } = createAntigravityAdapter({ geminiHome, platform: "win32" });
  assert.equal((await closed.locate(id)).cwd, process.platform === "win32" ? "C:\\work" : "/work");
  assert.equal(await closed.locate(id.replace("1", "2")), null);
  for (const [held, expected] of [[() => true, "open"], [() => false, "closed"], [() => { throw new Error(); }, "unknown"]]) {
    assert.equal(closed.presence(id, { isLockHeld: held }), expected);
  }
  assert.equal(createAntigravityAdapter({ geminiHome, platform: "linux" }).closed.presence(id), "unknown");
  fs.rmdirSync(path.join(dir, "presence"));
  assert.equal(closed.presence(id, { isLockHeld: () => false }), "unknown", "presence is recorded elsewhere");
  const bin = path.join(geminiHome, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "agy.exe" : "agy"), "", { mode: 0o755 });
  // findExecutable looks for agy.exe and splits on ";" for win32, so a POSIX test has none.
  const plan = more => closed.window({ id, prompt: "fetch", args: ["--own"], ...more }, { pathValue: bin });
  if (process.platform === "win32") {
    assert.deepEqual(plan().args, ["--own", "--conversation", id, "--prompt-interactive", "fetch"]);
    assert.deepEqual([plan().model, plan({ model: "other" }).model], [null, "other"]);
    assert.deepEqual(plan({ model: "other", effort: "low" }).args.slice(0, 5), ["--own", "--model", "other", "--effort", "low"]);
  } else assert.equal(plan().refused, "launcher_unavailable");
  assert.equal(createAntigravityAdapter({ geminiHome, platform: "linux" }).closed.window({ id, prompt: "fetch" }).refused, "continue_unsupported");
});

test("the caller's identity never reaches the continued session", () => {
  const env = { PATH: "p", claudecode: "1", CLAUDE_CODE_SESSION_ID: "a", CODEX_THREAD_ID: "b", ANTIGRAVITY_CONVERSATION_ID: "c", ANTHROPIC_MODEL: "kept",
    CLAUDE_CONFIG_DIR: "d", CLAUDE_CODE_SESSION_ACCESS_TOKEN: "e", CLAUDE_CODE_OAUTH_TOKEN: "own", CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1" };
  assert.deepEqual(childEnvironment(allInstalledAdapters, env), { PATH: "p", ANTHROPIC_MODEL: "kept", CLAUDE_CODE_OAUTH_TOKEN: "own", CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1" });
});

test("the CLI accepts the choice only for an exact session", () => {
  assert.equal(parseArgs(["send", "--id", id, "--if-closed", "continue", "--message", "m"]).ifClosed, "continue");
  for (const args of [["send", "a-name", "--if-closed", "hold"], ["send", "--id", id, "--if-closed", "maybe"],
    ["send", "--id", id, "--if-closed", "hold", "--re", "turn"], ["ping", "--id", id, "--if-closed", "hold"], ["list", "--if-closed", "hold"]]) {
    assert.throws(() => parseArgs(args));
  }
});

test("the command line continues a closed session, outlives the command and reports the end", { ...posix, timeout: 60000 }, async t => {
  const profile = temp(t);
  const { cwd } = savedClaude(profile);
  const transcript = path.join(profile, ".claude", "projects", encodeProjectDir(cwd), id + ".jsonl");
  const earlier = new Date(Date.now() - 600000);
  fs.utimesSync(transcript, earlier, earlier);
  const bin = path.join(profile, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "claude"), `#!${process.execPath}\nlet s="";process.stdin.on("data",d=>s+=d).on("end",()=>setTimeout(()=>{` +
    `require("fs").appendFileSync(${JSON.stringify(transcript)},JSON.stringify({type:"user",message:s})+"\\n");require("fs").writeFileSync("seen.json",JSON.stringify({args:process.argv.slice(2),s,nested:process.env.CLAUDE_CODE_SESSION_ID??null}))},1500))`, { mode: 0o755 });
  const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));
  const env = { ...process.env, HOME: profile, USERPROFILE: profile, PATH: bin, CLAUDE_CODE_SESSION_ID: "22222222-2222-4333-8444-555555555555" };
  const run = args => new Promise(resolve => execFile(process.execPath, [cli, ...args], { env, encoding: "utf8" },
    (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));
  const sent = await run(["send", "--id", id, "--adapter", "claude", "--if-closed", "continue", "--message", "wake", "--json"]);
  assert.equal(sent.code, 0, sent.stderr + sent.stdout);
  const result = JSON.parse(sent.stdout);
  assert.equal(result.state, "continuing");
  assert.equal(fs.existsSync(path.join(cwd, "seen.json")), false, "the command returned while the session worked");
  assert.equal(JSON.parse((await run(["ping", "--status", result.handle, "--json"])).stdout).state, "pending");
  await until(() => fs.existsSync(path.join(cwd, "seen.json")));
  const seen = JSON.parse(fs.readFileSync(path.join(cwd, "seen.json"), "utf8"));
  assert.deepEqual([seen.args, seen.nested], [["-p", "--resume", id, "--permission-mode", "bypassPermissions"], null]);
  assert.match(seen.s, /"message":"wake"/);
  let status;
  for (let i = 0; i < 40 && status?.state !== "delivered"; i++) {
    status = JSON.parse((await run(["ping", "--status", result.handle, "--json"])).stdout);
  }
  assert.equal(status.state, "delivered");
  // The same session with a live process behind it is open, and is left alone.
  const window = spawn(process.execPath, ["-e", "setTimeout(()=>{},30000)"]);
  t.after(() => window.kill());
  savedClaude(profile).register(window.pid);
  fs.rmSync(path.join(cwd, "seen.json"));
  const open = await run(["send", "--id", id, "--adapter", "claude", "--if-closed", "continue", "--message", "again", "--json"]);
  assert.equal(open.code, 1);
  assert.equal(fs.existsSync(path.join(cwd, "seen.json")), false);
});

test("an open window that can't be continued later is still reached", async t => {
  const f = fixture(t, { presence: "open" });
  f.adapter.closed.locate = async () => null;
  assert.equal((await f.send("continue")).state, "queued");
  f.state.presence = "unknown";
  assert.equal((await f.send("continue")).cause, "closed_unconfirmed");
  f.state.presence = "closed";
  assert.equal((await f.send("continue")).cause, "session_not_found");
  f.adapter.closed.locate = async () => { throw Error("locked"); };
  assert.equal((await f.send("continue")).cause, "inventory_unavailable");
  f.state.presence = "open";
  assert.equal((await f.send("continue")).state, "queued");
});

// A provider whose sessions are continued in a window.
function windowed(t, { opens = true, launched = "started", stores = true } = {}) {
  const profile = temp(t);
  const log = [], held = [], state = { presence: "closed" };
  const adapter = { kind: "sample", submit: async (binding, text) => { log.push("held"); held.push(text); return { ok: stores }; }, closed: {
    locate: async () => ({ cwd: profile }), presence: () => state.presence, callerEnv: /^SAMPLE_SESSION_ID$/,
    window: ({ args, prompt, model }) => ({ command: "program", args: [...args, prompt], model: model ?? null }),
  } };
  const send = createSessionSend({ adapters: [adapter], profile, hostLabel: () => "host-a", open: async () => ({ ok: true, state: "queued" }),
    reserve: () => ({ handle: "local-proof.fixture", async reserve() { log.push("receipt"); } }), settle: async result => result,
    start: async () => assert.fail("never without a window"), pause: async () => {}, windowWaitMs: 50,
    launch: async job => { log.push("window"); state.job = job; state.locked = heldLock(profile, "sample", id);
      state.lockedThen = fs.existsSync(state.locked); if (opens) state.presence = "open"; return launched; } });
  return { profile, log, held, state, send: extra => send({ id, adapter: "sample" }, { message: "hello", ifClosed: "continue", ...extra }) };
}

test("a session that forgets without its window is continued in one, and fetches the stored message", async t => {
  const f = windowed(t);
  const result = await f.send({ model: "m" });
  assert.deepEqual([result.ok, result.state, result.model, result.handle], [true, "continuing", "m", "local-proof.fixture"]);
  assert.deepEqual(f.log, ["receipt", "held", "window"], "the message is there before the window asks for it");
  assert.match(f.held[0], /"message":"hello"/);
  assert.equal(f.state.job.cwd, f.profile);
  const prompt = f.state.job.args.at(-1);
  assert.ok(prompt.includes(`pickup --adapter sample --id ${id}`) && !/["\n]|hello/.test(prompt), prompt);
  assert.deepEqual([f.state.lockedThen, fs.existsSync(f.state.locked)], [true, false]);
});

test("a window that isn't seen is never opened twice, and its message stays stored", async t => {
  for (const [options, cause, state] of [[{ opens: false }, "unknown", undefined], [{ opens: false, launched: "unknown" }, "unknown", undefined],
    [{ opens: false, launched: "not_started" }, "window_not_opened", "held"], [{ opens: false, launched: "no_desktop" }, "no_desktop", "held"]]) {
    const f = windowed(t, options);
    const result = await f.send();
    assert.deepEqual([result.ok, result.cause, result.state, f.held.length], [false, cause, state, 1]);
    assert.equal((await f.send()).cause, "closed_unconfirmed", "it may still open");
    assert.equal(f.held.length, 1);
  }
  const early = windowed(t);
  fs.mkdirSync(path.join(early.profile, ".cross-agent-relay", "continued"), { recursive: true });
  fs.writeFileSync(path.join(early.profile, ".cross-agent-relay", "continued", "waits"), "no folder");
  const refusal = await early.send();
  assert.deepEqual([refusal.ok, refusal.dispatch, early.log], [false, "not_submitted", []], "a mark that can't be made stops it before anything is stored");
  const noLock = windowed(t);
  fs.mkdirSync(path.join(noLock.profile, ".cross-agent-relay", "continued"), { recursive: true });
  fs.writeFileSync(path.join(noLock.profile, ".cross-agent-relay", "continued", "locks"), "no folder");
  assert.equal((await noLock.send()).cause, "hold_failed", "no one else is continuing it");
  const lost = windowed(t, { stores: false });
  assert.equal((await lost.send()).cause, "hold_failed");
  assert.deepEqual(lost.log, ["receipt", "held"], "no window without the message");
  assert.equal((await lost.send()).cause, "hold_failed", "it is tried again at once");
  assert.equal(lost.held.length, 2);
});

test("only the session itself empties a closed session's queue", async () => {
  const full = { ok: true, messages: [{}], remaining: 0 };
  const ask = (presence, caller, { saved = {}, queue = full } = {}) => foreignPickup({ id, adapter: "sample", caller, peek: async () => queue,
    adapters: [{ kind: "sample", closed: { presence: () => presence, locate: async () => saved } }] });
  assert.equal((await ask("closed", null)).cause, "session_closed");
  assert.equal((await ask("closed", { provider: "sample", id: "other" })).cause, "session_closed");
  assert.equal(await ask("closed", { provider: "sample", id }), null);
  for (const presence of ["open", "running", "unknown"]) assert.equal(await ask(presence, null), null);
  assert.equal(await ask("closed", null, { saved: null }), null, "a desktop conversation may still be working");
  for (const queue of [{ ok: true, messages: [], remaining: 0 }, { ok: false, cause: "unsupported_adapter" }]) {
    assert.equal(await ask("closed", null, { queue }), queue, "the look is the answer, so nothing is emptied");
  }
  assert.equal(await foreignPickup({ id, adapter: "none", caller: null, adapters: [], peek: async () => full }), null);
});

test("two senders open one window", async t => {
  const f = windowed(t);
  const results = await Promise.all([f.send(), f.send()]);
  assert.equal(results.filter(result => result.state === "continuing").length, 1);
  assert.equal(f.log.filter(step => step === "window").length, 1);
  const dry = windowed(t);
  assert.equal((await dry.send({ dryRun: true })).state, "eligible");
  assert.deepEqual(dry.log, []);
});

test("the window's command line keeps each argument whole", async () => {
  assert.deepEqual(["plain", "two words", 'a "b"', "C:\\dir x\\", ""].map(quoteArgument), ["plain", '"two words"', '"a \\"b\\""', '"C:\\dir x\\\\"', '""']);
  let seen;
  const open = code => openMinimized({ command: "C:\\p q\\x.exe", args: ["--say", "one two"], cwd: "C:\\w" },
    { env: { SystemRoot: "C:\\Windows" }, run: async (command, args, options) => { seen = { command, args, ...options }; return { code }; } });
  assert.deepEqual([await open(0), await open(3), await open(1)], ["started", "no_desktop", "not_started"]);
  assert.deepEqual(JSON.parse(seen.stdin), { commandLine: 'C:\\Windows\\System32\\conhost.exe "C:\\p q\\x.exe" --say "one two"', cwd: "C:\\w" });
  assert.deepEqual(seen.env, { SystemRoot: "C:\\Windows", PSModulePath: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules" });
  assert.equal(await openMinimized({ command: "x", args: [], cwd: "." }, { run: async () => { throw Error("cut off"); } }), "unknown");
});

test("a run keeps showing that it is alive until it ends", async t => {
  const f = fixture(t, { script: "setTimeout(()=>{},1500)" });
  const run = "22222222-2222-4333-8444-555555555555", file = path.join(f.profile, ".cross-agent-relay", "continued", run + ".json");
  const done = continueSession({ run, adapter: "sample", id, cwd: f.cwd, text: "hello", args: [], profile: f.profile }, () => {}, { adapters: [f.adapter], beatMs: 50 });
  await until(() => fs.existsSync(file));
  const first = fs.statSync(file).mtimeMs;
  await until(() => { try { return fs.statSync(file).mtimeMs > first + 100 && JSON.parse(fs.readFileSync(file, "utf8")).state === "running"; } catch { return false; } });
  await done;
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).state, "finished");
});

test("launch rules tell folders apart by case where the file system does, and a program must be executable", posix, t => {
  const dir = temp(t);
  for (const name of ["Work", "work", ".cross-agent-relay", "one", "two"]) fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, ".cross-agent-relay", "continue.json"), JSON.stringify({ rules: [
    { adapter: "sample", under: path.join(dir, "Work"), args: ["--a"] }, { adapter: "sample", under: path.join(dir, "work"), args: ["--b"] }] }));
  assert.deepEqual(launchArgs(dir, "sample", path.join(dir, "work", "x")), ["--b"]);
  fs.writeFileSync(path.join(dir, "one", "tool"), "", { mode: 0o644 });
  fs.writeFileSync(path.join(dir, "two", "tool"), "", { mode: 0o755 });
  assert.equal(findExecutable("tool", { platform: "linux", pathValue: path.join(dir, "one") + ":" + path.join(dir, "two") }), path.join(dir, "two", "tool"));
});

test("a continued session keeps its last model, unless the sender or the machine's owner names one", t => {
  const profile = temp(t);
  const bin = path.join(profile, "bin");
  fs.mkdirSync(bin);
  for (const name of ["claude", "agy"]) fs.writeFileSync(path.join(bin, process.platform === "win32" ? name + ".exe" : name), "", { mode: 0o755 });
  const { cwd } = savedClaude(profile);
  const transcript = path.join(profile, ".claude", "projects", encodeProjectDir(cwd), id + ".jsonl");
  const options = { ...claudeOptions(profile), pathValue: bin };
  const run = (kind, more) => builtinAdapter(kind).closed.invocation({ id, cwd, text: "body", ...more }, options);
  const named = plan => plan.args.flatMap((arg, i) => /^--(model|effort)$/.test(arg) ? [arg, plan.args[i + 1]] : []);
  assert.equal(run("claude").model, null);
  const answer = (model, more) => JSON.stringify({ type: "assistant", sessionId: id, message: { model }, ...more }) + "\n";
  fs.appendFileSync(transcript, answer("first") + answer("last", { text: "x".repeat(9000) }) + answer("helper", { isSidechain: true }) + answer("<synthetic>"));
  assert.deepEqual([named(run("claude")), run("claude").model], [["--model", "last"], "last"]);
  assert.deepEqual(named(run("claude", { model: "other", effort: "high" })), ["--model", "other", "--effort", "high"]);
  assert.deepEqual([named(run("claude", { model: "other", args: ["--model", "owner"] })), run("claude", { args: ["--model=owner"] }).model], [["--model", "owner"], "owner"]);
  // An answer too long to parse still names its model; one that doesn't is unknown, never an older answer's.
  const huge = "y".repeat(1200 * 1024);
  const long = (role, head) => `{"isSidechain":false,"message":{${head}"role":"${role}","content":"${huge}"},"type":"${role}","sessionId":"${id}"}\n`;
  fs.appendFileSync(transcript, long("assistant", '"model":"newest",') + long("user", ""));
  assert.equal(run("claude").model, "newest");
  fs.appendFileSync(transcript, long("assistant", ""));
  assert.equal(run("claude").model, null);
});

test("a model goes only with continuing, is never a flag, and is reported", async t => {
  assert.equal(parseArgs(["send", "--id", id, "--if-closed", "continue", "--model", "m", "--message", "x"]).model, "m");
  assert.throws(() => parseArgs(["send", "--id", id, "--if-closed", "hold", "--model", "m", "--message", "x"]));
  assert.throws(() => parseArgs(["send", "--id", id, "--effort", "high", "--message", "x"]));
  assert.throws(() => parseArgs(["send", "--id", id, "--model", "", "--message", "x"]));
  const f = fixture(t);
  for (const model of ["--flag", ""]) assert.equal((await f.send("continue", { model })).cause, "invalid_model");
  const plan = await f.send("continue", { dryRun: true });
  assert.equal(plan.model, null);
  assert.match(plan.detail, /default applies/);
  f.adapter.closed.submit = async () => "ok";
  assert.equal((await f.send("continue", { model: "m" })).cause, "model_unsupported");
});

test("an open desktop conversation is found although the command line version left no records", t => {
  const geminiHome = temp(t);
  const held = { geminiHome, platform: "win32", isLockHeld: file => file.includes(path.join("antigravity", "presence")) };
  assert.equal(readAntigravityPresence(id, held), "open");
  assert.equal(readAntigravityPresence(id, { ...held, isLockHeld: () => false }), "unknown");
});

test("waiting for a held message ends on a message or on a closed window, and takes nothing", async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "relay-wait-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const id = "00000000-0000-4000-8000-0000000000aa";
  const adapters = looks => [{ kind: "antigravity", closed: { presence: () => looks.length > 1 ? looks.shift() : looks[0] } }];
  const wait = (looks, more) => waitForHeldMessages({ id, adapter: "antigravity", profile, presenceEvery: 1, pause: async () => {}, adapters: adapters(looks), ...more });
  assert.equal((await wait(["open", "closed", "open", "closed", "closed"])).cause, "session_closed", "one closed look is not enough");
  assert.equal((await wait(["unknown"])).cause, "presence_unknown");
  assert.equal((await wait(["open", "unknown", "closed", "closed"])).cause, "session_closed");
  assert.equal((await wait(["open", "unknown"])).cause, "presence_unknown", "it doesn't wait forever without knowing");
  assert.equal((await wait(["open", "closed", "closed", "open"], { presenceEvery: 8 })).cause, "session_closed", "the second look follows right away");
  assert.equal((await wait(["open"], { adapter: "none" })).cause, "unsupported_adapter");
  assert.equal((await wait(["open"], { look: async () => ({ ok: false, cause: "invalid_target" }) })).cause, "invalid_target");
  const held = createHeldQueue({ kind: "antigravity", validId: () => true, capabilities: { legacyHeldSubdir: "antigravity", identify: true, pull: true } }, { profile: () => profile });
  let rounds = 0;
  const found = await wait(["open"], { pause: async () => { if (++rounds === 3) assert.ok((await held.submit({ id, adapter: "antigravity" }, "hello")).ok !== false); } });
  assert.deepEqual([found.ok, found.messages.length, rounds], [true, 1, 3]);
  assert.equal((await pickupHeldMessages({ adapter: "antigravity", id, profile })).messages.length, 1, "still there to pick up");
});

test("a session that waited for messages in the last two minutes is not continued", async t => {
  const f = fixture(t);
  const wait = await waitForHeldMessages({ id, adapter: "sample", adapters: [f.adapter], profile: f.profile, pause: async () => {}, look: async () => ({ ok: true, messages: [], remaining: 0 }) });
  assert.equal(wait.cause, "session_closed");
  const refused = await f.send("continue");
  assert.deepEqual([refused.cause, refused.dispatch, f.state.started.length], ["closed_unconfirmed", "not_submitted", 0]);
  // The worker looks again, for a wait that began after the first check.
  const job = { run: randomUUID(), adapter: "sample", id, cwd: f.cwd, text: "x", args: [], profile: f.profile };
  const states = [];
  await continueSession(job, state => states.push(state), { adapters: [f.adapter] });
  assert.deepEqual(states, ["closed_unconfirmed"]);
  const old = new Date(Date.now() - 3 * 60 * 1000);
  fs.utimesSync(waitFile(f.profile, "sample", id), old, old);
  assert.equal((await f.send("continue")).state, "continuing");
  await f.state.run;
});

test("a wait that relay replaced with a new window never ends on that window's message", async t => {
  const profile = temp(t), lock = heldLock(profile, "sample", id);
  let rounds = 0, looks = 0;
  const wait = await waitForHeldMessages({ id, adapter: "sample", profile, presenceEvery: 1,
    adapters: [{ kind: "sample", closed: { presence: () => rounds < 8 ? "open" : "closed" } }],
    look: async () => { looks++; return rounds ? { ok: true, messages: [{}], remaining: 0 } : { ok: true, messages: [], remaining: 0 }; },
    pause: async () => { if (++rounds === 1) fs.mkdirSync(lock, { recursive: true }); if (rounds === 3) fs.rmSync(lock, { recursive: true }); } });
  assert.equal(wait.cause, "session_closed");
  assert.ok(looks > 2);
});

test("a wait that slept through the whole replacement stays silent too", async t => {
  const f = windowed(t), old = new Date(Date.now() - 3 * 60 * 1000), file = waitFile(f.profile, "sample", id);
  let rounds = 0;
  const wait = await waitForHeldMessages({ id, adapter: "sample", profile: f.profile, presenceEvery: 1,
    adapters: [{ kind: "sample", closed: { presence: () => rounds < 6 ? "open" : "closed" } }],
    look: async () => ({ ok: true, messages: f.held, remaining: 0 }),
    pause: async () => { if (++rounds === 1) { fs.utimesSync(file, old, old); assert.equal((await f.send()).state, "continuing"); } } });
  assert.deepEqual([f.held.length, wait.cause], [1, "session_closed"]);
});

test("a wait that was replaced while it read the queue stays silent", async t => {
  const f = windowed(t), old = new Date(Date.now() - 3 * 60 * 1000), file = waitFile(f.profile, "sample", id);
  let rounds = 0;
  const wait = await waitForHeldMessages({ id, adapter: "sample", profile: f.profile, presenceEvery: 1,
    adapters: [{ kind: "sample", closed: { presence: () => rounds < 4 ? "open" : "closed" } }],
    look: async () => {
      if (!f.held.length) { fs.utimesSync(file, old, old); assert.equal((await f.send()).state, "continuing"); }
      return { ok: true, messages: f.held, remaining: 0 };
    },
    pause: async () => { rounds++; } });
  assert.deepEqual([f.held.length, wait.cause], [1, "session_closed"]);
});

test("a session that relay is continuing can't start a wait", async t => {
  const f = fixture(t, { script: "setTimeout(() => {}, 1500)" });
  assert.equal(waitedLately(f.profile, "sample", id), false);
  assert.equal((await f.send("continue")).state, "continuing");
  const wait = await waitForHeldMessages({ id, adapter: "sample", adapters: [f.adapter], profile: f.profile, look: async () => assert.fail("it must not look") });
  assert.equal(wait.cause, "continuation_running");
  await f.state.run;
});

test("a wait keeps its mark fresh to its end, and stays silent while relay continues the session", async t => {
  const f = fixture(t, { presence: "open" });
  const old = new Date(Date.now() - 3 * 60 * 1000), file = waitFile(f.profile, "sample", id), lock = heldLock(f.profile, "sample", id);
  const fresh = [];
  const looks = [];
  let round = 0;
  const found = await waitForHeldMessages({ id, adapter: "sample", adapters: [f.adapter], profile: f.profile,
    look: async () => { looks.push(round); fresh.push(waitedLately(f.profile, "sample", id)); fs.utimesSync(file, old, old); return { ok: true, messages: round >= 1 ? ["x"] : [], remaining: 0 }; },
    pause: async () => { round++; if (round === 1) fs.mkdirSync(lock, { recursive: true }); if (round === 4) { fs.rmSync(lock, { recursive: true }); f.state.presence = "closed"; } } });
  assert.deepEqual([found.cause, looks[0], looks[1], fresh.every(Boolean)], ["session_closed", 0, 4, true]);
  assert.equal(waitedLately(f.profile, "sample", id), true, "the end counts too");
  const ahead = new Date(Date.now() + 60 * 60 * 1000);
  fs.utimesSync(file, ahead, ahead);
  assert.equal(waitedLately(f.profile, "sample", id), false, "a corrected clock doesn't block the session");
});

test("the lock of a dead worker stops counting, and a working one keeps it fresh", async t => {
  const f = fixture(t, { script: "setTimeout(() => {}, 1500)" });
  const lock = heldLock(f.profile, "sample", id), old = new Date(Date.now() - 3 * 60 * 1000);
  const run = continueSession({ run: randomUUID(), adapter: "sample", id, cwd: f.cwd, text: "x", args: [], profile: f.profile }, () => {}, { adapters: [f.adapter], beatMs: 200 });
  await until(() => continuing(f.profile, "sample", id));
  fs.utimesSync(lock, old, old);
  assert.equal(continuing(f.profile, "sample", id), false);
  await until(() => continuing(f.profile, "sample", id));
  await run;
  assert.equal(continuing(f.profile, "sample", id), false);
});
