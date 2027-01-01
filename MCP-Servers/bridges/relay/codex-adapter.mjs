import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matches, UUID } from "./delivery-protocol.mjs";
import { runProvider } from "./provider-process.mjs";
import { isHeld, formatDuration, GENERIC_SEND_CAUSES as SEND_CAUSES, isThreadId, normalizeCapabilities, reserveReceipt } from "./relay-leaf.mjs";
import { codexProof, defaultCodexHome, defaultOpenDb, locateCodexThread, readCodexPresence, readCodexTargets, resolveCodexReference, threadIsInStore } from "./codex-reader.mjs";

export const CODEX_META_KEY = "x-codex-turn-metadata";
const capabilities = normalizeCapabilities({ capabilities: {
  identify: true,
  metaKeys: [CODEX_META_KEY, "threadId"],
  processSignatures: {
    executables: ["codex"], label: "Codex",
    unlistedIdleNotice: {
      label: "Codex idle threads",
      warning: "Codex is running, but relay lists only Codex threads in the middle of a turn",
    },
  },
  enumerate: true,
  deliver: "native",
  nativeInventoryRow: true,
  nativeBoundSend: true,
  lateEligibilitySample: true,
  addressableRequiresName: false,
  fleetV1Inventory: true,
  remoteLegacySend: true,
  legacyReceivePolicyKey: "codex",
  remoteBoundEffect: true,
  watchGrant: true,
  pull: false,
  unverifiedMcpPull: false,
  defaultCliPickup: false,
  legacyHeldSubdir: null,
  proof: "transcript",
  readinessAuthRequired: true,
  packagedProviderBinary: "codex",
  designatedSmokeTarget: false,
  invalidBoundTargetDetail: "A bound Codex send requires its exact native thread ID.",
  unknownBoundOutcomeDetail: "The Codex queue submission outcome is unknown.",
  watchRefusalDetail: "Activate the watch from the intended Codex thread, using its shell or its relay_watch MCP tool.",
  defaultEnvelopeTransport: "codex-queue",
  envelopeTransports: { "codex-queue": Object.freeze({ via: "codex queue", ephemeralSenderNote: null }) },
} });

// The confirmation `codex queue` prints on success. Parsed for the message id,
// and its absence is treated as a failure even on exit 0 — see below for why
// that is necessary but nowhere near sufficient.
const QUEUE_CONFIRMATION = /Queued message ([0-9a-fA-F-]{36}) for thread/;

// npm's Windows shim is codex.cmd, which Node will not spawn without shell:true
// — and a shell would put the message body through cmd.exe quoting, corrupting
// exactly the multi-line prose this is for. The shim itself just runs
// `node <pkg>/bin/codex.js`, so that JS is spawned directly with an argv array
// and the message never meets a shell parser.
export function resolveCodexCommand({
  platform = process.platform,
  pathValue = process.env.PATH || "",
  execPath = process.execPath,
  existsSync = fs.existsSync,
} = {}) {
  const windows = platform === "win32";
  const paths = windows ? path.win32 : path.posix;
  const names = windows ? ["codex.cmd", "codex.exe", "codex"] : ["codex"];
  for (const dir of pathValue.split(paths.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      if (!existsSync(paths.join(dir, name))) continue;
      const js = paths.join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
      if (existsSync(js)) return { command: execPath, prefix: [js] };
      // A custom batch/sh wrapper may precede the npm install on PATH.
      // Keep looking rather than handing a script to shell-free Windows spawn.
      if (windows && name !== "codex.exe") continue;
      return { command: paths.join(dir, name), prefix: [] };
    }
  }
  return null;
}

export async function defaultRunQueue(threadId, text, {
  resolveCommand = resolveCodexCommand,
  run = runProvider,
  codexHome = defaultCodexHome(), resume = false,
} = {}) {
  const resolved = resolveCommand();
  if (!resolved) throw new Error("No shell-free Codex launcher found on PATH; use a native codex.exe or an npm launcher with adjacent node_modules/@openai/codex/bin/codex.js");
  // Windows environment keys are case-insensitive. Drop every spelling before
  // pinning the queue to the same store discovery and cursor capture used.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "CODEX_HOME"));
  env.CODEX_HOME = codexHome;
  return run(resolved.command, [...resolved.prefix, "queue", "--thread", threadId, "--message", text, ...(resume ? ["--resume"] : [])], { env });
}

