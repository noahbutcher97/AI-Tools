import { createHeldQueue } from "../../../MCP-Servers/bridges/relay/held-queue.mjs";
import { unlistedClients } from "../../../MCP-Servers/bridges/relay/unlisted-clients.mjs";

// Claim an executable under a different label to exercise signature matching.
export const processName = unlistedClients[0].executables[0];

export function createPullAdapters(id) {
  const reader = {
    enumerate: () => ({ complete: true, targets: [{ id }] }),
    validId: value => value === id,
  };
  const sample = {
    ...reader, kind: "sample",
    capabilities: { identify: true, pull: true },
    identify: env => ({ id: env.RELAY_FIXTURE_ID }),
    requestOrigin: meta => meta.sampleId ? { id: meta.sampleId } : null,
  };
  const other = {
    ...reader, kind: "other",
    capabilities: {
      identify: false, pull: true, unverifiedMcpPull: true,
      processSignatures: { label: "Synthetic reader", executables: [processName] },
    },
  };
  return [sample, other].map(adapter => ({ ...adapter, ...createHeldQueue(adapter) }));
}
