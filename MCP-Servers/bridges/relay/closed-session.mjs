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
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dataEnvelope } from "./bound-delivery.mjs";
import { digest, exactKeys, HOST, matches, UUID } from "./delivery-protocol.mjs";
import { createHeldQueue, heldDescriptor, withWriter } from "./held-queue.mjs";
import { openMinimized } from "./open-window.mjs";
import { preparePrivateFile } from "./private-file.mjs";
import { inventoryText, mintConversationId, normalizeCwd, processAlive } from "./relay-leaf.mjs";

export const IF_CLOSED = Object.freeze(["report", "hold", "continue"]);
export const RUN_PREFIX = "continued.";
const SETTINGS = "continue.json";
// Never read as a flag by the program it is passed to.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:\/@()[\]-]{0,127}$/;
const START_WAIT_MS = 30000;
// With the steps before it, less than the minute that some callers wait for an answer.
const WINDOW_WAIT_MS = 30000;
const MODEL_UNKNOWN = " Relay doesn't know the model it last used, so this machine's default applies. Name one with --model.";

const details = {
  session_not_found: "No saved session has this exact ID on this machine. Check the ID and the adapter.",
  session_closed: "The session is closed. Nothing was sent. Choose hold or continue to reach it.",
  closed_unconfirmed: "Relay could not confirm that this session's process is gone, so it did not continue it. Nothing was sent. If it was closed or finished a moment ago, try again in two minutes.",
  waiting: "This session waited for its messages in the last two minutes, or relay tried to open it, and either can still give it a turn, so relay did not continue it. Nothing was sent. Try again in two minutes.",
  continuation_running: "Relay is already continuing this session for an earlier message. Nothing was sent. Try again later.",
  folder_unavailable: "The folder this session worked in is missing or unknown, so it can't be continued. Nothing was sent.",
  continue_unsupported: "Relay has no way to continue a closed session of this kind. Nothing was sent.",
  launcher_unavailable: "The program for this session was not found on PATH. Nothing was sent.",
  settings_invalid: "~/.cross-agent-relay/continue.json can't be used, so nothing was continued or sent. Expected {\"rules\":[{\"adapter\":\"KEY\",\"under\":\"FOLDER\",\"args\":[\"--flag\"]}]}, where \"session\":\"ID\" can stand in place of \"under\", with \"until\":\"TIME\" if it ends.",
  settings_unsupported: "~/.cross-agent-relay/continue.json sets launch arguments for this session, but its provider continues it with its saved settings and takes none. Nothing was sent. Remove that rule, or use hold.",
  model_unsupported: "This session's provider continues it with the model and effort it was last used with, so relay can't set them. Nothing was sent. Leave them out.",
  permissions_not_kept: "This session worked with limited access, or its access is not recorded, and its provider would continue it with this machine's default access, which can be wider. Nothing was sent. Use hold, or open the session yourself.",
  invalid_model: "The model or effort is not a valid name. Nothing was sent.",
  message_too_large: "The message is too long for this session's command line. Nothing was sent.",
  not_started: "The session could not be started, so it did not get the message.",
  no_desktop: "This session is continued in a window, and relay runs here without a desktop to open one on. The message is stored and not sent again by itself.",
  window_not_opened: "The message is stored for the session, but its window could not be opened. Don't send it again.",
  hold_failed: "The message could not be stored for this session.",
};

function refused(cause, detail = details[cause]) {
  return { ok: false, cause, dispatch: "not_submitted", detail };
}

export const relayDir = profile => path.join(profile, ".cross-agent-relay");
const runsDir = profile => path.join(relayDir(profile), "continued");
export const runFile = (profile, run) => path.join(runsDir(profile), run + ".json");
export const lockDir = (profile, adapter, id) => path.join(runsDir(profile), "locks", digest(adapter + ":" + id));

// A run touches its record this often. A process ID alone can't show that the
// run is still going, because the system gives a dead worker's ID to others.
export const BEAT_MS = 20000;
const SILENT_MS = 6 * BEAT_MS;

// `pickup --wait` in a session touches this while it runs and once at its end.
// Its end gives the session a turn, even one whose window has closed, so a
// session is not continued until two minutes after the last touch.
const WAIT_QUIET_MS = 2 * 60 * 1000;
export const waitFile = (profile, adapter, id) => path.join(runsDir(profile), "waits", digest(adapter + ":" + id));
export function waitedLately(profile, adapter, id, now = Date.now()) {
  return touchedWithin(waitFile(profile, adapter, id), WAIT_QUIET_MS, now);
}

