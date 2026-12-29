import { holdWriter } from "./fixtures/writer-lock.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SEND_PENDING, SEND_UNKNOWN } from "./addressed-send.mjs";
import { createBoundDelivery } from "./bound-delivery.mjs";
import { resolveCodexCommand } from "./codex-adapter.mjs";
import { addIndexedSession } from "./fixtures/session-index.mjs";
import { localStatus, receiptReserver, waitForReceipt } from "./local-ping.mjs";

let DatabaseSync;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch {}
const needsStore = { skip: DatabaseSync ? false : "node:sqlite unavailable" };

const bridge = path.dirname(fileURLToPath(import.meta.url));
const LOADED = "00000000-0000-7000-8000-000000000001";
const INACTIVE = "00000000-0000-7000-8000-000000000002";

// A synthetic provider that accepts every queue write. The test decides when a
// thread takes a message in, which is what a loaded or inactive thread changes.
// Queue writes, launcher starts and recipient effects are counted separately.
function provider(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "queue-pickup-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const codexHome = path.join(profile, ".codex");
  const bin = path.join(profile, "bin");
  const launches = path.join(profile, "launches");
  fs.mkdirSync(path.join(codexHome, "thread-writer-locks"), { recursive: true });
  // Any client that tried to wake or resubmit would start this launcher.
  const launcher = path.join(bin, "node_modules", "@openai", "codex", "bin", "codex.js");
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, `require("node:fs").appendFileSync(${JSON.stringify(launches)}, "start\\n");\n`);
  for (const name of ["codex", "codex.cmd"]) fs.writeFileSync(path.join(bin, name), "");
  const history = path.join(codexHome, "thread_history_1.sqlite");
  const store = run => {
    const db = new DatabaseSync(history);
    try { return run(db); } finally { db.close(); }
  };
  store(db => db.exec("CREATE TABLE thread_items(thread_id,turn_id,item_id,rollout_ordinal INTEGER,item_type,item_json)"));
  for (const id of [LOADED, INACTIVE]) {
    holdWriter(path.join(codexHome, "thread-writer-locks", id + ".lock"));
    addIndexedSession(DatabaseSync, codexHome, id, profile);
    store(db => db.prepare("INSERT INTO thread_items VALUES(?,'turn','anchor',1,'agentMessage','{}')").run(id));
  }
  const queued = [];
  const pickUp = id => {
    const { text } = queued.find(row => row.id === id);
    store(db => db.prepare("INSERT INTO thread_items VALUES(?,'next','user',2,'userMessage',?)").run(id,
      JSON.stringify({ type: "userMessage", content: [{ type: "text", text }] })));
  };
  const effects = id => store(db => db.prepare("SELECT count(*) AS n FROM thread_items WHERE thread_id=? AND item_type='userMessage'").get(id).n);
  const starts = () => fs.existsSync(launches) ? fs.readFileSync(launches, "utf8").split("\n").length - 1 : 0;
  async function send(id, onQueued = () => {}) {
    const receipt = receiptReserver({ profile });
    const deliver = createBoundDelivery({ resolve: async () => ({ ok: true, target: { host: null, adapter: "codex", id } }),
      nativeOptions: { codexHome, claudeSessionsDir: profile, runQueue(thread, text) {
        queued.push({ id: thread, text });
        onQueued();
        return { code: 0, stdout: `Queued message ${thread} for thread ${thread}.` };
      } } });
    const result = await deliver({ id }, { message: "Synthetic notice.", onReceipt: (target, text) => receipt.reserve(target, text) });
    return { result, handle: receipt.handle, arrival: await waitForReceipt(receipt.handle, { profile }, 0) };
  }
  // Keys differing only in case would leave Windows with two PATH values.
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !["PATH", "CODEX_HOME", "HOME", "USERPROFILE", "PROGRAMFILES"].includes(key.toUpperCase())));
  Object.assign(env, { HOME: profile, USERPROFILE: profile, ProgramFiles: path.join(profile, "programs"), CODEX_HOME: codexHome,
    PATH: bin + path.delimiter + path.dirname(process.execPath) });
  return { profile, history, queued, send, pickUp, effects, starts, env };
}

