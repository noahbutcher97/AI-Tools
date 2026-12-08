import os from "node:os";
import path from "node:path";
import { createBoundDelivery } from "./bound-delivery.mjs";
import { sendMessage } from "./client.mjs";
import { permitsLocalProof, resolveLocalAddress, resolveLocalAlias } from "./local-address.mjs";
import { localPing, localStatus, pingBound as probe, receiptReserver, waitForReceipt } from "./local-ping.mjs";

function refused(result) {
  return { ok: false, state: result.state, cause: result.state, detail: result.detail, dispatch: "not_submitted" };
}

function sameTarget(left, right) {
  return left.host === right.host && left.adapter === right.adapter && left.id === right.id;
}

// Legacy Claude sends accept a display name and still enforce their original
// opt-in, unique delivery name and live instance checks in sendMessage.
function legacyGuard(resolve, resolveAlias, selector, initial) {
  let pinned = initial.target;
  const changed = { cause: "binding_changed", detail: "Local session binding changed. Resolve the address again." };
  return async target => {
    if (!initial.ok && (target.kind !== "claude" || target.name !== selector.id || !resolveAlias)) return changed;
    const current = initial.ok ? await resolve(selector) : await resolveAlias(selector, target.id);
    if (!current.ok) return { cause: current.state, detail: current.detail };
    const binding = current.target;
    if (binding.id !== target.id || binding.adapter !== target.kind || (pinned && !sameTarget(pinned, binding))) return changed;
    pinned = binding;
    return null;
  };
}

// The installation chooses these functions. Public requests supply a selector
// and message fields only. Status uses the same proof readers in a fresh process.
export function createInstalledDelivery({ resolve = resolveLocalAddress, resolveAlias = resolve === resolveLocalAddress ? resolveLocalAlias : null,
  checkProofBinding = permitsLocalProof, adapters = [],
  sendLegacy = sendMessage, pingLegacy = localPing, profile = os.homedir(), receiptWaitMs = 2000 } = {}) {
  const sendBound = createBoundDelivery({ resolve, adapters });
  const proofAdapters = new Map(adapters.filter(adapter => adapter.proof).map(adapter => [adapter.kind, adapter.proof]));
  const pingBound = (selector, options = {}) => probe(selector, { ...options, profile, sendBound, proofAdapters, checkProofBinding });
  const status = handle => localStatus(handle, { profile, proofAdapters, checkProofBinding });

  async function sendLocal({ onHandle, ...options }, host) {
    const selector = { id: options.to, ...(host && { host }) };
    const initial = await resolve(selector);
    if (!initial.ok && initial.state !== "missing") return refused(initial);
    const receipt = options.dryRun ? null : receiptReserver({ profile, proofAdapters, checkProofBinding, onHandle });
    const onReceipt = receipt ? (target, text) => receipt.reserve(target, text) : undefined;
    const result = initial.ok && initial.target.adapter !== "claude"
      ? await sendBound(selector, { ...options, onReceipt, expectedBinding: initial.target })
      : await sendLegacy({ ...options, onReceipt, claudeProjectsDir: path.join(profile, ".claude", "projects"),
        checkLocalBinding: legacyGuard(resolve, resolveAlias, selector, initial) });
    return withArrival(result, receipt?.handle);
  }

  // A submitted send carries its receipt and, after a short wait, whether its
  // arrival is proved. A failure keeps the receipt only when something may have
  // been submitted, since only then can arrival be in question.
  async function withArrival(result, handle) {
    if (!handle || result.dispatch === "not_submitted") return result;
    if (!result.ok) return { ...result, handle };
    const proof = await waitForReceipt(handle, { profile, proofAdapters, checkProofBinding }, receiptWaitMs);
    const arrival = ["delivered", "pending"].includes(proof.state) ? proof.state : "proof_unavailable";
    const submitted = String(result.detail ?? "").replace(/ Arrival is not confirmed\.$/, "");
    const said = arrival === "delivered" ? "Arrival proved in the recipient's transcript."
      : arrival === "pending" ? "Arrival not confirmed yet." : "Arrival cannot be checked for this recipient.";
    return { ...result, handle, arrival, detail: `${submitted} ${said}`.trim() };
  }

  async function pingLocal(id, options, host) {
    const selector = { id, ...(host && { host }) };
    const initial = await resolve(selector);
    if (!initial.ok) return refused(initial);
    if (initial.target.adapter === "claude") {
      return pingLegacy(id, { ...options, profile, checkLocalBinding: legacyGuard(resolve, resolveAlias, selector, initial) });
    }
    return pingBound(selector, { ...options, expectedBinding: initial.target });
  }

  return { sendBound, pingBound, status, sendLocal, pingLocal };
}

export const { sendBound, pingBound, status: localReceiptStatus, sendLocal, pingLocal } = createInstalledDelivery();