export async function markWait(profile, adapter, id) {
  const file = waitFile(profile, adapter, id);
  const touch = () => { const at = new Date(); fs.utimesSync(file, at, at); };
  try { touch(); } catch { await preparePrivateFile(file); touch(); }
  return touch;
}

// Whether a worker is continuing this session now. It holds this lock, and
// touches it, for the whole run.
export const heldLock = (profile, adapter, id) => path.join(lockDir(profile, adapter, id), ".writer");
export const continuing = (profile, adapter, id, now = Date.now()) => touchedWithin(heldLock(profile, adapter, id), SILENT_MS, now);

// A time in the future comes from a corrected clock and says nothing.
function touchedWithin(file, ms, now) {
  try { return Math.abs(now - fs.lstatSync(file).mtimeMs) < ms; } catch (err) { return err.code !== "ENOENT"; }
}

// Folder names differ by case only where the file system tells them apart.
const folderKey = dir => process.platform === "win32" ? normalizeCwd(dir) : path.resolve(dir).replace(/\/$/, "");

// Launch arguments the machine's owner sets per provider, for a folder or for
// one session, such as the permissions an unattended session works with. They
// never come from a sender. A session's own rule wins until its time is up, then
// the most specific folder.
export function launchArgs(profile, adapter, cwd, id, now = Date.now()) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(path.join(relayDir(profile), SETTINGS), "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  const valid = exactKeys(config, ["rules"]) && Array.isArray(config.rules) && config.rules.every(rule =>
    matches(HOST, rule?.adapter) && (Object.hasOwn(rule, "session")
      ? exactKeys(rule, ["adapter", "session", "args", ...(Object.hasOwn(rule, "until") ? ["until"] : [])]) && inventoryText(rule.session, 128) &&
        (!Object.hasOwn(rule, "until") || (typeof rule.until === "string" && Number.isFinite(Date.parse(rule.until))))
      : exactKeys(rule, ["adapter", "under", "args"]) && typeof rule.under === "string" && path.isAbsolute(rule.under)) &&
    Array.isArray(rule.args) && rule.args.length <= 32 && rule.args.every(arg => inventoryText(arg, 1024)));
  if (!valid) throw new Error("invalid continue settings");
  const own = config.rules.find(rule => rule.adapter === adapter && rule.session !== undefined && rule.session === id &&
    (rule.until === undefined || now < Date.parse(rule.until)));
  if (own) return own.args;
  const folder = folderKey(cwd ?? "");
  const matching = config.rules.filter(rule => {
    if (rule.session !== undefined) return false;
    const under = folderKey(rule.under);
    return rule.adapter === adapter && (folder === under || folder.startsWith(under + "/"));
  });
  return matching.sort((a, b) => folderKey(b.under).length - folderKey(a.under).length)[0]?.args ?? [];
}

