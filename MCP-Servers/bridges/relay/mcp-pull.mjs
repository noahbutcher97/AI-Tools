import { z } from "zod/v3";
import { toolJsonResult } from "../../lib/tool-result.mjs";
import { installationRoot } from "./fleet.mjs";
import { ackByIds, MAX_ACK_BATCH, pickupHeldMessages } from "./held-queue.mjs";
import { resolveCallerIdentity } from "./identity.mjs";
import { enabledAdapterKinds } from "./local-address.mjs";
import { normalizeCapabilities } from "./relay-leaf.mjs";

function explicitlyEnabled(root, adapters, kind) {
  try {
    const enabled = enabledAdapterKinds(root());
    return enabled?.includes(kind) && new Set(enabled).size === enabled.length &&
      enabled.every(key => adapters.some(adapter => adapter.kind === key));
  } catch {
    return false;
  }
}

function refused(cause, detail) {
  return { ...toolJsonResult({ ok: false, cause, detail }), isError: true };
}

export function registerPullTools(server, { adapters, root = installationRoot, profile, env, now }) {
  async function pull({ adapter: kind, id, ids }, extra) {
    const caller = resolveCallerIdentity({ adapters, env, extra });
    const adapter = adapters.find(a => a.kind === (kind ?? caller?.provider));
    const caps = normalizeCapabilities(adapter);
    if (!kind && !caller) return refused("identity_required", "No unambiguous caller. Check relay_list or specify a self-declared adapter and id.");
    if (!caps.pull || (caps.identify && caps.unverifiedMcpPull)) {
      return refused("pull_not_supported", "This adapter does not support local pickup.");
    }
    if (caps.identify) {
      if (caller?.provider !== adapter.kind || !caller.id || (id !== undefined && caller.id !== id)) {
        return refused("identity_required", "This mailbox requires matching host identity. Check callerIdentity in relay_list.");
      }
      id = caller.id;
    } else {
      if (!caps.unverifiedMcpPull || !explicitlyEnabled(root, adapters, kind)) {
        return refused("pull_not_supported", "Self-declared pickup requires an explicitly enabled local adapter.");
      }
      if (!kind || !id) return refused("identity_required", "Specify both adapter and id for self-declared pickup.");
    }
    const options = { adapter, id, profile, now };
    const result = ids ? await ackByIds({ ...options, ids }) : await pickupHeldMessages({ ...options, peek: true });
    if (!result.ok) return { ...toolJsonResult(result), isError: true };
    return toolJsonResult({ ...result, proofVerified: caps.identify,
      ...(ids && { detail: caps.proofDetail + ": delivered" }) });
  }

  const mailbox = {
    adapter: z.string().min(1).optional().describe("Local adapter key. Required for self-declared pickup."),
    id: z.string().min(1).max(256).optional().describe("Mailbox ID. A verified caller can only select its own session."),
  };
  server.registerTool("relay_inbox", {
    description: "Read held messages without removing them. Omit arguments for your verified session. For explicitly enabled self-declared pickup, supply adapter and id. Pass messages[].id to relay_ack after processing.",
    inputSchema: z.object(mailbox).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, pull);
  server.registerTool("relay_ack", {
    description: "Acknowledge and remove processed messages from relay_inbox. Use the same mailbox selection. Recent retries are safe. Self-declared pickup does not verify the recipient.",
    inputSchema: z.object({ ...mailbox,
      ids: z.array(z.string().uuid()).min(1).max(MAX_ACK_BATCH).describe("Message IDs from relay_inbox, not the mailbox ID."),
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, pull);
}
