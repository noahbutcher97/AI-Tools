import { builtinAdapters } from "./builtin-adapters.mjs";
import { createAntigravityAdapter, pickupHeldMessages as pickupAntigravity } from "./antigravity-adapter.mjs";
import { createAntigravityReader } from "./antigravity-reader.mjs";
import { heldDescriptor, pickupHeldMessages as pickupQueue } from "./held-queue.mjs";

// A closed session of a provider without a queue of its own can also have
// messages held for it.
export function pickupHeldMessages({ adapter, ...options } = {}) {
  const native = builtinAdapters.find(row => row.kind === adapter);
  return native?.closed && !native.closed.submit ? pickupQueue({ ...options, adapter: heldDescriptor(adapter) })
    : pickupAntigravity({ ...options, ...(adapter !== undefined && { adapter }) });
}

// Identity and pickup are independent of Windows lock-sharing liveness.
// Elsewhere list the reader without enabling exact lookup or delivery.
const optional = createAntigravityAdapter();
export const allInstalledAdapters = Object.freeze([...builtinAdapters, optional]);
export const installedReaders = Object.freeze(process.platform === "win32" ? [optional] : []);
export const installedListingReaders = Object.freeze(process.platform === "win32" ? [] : [{
  ...createAntigravityReader(),
  capabilities: { processSignatures: optional.capabilities.processSignatures },
}]);