// Continues a session in its own minimized window. The message waits in its
// queue and the window's first prompt says to fetch it. The lock is held until
// the window is seen open, and the mark keeps a second sender away from one
// that opens late.
async function continueInWindow({ adapter, id, text, binding, profile, planned, cwd, reserve, closedOptions, launch, pause, waitMs }) {
  let entered = false, stored = false;
  try {
    return await withWriter(lockDir(profile, adapter.kind, id), async () => {
      entered = true;
      const presence = adapter.closed.presence(id, closedOptions);
      if (presence !== "closed" || waitedLately(profile, adapter.kind, id)) return { refused: presence === "running" ? "continuation_running" : "closed_unconfirmed" };
      await markWait(profile, adapter.kind, id);
      // A wait left over from the closed window sees that its session was replaced, even if it slept through all of this.
      fs.writeFileSync(waitFile(profile, adapter.kind, id), randomUUID());
      const receipt = reserve();
      try { await receipt.reserve(binding, text); } catch { /* sent without a receipt */ }
      const handle = receipt.handle ?? undefined;
      let submitted;
      try { submitted = await adapter.submit(binding, text); } catch { /* reported by the caller */ }
      stored = submitted?.ok === true;
      // Nothing was stored and no window opens, so the next sender needn't wait.
      // A wait that still runs touches its record again within seconds.
      if (submitted?.ok === false && submitted.dispatch !== "unknown") fs.utimesSync(waitFile(profile, adapter.kind, id), 0, 0);
      if (!stored) return { state: "hold_failed", handle };
      const started = await launch({ ...planned, cwd });
      if (started === "no_desktop") return { state: started, handle };
      if (started === "not_started") return { state: "window_not_opened", handle };
      for (const end = Date.now() + waitMs; Date.now() < end; await pause(500)) {
        if (adapter.closed.presence(id, closedOptions) === "open") return { state: "open", handle };
      }
      return { state: "unseen", handle };
    }, { waitMs: 1000 });
  } catch { return stored ? { state: "unseen" } : { refused: !entered && fs.existsSync(heldLock(profile, adapter.kind, id)) ? "continuation_running" : "hold_failed" }; }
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
  closedOptions = {}, launch = openMinimized, pause = delay, windowWaitMs = WINDOW_WAIT_MS }) {
  const capable = adapters.filter(adapter => adapter.closed);

  return async function sendToSession(selector, { ifClosed = "report", model, effort, ...options } = {}) {
    const { id, adapter: kind, host } = selector;
    if (!IF_CLOSED.includes(ifClosed)) return refused("invalid_if_closed", "Choose report, hold or continue.");
    if (![model, effort].every(name => name === undefined || matches(MODEL_NAME, name))) return refused("invalid_model");
    if (!matches(UUID, id)) return refused("invalid_selector", "Reaching a closed session needs its full session ID.");
    if (typeof options.message !== "string" || !options.message.trim()) return refused("invalid_send_fields", "A message is required.");
    const among = kind === undefined ? capable : capable.filter(adapter => adapter.kind === kind);
    if (!among.length) return refused("continue_unsupported");
    let found = [], local, unreadable = false;
    try {
      local = hostLabel();
    } catch { return refused("inventory_unavailable", "This machine's name could not be read. Nothing was sent."); }
    try { found = await locate(among, id, closedOptions); } catch { unreadable = true; }
    if (host !== undefined && host !== local) return refused("nonlocal_host", "A closed session can only be reached on its own machine. Run this there.");
    if (!found.length) {
      // An open window may be one this machine can reach but not continue.
      const look = adapter => { try { return adapter.closed.presence(id, closedOptions); } catch { return "unknown"; } };
      const openIn = among.filter(adapter => look(adapter) === "open");
      if (openIn.length === 1) return open({ ...selector, adapter: openIn[0].kind }, options);
      if (unreadable) return refused("inventory_unavailable", "Saved sessions could not be read. Nothing was sent.");
      // Not found doesn't mean gone while the one provider asked can't tell.
      return refused(kind !== undefined && look(among[0]) !== "closed" ? "closed_unconfirmed" : "session_not_found");
    }
    if (found.length > 1) return refused("ambiguous", "More than one provider has this session ID. Name its adapter.");
    const [{ adapter, session }] = found;
    const binding = Object.freeze({ host: local, adapter: adapter.kind, id });
    const no = (cause, detail) => ({ ...refused(cause, detail), binding });
    if (session.refused) return no("target_not_addressable", session.refused);

    const presence = adapter.closed.presence(id, closedOptions);
    if (presence === "open") return open({ ...selector, adapter: adapter.kind }, options);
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
      if (waitedLately(profile, adapter.kind, id)) return no("closed_unconfirmed", details.waiting);
      // Continuing must never give a session more rights than it had.
      if (session.widened) return no("permissions_not_kept");
      let args;
      try { args = launchArgs(profile, adapter.kind, session.cwd, id); } catch { return no("settings_invalid"); }
      if (adapter.closed.submit && args.length) return no("settings_unsupported");
      if (adapter.closed.submit && (model || effort)) return no("model_unsupported");
      if (!session.cwd || !fs.statSync(session.cwd, { throwIfNoEntry: false })?.isDirectory()) return no("folder_unavailable");
      if (adapter.closed.window) {
        const planned = adapter.closed.window({ id, args, model, effort, prompt: windowPrompt(adapter.kind, id) }, closedOptions);
        if (planned.refused) return no(planned.refused);
        const uses = planned.model ?? null;
        const aboutModel = uses ? ` It runs on the model ${uses}.` : MODEL_UNKNOWN;
        if (dryRun) return { ok: true, ...sent, dispatch: "not_submitted", state: "eligible", model: uses, detail: "The session is closed and can be continued in a minimized window." + aboutModel };
        const fetchIt = " " + fetchLater(adapter.kind, id);
        const { refused: cause, state, handle } = await continueInWindow({ adapter, id, text, binding, profile, planned, cwd: session.cwd,
          reserve: () => reserve({ onHandle }), closedOptions, launch, pause, waitMs: windowWaitMs });
        if (cause) return no(cause);
        if (state === "open") return { ok: true, ...sent, dispatch: "accepted", state: "continuing", model: uses, handle,
          detail: "The session was closed. Its window is open again, minimized, and it was told to fetch the message." + aboutModel };
        if (state === "hold_failed") return { ok: false, ...sent, cause: state, dispatch: "unknown", handle, detail: details[state] };
        if (state !== "unseen") return { ok: false, ...sent, cause: state, dispatch: "accepted", state: "held", handle, detail: details[state] + fetchIt };
        return { ok: false, ...sent, cause: "unknown", dispatch: "unknown", handle,
          detail: "Relay started the session's window but didn't see it open. The message is stored for the session. Look at the session before sending again." + fetchIt };
      }
      if (!adapter.closed.submit) {
        const planned = adapter.closed.invocation({ id, cwd: session.cwd, text, args, model, effort }, { ...closedOptions, profile });
        if (!planned) return no("launcher_unavailable");
        const uses = planned.model ?? null;
        const aboutModel = uses ? ` It runs on the model ${uses}.` : MODEL_UNKNOWN;
        if (dryRun) return { ok: true, ...sent, dispatch: "not_submitted", state: "eligible", model: uses, detail: "The session is closed and can be continued." + aboutModel };
        const handle = RUN_PREFIX + randomUUID();
        await onHandle?.(handle);
        const outcome = await start({ run: handle.slice(RUN_PREFIX.length), adapter: adapter.kind, id, cwd: session.cwd, text, args, model: uses ?? undefined, effort, profile, messageId });
        if (outcome === "started") return { ok: true, ...sent, dispatch: "accepted", state: "continuing", model: uses, handle,
          detail: "The session was closed. It is now working on the message without a window." + aboutModel + " Check its receipt for the end: relay ping --status " + handle };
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
      detail: "The session is closed. " + fetchLater(adapter.kind, id) };
  };
}

