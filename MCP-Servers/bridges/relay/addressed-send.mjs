import { localReceiptStatus, pingLocal, sendLocal } from "./installed-delivery.mjs";
import { continuedStatus, RUN_PREFIX } from "./closed-session.mjs";
import { boundRemoteStatus } from "./addressed-effect.mjs";
import { activePeers, peerEffect } from "./ssh-peers.mjs";
import { heldOutboundStatus, holdOutbound, isPeerHeldHandle } from "./peer-collect.mjs";
import { INVENTORY_SURVEY_MS, loadDirectory, requestHost } from "./fleet.mjs";
import { digest, exactKeys, matches, newRequestId, parseAddress, UUID, validDeliveryFrame } from "./delivery-protocol.mjs";

const states = new Set(["eligible", "queued", "held", "unknown", "missing", "unresolved", "unaddressable", "restricted_route",
  "receive_denied", "provider_unavailable", "reference_unresolved", "request_conflict", "receipts_full",
  "message_too_large", "request_expired", "unavailable", "pending", "delivered", "proof_unavailable"]);

// Resolve surveys the readers twice within one SSH exchange. Keep time for
// connection and receiver startup in addition to both bounded surveys.
const exchangeTimeoutMs = { resolve: 5000 + 2 * INVENTORY_SURVEY_MS, status: 5000, send: 45000, ping: 45000 };

function failed(cause, extra = {}) {
  const detail = cause === "unresolved"
    ? "The destination could not confirm one current recipient. On that machine, check the raw ID and reader coverage with relay list --scope all --json, then repeat the dry run."
    : cause.replaceAll("_", " ");
  return { ok: false, cause, detail, ...extra };
}

async function exchange(entry, local, frame, query) {
  try {
    const { reply, error } = await query(entry, frame, exchangeTimeoutMs[frame.op]);
    if (error) return { error };
    if (!exactKeys(reply, ["ok", "v", "op", "requestId", "host", "peer", "state"]) || reply.ok !== true ||
        reply.v !== 2 || reply.op !== frame.op || reply.requestId !== frame.requestId || reply.host !== entry.host ||
        reply.peer !== local || !states.has(reply.state)) return { error: "invalid_response" };
    return { state: reply.state };
  } catch { return { error: "transport_unavailable" }; }
}

