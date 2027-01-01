import { randomUUID } from "node:crypto";
import { buildHostMetadata, newHostKeys } from "./host-meta.mjs";
import { appendPrivateFile, SpoolError } from "./private-file.mjs";
import {
  buildRelayEnvelopeWithVia, defaultSpoolPath, formatDuration, GENERIC_SEND_CAUSES,
  hasLocalDeliveryRoute, inventoryText, isThreadId, mintConversationId, sharesWorkspace,
} from "./relay-leaf.mjs";
import { exactKeys, matches, HOST, UUID } from "./delivery-protocol.mjs";
import { builtinAdapter, builtinAdapters } from "./builtin-adapters.mjs";

export { appendPrivateFile, preparePrivateFile, writeNewPrivateFile, SpoolError } from "./private-file.mjs";
export {
  normalizeCwd, sharesWorkspace, stripExtendedPrefix, mintConversationId, parseConversationId,
  conversationVerdict, RELAY_META_PREFIX, buildMetaLine, parseMetaFromMessage, defaultSpoolPath, hasLocalDeliveryRoute,
} from "./relay-leaf.mjs";
export * from "./builtin-adapters.mjs";

// Keep the historical listing and ambiguity order independent of dispatch priority.
const builtinInventory = [...builtinAdapters].sort((a, b) =>
  Number(a.capabilities.lateEligibilitySample) - Number(b.capabilities.lateEligibilitySample));
const native = builtinAdapters.find(adapter => adapter.capabilities.nativeBoundSend);
export const SEND_CAUSES = {
  ...GENERIC_SEND_CAUSES,
  WRONG_KIND: builtinAdapters.find(a => a.capabilities.legacyRefusalCause).capabilities.legacyRefusalCause,
};

export function buildRelayEnvelope({ transport, ...fields } = {}) {
  const owner = builtinAdapters.find(adapter => Object.hasOwn(adapter.capabilities.envelopeTransports, transport));
  const { envelopeTransports, defaultEnvelopeTransport } = (owner ?? native).capabilities;
  return buildRelayEnvelopeWithVia({ ...fields, ...envelopeTransports[owner ? transport : defaultEnvelopeTransport] });
}

// Resolve a claimed origin against live discovery, so the header can say
// whether it corresponds to anything real. Never throws: an unresolvable origin
// is information, not an error.
function resolveOrigin(origin, targets) {
  if (!origin) return null;
  return targets.find((t) => t.id === origin || (t.name && t.name === origin)) || null;
}

async function appendPrivateSpool(file, block) {
  return appendPrivateFile(file, block);
}

async function spool(spoolPath, entry) {
  let location = "the configured spool file";
  const uncertain = () => ({
    spoolState: "uncertain", spoolReason: "uncertain", spooled: null,
    spoolError: `Relay could not confirm the recovery write. A partial or complete copy may exist in ${location}.`,
  });
  try {
    if (spoolPath === process.env.RELAY_SPOOL) location = "the file named by RELAY_SPOOL";
    else if (spoolPath === defaultSpoolPath()) location = "~/.cross-agent-relay/recovery/spool.log";
    const block = [
      `--- ${new Date(entry.now).toISOString()}`,
      `target: ${entry.to}${entry.kind ? ` (${entry.kind})` : ""}`,
      `cause:  ${entry.cause}`,
      `detail: ${entry.detail}`,
      "message:",
      entry.message,
      "",
      "",
    ].join("\n");
    const spoolState = await appendPrivateSpool(spoolPath, block);
    if (spoolState === "uncertain") return uncertain();
    return { spoolState, spooled: location, spoolError: null };
  } catch (error) {
    const spoolReason = error instanceof SpoolError ? error.reason : "write_failed";
    if (spoolReason === "uncertain") return uncertain();
    return { spoolState: "unavailable", spoolReason, unsavedMessage: entry.message, spooled: null,
      spoolError: "Private recovery storage is unavailable. Relay did not save a recoverable copy of this message." };
  }
}

