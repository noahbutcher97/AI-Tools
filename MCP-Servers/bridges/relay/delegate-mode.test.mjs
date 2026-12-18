import assert from "node:assert/strict";
import { after, test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildDelegateInvocation, DELEGATE_PERMISSION_MODES } from "./claude-adapter.mjs";
import { encodeProjectDir, permissionClassOf, readClaudePermissionClass } from "./claude-reader.mjs";
import { sendMessage } from "./client.mjs";
import { sendProvedNotice } from "./local-ping.mjs";

// The delegate runs in the recipient's permission class so Claude Code does not
// hold the message for a click. A wrong or unknown class must fall back to the
// bypass delegate the relay always used, and the tool boundary must not depend
// on which class was chosen.

const NOW = 1787507400000;
const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const CWD = "D:\\Work\\Sample_Game.v2";

// Some fixtures are 17 MiB, so every folder is removed when the file ends.
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function tmpdir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-delegate-mode-"));
  made.push(dir);
  return dir;
}

function mode(permissionMode, sessionId = ID) {
  return JSON.stringify({ type: "permission-mode", permissionMode, sessionId });
}

function filler(bytes, sessionId = ID) {
  const line = JSON.stringify({ type: "assistant", sessionId, message: { role: "assistant", content: "x".repeat(1000) } });
  return Array.from({ length: Math.ceil(bytes / (line.length + 1)) }, () => line).join("\n");
}

function projects(lines) {
  const root = tmpdir();
  fs.mkdirSync(path.join(root, encodeProjectDir(CWD)));
  fs.writeFileSync(path.join(root, encodeProjectDir(CWD), `${ID}.jsonl`), lines.join("\n"));
  return root;
}

const target = { id: ID, cwd: CWD };
const read = (lines) => readClaudePermissionClass(target, { claudeProjectsDir: projects(lines) });

test("each measured mode maps to its class and nothing else is guessed", () => {
  assert.equal(permissionClassOf("bypassPermissions"), "bypass");
  for (const m of ["default", "acceptEdits", "auto", "dontAsk", "plan"]) assert.equal(permissionClassOf(m), "prompting");
  for (const m of ["manual", "", undefined, null, 1, "BypassPermissions", "__proto__"]) assert.equal(permissionClassOf(m), null);
});

test("the last mode record in the transcript decides", () => {
  assert.equal(read([mode("bypassPermissions"), filler(2000), mode("auto"), filler(2000)]), "prompting");
  assert.equal(read([mode("auto"), filler(2000), mode("bypassPermissions"), ""]), "bypass");
});

test("an unfamiliar latest mode is unknown rather than an older record", () => {
  assert.equal(read([mode("auto"), mode("ask")]), null);
});

test("another session's record or a lookalike line is ignored", () => {
  assert.equal(read([mode("auto"), mode("bypassPermissions", OTHER)]), "prompting");
  const quoted = JSON.stringify({ type: "user", sessionId: ID, message: { content: mode("bypassPermissions") } });
  assert.equal(read([mode("auto"), quoted]), "prompting");
});

test("a partly written last line is skipped", () => {
  assert.equal(read([mode("auto"), mode("bypassPermissions").slice(0, 40)]), "prompting");
});

test("a record far behind the end and one cut by a chunk boundary are both found", () => {
  assert.equal(read([mode("bypassPermissions"), filler(3 << 20)]), "bypass");
  // Put the record across the first 1 MiB boundary from the end.
  const record = mode("bypassPermissions");
  const base = JSON.stringify({ type: "assistant", sessionId: ID, message: { content: "" } });
  const want = (1 << 20) - Math.floor(record.length / 2) - 1;
  const after = JSON.stringify({ type: "assistant", sessionId: ID, message: { content: "y".repeat(want - base.length) } });
  const lines = [filler(4096), record, after];
  const tail = Buffer.byteLength(`\n${after}`);
  assert.ok(tail < 1 << 20 && tail + Buffer.byteLength(record) > 1 << 20, "record straddles the boundary");
  assert.equal(read(lines), "bypass");
});

