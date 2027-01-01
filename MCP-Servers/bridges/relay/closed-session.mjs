// Reaching a session that isn't open: the sender picks whether to continue it
// without a window, hold the message for it, or only be told.
//
// One rule is built in and no option lifts it: a session is continued only
// after its process is confirmed gone. Two processes writing one session split
// its history and lose work, and the person at the open window sees none of it.
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataEnvelope } from "./bound-delivery.mjs";
import { digest, exactKeys, HOST, matches, UUID } from "./delivery-protocol.mjs";
import { createHeldQueue, heldDescriptor } from "./held-queue.mjs";
import { inventoryText, mintConversationId, normalizeCwd, processAlive } from "./relay-leaf.mjs";

export const IF_CLOSED = Object.freeze(["report", "hold", "continue"]);
export const RUN_PREFIX = "continued.";
const SETTINGS = "continue.json";
const START_WAIT_MS = 30000;

const details = {
  session_not_found: "No saved session has this exact ID on this machine. Check the ID and the adapter.",
  session_closed: "The session is closed. Nothing was sent. Choose hold or continue to reach it.",
  closed_unconfirmed: "Relay could not confirm that this session's process is gone, so it did not continue it. Nothing was sent. If it was closed or finished a moment ago, try again in two minutes.",
  continuation_running: "This session is already running without a window from an earlier message. Nothing was sent. Try again when it has finished.",
  folder_unavailable: "The folder this session worked in is missing or unknown, so it can't be continued. Nothing was sent.",
  continue_unsupported: "Relay has no way to continue a closed session of this kind. Nothing was sent.",
  launcher_unavailable: "The program for this session was not found on PATH. Nothing was sent.",
  settings_invalid: "~/.cross-agent-relay/continue.json can't be used, so nothing was continued or sent. Expected {\"rules\":[{\"adapter\":\"KEY\",\"under\":\"FOLDER\",\"args\":[\"--flag\"]}]}.",
  settings_unsupported: "~/.cross-agent-relay/continue.json sets launch arguments for this session, but its provider continues it with its saved settings and takes none. Nothing was sent. Remove that rule, or use hold.",
  message_too_large: "The message is too long for this session's command line. Nothing was sent.",
  not_started: "The session could not be started, so it did not get the message.",
  hold_failed: "The message could not be stored for this session.",
};

function refused(cause, detail = details[cause]) {
  return { ok: false, cause, dispatch: "not_submitted", detail };
}

export const relayDir = profile => path.join(profile, ".cross-agent-relay");
const runsDir = profile => path.join(relayDir(profile), "continued");
export const runFile = (profile, run) => path.join(runsDir(profile), run + ".json");
export const lockDir = (profile, adapter, id) => path.join(runsDir(profile), "locks", digest(adapter + ":" + id));

// Launch arguments the machine's owner sets per provider and folder, such as
// the permissions an unattended session works with. They never come from a
// sender. The most specific folder wins.
export function launchArgs(profile, adapter, cwd) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(path.join(relayDir(profile), SETTINGS), "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const valid = exactKeys(config, ["rules"]) && Array.isArray(config.rules) && config.rules.every(rule =>
    exactKeys(rule, ["adapter", "under", "args"]) && matches(HOST, rule.adapter) && typeof rule.under === "string" &&
    path.isAbsolute(rule.under) && Array.isArray(rule.args) && rule.args.length <= 32 && rule.args.every(arg => inventoryText(arg, 1024)));
  if (!valid) throw new Error("invalid continue settings");
  const folder = normalizeCwd(cwd);
  const matching = config.rules.filter(rule => {
    const under = normalizeCwd(rule.under);
    return rule.adapter === adapter && (folder === under || folder.startsWith(under + "/"));
  });
  return matching.sort((a, b) => normalizeCwd(b.under).length - normalizeCwd(a.under).length)[0]?.args ?? [];
}

// The adapters that hold this exact saved session.
async function locate(adapters, id, options) {
  const found = [];
  for (const adapter of adapters) {
    const session = await adapter.closed.locate(id, options);
    if (session) found.push({ adapter, session });
  }
  return found;
}