export async function sendAddressed(options, { directory = loadDirectory, query = requestHost, local = sendLocal,
  onHandle = () => {}, peers = activePeers, viaPeer = peerEffect, hold = holdOutbound } = {}) {
  // An SSH peer's session is named as it is on that machine, so a name with
  // spaces works remotely exactly as it does locally.
  const split = typeof options.to === "string" ? options.to.indexOf(":") : -1;
  if (split > 0) {
    let config = null;
    try { config = peers(); } catch {}
    const host = options.to.slice(0, split);
    const to = options.to.slice(split + 1);
    const peerEntry = config?.peers.find(peer => peer.host === host);
    if (peerEntry?.collectOnly) {
      const res = await hold({
        destHost: host,
        to,
        message: options.message,
        kind: options.kind ?? "notice",
        from: options.identity?.id ?? options.origin ?? null,
        conversation: options.conversation ?? null,
        inReplyTo: options.inReplyTo ?? null,
        re: options.re ?? null,
        requestId: options.requestId,
        dryRun: options.dryRun,
      });
      if (res.handle) onHandle(res.handle);
      return res;
    }
    if (options.requestId === undefined) {
      if (config && host === config.local) return local({ ...options, to, onHandle });
      if (peerEntry) return viaPeer(config, "send", { host, to }, { ...options, onHandle });
    }
  }
  let address;
  try { address = parseAddress(options.to); } catch { return failed("invalid_address"); }
  if (!address.host) return options.requestId ? failed("request_id_requires_remote_host") : local({ ...options, onHandle });
  let fleet;
  try { fleet = directory(); } catch { return failed("directory_unavailable"); }
  if (address.host === fleet.local) return options.requestId ? failed("request_id_requires_remote_host") :
    local({ ...options, to: address.id, exactId: true, onHandle }, address.host);
  const entry = fleet.hosts.find(row => row.host === address.host);
  if (!entry) return failed("unknown_host");
  const requestId = options.requestId ?? newRequestId();
  if (!matches(UUID, requestId) || requestId[14] !== "7") return failed("invalid_request_id");
  const common = { v: 2, host: address.host, requestId };
  const frame = { ...common, op: "send", to: address.id, message: options.message,
    kind: options.kind ?? "notice", from: options.identity?.id ?? options.origin ?? null,
    conversation: options.conversation ?? null, inReplyTo: options.inReplyTo ?? null, re: options.re ?? null };
  if (!validDeliveryFrame(frame)) return failed("invalid_send_fields");
  const handle = address.host + ":" + requestId;
  const lookup = await exchange(entry, fleet.local, { ...common, op: "resolve", to: address.id }, query);
  if (lookup.state !== "eligible") return failed(lookup.error ?? lookup.state, {
    dispatch: "not_submitted", ...(!options.dryRun && { handle }),
  });
  if (options.dryRun) return { ok: true, to: options.to, state: "eligible", detail: "Resolved an eligible remote target." };
  onHandle(handle);
  const result = await exchange(entry, fleet.local, frame, query);
  if (result.error || result.state === "unknown") return { ok: false, cause: "unknown", handle,
    detail: "Submission outcome unknown. Check ping --status " + handle + " before retrying." };
  if (result.state !== "queued") return failed(result.state, { handle });
  return { ok: true, to: options.to, state: "queued", handle, messageId: "m-" + requestId.replaceAll("-", ""),
    conversation: frame.conversation ?? "c-" + digest(requestId).slice(0, 8), detail: "Remote queue accepted the message. Receipt " + handle };
}

// An SSH peer named before the first colon, as in host:session. Returns the
// peer configuration and both parts, or null when no peer has that name.
function peerAddress(value, peers) {
  const split = typeof value === "string" ? value.indexOf(":") : -1;
  if (split <= 0) return null;
  let config = null;
  try { config = peers(); } catch {}
  const host = value.slice(0, split);
  if (!config || (host !== config.local && !config.peers.some(peer => peer.host === host))) return null;
  return { config, host, rest: value.slice(split + 1), local: host === config.local };
}

// A peer's own transcript receipt names that peer, so a later check runs there.
const qualify = (host, result) => typeof result?.handle === "string" && result.handle.startsWith("local-proof.")
  ? { ...result, handle: host + ":" + result.handle } : result;

// A send's receipt is printed before submission, so a pending one can belong
// to a command cut off before it sent anything. Pending alone never means
// that: a queued or held message stays pending until the recipient takes it,
// and sending again would deliver it twice. The next step is therefore a person
// at the recipient, or a send that says to continue a closed session. A probe's receipt gets no such
// advice, since probing again is a second wake.
export const SEND_PENDING = "A queued message, or one held for the recipient's approval, stays pending until the recipient takes it in." +
  " Only a command cut off before it reported a result may have sent nothing: check the recipient's session for a queued or held message before sending again." +
  " If it stays pending past your own deadline, ask whoever runs that session to open it or approve the message, and keep this receipt to check the original.";
// Missing evidence is unknown, so it is neither a reason to resend nor a sign that anything arrived.
export const SEND_UNKNOWN = "The recipient's history could not be read, so whether the message arrived is unknown." +
  " Do not send it again on this alone: check the recipient's session for it, or check this receipt again later.";
const unproven = result => result?.state === "proof_unavailable" && result.kind === "send" && typeof result.detail === "string" &&
  !result.detail.includes(SEND_UNKNOWN) ? { ...result, detail: result.detail + ". " + SEND_UNKNOWN } : result;
const unsent = result => result?.state === "pending" && !result.held && result.kind === "send" && typeof result.detail === "string" &&
  !result.detail.includes("may have sent nothing") ? { ...result, detail: result.detail + ". " + SEND_PENDING } : unproven(result);

