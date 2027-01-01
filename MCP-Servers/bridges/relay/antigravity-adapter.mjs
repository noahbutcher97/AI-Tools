// Antigravity delivery adapter: held-message queue with atomic staging/pickup
// and append-only arrival proof. Open Antigravity windows do not observe turns
// written out-of-band, so messages for live conversations are held per
// conversation ID and drained by `relay pickup` (from a hook or scheduled check).
import { findExecutable, isHeld, modelFlags } from "./relay-leaf.mjs";
import os from "node:os";
import path from "node:path";
import { createAntigravityReader, locateAntigravityConversation, readAntigravityPresence, ROOTS } from "./antigravity-reader.mjs";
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
    closed: Object.freeze({
      locate: (id, options) => locateAntigravityConversation(id, { geminiHome: getGeminiHome(), ...(openDb && { openDb }), ...options }),
      presence: (id, options) => readAntigravityPresence(id, { geminiHome: getGeminiHome(), platform, ...options }),
      callerEnv: /^ANTIGRAVITY_CONVERSATION_ID$/i,
      // A run without a window does the work, but a window opened later shows
      // none of it (seen on 1.6.6). In a window the conversation keeps it.
      // Permissions come only from this machine's settings.
      window({ id, prompt, args = [], model, effort }, options = {}) {
        if ((options.platform ?? platform) !== "win32") return { refused: "continue_unsupported" };
        const command = findExecutable("agy", { platform, ...options });
        if (!command) return { refused: "launcher_unavailable" };
        // Its saved conversation doesn't tell relay which model it used.
        const choice = modelFlags(args, { model, effort });
        return { command, args: [...args, ...choice.args, "--conversation", id, "--prompt-interactive", prompt], model: choice.model };
      },
    }),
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