// Starts the detached worker and waits only until it has started the session
// or refused to. The session itself can run far longer than any caller waits.
export function startWorker(job, { waitMs = START_WAIT_MS, launch = fork } = {}) {
  const worker = launch(fileURLToPath(new URL("./continue-worker.mjs", import.meta.url)), [], {
    detached: true, windowsHide: true, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
  return new Promise(resolve => {
    const finish = outcome => {
      clearTimeout(timer);
      if (worker.connected) worker.disconnect();
      worker.unref();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish("unknown"), waitMs);
    worker.once("error", () => finish("unknown"));
    worker.once("exit", () => finish("unknown"));
    worker.once("message", finish);
    worker.send(job, err => { if (err) finish("unknown"); });
  });
}

// Reaches one exact local session, open or closed. `open` submits to an open
// one through the ordinary route, with all its own checks and receipts.
export function createSessionSend({ adapters, open, reserve, settle, hostLabel = () => null, profile = os.homedir(), start = startWorker,
  closedOptions = {} }) {
  const capable = adapters.filter(adapter => adapter.closed);

  return async function sendToSession(selector, { ifClosed = "report", ...options } = {}) {
    const { id, adapter: kind, host } = selector;
    if (!IF_CLOSED.includes(ifClosed)) return refused("invalid_if_closed", "Choose report, hold or continue.");
    if (!matches(UUID, id)) return refused("invalid_selector", "Reaching a closed session needs its full session ID.");
    if (typeof options.message !== "string" || !options.message.trim()) return refused("invalid_send_fields", "A message is required.");
    const among = kind === undefined ? capable : capable.filter(adapter => adapter.kind === kind);
    if (!among.length) return refused("continue_unsupported");
    let found, local;
    try {
      local = hostLabel();
      found = await locate(among, id, closedOptions);
    } catch { return refused("inventory_unavailable", "Saved sessions could not be read. Nothing was sent."); }
    if (host !== undefined && host !== local) return refused("nonlocal_host", "A closed session can only be reached on its own machine. Run this there.");
    if (!found.length) return refused("session_not_found");
    if (found.length > 1) return refused("ambiguous", "More than one provider has this session ID. Name its adapter.");
    const [{ adapter, session }] = found;
    const binding = Object.freeze({ host: local, adapter: adapter.kind, id });
    const no = (cause, detail) => ({ ...refused(cause, detail), binding });
    if (session.refused) return no("target_not_addressable", session.refused);

    const presence = adapter.closed.presence(id, closedOptions);
    if (presence === "open") return open(selector, options);
    if (presence === "running") return no("continuation_running");
    if (presence !== "closed") return no("closed_unconfirmed");
    if (ifClosed === "report") return { ...no("session_closed"), closed: true };

    const { message, kind: purpose = "notice", conversation: given, inReplyTo, identity, origin, dryRun = false, onHandle } = options;
    const conversation = given ?? mintConversationId(identity?.id ?? null);
    const messageId = "m-" + randomUUID().replaceAll("-", "").slice(0, 8);
    const { text } = dataEnvelope(binding, { message, kind: purpose, conversation, messageId, inReplyTo, identity, origin,
      openedNew: purpose === "reply" && !given });
    const sent = { to: id, binding, conversation, messageId, closed: true };
    const limit = adapter.closed.maxEnvelopeChars ?? adapter.maxEnvelopeChars;
    if (limit && text.length > limit && (ifClosed === "continue" || adapter.closed.submit)) return no("message_too_large");

    if (ifClosed === "continue") {
      let args;
      try { args = launchArgs(profile, adapter.kind, session.cwd); } catch { return no("settings_invalid"); }
      if (adapter.closed.submit && args.length) return no("settings_unsupported");
      if (!session.cwd || !fs.statSync(session.cwd, { throwIfNoEntry: false })?.isDirectory()) return no("folder_unavailable");
      if (!adapter.closed.submit) {
        if (!adapter.closed.invocation({ id, cwd: session.cwd, text, args }, { ...closedOptions, profile })) return no("launcher_unavailable");
        if (dryRun) return { ok: true, ...sent, dispatch: "not_submitted", state: "eligible", detail: "The session is closed and can be continued." };
        const handle = RUN_PREFIX + randomUUID();
        await onHandle?.(handle);
        const outcome = await start({ run: handle.slice(RUN_PREFIX.length), adapter: adapter.kind, id, cwd: session.cwd, text, args, profile, messageId });
        if (outcome === "started") return { ok: true, ...sent, dispatch: "accepted", state: "continuing", handle,
          detail: "The session was closed. It is now working on the message without a window. Check its receipt for the end: relay ping --status " + handle };
        if (Object.hasOwn(details, outcome)) return no(outcome);
        return { ok: false, ...sent, cause: "unknown", dispatch: "unknown", handle,
          detail: "Relay could not confirm the start. Don't send it again before checking: relay ping --status " + handle };
      }
    }
    if (dryRun) return { ok: true, ...sent, dispatch: "not_submitted", state: "eligible",
      detail: `The session is closed and the message can be ${ifClosed === "hold" ? "held" : "delivered by continuing it"}.` };

    if (adapter.closed.submit) {
      const receipt = reserve({ onHandle });
      try { await receipt.reserve(binding, text); } catch { /* sent without a receipt */ }
      const state = await adapter.closed.submit(id, text, { ...closedOptions, resume: ifClosed === "continue" });
      const handle = receipt.handle ?? undefined;
      if (state === "unknown") return { ok: false, ...sent, cause: "unknown", dispatch: "unknown", handle,
        detail: "The submission outcome is unknown. Check the session or the receipt before sending again." };
      if (state === "resume_failed") return { ok: false, ...sent, cause: "resume_failed", dispatch: "accepted", state: "held", handle,
        detail: adapter.closed.resumeFailedDetail };
      if (state === "held") return { ok: true, ...sent, dispatch: "accepted", state: "held", handle,
        detail: "The session is closed. It gets the message when it is next opened or continued." };
      return settle({ ok: true, ...sent, dispatch: "accepted", state: "continuing", detail: "The session was closed. It is being continued without a window." }, handle);
    }

    const queue = adapter.submit ? adapter : heldQueueFor(adapter.kind, profile);
    const receipt = adapter.submit ? reserve({ onHandle }) : null;
    try { await receipt?.reserve(binding, text); } catch { /* held without a receipt */ }
    let stored = false;
    try { stored = (await queue.submit(binding, text)).ok === true; } catch { /* reported below */ }
    if (!stored) return { ok: false, ...sent, cause: "hold_failed", dispatch: "unknown", detail: details.hold_failed };
    return { ok: true, ...sent, dispatch: "accepted", state: "held", ...(receipt?.handle && { handle: receipt.handle }),
      detail: `The session is closed. The message waits until someone picks it up in that session: relay pickup --adapter ${adapter.kind} --id ${id}` };
  };
}

const heldQueueFor = (kind, profile) => createHeldQueue(heldDescriptor(kind), { profile });

// A continued session's receipt. Delivered means that the message was found in
// the session's own record. Finished means only that the program ended normally.
export function continuedStatus(handle, { profile = os.homedir(), alive = processAlive, bootTimeMs = Date.now() - os.uptime() * 1000 } = {}) {
  const run = typeof handle === "string" && handle.startsWith(RUN_PREFIX) ? handle.slice(RUN_PREFIX.length) : "";
  const answer = (state, detail, extra = {}) => ({ ok: state === "delivered", state, handle, kind: "send", ...extra, detail });
  if (!matches(UUID, run)) return answer("proof_unavailable", "Invalid receipt.");
  let record;
  try { record = JSON.parse(fs.readFileSync(runFile(profile, run), "utf8")); } catch {
    return answer("proof_unavailable", "This machine has no record of that run. Records are kept for 30 days. Check the session before sending again.");
  }
  const extra = { to: record.id, binding: { adapter: record.adapter, id: record.id }, startedAt: record.startedAt,
    ...(record.endedAt && { endedAt: record.endedAt, exitCode: record.exitCode }) };
  const overlap = record.opened ? " Its window was opened while it ran, so that window may not show this work, and the two may have split the session." : "";
  if (record.state === "finished" && record.exitCode === 0) return record.arrived
    ? answer("delivered", "The session took the message, worked without a window and finished." + overlap, extra)
    : { ...answer("finished", "The session's program ran on the message and ended normally. Relay could not confirm in the session itself that it arrived." + overlap, extra), ok: record.arrived === undefined };
  if (record.state === "finished") return answer("failed",  `The session ended with exit code ${record.exitCode}. It may have done part of the work, so check it before sending again.` +
      (record.errors ? " Its last error output: " + record.errors : "") + overlap, extra);
  if (alive(record.worker) && Date.parse(record.startedAt) < bootTimeMs) return answer("unknown", "Relay can't tell whether this run is still going: it began before this machine's last start, or the clock was corrected. Check the session before sending again.", extra);
  if (!alive(record.worker)) return answer("unknown", "The run was cut off before it reported its end. Check the session before sending again.", extra);
  return answer("pending", "The session is working on the message without a window.", extra);
}
