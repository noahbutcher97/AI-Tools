import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createLocalAddresses } from "./local-address.mjs";
import { createInstalledDelivery } from "./installed-delivery.mjs";
import { normalizeCapabilities } from "./relay-leaf.mjs";
import { scanClients } from "./unread-clients.mjs";
import { createPullAdapters, processName } from "../../../Installers/CrossAgentRelay/fixtures/pull-adapters.mjs";

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-local-address-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const readers = ["sample", "other"].map(kind => ({
    kind, enumerate() {
      calls.push(kind);
      return { targets: [{ id: "--Chat:A/B" }], complete: true };
    },
  }));
  const write = (name, record) => fs.writeFileSync(path.join(root, name), JSON.stringify(record));
  write("inventory-adapters.json", { enabled: ["sample"] });
  return { local: createLocalAddresses({ listingReaders: [], runningClients: async () => ({ noReader: [], otherAccounts: [], runningReaders: [] }), root: () => root, additionalAdapters: readers }), write, calls };
}

test("local list and exact lookup use the same installed readers before and after enrollment", async t => {
  const { local, write, calls } = setup(t);
  const id = "--Chat:A/B";
  const list = await local.list({ scope: "all" });
  assert.deepEqual(list.inventory, [{ kind: "sample", complete: true }]);
  assert.deepEqual((await local.resolve({ id })).target, { host: null, adapter: "sample", id });
  write("machine.json", { host: "host-a" });
  assert.deepEqual((await local.resolve({ host: "host-a", id })).target, { host: "host-a", adapter: "sample", id });
  write("inventory-adapters.json", { enabled: ["sample", "other"] });
  assert.equal((await local.resolve({ id })).state, "ambiguous");
  assert.equal((await local.resolve({ id, adapter: "other" })).target.adapter, "other");
  assert.deepEqual(calls, ["sample", "sample", "sample", "sample", "other", "other"]);
});

test("an invalid installation or explicit host mismatch refuses before enumeration", async t => {
  const { local, write, calls } = setup(t);
  const selector = { id: "Example", host: "host-a" };
  assert.equal((await local.resolve({ id: "Example", enabled: ["sample"] })).state, "invalid_selector");
  assert.equal((await local.resolve(selector)).state, "host_unavailable");
  write("machine.json", { host: "host-b" });
  assert.equal((await local.resolve(selector)).state, "nonlocal_host");
  write("machine.json", { host: "host-a", extra: true });
  assert.equal((await local.resolve(selector)).state, "host_unavailable");
  write("machine.json", { host: "host-a" });
  for (const config of [{ enabled: ["missing"] }, { enabled: [] }, { enabled: ["sample", "sample"] },
    { enabled: ["sample"], extra: true }, null]) {
    write("inventory-adapters.json", config);
    const list = await local.list({ scope: "all" });
    assert.equal(list.complete, false);
    assert.deepEqual(list.targets, []);
    assert.equal((await local.resolve(selector)).state, "inventory_unavailable");
  }
  assert.deepEqual(calls, []);
});

