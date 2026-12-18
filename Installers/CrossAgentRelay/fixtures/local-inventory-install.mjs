// The test loader substitutes this installation binding at the public faces.
import fs from "node:fs";
import path from "node:path";
import { digest } from "../../../MCP-Servers/bridges/relay/delivery-protocol.mjs";
import { pickupHeldMessages as pickup } from "../../../MCP-Servers/bridges/relay/held-queue.mjs";
import { resolveCallerIdentity } from "../../../MCP-Servers/bridges/relay/identity.mjs";
import { allInstalledAdapters as defaults, pickupHeldMessages as defaultPickup } from "../../../MCP-Servers/bridges/relay/installed-readers.mjs";
import { createLocalAddresses } from "../../../MCP-Servers/bridges/relay/local-address.mjs";
import { scanClients } from "../../../MCP-Servers/bridges/relay/unread-clients.mjs";
import { createPullAdapters, processName } from "./pull-adapters.mjs";

export { enabledAdapterKinds } from "../../../MCP-Servers/bridges/relay/local-address.mjs";

const validId = id => id === "Sample:Chat/One" || id === "SamplePlain";
function inbound() {
  try {
    return JSON.parse(fs.readFileSync(path.join(fixtureRoot, "inbound.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

const recorder = {
  kind: "sample",
  enumerate: () => ({ complete: true, targets: [{ id: "Sample:Chat/One" }, { id: "SamplePlain" }] }),
  validId, ready: () => true,
  submit(binding, text) {
    fs.appendFileSync(path.join(fixtureRoot, "submitted.jsonl"), JSON.stringify({ binding, text }) + "\n");
    return { ok: true };
  },
  proof: {
    validateId: validId,
    capture(binding) {
      return { kind: binding.adapter, id: binding.id, offset: inbound().length };
    },
    verify(cursor, expected, { binding }) {
      const found = inbound().slice(cursor.offset).some(row =>
        row.binding.host === binding.host && row.binding.adapter === binding.adapter &&
        row.binding.id === binding.id && digest(row.text) === expected);
      return found ? "delivered" : "pending";
    },
  },
};
// A synthetic profile exercises the real built-in readers. An explicitly
// supplied fixture root exercises the additional adapters as well.
const fixtureRoot = process.env.RELAY_FIXTURE_ROOT;
const pull = fixtureRoot && process.env.RELAY_FIXTURE_PULL === "1";
const recordingAdapters = [recorder, {
  kind: "other", enumerate: () => ({ complete: true, targets: [{ id: "Sample:Chat/One" }] }),
}];
export const installedAdapters = !fixtureRoot ? [] : pull ? createPullAdapters("Sample:Chat/One") : recordingAdapters;
export const allInstalledAdapters = [...defaults, ...installedAdapters];

export function pickupHeldMessages(options) {
  const adapter = installedAdapters.find(a => a.kind === options.adapter && a.capabilities?.identify);
  if (!adapter) return defaultPickup(options);
  const caller = resolveCallerIdentity({ adapters: allInstalledAdapters });
  if (caller?.provider !== adapter.kind || caller.id !== options.id) return { ok: false, cause: "identity_required" };
  return pickup({ ...options, adapter });
}

const local = createLocalAddresses({
  root: () => fixtureRoot || path.join(process.env.USERPROFILE, "CrossAgentRelay"),
  additionalAdapters: installedAdapters,
  // The synthetic profile must not depend on what this machine is running.
  listingReaders: [],
  runningClients: async () => scanClients(pull ? [{ name: processName, mine: true }] : [], installedAdapters),
});
export const listInstalledTargets = local.list;
export const localHostLabel = local.hostLabel;
export const resolveLocalAddress = local.resolve;
export const resolveLocalAlias = local.resolveAlias;
export const permitsLocalProof = local.permitsProof;
