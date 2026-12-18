import { builtinAdapters } from "./builtin-adapters.mjs";
import { createAntigravityAdapter } from "./antigravity-adapter.mjs";
import { createAntigravityReader } from "./antigravity-reader.mjs";

export { pickupHeldMessages } from "./antigravity-adapter.mjs";

// Identity and pickup are independent of Windows lock-sharing liveness.
// Elsewhere list the reader without enabling exact lookup or delivery.
const optional = createAntigravityAdapter();
export const allInstalledAdapters = Object.freeze([...builtinAdapters, optional]);
export const installedReaders = Object.freeze(process.platform === "win32" ? [optional] : []);
export const installedListingReaders = Object.freeze(process.platform === "win32" ? [] : [{
  ...createAntigravityReader(),
  capabilities: { processSignatures: optional.capabilities.processSignatures },
}]);
