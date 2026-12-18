import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { staticImports } from "./fixtures/static-imports.mjs";
import { normalizeCapabilities } from "./relay-leaf.mjs";

const graph = staticImports();
const broker = new Set([
  "completion-broker.mjs", "completion-jobs.mjs", "completion-protocol.mjs", "completion-session.mjs",
  "completion-worker.mjs", "run-handoff.mjs", "run-job.mjs",
]);

// Two modules are in the same component exactly when each can reach the other.
function cycles(excluded = new Set()) {
  const reach = new Map();
  for (const name of graph.keys()) {
    if (excluded.has(name)) continue;
    const seen = new Set([name]);
    for (const current of seen) {
      for (const specifier of graph.get(current)) {
        if (!specifier.startsWith("./")) continue;
        const next = specifier.slice(2);
        if (!excluded.has(next) && graph.has(next)) seen.add(next);
      }
    }
    reach.set(name, seen);
  }
  const groups = [];
  for (const [name, seen] of reach) {
    const group = [...seen].filter(other => reach.get(other)?.has(name)).sort();
    if (group.length > 1) groups.push(group);
    for (const member of group) reach.delete(member);
  }
  return groups;
}

test("relay static imports are acyclic outside the existing completion cycle", () => {
  assert.deepEqual(cycles(broker), []);
  const full = cycles();
  if (full.length) assert.deepEqual(full, [["completion-jobs.mjs", "run-handoff.mjs", "schedule-watch.mjs"]]);
});

test("leaves depend only on their approved primitives and have no provider literals", () => {
  for (const [file, allowed] of [
    ["host-meta.mjs", []],
    ["relay-leaf.mjs", ["./delivery-protocol.mjs", "./host-meta.mjs"]],
    ["private-file.mjs", ["./provider-process.mjs"]],
    ["held-queue.mjs", ["./delivery-protocol.mjs", "./relay-leaf.mjs", "./private-file.mjs"]],
  ]) {
    for (const specifier of graph.get(file)) {
      assert.ok(specifier.startsWith("node:") || allowed.includes(specifier), file + " imports " + specifier);
    }
    assert.doesNotMatch(fs.readFileSync(new URL(file, import.meta.url), "utf8"), /claude|codex|antigravity/i);
  }
});

test("built-in readers and adapters depend only on their own reader and shared primitives", () => {
  for (const kind of ["codex", "claude"]) {
    const shared = ["./delivery-protocol.mjs", "./relay-leaf.mjs"];
    for (const role of ["reader", "adapter"]) {
      const file = kind + "-" + role + ".mjs";
      const allowed = role === "reader" ? shared : [...shared, "./provider-process.mjs", "./" + kind + "-reader.mjs"];
      for (const specifier of graph.get(file)) {
        assert.ok(specifier.startsWith("node:") || allowed.includes(specifier), file + " imports " + specifier);
      }
    }
  }
  assert.deepEqual([...graph.get("builtin-adapters.mjs")].sort(), ["./claude-adapter.mjs", "./codex-adapter.mjs"]);
});

test("capabilities infer delivery only for a complete adapter and preserve explicit choices", () => {
  const adapter = { enumerate() {}, identify() {}, validId() {}, ready() {} };
  const partial = normalizeCapabilities(adapter);
  assert.equal(partial.deliver, null);
  assert.equal(partial.enumerate, true);
  assert.equal(partial.identify, true);
  assert.deepEqual(partial.metaKeys, []);
  assert.equal(partial.processSignatures, null);
  adapter.submit = () => {};
  assert.equal(normalizeCapabilities(adapter).deliver, "custom");
  adapter.capabilities = { enumerate: false, metaKeys: ["fixture"] };
  const normalized = normalizeCapabilities(adapter);
  adapter.capabilities.metaKeys.push("other");
  assert.equal(normalized.enumerate, false);
  assert.deepEqual(normalized.metaKeys, ["fixture"]);
});