// Undelivered messages waiting on a thread past the wake threshold. Returns
// null when there is no evidence of a stall — including when the queue store
// cannot be read at all.
//
// This guard FAILS OPEN by design. It exists to catch one proven failure, and a
// guard that failed closed would refuse all traffic on any install where the
// store is absent or unreadable — worse than the over-reporting it fixes. The
// rejected alternative, enumerating Codex processes, fails closed exactly that
// way: a filter that silently matches nothing makes relay refuse every send
// while Codex runs normally, which is what a mangled `tasklist /FI` did during
// this work.
//
// Threshold default 30s: three times the largest measured wake latency (9.3s),
// so ordinary in-flight traffic is never mistaken for a stall.
async function openQueueStore(file, openDb) {
  if (!fs.existsSync(file)) return null;
  try {
    return await openDb(file);
  } catch {
    return null;
  }
}

// A queue write may change size or mtime without changing the database.
// stat with bigint preserves Windows file IDs beyond JavaScript integer precision.
function queueFileIdentity(file) {
  try {
    const info = fs.statSync(file, { bigint: true });
    return [info.dev, info.ino, info.birthtimeNs].join("/");
  } catch (error) {
    return error.code;
  }
}

function readQueueBacklog(db, threadId, now, thresholdMs) {
  if (!db) return null;
  try {
    const row = db
      .prepare("select count(*) as n, min(created_at_ms) as oldest from queued_items where thread_id = ?")
      .get(threadId);
    if (!row || !row.n || !row.oldest) return null;
    const oldestMs = now - row.oldest;
    if (oldestMs < thresholdMs) return null;
    return { count: row.n, oldestMs };
  } catch {
    return null;
  }
}

export async function codexQueueBlock(id, {
  codexHome = defaultCodexHome(), openDb = defaultOpenDb, now, backlogThresholdMs = 30_000, checkBinding,
  platform = process.platform, isLockHeld = isHeld,
} = {}) {
  const file = path.join(codexHome, "queue_1.sqlite");
  const beforeOpen = checkBinding && queueFileIdentity(file);
  const db = await openQueueStore(file, openDb);
  let backlog;
  try {
    if (checkBinding) {
      const afterOpen = queueFileIdentity(file);
      const refusal = await checkBinding();
      if (refusal) return refusal;
      if (beforeOpen !== afterOpen || afterOpen !== queueFileIdentity(file)) return {
        cause: SEND_CAUSES.NOT_ADDRESSABLE,
        detail: "The queue database changed during recipient selection. Check the target again.",
      };
    }
    backlog = readQueueBacklog(db, id, now ?? Date.now(), backlogThresholdMs);
  } finally {
    db?.close?.();
  }
  if (backlog) return {
    cause: SEND_CAUSES.NOT_CONSUMING,
    detail: `that thread has ${backlog.count} undelivered message(s) pending, the oldest for ${formatDuration(backlog.oldestMs)}; ` +
      "it is not consuming its queue, so this would join the backlog rather than arrive",
  };
  const lock = path.join(codexHome, "thread-writer-locks", `${id}.lock`);
  try {
    if (platform === "win32" ? isLockHeld(lock) : fs.existsSync(lock)) return null;
  } catch (err) {
    return {
      cause: SEND_CAUSES.NOT_ADDRESSABLE,
      detail: `The Codex writer lock could not be tested (${err.code ?? "unknown error"}).`,
    };
  }
  return {
    cause: SEND_CAUSES.DISAPPEARED,
    detail: "that session ended between listing and sending; re-list to see what is live now",
  };
}

export async function runRemoteQueue(id, text, binary) {
  const windows = process.platform === "win32";
  const profile = os.homedir();
  const env = { HOME: profile, CODEX_HOME: path.join(profile, ".codex") };
  if (windows) Object.assign(env, { USERPROFILE: profile, SystemRoot: process.env.SystemRoot,
    PATH: path.join(process.env.SystemRoot, "System32") });
  const output = await runProvider(binary, ["queue", "--thread", id, "--message", text], {
    cwd: path.dirname(binary), env, maxBytes: 8192,
  });
  const receipt = /^Queued message ([a-f0-9-]{36}) for thread ([a-f0-9-]{36})\.?$/i.exec(output.stdout.trim());
  return output.code === 0 && receipt && matches(UUID, receipt[1]) && receipt[2] === id ? "queued" : "unknown";
}

