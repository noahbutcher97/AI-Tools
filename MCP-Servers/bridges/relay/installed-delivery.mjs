import os from "node:os";
import { builtinAdapter, builtinAdapters } from "./builtin-adapters.mjs";
import { createBoundDelivery } from "./bound-delivery.mjs";
import { createSessionSend } from "./closed-session.mjs";
import { sendMessage } from "./client.mjs";
import { installedReaders } from "./installed-readers.mjs";
import { normalizeCapabilities } from "./relay-leaf.mjs";
import { localHostLabel, permitsLocalProof, resolveLocalAddress, resolveLocalAlias } from "./local-address.mjs";
import { localPing, localStatus, pingBound as probe, receiptReserver, waitForReceipt } from "./local-ping.mjs";

function refused(result) {
  return { ok: false, state: result.state, cause: result.state, detail: result.detail, dispatch: "not_submitted" };
}

function sameTarget(left, right) {
  return left.host === right.host && left.adapter === right.adapter && left.id === right.id;
}

const usesDelegate = kind => builtinAdapter(kind)?.capabilities.deliver === "delegate";

// Legacy delegate sends accept a display name and still enforce their original
// opt-in, unique delivery name and live instance checks in sendMessage.
function legacyGuard(resolve, resolveAlias, selector, initial) {
  let pinned = initial.target;
  const changed = { cause: "binding_changed", detail: "Local session binding changed. Resolve the address again." };
  return async target => {
    if (!initial.ok && (!usesDelegate(target.kind) || target.name !== selector.id || !resolveAlias)) return changed;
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
  checkProofBinding = permitsLocalProof, adapters = installedReaders,
  sendLegacy = sendMessage, pingLegacy = localPing, profile = os.homedir(), receiptWaitMs = 2000, sessionOptions = {} } = {}) {
  const sendBound = createBoundDelivery({ resolve, adapters });
  const proofAdapters = new Map(adapters.filter(adapter => adapter.proof).map(adapter => [adapter.kind, adapter.proof]));
  const proofDetail = kind => normalizeCapabilities(adapters.find(adapter => adapter.kind === kind)).proofDetail;
  const proofOptions = { profile, proofAdapters, checkProofBinding, proofDetail };
  const pingBound = (selector, options = {}) => probe(selector, { ...options, ...proofOptions, sendBound });
  const status = handle => localStatus(handle, proofOptions);

  // Every local send, by name or by exact ID, reserves its own receipt.
  async function withReceipt({ onHandle, dryRun }, submit) {
    const receipt = dryRun ? null : receiptReserver({ profile, proofAdapters, checkProofBinding, onHandle });
    const result = await submit(receipt ? (target, text) => receipt.reserve(target, text) : undefined);
    return withArrival(result, receipt?.handle);
  }

  async function sendLocal({ onHandle, ...options }, host, adapter) {
    const selector = { id: options.to, ...(host && { host }), ...(adapter && { adapter }) };
    const initial = await resolve(selector);
    if (!initial.ok && initial.state !== "missing") return refused(initial);
    return withReceipt({ onHandle, dryRun: options.dryRun }, onReceipt => initial.ok && !usesDelegate(initial.target.adapter)
      ? sendBound(selector, { ...options, onReceipt, expectedBinding: initial.target })
      : sendLegacy({ ...options, onReceipt, profile,
        checkLocalBinding: legacyGuard(resolve, resolveAlias, selector, initial) }));
  }

  function sendExact(selector, { onHandle, ...options } = {}) {
    return withReceipt({ onHandle, dryRun: options.dryRun }, onReceipt => sendBound(selector, { ...options, onReceipt }));
  }

  // A submitted send carries its receipt and, after a short wait, whether its
  // arrival is proved. A failure keeps the receipt only when something may have
  // been submitted, since only then can arrival be in question.
  async function withArrival(result, handle) {
    if (!handle || result.dispatch === "not_submitted") return result;
    if (!result.ok) return { ...result, handle };
    const proof = await waitForReceipt(handle, proofOptions, receiptWaitMs);
    const arrival = ["delivered", "pending"].includes(proof.state) ? proof.state : "proof_unavailable";
    // The hold is certain, so this is not the success a queued send reports.
    if (proof.held) return { ...result, ok: false, cause: "held_by_recipient", handle, arrival, held: true, detail: proof.detail };
    let submitted = String(result.detail ?? "").replace(/ Arrival is not confirmed\.$/, "").trim();
    if (submitted && !/[.!?]$/.test(submitted)) submitted += ".";
    // The reserved cursor was readable a moment ago, so an unreadable transcript
    // now is more likely passing than permanent.
    if (arrival === "delivered" && !proof.proofVerified) {
      return { ...result, handle, arrival, proofVerified: false, detail: `${submitted} ${proof.detail}`.trim() };
    }
    const said = arrival === "delivered" ? "Arrival proved in the recipient's transcript."
      : arrival === "pending" ? "Arrival not confirmed yet." : "Arrival could not be checked just now.";
    return { ...result, handle, arrival, detail: `${submitted} ${said}`.trim() };
  }

  async function pingLocal(id, options, host) {
    const selector = { id, ...(host && { host }) };
    const initial = await resolve(selector);
    if (!initial.ok) return refused(initial);
    if (usesDelegate(initial.target.adapter)) {
      return pingLegacy(id, { ...options, profile, checkLocalBinding: legacyGuard(resolve, resolveAlias, selector, initial) });
    }
    return pingBound(selector, { ...options, expectedBinding: initial.target });
  }

  const sendSession = createSessionSend({ adapters: [...builtinAdapters, ...adapters], profile, hostLabel: localHostLabel, ...sessionOptions,
    open: ({ id, host, adapter }, options) => sendLocal({ ...options, to: id }, host, adapter),
    reserve: ({ onHandle }) => receiptReserver({ profile, proofAdapters, checkProofBinding, onHandle }),
    settle: withArrival });

  return { sendBound, sendExact, pingBound, status, sendLocal, pingLocal, sendSession };
}

export const { sendBound, sendExact, pingBound, status: localReceiptStatus, sendLocal, pingLocal, sendSession } = createInstalledDelivery();