export async function sendStatus(handle, { directory = loadDirectory, query = requestHost,
  peers = activePeers, viaPeer = peerEffect, heldStatus = heldOutboundStatus } = {}) {
  if (isPeerHeldHandle(handle)) return heldStatus(handle);
  if (typeof handle === "string" && handle.startsWith(RUN_PREFIX)) return continuedStatus(handle);
  const peer = peerAddress(handle, peers);
  if (peer && !peer.local && (peer.rest.startsWith("local-proof.") || isPeerHeldHandle(peer.rest))) {
    return unsent(qualify(peer.host, await viaPeer(peer.config, "status", { host: peer.host }, { handle: peer.rest })));
  }
  if (typeof handle === "string" && handle.startsWith("local-proof.")) return unsent(await localReceiptStatus(handle));
  if (typeof handle === "string" && handle.startsWith("remote-proof.")) return boundRemoteStatus(handle);
  let address;
  try { address = parseAddress(handle); } catch { return failed("invalid_handle"); }
  if (!address.host || !matches(UUID, address.id) || address.id[14] !== "7") return failed("invalid_handle");
  let fleet;
  try { fleet = directory(); } catch { return failed("directory_unavailable"); }
  const entry = fleet.hosts.find(row => row.host === address.host);
  if (!entry || address.host === fleet.local) return failed("invalid_handle");
  const { state, error } = await exchange(entry, fleet.local, { v: 2, op: "status", host: address.host, requestId: address.id }, query);
  if (error) return failed(error, { handle });
  return { ok: state === "queued" || state === "delivered", handle, state,
    delivery: state === "delivered" ? "delivered" : "not_proven", detail: "Receipt: " + state };
}

export async function pingTarget(to, { directory = loadDirectory, query = requestHost, local = pingLocal,
  onHandle = () => {}, allowDelegate = false, peers = activePeers, viaPeer = peerEffect } = {}) {
  // A session on an SSH peer is probed by that peer's own relay, which proves
  // arrival in its own transcript.
  const peer = peerAddress(to, peers);
  if (peer?.local) return local(peer.rest, { allowDelegate, onHandle });
  // The peer proves only an exact raw session ID, so anything else, such as a
  // second host:, is refused here instead of being routed onward by the peer.
  if (peer && !matches(UUID, peer.rest)) {
    return failed("invalid_address", { detail: "On a peer, ping the session's raw ID from relay list --all-hosts --json." });
  }
  if (peer) return qualify(peer.host, await viaPeer(peer.config, "ping", { host: peer.host, to: peer.rest }, { allowDelegate, onHandle }));
  let address;
  try { address = parseAddress(to); } catch { return failed("invalid_address"); }
  if (!address.host) return local(address.id, { allowDelegate, onHandle });
  let fleet;
  try { fleet = directory(); } catch { return failed("directory_unavailable"); }
  if (address.host === fleet.local) return local(address.id, { allowDelegate, onHandle }, address.host);
  const entry = fleet.hosts.find(row => row.host === address.host);
  if (!entry) return failed("unknown_host");
  const common = { v: 2, host: address.host, requestId: newRequestId(), to: address.id };
  const check = await exchange(entry, fleet.local, { ...common, op: "resolve" }, query);
  if (check.state !== "eligible") return failed(check.error ?? check.state);
  const handle = address.host + ":" + common.requestId;
  onHandle(handle);
  const initial = await exchange(entry, fleet.local, { ...common, op: "ping" }, query);
  let state = initial.state ?? "unknown";
  if (state === "pending") {
    const status = await sendStatus(handle, { directory: () => fleet, query });
    state = status.state ?? "unknown";
  }
  const followUp = ["pending", "unknown"].includes(state) ? ". Check without resending: relay ping --status " + handle : "";
  return { ok: state === "delivered", handle, to, state, detail: "Delivery probe: " + state + ". Receipt " + handle + followUp };
}