async function deliverLegacy(ctx) {
  const { options, binding, target, now, message, origin, originTarget, identity, fail, dryRun, kind,
    conversation, messageId, inReplyTo, openedNew } = ctx;
  const { to, re, codexHome = defaultCodexHome(), openDb = defaultOpenDb,
    runQueue = defaultRunQueue, backlogThresholdMs = 30_000 } = options;
  if (!target.addressable) {
    return fail(SEND_CAUSES.NOT_ADDRESSABLE, target.reason || "target is not addressable", target.kind);
  }

  // Resolved before anything is sent. A dangling reference is worse than none:
  // it asserts a shared referent that does not exist, and the recipient cannot
  // tell which. Silently dropping it would turn a threaded reply back into the
  // context-free interruption threading exists to prevent.
  let reference = null;
  if (re) {
    const resolved = await resolveCodexReference(target.id, re, { codexHome, openDb });
    if (!resolved.ok) {
      return fail(SEND_CAUSES.REFERENCE_UNRESOLVED, "The referenced turn could not be resolved.", target.kind);
    }
    reference = resolved;
  }

  // Even a live writer may have stopped draining its queue.
  const blocked = await codexQueueBlock(target.id, { codexHome, openDb, now, backlogThresholdMs });
  if (blocked) return fail(blocked.cause, blocked.detail, target.kind);

  // Open the queue first. Its asynchronous preparation can outlive the
  // recipient's eligibility. Sample queue age and writer lock after the survey.
  async function checkQueueRecipient() {
    const block = await codexQueueBlock(target.id, {
      codexHome, openDb, now: options.now, backlogThresholdMs, checkBinding: async () => {
        const current = await readCodexTargets(codexHome, options.now ?? Date.now(), openDb, options.registeredThreadsFile);
        const eligible = current.targets.find(row => row.id === target.id);
        if (!eligible?.addressable) return {
          cause: eligible ? SEND_CAUSES.NOT_ADDRESSABLE : SEND_CAUSES.DISAPPEARED,
          detail: eligible?.reason || "The selected Codex writer is no longer present.",
        };
        return options.checkLocalBinding?.(target);
      },
    });
    return block && fail(block.cause, block.detail, target.kind, "not_submitted");
  }

  if (dryRun) {
    if (options.checkLocalBinding) {
      const refusal = await checkQueueRecipient();
      if (refusal) return refusal;
    }
    return { ok: true, to, target, queuedId: null, conversation, messageId, detail: `would queue into ${target.id}` };
  }

  // Stamped, not raw. A queued message lands as an ordinary userMessage and the
  // recipient has no native way to tell it from something a human typed.
  //
  // Built OUTSIDE the try below on purpose: that catch exists to report a failed
  // spawn, and wrapping this in it once turned a ReferenceError in relay's own
  // code into a reported "codex queue could not be invoked", which would have
  // sent someone debugging the transport for a bug in the caller.
  const stamped = ctx.buildEnvelope({
    message,
    origin,
    originTarget,
    identity,
    reference,
    transport: capabilities.defaultEnvelopeTransport,
    kind,
    conversation,
    messageId,
    inReplyTo,
    openedNew,
    recipient: target.id,
  }).text;

  let outcome;
  try {
    if (options.beforeSubmit) await options.beforeSubmit(target, stamped);
    if (options.checkLocalBinding || options.beforeSubmit) {
      const refusal = await checkQueueRecipient();
      if (refusal) return refusal;
    }
    await reserveReceipt(options.onReceipt, target, stamped);
    ctx.markSubmitted();
    outcome = await runQueue(target.id, stamped, { codexHome });
  } catch {
    return fail(SEND_CAUSES.QUEUE_FAILED, "The Codex queue invocation failed.", target.kind);
  }

  if (outcome.code !== 0) {
    return fail(SEND_CAUSES.QUEUE_FAILED, "The Codex queue exited without confirming submission.", target.kind);
  }

  const confirmation = binding
    ? /^Queued message ([a-f0-9-]{36}) for thread ([a-f0-9-]{36})\.?$/i.exec((outcome.stdout || "").trim())
    : QUEUE_CONFIRMATION.exec(outcome.stdout || "");
  if (!confirmation || (binding && (!isThreadId(confirmation[1]) || confirmation[2] !== binding.id))) {
    return fail(
      SEND_CAUSES.QUEUE_FAILED,
      "codex queue exited 0 but printed no confirmation line; treating as not queued",
      target.kind,
    );
  }

  // "queued", never "delivered": the queue confirms an enqueue, and nothing in
  // this unit can observe whether the peer took it up.
  return {
    ok: true,
    to,
    target,
    queuedId: confirmation[1],
    conversation,
    messageId,
    detail: `queued into ${target.id} as ${confirmation[1]}`,
  };
}