test("a leading newline or a file of only newlines ends the scan", () => {
  assert.equal(read(["", mode("auto")]), "prompting");
  assert.equal(read(["", ""]), null);
  assert.equal(read([""]), null);
});

test("a proved notice reads the mode from the profile its proof uses", async () => {
  const profile = tmpdir();
  let seen;
  await sendProvedNotice(ID, "hello", { profile, send: async (options) => { seen = options.claudeProjectsDir; return { dispatch: "not_submitted" }; } });
  assert.equal(seen, path.join(profile, ".claude", "projects"));
});

test("no record within the scan limit, or none at all, is unknown", () => {
  assert.equal(read([filler(4096)]), null);
  assert.equal(read([mode("bypassPermissions"), filler(17 << 20)]), null);
});

test("a malformed binding reads nothing", () => {
  const root = projects([mode("auto")]);
  assert.equal(readClaudePermissionClass({ id: "not-a-uuid", cwd: CWD }, { claudeProjectsDir: root }), null);
  assert.equal(readClaudePermissionClass({ id: ID, cwd: "" }, { claudeProjectsDir: root }), null);
  assert.throws(() => readClaudePermissionClass({ id: OTHER, cwd: CWD }, { claudeProjectsDir: root }));
});

test("the two classes' invocations differ only in the mode value", () => {
  const build = (permissionClass) => buildDelegateInvocation({ targetName: "t", message: "m", nonce: "n-0", permissionClass });
  const bypass = build("bypass"), prompting = build("prompting");
  const at = bypass.args.indexOf("--permission-mode") + 1;
  assert.equal(prompting.args.indexOf("--permission-mode") + 1, at);
  const aligned = [...prompting.args];
  aligned[at] = bypass.args[at];
  assert.deepEqual(aligned, bypass.args);
  assert.equal(prompting.stdin, bypass.stdin);
  assert.equal(prompting.command, bypass.command);
});

test("a linked transcript or projects folder reads nothing", (t) => {
  const root = projects([mode("auto")]);
  const linked = path.join(tmpdir(), "projects-link");
  try { fs.symlinkSync(root, linked, "junction"); } catch { t.skip("links unavailable"); return; }
  assert.equal(readClaudePermissionClass(target, { claudeProjectsDir: linked }), null);
  assert.equal(readClaudePermissionClass(target, { claudeProjectsDir: root }), "prompting");
});

test("a record beside multi-byte text at a chunk boundary and CRLF lines are read", () => {
  const record = mode("bypassPermissions");
  const base = JSON.stringify({ type: "assistant", sessionId: ID, message: { content: "" } });
  for (const shift of [0, 1, 2, 3]) {
    // A four-byte character sits across the 1 MiB boundary from the end.
    const want = (1 << 20) - 2 - shift;
    const pad = "y".repeat(want - Buffer.byteLength(base) - 4);
    const after = JSON.stringify({ type: "assistant", sessionId: ID, message: { content: "\u{1F600}" + pad } });
    assert.equal(read([record, after]), "bypass");
  }
  assert.equal(read([mode("auto"), filler(100)].join("\r\n").split("\n")), "prompting");
});

test("one huge line is skipped without hiding the record before it", () => {
  const huge = JSON.stringify({ type: "assistant", sessionId: ID, message: { content: "z".repeat(5 << 20) } });
  assert.equal(read([mode("auto"), huge]), "prompting");
  assert.equal(read([mode("auto"), JSON.stringify({ type: "permission-mode", permissionMode: "bypassPermissions", sessionId: ID, pad: "p".repeat(5000) })]), "prompting");
  // Over 4 KiB is skipped even when cut so that the part in view would parse.
  assert.equal(read([mode("auto"), mode("bypassPermissions") + " ".repeat((1 << 20) + 10)]), "prompting");
});