export async function sendMessage(options = {}, { binding, buildEnvelope = buildRelayEnvelope } = {}) {
  const {
    to,
    message,
    dryRun = false,
    // Bounding runaway exchanges (4.7). The conversation is what a loop
    // ping-pongs within; with none supplied only the machine-wide hourly cap
    // applies, which is the backstop rather than the primary bound.
    conversation: conversationIn = null,
    kind = "notice",
    inReplyTo = null,
    now = Date.now(),
    spoolPath = process.env.RELAY_SPOOL || defaultSpoolPath(),
    origin,
    // Authenticated caller identity, resolved per call by the calling face from
    // whichever host channel is available. Never accepted from a tool argument.
    identity = null,
  } = options;

  let submissionStarted = false;
  const fail = async (cause, detail, kind, dispatch) => {
    if (binding) {
      if (submissionStarted) return { ok: false, cause: "unknown", detail: native.capabilities.unknownBoundOutcomeDetail, to, dispatch: "unknown" };
      return { ok: false, cause, detail: cause === SEND_CAUSES.QUEUE_FAILED ? "Could not prepare the exact local delivery." : detail,
        to, dispatch: "not_submitted" };
    }
    const result = { ok: false, cause, detail, to, ...(dispatch && { dispatch }) };
    if (dryRun || options.beforeSubmit) return result;
    return { ...result, ...await spool(spoolPath, { now, to, kind, cause, detail, message }) };
  };

  if (binding && (binding.adapter !== native.kind || binding.id !== to || !isThreadId(to))) {
    return fail("invalid_target", native.capabilities.invalidBoundTargetDetail);
  }
  // Discovery is run here rather than accepting a listing from the caller: a
  // listing that is seconds old is already stale on both sides.
  const { targets } = binding ? await native.enumerate({ ...options, now })
    : await discoverTargets({ ...options, now, scope: "all" });
  const exact = targets.filter((t) => t.id === to && (!binding || t.kind === binding.adapter));
  const matches = exact.length || binding || options.exactId ? exact : targets.filter((t) => t.name === to);
  if (matches.length > 1) return fail(SEND_CAUSES.NOT_ADDRESSABLE, "ambiguous session address");
  const target = matches[0];
  // Resolved against the same live listing, so the header can tell the
  // recipient whether the claimed sender corresponds to anything reachable.
  const originTarget = resolveOrigin(identity?.id || origin, targets);

  // Minted here so both transports and the dry-run path see the same ids
  // rather than each deriving their own.
  const conversation = conversationIn || mintConversationId(identity?.id ?? null);
  const messageId = `m-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
  // A reply naming no conversation would otherwise silently start a new thread
  // while claiming to continue an old one. Said out loud instead.
  const openedNew = kind === "reply" && !conversationIn;

  if (!target) {
    if (await native.wasRecentlyPresent(to, options)) {
      return fail(
        SEND_CAUSES.DISAPPEARED,
        "that session has ended since it was listed; re-list to see what is live now",
        native.kind,
      );
    }
    return fail(SEND_CAUSES.NOT_FOUND, `no live agent session is named "${to}"`);
  }

  async function checkLocalBinding() {
    if (!options.checkLocalBinding) return null;
    const refusal = await options.checkLocalBinding(target);
    return refusal && fail(refusal.cause, refusal.detail, target.kind, "not_submitted");
  }
  if (options.checkLocalBinding) {
    const refusal = await checkLocalBinding();
    if (refusal) return refusal;
  }

  // Host metadata is passed through by name, so drift is invisible without
  // something watching for it. Recorded once per new key to the spool, which is
  // human-readable and never agent-drained. Never blocks a send: an unfamiliar
  // field is a thing to look at, not a reason to refuse.
  const freshKeys = dryRun || binding || options.beforeSubmit ? [] : newHostKeys(buildHostMetadata(identity?.host).kept);
  if (freshKeys.length > 0) {
    await spool(spoolPath, {
      now,
      to,
      kind: target.kind,
      cause: "host_metadata_drift",
      detail:
        `host turn metadata carried keys not seen before: ${freshKeys.join(", ")}. ` +
        "Passed through as usual; review whether any should be on the deny-list.",
      message: "",
    });
  }

  const adapter = builtinAdapter(target.kind);
  if (!adapter?.deliverLegacy) {
    return fail(SEND_CAUSES.NO_TRANSPORT, `no transport for a "${target.kind}" target`, target.kind);
  }
  return adapter.deliverLegacy({
    options, binding, target, message, origin, originTarget, identity, fail, dryRun, now, kind,
    conversation, messageId, inReplyTo, openedNew, checkLocalBinding, buildEnvelope,
    markSubmitted() { submissionStarted = true; },
  });
}

// Explicit turn references are read only from the selected session.
async function resolveTargetForRead(options) {
  const { to } = options;
  const { targets } = await discoverTargets({ ...options, scope: "all" });
  const exact = targets.filter(t => t.id === to);
  const matches = exact.length ? exact : targets.filter(t => t.name === to);
  if (matches.length > 1) return { error: { ok: false, detail: "ambiguous reference target" } };
  const target = matches[0];
  if (!target) {
    return { error: { ok: false, cause: SEND_CAUSES.NOT_FOUND, detail: `no live agent session is named "${to}"` } };
  }
  return { target };
}

export async function resolveReference(options = {}) {
  const { re } = options;
  const { target, error } = await resolveTargetForRead(options);
  if (error) return { ok: false, detail: error.detail };
  if (!re || typeof re !== "string" || re.length > 128) return { ok: false, detail: "invalid turn reference" };
  const adapter = builtinAdapter(target.kind);
  return adapter.resolveReference(target.id, re, options, target);
}

// ── CLI argument parsing ──
//
// Unit 1 knows one command. Unknown commands and flags are refused rather than
// ignored: a mistyped --scope that silently fell back to the caller's own
// workspace would report an empty machine and look like a broken relay.
const COMMANDS = new Set(["list", "resolve", "send", "ping", "doctor", "run", "watch", "pickup", "collect"]);
const VALUE_FLAGS = new Set(["--scope", "--cwd", "--message", "--from", "--re", "--conversation", "--kind", "--in-reply-to", "--if-closed", "--model", "--effort"]);
const BOOLEAN_FLAGS = new Set(["--json", "--dry-run", "--via-delegate"]);

function readSelectorOption(token, args, selector) {
  const separator = token.indexOf("=");
  const flag = separator < 0 ? token : token.slice(0, separator);
  if (!["--id", "--adapter", "--host"].includes(flag)) return false;
  const key = flag.slice(2);
  if (Object.hasOwn(selector, key)) throw new Error(`duplicate option ${flag}`);
  if (separator < 0 && (!args[0] || args[0].startsWith("--"))) {
    throw new Error(`${flag} needs a value. For a literal beginning with -- use ${flag}=VALUE.`);
  }
  const value = separator < 0 ? args.shift() : token.slice(separator + 1);
  if (!value) throw new Error(`${flag} needs a value`);
  selector[key] = value;
  return true;
}

function parseResolveArgs(args) {
  const selector = {};
  let json = false;
  while (args.length) {
    const token = args.shift();
    if (token === "--json") {
      if (json) throw new Error("duplicate resolve option --json");
      json = true;
      continue;
    }
    if (!readSelectorOption(token, args, selector)) {
      throw new Error("unknown resolve option. See relay resolve --help.");
    }
  }
  if (!Object.hasOwn(selector, "id")) throw new Error("Use relay resolve --id LITERAL. See relay resolve --help.");
  return { command: "resolve", selector, json };
}

function parsePickupArgs(args) {
  const selector = {};
  let json = false;
  let peek = false;
  let wait = false;
  while (args.length) {
    const token = args.shift();
    if (token === "--json") {
      if (json) throw new Error("duplicate pickup option --json");
      json = true;
      continue;
    }
    if (token === "--peek") {
      if (peek) throw new Error("duplicate pickup option --peek");
      peek = true;
      continue;
    }
    if (token === "--wait") {
      if (wait) throw new Error("duplicate pickup option --wait");
      wait = true;
      continue;
    }
    if (!readSelectorOption(token, args, selector) || Object.hasOwn(selector, "host")) {
      throw new Error("unknown pickup option. See relay pickup --help.");
    }
  }
  if (peek && wait) throw new Error("Use --peek or --wait, not both.");
  return { command: "pickup", id: selector.id, adapter: selector.adapter, peek, json, ...(wait && { wait }) };
}

function parseCollectArgs(args) {
  let host;
  let watch = false;
  let interval = 60;
  let json = false;
  let serveFor;
  let ack;
  let ackFor;
  let digest;
  while (args.length) {
    const token = args.shift();
    if (token === "--json") { json = true; continue; }
    if (token === "--watch") { watch = true; continue; }
    if (token === "--host" && args[0] && !args[0].startsWith("--")) { host = args.shift(); continue; }
    if (token === "--interval" && args[0] && !args[0].startsWith("--")) {
      const n = Number(args.shift());
      if (!Number.isInteger(n) || n < 5 || n > 3600) throw new Error("--interval must be an integer between 5 and 3600 seconds");
      interval = n;
      continue;
    }
    if (token === "--serve-for" && args[0] && !args[0].startsWith("--")) { serveFor = args.shift(); continue; }
    if (token === "--ack" && args[0] && !args[0].startsWith("--")) { ack = args.shift(); continue; }
    if (token === "--for" && args[0] && !args[0].startsWith("--")) { ackFor = args.shift(); continue; }
    if (token === "--digest" && args[0] && !args[0].startsWith("--")) { digest = args.shift(); continue; }
    throw new Error("unknown collect option. See relay collect --help.");
  }
  return { command: "collect", host, watch, interval, json, serveFor, ack, ackFor, digest };
}

export function parseArgs(argv = []) {
  const args = [...argv];
  let command = "list";
  if (args.length && !args[0].startsWith("--")) {
    command = args.shift();
    if (!COMMANDS.has(command)) {
      throw new Error(`unknown command "${command}"; this build knows: ${[...COMMANDS].join(", ")}`);
    }
  }

  if (command === "resolve") return parseResolveArgs(args);
  if (command === "pickup") return parsePickupArgs(args);
  if (command === "collect") return parseCollectArgs(args);
  if (command === "run") {
    if (args.shift() !== "--" || !args[0]) throw new Error("Use relay run -- <executable> [args...].");
    return { command, argv: args };
  }
  if (command === "watch") {
    const [flag, to, condition] = args;
    if (args.length !== 3 || flag !== "--notify" || !matches(UUID, to) || !matches(UUID, condition)) {
      throw new Error("Use relay watch --notify <raw-id> <condition-id>.");
    }
    return { command, to, condition };
  }
  const options = { command, scope: "cwd", cwd: undefined, json: false, dryRun: false, viaDelegate: false, kind: "notice" };

  const delivery = command === "send" || command === "ping";
  const selector = {};
  const flags = new Set();
  let repeatedFlag;
  if (delivery && args[0] && !args[0].startsWith("--")) options.to = args.shift();
  while (args.length) {
    const flag = args.shift();
    if (delivery && readSelectorOption(flag, args, selector)) continue;
    if (flags.has(flag)) repeatedFlag = flag;
    flags.add(flag);
    if (command === "doctor") {
      if (flag === "--json") options.json = true;
      else if (flag === "--all-hosts") options.allHosts = true;
      else if (flag === "--probe-target" && !options.probeTarget && args[0] && !args[0].startsWith("--")) options.probeTarget = args.shift();
      else throw new Error(flag.startsWith("--") ? "invalid doctor option"
        : "doctor takes no machine name; use relay doctor --all-hosts to check every machine");
      continue;
    }
    if (flag === "--status" && command === "ping" && !options.statusHandle && args[0] && !args[0].startsWith("--")) {
      options.statusHandle = args.shift();
      continue;
    }
    if (flag === "--request-id" && delivery && !options.requestId && args[0] && !args[0].startsWith("--")) {
      options.requestId = args.shift();
      continue;
    }
    if (flag === "--all-hosts" && (command === "ping" || command === "list")) {
      options.allHosts = true;
      continue;
    }
    if (command === "ping" && flag !== "--json" && flag !== "--via-delegate") {
      throw new Error("invalid ping option");
    }
    if (BOOLEAN_FLAGS.has(flag)) {
      if (flag === "--json") options.json = true;
      else if (flag === "--via-delegate") options.viaDelegate = true;
      else options.dryRun = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new Error(`unknown flag "${flag}"`);
    if (!args.length || args[0].startsWith("--")) throw new Error(`${flag} needs a value`);
    const value = args.shift();
    if (flag === "--scope") {
      if (value !== "cwd" && value !== "all") throw new Error(`scope must be "cwd" or "all", got "${value}"`);
      options.scope = value;
      options.explicitScope = value;
    } else if (flag === "--message") {
      options.message = value;
    } else if (flag === "--re") {
      options.re = value;
    } else if (flag === "--conversation") {
      options.conversation = value;
    } else if (flag === "--in-reply-to") {
      options.inReplyTo = value;
    } else if (flag === "--kind") {
      // Refused here, where the caller can still fix it. A recipient handed a
      // kind it does not recognise can neither act on it nor ask about it.
      if (!["request", "reply", "notice"].includes(value)) {
        throw new Error(`kind must be "request", "reply" or "notice", got "${value}"`);
      }
      options.kind = value;
    } else if (flag === "--model" || flag === "--effort") {
      if (command !== "send") throw new Error(`${flag} is an option of send`);
      options[flag.slice(2)] = value;
    } else if (flag === "--if-closed") {
      if (!["report", "hold", "continue"].includes(value)) throw new Error(`--if-closed must be "report", "hold" or "continue", got "${value}"`);
      if (command !== "send") throw new Error("--if-closed is an option of send");
      options.ifClosed = value;
    } else if (flag === "--from") {
      // A claim, not a fact: relay cannot authenticate its caller, and the
      // delegate destroys transport identity anyway. Stamped as unverified.
      options.from = value;
    } else {
      options.cwd = value;
    }
  }
  if (Object.keys(selector).length) {
    if (!selector.id) throw new Error("--adapter and --host require --id LITERAL");
    if (options.to || options.allHosts || options.statusHandle || (options.requestId && !selector.host) || options.explicitScope || options.cwd !== undefined) {
      throw new Error("Use --id for one exact target. A request ID with --id requires an enrolled remote --host.");
    }
    if (!inventoryText(selector.id, 256) || (selector.host !== undefined && !matches(HOST, selector.host)) ||
        (selector.adapter !== undefined && !matches(HOST, selector.adapter))) throw new Error("invalid local selector");
    if (repeatedFlag) throw new Error(`duplicate option ${repeatedFlag}`);
    options.selector = selector;
  }
  if (options.ifClosed && !options.selector) throw new Error("--if-closed needs the exact session: use --id LITERAL");
  if ((options.model !== undefined || options.effort !== undefined) && options.ifClosed !== "continue") throw new Error("--model and --effort go with --if-closed continue");
  if (options.ifClosed && options.re) throw new Error("--re can't be combined with --if-closed");
  if (command === "send" && !options.to && !options.selector) throw new Error("send needs a target. See relay send --help.");
  if (command === "ping" && ([options.allHosts, options.statusHandle, options.to, options.selector].filter(Boolean).length !== 1 ||
      options.requestId && !options.selector ||
      options.viaDelegate && !options.to && !options.selector)) {
    throw new Error("ping requires one target, --id LITERAL, --all-hosts or --status <handle>");
  }
  if (command === "doctor" && options.allHosts && options.probeTarget) throw new Error("a live doctor probe is local");
  return options;
}

// ── Rendering ──

export function formatTargets({ targets = [], warnings = [], inventory = [], complete } = {}) {
  const lines = [];
  const incomplete = inventory.filter(entry => !entry.complete).map(entry => entry.kind);
  if (incomplete.length) lines.push(`incomplete local inventory: ${incomplete.join(", ")}`);
  if (complete === false && !inventory.length) {
    lines.push("local inventory unavailable");
  } else if (!targets.length) {
    lines.push(incomplete.length ? "no sessions found in the available inventory" : "no agent sessions in scope");
  }
  for (const t of targets) {
    const state = t.status === "idle" && t.idleFor !== null ? `idle ${formatDuration(t.idleFor)}` : t.status;
    const bits = [`${t.name || t.id}`, `[${t.kind}]`, state];
    if (t.title) bits.push(`"${t.title}"`);
    if (t.turns !== null && t.turns !== undefined) bits.push(`${t.turns} turns`);
    if (t.cwd) bits.push(t.cwd);
    lines.push(bits.join("  "));
    // An unaddressable target is listed precisely so the caller learns why here
    // rather than as a delivery error later.
    if (t.addressable === null) lines.push(`    ${t.reason}`);
    else if (!t.addressable) lines.push(`    not addressable: ${t.reason || "reason unknown"}`);
  }
  // Warnings are part of the answer, not a side channel: a list read with the
  // thread store missing is a different answer from a complete one.
  for (const w of warnings) lines.push(`warning: ${w}`);
  return lines.join("\n");
}

// Route availability comes from the installed adapter, never from a row's
// self-reported fields. Listing does not run delivery or readiness operations.
function projectLocalInventory(kind, result, hasRoute) {
  if (!Array.isArray(result?.targets) || typeof result.complete !== "boolean" ||
      (result.warnings !== undefined && (!Array.isArray(result.warnings) ||
        !result.warnings.every(warning => inventoryText(warning, 1024))))) {
    throw new Error("invalid inventory result");
  }
  const warnings = (result.warnings ?? []).map(warning => `${kind}: ${warning}`);
  const targets = [];
  let complete = result.complete;
  for (const row of result.targets) {
    if (!inventoryText(row?.id, 256)) {
      complete = false;
      continue;
    }
    targets.push({
      kind, id: row.id, name: null, cwd: inventoryText(row.cwd, 32767) ? row.cwd : null,
      status: ["idle", "busy"].includes(row.status) ? row.status : "unknown",
      idleFor: null, turns: null, pid: null, startedAt: null,
      // Display only: send never resolves a title.
      ...(inventoryText(row.title, 256) && { title: row.title }),
      addressable: hasRoute ? null : false,
      reason: hasRoute ? "Delivery route installed, eligibility unchecked. Use relay send --dry-run or relay_send with dry_run to check." : "local inventory only",
    });
  }
  if (targets.length !== result.targets.length) warnings.push(`${kind}: omitted an invalid session ID`);
  return { targets, warnings, complete };
}

// Each trusted enumerator bounds its own I/O and reports complete: false on
// timeout or truncation. A thrown error marks only that adapter incomplete.
export function createLocalInventory(additionalAdapters = [], enabledKinds) {
  const adapters = [...builtinInventory];
  for (const adapter of additionalAdapters) {
    const kind = adapter?.kind;
    if (!matches(HOST, kind) || typeof adapter.enumerate !== "function" || adapters.some(a => a.kind === kind)) {
      throw new Error("invalid or duplicate inventory adapter");
    }
    const enumerate = adapter.enumerate.bind(adapter);
    const hasRoute = hasLocalDeliveryRoute(adapter);
    adapters.push({ kind, capabilities: adapter.capabilities,
      enumerate: async () => projectLocalInventory(kind, await enumerate(), hasRoute) });
  }

  let enabled = adapters;
  if (enabledKinds !== undefined) {
    if (!Array.isArray(enabledKinds) || enabledKinds.length === 0) {
      throw new Error("enabled inventory adapters must be a nonempty array");
    }
    enabled = adapters.filter(adapter => enabledKinds.includes(adapter.kind));
    if (enabled.length !== enabledKinds.length) {
      throw new Error("unknown or duplicate enabled inventory adapter");
    }
  }

  const list = options => collectInventory(enabled, options, "list");
  list.hasReader = kind => enabled.some(reader => reader.kind === kind);
  list.readerKinds = Object.freeze(enabled.map(reader => reader.kind));
  list.resolve = (selector, options) => resolveInventory(enabled, selector, options);
  list.resolveAlias = (alias, id) => resolveInventory(enabled, { id }, undefined, alias ?? null);
  return list;
}

async function resolveInventory(enabled, selector, options, alias) {
  if (!exactKeys(selector, ["id"]) && !exactKeys(selector, ["id", "adapter"])) {
    return { ok: false, state: "invalid_selector" };
  }
  const { id } = selector;
  const adapter = Object.hasOwn(selector, "adapter") ? selector.adapter : undefined;
  if (!inventoryText(id, 256) || (adapter !== undefined && !matches(HOST, adapter)) ||
      (alias !== undefined && !inventoryText(alias, 256))) {
    return { ok: false, state: "invalid_selector" };
  }
  const readers = adapter === undefined ? enabled : enabled.filter(reader => reader.kind === adapter);
  if (!readers.length) return { ok: false, state: "unknown_adapter" };

  // Sample queue eligibility after asynchronous peers so the final row
  // establishes both identity and eligibility.
  const late = reader => reader.capabilities?.lateEligibilitySample === true;
  const survey = options?.requireLateEligibility
    ? [...readers].sort((a, b) => Number(late(a)) - Number(late(b))) : readers;
  const { targets, inventory, complete } = await collectInventory(survey, { ...options, scope: "all" }, "resolve");
  if (!complete) {
    return { ok: false, state: "incomplete_inventory", adapters: inventory.filter(row => !row.complete).map(row => row.kind) };
  }
  // The very rows that establish the selected native ID must also establish
  // that the legacy name has no competing exact-ID meaning.
  if (alias !== undefined && targets.some(row => row.id === alias)) return { ok: false, state: "binding_changed" };
  const found = targets.filter(row => row.id === id);
  if (!found.length) return { ok: false, state: "missing" };
  if (found.length > 1) {
    const adapters = [...new Set(found.map(row => row.kind))];
    const result = { ok: false, state: "ambiguous" };
    if (adapters.length <= (options?.maxAmbiguousAdapters ?? Infinity)) result.adapters = adapters;
    return result;
  }
  if (options?.requireLateEligibility && !found[0].addressable && readers.some(r => r.kind === found[0].kind && late(r))) {
    return { ok: false, state: SEND_CAUSES.NOT_ADDRESSABLE };
  }
  return { ok: true, state: "resolved", target: { adapter: found[0].kind, id } };
}

async function collectInventory(adapters, options, purpose) {
  options ??= {};
  const { scope = "cwd", cwd = process.cwd(), now = Date.now() } = options;
  const targets = [];
  const warnings = [];
  const inventory = [];
  for (const adapter of adapters) {
    try {
      const result = await adapter.enumerate({ ...options, now }, purpose);
      for (const row of result.targets) {
        if (scope === "all" || sharesWorkspace(row.cwd, cwd)) targets.push(row);
      }
      warnings.push(...result.warnings);
      inventory.push({ kind: adapter.kind, complete: result.complete });
    } catch (err) {
      if (purpose === "legacy") throw err;
      warnings.push(`${adapter.kind} inventory could not be read`);
      inventory.push({ kind: adapter.kind, complete: false });
    }
  }
  return { targets, warnings, inventory, complete: inventory.every(adapter => adapter.complete) };
}

// Default built-in inventory for callers that supply their own discovery roots.
// The public local faces apply installation settings in local-address.mjs.
export const listLocalTargets = createLocalInventory();
export async function discoverTargets(options) {
  const { targets, warnings } = await collectInventory(builtinInventory, options, "legacy");
  return { targets, warnings };
}
