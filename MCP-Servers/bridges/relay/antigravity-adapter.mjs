// Antigravity delivery adapter: held-message queue with atomic staging/pickup
// and append-only arrival proof. Open Antigravity windows do not observe turns
// written out-of-band, so messages for live conversations are held per
// conversation ID and drained by `relay pickup` (from a hook or scheduled check).
import { isHeld } from "./relay-leaf.mjs";
import os from "node:os";
import path from "node:path";
import { createAntigravityReader, ROOTS } from "./antigravity-reader.mjs";
import { createHeldQueue, pickupHeldMessages as pickup } from "./held-queue.mjs";
import { matches, UUID } from "./delivery-protocol.mjs";

const descriptor = {
  kind: "antigravity",
  validId: id => matches(UUID, id),
  capabilities: {
    processSignatures: { executables: ["agy"], label: "Antigravity CLI" },
    defaultCliPickup: true,
    proofDetail: "Pickup proof",
    identify: true,
    pull: true,
    legacyHeldSubdir: "antigravity",
  },
};

function isConversationLive(id, { geminiHome, platform = process.platform }) {
  if (!descriptor.validId(id) || platform !== "win32") return false;
  for (const root of ROOTS) {
    const lockFile = path.join(geminiHome, root, "presence", `${id}.lock`);
    try {
      if (isHeld(lockFile)) return true;
    } catch {
      // Check remaining roots before concluding unavailable.
    }
  }
  return false;
}

export function createAntigravityAdapter({
  profile = () => os.homedir(),
  geminiHome,
  platform = process.platform,
  openDb,
  now = Date.now,
} = {}) {
  const getProfile = () => typeof profile === "function" ? profile() : profile;
  const getGeminiHome = () => (typeof geminiHome === "function" ? geminiHome() : geminiHome) || path.join(getProfile(), ".gemini");

  const queue = createHeldQueue(descriptor, { profile, now });
  return {
    ...descriptor,
    ...queue,
    identify(env) {
      return { id: env.ANTIGRAVITY_CONVERSATION_ID };
    },
    async enumerate() {
      const reader = createAntigravityReader({ geminiHome: getGeminiHome(), platform, ...(openDb && { openDb }) });
      return reader.enumerate();
    },
    async ready(binding) {
      return isConversationLive(binding?.id, { geminiHome: getGeminiHome(), platform }) && queue.ready(binding);
    },
  };
}

export async function pickupHeldMessages({ adapter = descriptor.kind, ...options } = {}) {
  if (adapter !== descriptor.kind) {
    return { ok: false, cause: "unsupported_adapter", detail: `No held-message pickup for adapter "${adapter}".` };
  }
  return pickup({ ...options, adapter: descriptor });
}