test("each class uses its mode with the same single-tool boundary", () => {
  for (const [permissionClass, expected] of Object.entries(DELEGATE_PERMISSION_MODES)) {
    const { args } = buildDelegateInvocation({ targetName: "t", message: "m", nonce: "n-0", permissionClass });
    assert.equal(args[args.indexOf("--permission-mode") + 1], expected);
    assert.equal(args.filter(a => a === "--permission-mode").length, 1);
    assert.deepEqual(args.slice(args.indexOf("--tools") + 1, args.indexOf("--tools") + 2), ["SendMessage"]);
    assert.deepEqual(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--allowedTools") + 2), ["SendMessage"]);
    assert.equal(args.includes("--strict-mcp-config"), true);
  }
  assert.deepEqual(DELEGATE_PERMISSION_MODES, { bypass: "bypassPermissions", prompting: "dontAsk" });
  assert.throws(() => buildDelegateInvocation({ targetName: "t", message: "m", permissionClass: "dontAsk" }));
  assert.throws(() => buildDelegateInvocation({ targetName: "t", message: "m", permissionClass: "toString" }));
});

function registry() {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, "1000.json"), JSON.stringify({ pid: 1000, sessionId: ID, name: "sample-target", cwd: CWD,
    status: "idle", statusUpdatedAt: NOW - 1000, messagingSocketPath: "\\\\.\\pipe\\x" }));
  return dir;
}

async function sendWith(extra) {
  const codexHome = tmpdir();
  fs.mkdirSync(path.join(codexHome, "thread-writer-locks"));
  const calls = [];
  const result = await sendMessage({ to: "sample-target", message: "hello", claudeSessionsDir: registry(), codexHome, now: NOW,
    spoolPath: path.join(tmpdir(), "spool.log"), allowDelegate: true,
    runDelegate: (inv) => { calls.push(inv); return { code: 0, stdout: "RELAY-OK\n", stderr: "" }; }, ...extra });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  return calls[0].args[calls[0].args.indexOf("--permission-mode") + 1];
}

test("a send reads the recipient's own transcript and matches its class", async () => {
  assert.equal(await sendWith({ claudeProjectsDir: projects([mode("auto")]) }), "dontAsk");
  assert.equal(await sendWith({ claudeProjectsDir: projects([mode("auto"), mode("bypassPermissions")]) }), "bypassPermissions");
});

test("profile selects the transcript for both the reference and permission class", async () => {
  const profile = tmpdir();
  const dir = path.join(profile, ".claude", "projects", encodeProjectDir(CWD));
  fs.mkdirSync(dir, { recursive: true });
  const quote = JSON.stringify({ type: "assistant", sessionId: ID, uuid: "quoted",
    message: { role: "assistant", content: "selected text" } });
  fs.writeFileSync(path.join(dir, ID + ".jsonl"), [quote, mode("auto"), ""].join("\n"));
  assert.equal(await sendWith({ profile, re: "quoted", fastDelegate: true }), "dontAsk");
  assert.equal(await sendWith({ profile, claudeProjectsDir: projects([mode("bypassPermissions")]) }), "bypassPermissions");
});

test("an unknown, unreadable or failing mode read keeps the bypass delegate", async () => {
  assert.equal(await sendWith({ claudeProjectsDir: projects([mode("ask")]) }), "bypassPermissions");
  assert.equal(await sendWith({ claudeProjectsDir: tmpdir() }), "bypassPermissions");
  assert.equal(await sendWith({ readPermissionClass: () => { throw new Error("boom"); } }), "bypassPermissions");
  assert.equal(await sendWith({ readPermissionClass: async () => "constructor" }), "bypassPermissions");
  assert.equal(await sendWith({ readPermissionClass: async () => "prompting" }), "dontAsk");
});