// Codex keeps a queue for closed threads too, so a held message is simply
// queued. --resume then loads the thread in the local Codex daemon, with the
// folder, model and approval policy the thread was saved with, but with this
// machine's default sandbox; locateCodexThread marks a thread that would widen. A failed resume is
// only a warning beside exit 0 (Codex CLI 0.180.0), and leaves the message queued.
const RESUME_FAILED = /message was queued, but could not resume/i;
async function submitClosed(id, text, { resume, runQueue = defaultRunQueue, codexHome = defaultCodexHome() } = {}) {
  let outcome;
  try { outcome = await runQueue(id, text, { codexHome, resume }); } catch { return "unknown"; }
  const receipt = QUEUE_CONFIRMATION.exec(outcome.stdout || "");
  if (outcome.code !== 0 || !receipt) return "unknown";
  if (!resume) return "held";
  return RESUME_FAILED.test(outcome.stderr || "") ? "resume_failed" : "resumed";
}

const closed = Object.freeze({
  locate: locateCodexThread,
  presence: readCodexPresence,
  callerEnv: /^CODEX_(THREAD|SESSION)_ID$/i,
  submit: submitClosed,
  resumeFailedDetail: "Codex stored the message but could not continue the thread. Start its local daemon with: codex app-server daemon start. The message runs when the thread is next opened or continued, so don't send it again.",
});

export function createCodexAdapter() {
  return Object.freeze({
    kind: "codex",
    capabilities,
    proof: codexProof,
    closed,
    // Worst-case Windows argument quoting plus image path and fixed arguments.
    maxEnvelopeChars: Math.floor((32767 - 1024) / 2),
    remoteRoute({ available, check, reference, run, capture, verify }) {
      return {
        legacyV2Ping: true,
        requireLateEligibility: capabilities.lateEligibilitySample,
        maxEnvelopeChars: this.maxEnvelopeChars,
        reference,
        proof: { validateId: codexProof.validateId, capture: binding => capture({ kind: this.kind, id: binding.id }), verify },
        preflight(binding) {
          if (!codexProof.validateId(binding.id)) return "unaddressable";
          try { available(); } catch { return "provider_unavailable"; }
          return null;
        },
        async readiness(binding, selection) {
          let refusal = "unresolved";
          const blocked = await check(binding.id, { checkBinding: async () => { refusal = await selection(); return refusal; } });
          return refusal ?? (blocked ? "unaddressable" : null);
        },
        submit: async (binding, text) => await run(binding.id, text) === "queued",
      };
    },
    checkQueueBlock: codexQueueBlock,
    runRemoteQueue,
    resolveReference: resolveCodexReference,
    wasRecentlyPresent(id, { codexHome = defaultCodexHome(), openDb = defaultOpenDb }) {
      return isThreadId(id) && threadIsInStore(codexHome, id, openDb);
    },
    identify(env) {
      const id = env.CODEX_THREAD_ID;
      const alias = env.CODEX_SESSION_ID;
      return id && alias && id !== alias ? { conflict: true } : { id: id || alias };
    },
    requestOrigin(meta, watch) {
      const value = meta[CODEX_META_KEY];
      const turn = value && typeof value === "object" && !Array.isArray(value) ? value : null;
      const id = (typeof turn?.thread_id === "string" && turn.thread_id) ||
        (typeof meta.threadId === "string" && meta.threadId);
      if (!id || (watch && (turn?.thread_id !== id || (meta.threadId !== undefined && meta.threadId !== id)))) return null;
      return { id, host: turn ?? {} };
    },
    isWatchTargetEligible(target) {
      return target.addressable === true && target.pid === null && target.startedAt === null;
    },
    async checkAuth({ resolve, run, auth }) {
      const launcher = resolve ? resolve(this.kind) : resolveCodexCommand();
      if (!launcher?.command) return auth("unavailable");
      const out = await run(launcher, ["login", "status"]);
      const text = [out.stdout, out.stderr].join("\n");
      if (/^not logged in\b/im.test(text)) return auth("signed_out");
      return auth(out.code === 0 && /^logged in\b/im.test(text) ? "signed_in" : "check_failed");
    },
    deliverLegacy,
    enumerate({ codexHome = defaultCodexHome(), now, openDb = defaultOpenDb, registeredThreadsFile, ...options }) {
      return readCodexTargets(codexHome, now, openDb, registeredThreadsFile, options);
    },
  });
}

export { resolveCodexReference } from "./codex-reader.mjs";