function changingInstallation(t, { change, during = 2, present = true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-changing-installation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  write("machine.json", { host: "host-a" });
  write("inventory-adapters.json", { enabled: ["sample"] });
  const id = "Chat:One";
  let reads = 0;
  let submissions = 0;
  let legacyCalls = 0;
  const adapters = ["sample", "other"].map(kind => ({
    kind,
    async enumerate() {
      if (kind === "sample" && ++reads === during) {
        await Promise.resolve();
        change(write);
      }
      return { targets: present || kind === "other" ? [{ id }] : [], complete: true };
    },
    validId: value => value === id,
    ready: () => true,
    submit() { submissions++; return { ok: true }; },
  }));
  const addresses = createLocalAddresses({ listingReaders: [], runningClients: async () => ({ noReader: [], otherAccounts: [], runningReaders: [] }), root: () => root, additionalAdapters: adapters });
  const dispatch = createInstalledDelivery({
    resolve: addresses.resolve, adapters, sendLegacy() { legacyCalls++; return { ok: true }; },
  });
  return { dispatch, id, counts: () => ({ reads, submissions, legacyCalls }) };
}

const expandReaders = write => write("inventory-adapters.json", { enabled: ["sample", "other"] });
for (const [scenario, selector, change] of [
  ["host changed", { host: "host-a", adapter: "sample" }, write => write("machine.json", { host: "host-b" })],
  ["reader withdrawn", { adapter: "sample" }, write => write("inventory-adapters.json", { enabled: ["other"] })],
  ["unqualified lookup gained a competing reader", {}, expandReaders],
]) {
  test("a change during the final enumeration prevents submission: " + scenario, async t => {
    const fixture = changingInstallation(t, { change });
    const result = await fixture.dispatch.sendBound({ ...selector, id: fixture.id }, { message: "Synthetic notice." });
    assert.equal(result.cause, "installation_changed");
    assert.equal(result.dispatch, "not_submitted");
    assert.deepEqual(fixture.counts(), { reads: 2, submissions: 0, legacyCalls: 0 });
  });
}

test("a qualified lookup can finish when an unrelated reader becomes enabled", async t => {
  const fixture = changingInstallation(t, { change: expandReaders });
  const result = await fixture.dispatch.sendBound({ id: fixture.id, adapter: "sample" }, { message: "Synthetic notice." });
  assert.equal(result.dispatch, "accepted");
  assert.deepEqual(fixture.counts(), { reads: 2, submissions: 1, legacyCalls: 0 });
});

test("a missing lookup cannot start legacy delivery after the installed readers change", async t => {
  const fixture = changingInstallation(t, { change: expandReaders, during: 1, present: false });
  const result = await fixture.dispatch.sendLocal({ to: fixture.id, message: "Synthetic notice." });
  assert.equal(result.dispatch, "not_submitted");
  assert.equal(result.cause, "installation_changed");
  assert.deepEqual(fixture.counts(), { reads: 1, submissions: 0, legacyCalls: 0 });
});

async function publicClients(t, pull = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-reader-install-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, "install");
  fs.mkdirSync(install);
  const env = { ...process.env, HOME: root, USERPROFILE: root, RELAY_FIXTURE_ROOT: install,
    RELAY_FIXTURE_PULL: pull ? "1" : "", RELAY_FIXTURE_ID: "", RELAY_SHARED_GATEWAY: "" };
  for (const key of Object.keys(env)) {
    if (/(?:THREAD|SESSION|CONVERSATION)_ID$/i.test(key)) delete env[key];
  }
  const loader = new URL("../../../Installers/CrossAgentRelay/fixtures/local-inventory-loader.mjs", import.meta.url);
  const args = ["--no-warnings", "--experimental-loader", loader.href];
  const bridge = fileURLToPath(new URL(".", import.meta.url));
  const enable = (...enabled) => fs.writeFileSync(path.join(install, "inventory-adapters.json"), JSON.stringify({ enabled }));
  enable("sample", "other");
  const cli = (...argv) => JSON.parse(execFileSync(process.execPath, [...args, "cli.mjs", ...argv, "--json"], {
    cwd: bridge, env, encoding: "utf8", timeout: 15000, stdio: "pipe",
  }));
  const client = new Client({ name: "inventory-test", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...args, "server.mjs"], cwd: bridge, env, stderr: "pipe" });
  await client.connect(transport);
  t.after(() => client.close());
  const call = async (name, input = {}, metadata) => {
    const result = await client.callTool({ name, arguments: input, _meta: metadata });
    const value = JSON.parse(result.content[0].text);
    if (name === "relay_inbox" || name === "relay_ack") assert.equal(Boolean(result.isError), !value.ok);
    return value;
  };
  return { root, install, env, enable, cli, call };
}

test("CLI and MCP select the same literal ID from an independently composed reader", async t => {
  const { install, enable, cli, call } = await publicClients(t);
  fs.writeFileSync(path.join(install, "machine.json"), JSON.stringify({ host: "host-a" }));
  const id = "Sample:Chat/One";
  const expected = { host: "host-a", adapter: "other", id };
  assert.deepEqual(cli("resolve", "--id", id, "--adapter", "other").target, expected);
  assert.deepEqual((await call("relay_resolve", { id, adapter: "other" })).target, expected);
  assert.equal((await call("relay_resolve", { id })).state, "ambiguous");
  enable("other");
  assert.deepEqual((await call("relay_resolve", { id })).target, expected);
});