// Single quotes: a double one inside an argument is read differently by each
// program on the way to the window.
const windowPrompt = (kind, id) => `A relay message is waiting for this session. Fetch it with: node '${fileURLToPath(new URL("./cli.mjs", import.meta.url))}' pickup --adapter ${kind} --id ${id}. Then do what it asks, within your own rules.`;

// Whoever empties the queue is recorded as having the message, so a sender must not.
const fetchLater = (kind, id) => `The message waits for the session itself. Don't send it again, and don't fetch it yourself, or the session never gets it. Once its window is open again, tell it to run: relay pickup --adapter ${kind} --id ${id}`;

// Emptying the queue of a closed session takes its messages away unread, and
// their receipts would say delivered. Only the session's own shell may. A
// session that can't be continued from here, such as a desktop conversation,
// can look closed while it works, so it isn't refused. An empty look is the
// answer itself: a second, emptying one could take a message that just arrived.
export async function foreignPickup({ id, adapter, caller, adapters, peek }) {
  if (caller?.provider === adapter && caller.id === id) return null;
  const closed = adapters.find(row => row.kind === adapter)?.closed;
  if (closed?.presence?.(id) !== "closed") return null;
  try { if (!await closed.locate(id)) return null; } catch { /* closed all the same */ }
  const waiting = await peek();
  if (!waiting.ok || !(waiting.messages.length || waiting.remaining)) return waiting;
  return { ok: false, cause: "session_closed", detail: "That session is closed, and its messages are only for the session itself. Nothing was taken. Use --peek to read them. To deliver them, open the session and tell it to run this command." };
}

const heldQueueFor = (kind, profile) => createHeldQueue(heldDescriptor(kind), { profile });

// A continued session's receipt. Delivered means that the message was found in
// the session's own record. Finished means only that the program ended normally.
export function continuedStatus(handle, { profile = os.homedir(), alive = processAlive, now = Date.now(), bootTimeMs = now - os.uptime() * 1000 } = {}) {
  const run = typeof handle === "string" && handle.startsWith(RUN_PREFIX) ? handle.slice(RUN_PREFIX.length) : "";
  const answer = (state, detail, extra = {}) => ({ ok: state === "delivered", state, handle, kind: "send", ...extra, detail });
  if (!matches(UUID, run)) return answer("proof_unavailable", "Invalid receipt.");
  let record, seen;
  try { record = JSON.parse(fs.readFileSync(runFile(profile, run), "utf8")); seen = fs.statSync(runFile(profile, run)).mtimeMs; } catch {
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
  if (now - seen > SILENT_MS) return answer("unknown", "The run has given no sign of life for two minutes. Its process may be gone, or this machine was asleep. Check again in a minute, and check the session before sending again.", extra);
  return answer("pending", "The session is working on the message without a window.", extra);
}
