// The trusted distribution can statically import additional inventory readers
// here. Both local lookup and the bounded receiver worker load this module.
// Antigravity lock-sharing liveness is Windows-only; on other platforms it stays
// listing-only in local-address.mjs so it cannot mark unqualified lookups incomplete.
import { createAntigravityAdapter } from "./antigravity-adapter.mjs";

export const installedReaders = Object.freeze(process.platform === "win32" ? [createAntigravityAdapter()] : []);