test("CLI and stdio list and resolve both pull readers without an unlisted client warning", async t => {
  const { cli, call } = await publicClients(t, true);
  const id = "Sample:Chat/One";
  const adapters = createPullAdapters(id);
  const processes = [{ name: processName, mine: true }];
  assert.equal(scanClients(processes, []).noReader.length, 1);
  assert.deepEqual(scanClients(processes, adapters), { noReader: [], otherAccounts: [], runningReaders: ["other"] });
  assert.equal(normalizeCapabilities(adapters.find(a => a.kind === "other")).remoteBoundEffect, false);
  const listing = await call("relay_list", { scope: "all" }, { sampleId: id });
  assert.equal(listing.callerIdentity.provider, "sample");
  assert.equal(listing.callerIdentity.id, id);
  assert.equal(listing.callerIdentity.verified, true);
  for (const result of [listing, cli("list", "--scope", "all")]) {
    assert.deepEqual(result.unread, []);
    assert.equal(result.complete, true);
    assert.deepEqual(result.targets.map(row => [row.kind, row.id]).sort(), [["other", id], ["sample", id]]);
  }
  for (const adapter of ["sample", "other"]) {
    const expected = { host: null, adapter, id };
    assert.deepEqual(cli("resolve", "--id", id, "--adapter", adapter).target, expected);
    assert.deepEqual((await call("relay_resolve", { adapter, id })).target, expected);
  }
});

for (const adapter of ["sample", "other"]) {
  test(`public ${adapter} pickup requires its own authority and advances the sender receipt only on ack`, async t => {
    const { root, env, enable, cli, call } = await publicClients(t, true);
    const id = "Sample:Chat/One";
    const selector = { adapter, id };
    const verified = adapter === "sample";
    const metadata = verified ? { sampleId: id } : undefined;
    const mailbox = verified ? {} : selector;
    const message = "Synthetic pickup notice";
    const sent = verified ? cli("send", "--adapter", adapter, "--id", id, "--message", message)
      : await call("relay_send", { ...selector, message });
    assert.equal(sent.arrival, "pending", JSON.stringify(sent));
    const key = createHash("sha256").update(id).digest("hex");
    const dir = path.join(root, ".cross-agent-relay", "held", "queues", adapter, key);
    const pending = path.join(dir, "pending");
    const files = fs.readdirSync(pending);
    assert.equal(files.length, 1);
    const [file] = files;
    const stored = JSON.parse(fs.readFileSync(path.join(pending, file)));
    assert.ok(stored.text.includes(message));
    const inbox = () => call("relay_inbox", mailbox, metadata);
    const first = await inbox();
    assert.equal(first.proofVerified, verified);
    assert.equal(first.peek, true);
    assert.deepEqual(first.messages.map(m => m.id), [stored.id]);
    assert.equal(first.messages[0].text, stored.text);
    const ids = [stored.id];
    if (verified) {
      for (const origin of [undefined, { sampleId: "different" }]) {
        assert.equal((await call("relay_inbox", selector, origin)).cause, "identity_required");
        assert.equal((await call("relay_ack", { ...selector, ids }, origin)).cause, "identity_required");
      }
      env.RELAY_FIXTURE_ID = id;
      assert.deepEqual(cli("pickup", "--adapter", adapter, "--peek").messages, first.messages);
    } else {
      assert.equal((await call("relay_inbox", { adapter })).cause, "identity_required");
      enable("sample");
      assert.equal((await inbox()).cause, "pull_not_supported");
      assert.equal((await call("relay_ack", { ...selector, ids })).cause, "pull_not_supported");
      enable("sample", "other");
    }
    assert.deepEqual(await inbox(), first);
    assert.equal((await call("relay_ping", { status: sent.handle })).state, "pending");
    const ack = await call("relay_ack", { ...mailbox, ids }, metadata);
    assert.deepEqual(ack.acknowledged, ids);
    assert.deepEqual((await inbox()).messages, []);
    assert.deepEqual(fs.readdirSync(pending), []);
    const statuses = [cli("ping", "--status", sent.handle), await call("relay_ping", { status: sent.handle })];
    for (const status of statuses) {
      assert.equal(status.state, "delivered");
      assert.deepEqual(status.binding, { host: null, ...selector });
    }
    for (const result of [ack, ...statuses]) {
      assert.equal(result.proofVerified, verified);
      assert.equal(result.detail, verified ? "Pickup proof: delivered" : "Pickup receipt proof (self-declared MCP caller): delivered");
    }
  });
}
