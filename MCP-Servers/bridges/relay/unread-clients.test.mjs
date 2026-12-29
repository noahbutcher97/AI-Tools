import { holdWriter } from "./fixtures/writer-lock.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createLocalAddresses } from "./local-address.mjs";
import { scanClients } from "./unread-clients.mjs";

const mine = (name, commandLine = null) => ({ name, commandLine, mine: true });

test("running clients the relay has no reader for are named once each", () => {
  assert.deepEqual(scanClients([
    mine("grok.exe", "grok"),
    mine("Grok Bot.exe"),
    mine("python.exe", "python -m hermes_cli.main gateway run"),
    mine("node.exe", "node C:\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js"),
    mine("node.exe", "node C:\\npm\\node_modules\\opencode-ai\\bin\\opencode"),
    mine("node.exe", "node C:\\Users\\a\\AppData\\Local\\cursor-agent\\versions\\1\\index.js"),
    mine("Cursor.exe", "Cursor.exe"),
    mine("Cursor.exe", "Cursor.exe --type=renderer"),
    mine("Antigravity.exe"),
  ]).noReader, ["Cursor", "Gemini CLI", "Grok", "Grok Bot", "Hermes", "opencode"]);
});

test("a registered launcher suppresses unlisted aliases and scripts while preserving account warnings", () => {
  const adapter = { kind: "sample", capabilities: { processSignatures: { executables: ["Cursor.exe"], label: "Sample" } } };
  const scan = scanClients([mine("cursor-agent"), mine("node", "node ./cursor-agent/index.js"),
    { name: "cursor", mine: false }, mine("grok")], [adapter]);
  assert.deepEqual(scan.noReader, ["Grok"]);
  assert.deepEqual(scan.otherAccounts, ["Sample"]);
});

test("a look-alike path or a shell that only mentions a client is not that client", () => {
  const scan = scanClients([
    mine("python.exe", "C:\\Extensions\\ant.dir.cursortouch.windows-mcp\\.venv\\Scripts\\python.exe"),
    mine("pwsh.exe", "pwsh -Command opencode --help; python -m hermes_cli"),
    mine("node.exe", "node D:\\tools\\gemini-bridge\\server.mjs"),
    mine("agy.exe", "agy"),
    mine("claude.exe", "claude"),
    mine("codex-windows-sandbox-service.exe"),
  ]);
  assert.deepEqual(scan.noReader, []);
  assert.deepEqual(scan.otherAccounts, []);
  assert.equal(scan.runningReaders.includes("codex"), false);
});

test("agents under another Windows account are named, including when Windows will not say whose they are", () => {
  const scan = scanClients([
    { name: "claude.exe", mine: false },
    { name: "claude.exe", mine: true },
    { name: "codex.exe", mine: null },
    { name: "agy.exe", mine: true },
  ]);
  assert.deepEqual(scan.otherAccounts, ["Claude Code", "Codex"]);
  assert.equal(scan.runningReaders.includes("codex"), false);
});

test("Codex counts as running only for this account", () => {
  assert.equal(scanClients([{ name: "codex.exe", mine: true }]).runningReaders.includes("codex"), true);
  assert.equal(scanClients([{ name: "codex.exe", mine: false }]).runningReaders.includes("codex"), false);
});

const reader = (kind, targets, complete = true) => ({ kind, enumerate: async () => ({ targets, warnings: [], complete }) });

function addresses(t, scan, { listing = [], adapters = [reader("sample", [{ id: "one", cwd: "D:\\work" }])] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-unread-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "inventory-adapters.json"), JSON.stringify({ enabled: adapters.map(a => a.kind) }));
  return createLocalAddresses({ root: () => root, additionalAdapters: adapters, listingReaders: listing, runningClients: scan });
}

const none = { noReader: [], otherAccounts: [], runningReaders: [] };

test("a listing is not reported complete while an unread client is running", async (t) => {
  const result = await addresses(t, async () => ({ ...none, noReader: ["Hermes"] })).list({ scope: "all" });
  assert.equal(result.complete, false);
  assert.deepEqual(result.unread, ["Hermes"]);
  assert.match(result.warnings.join("\n"), /Hermes is running, but relay cannot list its sessions/);
  assert.equal(result.targets.length, 1);
});

test("agents under another account make the listing incomplete", async (t) => {
  const result = await addresses(t, async () => ({ ...none, otherAccounts: ["Claude Code"] })).list({ scope: "all" });
  assert.equal(result.complete, false);
  assert.deepEqual(result.unread, ["Claude Code under another account"]);
  assert.match(result.warnings.join("\n"), /Claude Code is running under another Windows account/);
});

test("Codex running with no listed Codex session anywhere is reported", async (t) => {
  const result = await addresses(t, async () => ({ ...none, runningReaders: ["codex"] })).list({ scope: "all" });
  assert.equal(result.complete, false);
  assert.deepEqual(result.unread, ["Codex idle threads"]);
});

test("a listed Codex session outside the workspace still counts as Codex being listed", async (t) => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "relay-codex-"));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
  fs.mkdirSync(path.join(codexHome, "thread-writer-locks"));
  holdWriter(path.join(codexHome, "thread-writer-locks", "01a09999-0000-7000-a000-000000000000.lock"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-unread-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "inventory-adapters.json"), JSON.stringify({ enabled: ["codex"] }));
  const local = createLocalAddresses({ root: () => root, additionalAdapters: [], listingReaders: [],
    runningClients: async () => ({ ...none, runningReaders: ["codex"] }) });
  const result = await local.list({ scope: "cwd", cwd: "D:\\elsewhere", codexHome });
  assert.deepEqual(result.targets, []);
  assert.deepEqual(result.unread, []);
});

test("with nothing unread the listing stays complete", async (t) => {
  const result = await addresses(t, async () => none).list({ scope: "all" });
  assert.equal(result.complete, true);
  assert.deepEqual(result.unread, []);
});

test("a failed process check is reported, not read as no unread clients", async (t) => {
  const result = await addresses(t, async () => { throw new Error("no process access"); }).list({ scope: "all" });
  assert.equal(result.complete, false);
  assert.equal(result.unread, null);
  assert.match(result.warnings.join("\n"), /could not check/);
});

test("unread clients never block resolving an exact session", async (t) => {
  const result = await addresses(t, async () => ({ ...none, noReader: ["Hermes"] })).resolve({ id: "one" });
  assert.equal(result.ok, true);
});

test("a listing-only reader is listed but can neither block nor answer a lookup", async (t) => {
  const listing = [reader("antigravity", [{ id: "agy-one" }], false)];
  const local = addresses(t, async () => none, { listing });
  const list = await local.list({ scope: "all" });
  assert.deepEqual(list.targets.map(row => row.id).sort(), ["agy-one", "one"]);
  assert.equal(list.complete, false);
  assert.equal((await local.resolve({ id: "one" })).ok, true);
  assert.equal((await local.resolve({ id: "agy-one" })).state, "missing");
});