// Asynchronous, so the CLI and MCP checks of one receipt can run together.
function cliStatus(handle, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", "cli.mjs", "ping", "--status", handle, "--json"], { cwd: bridge, env });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      try { resolve({ code, status: JSON.parse(stdout) }); } catch { reject(new Error(stderr || "no CLI result")); }
    });
  });
}

test("a message accepted for an inactive Codex thread stays checkable and escalatable without a second submission", needsStore, async t => {
  const f = provider(t);
  const client = new Client({ name: "queue-pickup", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--no-warnings", "server.mjs"],
    cwd: bridge, env: f.env, stderr: "ignore" }));
  t.after(() => client.close());
  // Three independent reads of the same receipt.
  const check = async handle => {
    const [local, cli, mcp] = await Promise.all([localStatus(handle, { profile: f.profile }), cliStatus(handle, f.env),
      client.callTool({ name: "relay_ping", arguments: { status: handle } })]);
    return { local, cli: cli.status, code: cli.code, mcp: JSON.parse(mcp.content[0].text) };
  };
  const states = seen => [seen.local.state, seen.cli.state, seen.mcp.state];

  // Control: a loaded thread takes its message in at once.
  const loaded = await f.send(LOADED, () => f.pickUp(LOADED));
  assert.equal(loaded.result.dispatch, "accepted");
  assert.equal(loaded.arrival.state, "delivered");

  // The provider's acknowledgment is identical for the inactive thread.
  const inactive = await f.send(INACTIVE);
  assert.equal(inactive.result.dispatch, loaded.result.dispatch);
  assert.equal(inactive.result.state, loaded.result.state);
  assert.equal(inactive.arrival.state, "pending");
  assert.match(inactive.handle, /^local-proof\./);

  for (let read = 0; read < 2; read++) {
    const seen = await check(inactive.handle);
    assert.deepEqual(states(seen), ["pending", "pending", "pending"]);
    assert.equal(seen.code, 1);
    for (const status of [seen.cli, seen.mcp]) {
      assert.equal(status.ok, false);
      assert.equal(status.handle, inactive.handle);
      assert.ok(status.detail.endsWith(SEND_PENDING));
    }
  }
  assert.equal(f.effects(INACTIVE), 0);

  // Missing evidence is unknown: neither pending nor delivered.
  fs.renameSync(f.history, f.history + ".away");
  const unknown = await check(inactive.handle);
  assert.deepEqual(states(unknown), ["proof_unavailable", "proof_unavailable", "proof_unavailable"]);
  for (const status of [unknown.cli, unknown.mcp]) assert.ok(status.detail.endsWith(SEND_UNKNOWN));
  fs.renameSync(f.history + ".away", f.history);

  // The original item is picked up late, and the original receipt proves it.
  f.pickUp(INACTIVE);
  for (let read = 0; read < 2; read++) {
    const seen = await check(inactive.handle);
    assert.deepEqual(states(seen), ["delivered", "delivered", "delivered"]);
    assert.equal(seen.code, 0);
  }

  assert.deepEqual(f.queued.map(row => row.id), [LOADED, INACTIVE]);
  assert.equal(f.effects(INACTIVE), 1);
  assert.equal(f.starts(), 0);
  // The launcher the clients had on PATH does count a start.
  const { command, prefix } = resolveCodexCommand({ pathValue: f.env.PATH });
  assert.equal(spawnSync(command, prefix, { env: f.env }).status, 0);
  assert.equal(f.starts(), 1);
});

test("pending advice names a person at the recipient as the next step, never a blind resend", () => {
  assert.match(SEND_PENDING, /past your own deadline, ask whoever runs that session to open it or approve the message/);
  assert.match(SEND_PENDING, /keep this receipt to check the original/);
  assert.doesNotMatch(SEND_PENDING, /send it again/);
});
