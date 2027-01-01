import fs from "node:fs";
import path from "node:path";
import { builtinAdapters } from "./builtin-adapters.mjs";
import { createLocalInventory } from "./client.mjs";
import { sharesWorkspace } from "./relay-leaf.mjs";
import { exactKeys, HOST, matches } from "./delivery-protocol.mjs";
import { installationRoot } from "./fleet.mjs";
import { installedListingReaders, installedReaders } from "./installed-readers.mjs";
import { runningUnreadClients } from "./unread-clients.mjs";

function readOptional(root, file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return undefined;
    throw err;
  }
}

export function enabledAdapterKinds(dir) {
  const config = readOptional(dir, "inventory-adapters.json");
  if (config === undefined) return undefined;
  if (!exactKeys(config, ["enabled"]) || !Array.isArray(config.enabled)) {
    throw new Error("invalid inventory configuration");
  }
  return config.enabled;
}

function readHost(dir) {
  const machine = readOptional(dir, "machine.json");
  if (machine === undefined) return null;
  if (!exactKeys(machine, ["host"]) || !matches(HOST, machine.host)) throw new Error("invalid machine record");
  return machine.host;
}

const resolutionDetails = {
  resolved: "Exact local match. This lookup did not send a notice.",
  invalid_selector: "Use the literal session ID and, if needed, its adapter and local host label.",
  unknown_adapter: "This local reader is not enabled. Check the adapter keys in list --json.",
  missing: "No exact local match. Check the raw ID and its case in list --scope all --json. A closed session may not be listed: relay send --id ID --adapter KEY --if-closed report --dry-run --message x looks for it and sends nothing.",
  incomplete_inventory: "Local inventory is incomplete. Check reader coverage or specify the known adapter.",
  ambiguous: "Multiple sessions match. In list --scope all --json, the row's kind is its adapter key. Select it if the matches use different adapters.",
  host_unavailable: "The local machine label is unavailable. Check machine enrollment.",
  nonlocal_host: "This lookup runs locally. Run it on the named machine.",
  inventory_unavailable: "Local inventory configuration is unavailable. Check the installed reader settings.",
  installation_changed: "The local host or applicable reader set changed during lookup. Resolve the intended session again.",
  target_not_addressable: "The selected session is ineligible for queue submission. Run list --scope all --json on its host and inspect the target reason before retrying.",
  binding_changed: "A native session ID now matches that display name. Resolve the intended session again.",
};

// Only installation code supplies readers and the configuration root. Both
// public faces re-read the enabled set for each request.
export function createLocalAddresses({ root = installationRoot, additionalAdapters = installedReaders,
  survey = (installed, selector, options) => installed.resolve(selector, options),
  // Listing-only readers never take part in resolution, so one that fails or
  // misreads cannot block or misdirect a send. On Windows, Antigravity is in
  // installedReaders; elsewhere it stays listing-only.
  listingReaders = installedListingReaders,
  runningClients = () => runningUnreadClients([...additionalAdapters, ...listingReaders]) } = {}) {
  function readers(dir, extra = []) {
    const enabled = enabledAdapterKinds(dir);
    return createLocalInventory([...additionalAdapters, ...extra], enabled?.concat(extra.map(r => r.kind)));
  }

  function gaps(scan, everything) {
    if (scan === null) return { unread: null, warnings: ["could not check for running agents that relay cannot list"] };
    const unread = [];
    const warnings = [];
    for (const client of scan.noReader) {
      unread.push(client);
      warnings.push(`${client} is running, but relay cannot list its sessions`);
    }
    for (const client of scan.otherAccounts) {
      unread.push(`${client} under another account`);
      warnings.push(`${client} is running under another Windows account; relay cannot list those sessions`);
    }
    for (const reader of [...builtinAdapters, ...additionalAdapters, ...listingReaders]) {
      const notice = reader.capabilities?.processSignatures?.unlistedIdleNotice;
      if (!notice || !scan.runningReaders.includes(reader.kind) || everything.some(row => row.kind === reader.kind)) continue;
      unread.push(notice.label);
      warnings.push(notice.warning);
    }
    return { unread, warnings };
  }

  // `readersOnly` skips the process scan, for a caller that asks only whether the readers work.
  async function list({ readersOnly = false, ...options } = {}) {
    let inventory;
    try {
      inventory = readers(root(), listingReaders);
    } catch {
      return { complete: false, inventory: [], targets: [], warnings: ["Local inventory configuration unavailable."] };
    }
    const { scope = "cwd", cwd = process.cwd() } = options;
    const [listed, scan] = await Promise.all([inventory({ ...options, scope: "all" }), readersOnly ? null : runningClients().catch(() => null)]);
    // Listing only. Resolution and send keep their own completeness, so an
    // unseen client never blocks a message to one that can be seen.
    const { unread, warnings } = gaps(scan, listed.targets);
    const targets = scope === "all" ? listed.targets : listed.targets.filter(row => sharesWorkspace(row.cwd, cwd));
    return { ...listed, targets, unread, warnings: [...listed.warnings, ...warnings], complete: listed.complete && unread?.length === 0 };
  }

  async function lookup(selector, { aliasTargetId, requireLateEligibility = false, maxAmbiguousAdapters } = {}) {
    if (!selector || typeof selector !== "object" || !Object.hasOwn(selector, "id") ||
        Object.keys(selector).some(key => !["host", "id", "adapter"].includes(key))) {
      return { ok: false, state: "invalid_selector" };
    }
    const { id } = selector;
    const host = Object.hasOwn(selector, "host") ? selector.host : undefined;
    const adapter = Object.hasOwn(selector, "adapter") ? selector.adapter : undefined;
    if ((host !== undefined && !matches(HOST, host)) || (aliasTargetId !== undefined && adapter !== undefined)) {
      return { ok: false, state: "invalid_selector" };
    }
    let dir;
    let localHost;
    try {
      dir = root();
      // Local-only use also works before fleet enrollment. An invalid machine
      // record must never supply the identity in a resolved address.
      localHost = readHost(dir);
    } catch {
      return { ok: false, state: "host_unavailable" };
    }
    if (host !== undefined && !localHost) return { ok: false, state: "host_unavailable" };
    if (host !== undefined && localHost !== host) return { ok: false, state: "nonlocal_host" };
    let inventory;
    try {
      inventory = readers(dir);
    } catch {
      return { ok: false, state: "inventory_unavailable" };
    }
    const result = aliasTargetId === undefined ? await survey(inventory, { id, adapter }, { requireLateEligibility, maxAmbiguousAdapters })
      : await inventory.resolveAlias(id, aliasTargetId);
    // Matches and misses can start delivery. Ambiguity can disclose matching
    // reader keys. All three depend on the installation just surveyed.
    if (result.ok || result.state === "missing" || result.state === "ambiguous") {
      try {
        if (root() !== dir || readHost(dir) !== localHost) return { ok: false, state: "installation_changed" };
      } catch {
        return { ok: false, state: "host_unavailable" };
      }
      let current;
      try {
        current = readers(dir);
      } catch {
        return { ok: false, state: "inventory_unavailable" };
      }
      const sameReaders = adapter !== undefined ? current.hasReader(adapter) :
        inventory.readerKinds.length === current.readerKinds.length && inventory.readerKinds.every(current.hasReader);
      if (!sameReaders) return { ok: false, state: "installation_changed" };
    }
    if (!result.ok) return result;
    return { ...result, target: { ...result.target, host: localHost } };
  }

  async function resolve(selector, { requireLateEligibility = false, maxAmbiguousAdapters } = {}) {
    const result = await lookup(selector, { requireLateEligibility, maxAmbiguousAdapters });
    return { ...result, detail: resolutionDetails[result.state] };
  }

  async function resolveAlias(selector, nativeId) {
    const result = typeof nativeId === "string" ? await lookup(selector, { aliasTargetId: nativeId }) : { ok: false, state: "invalid_selector" };
    return { ...result, detail: resolutionDetails[result.state] };
  }

  function permitsProof(binding) {
    try {
      const dir = root();
      return readHost(dir) === binding.host && readers(dir).hasReader(binding.adapter);
    } catch {
      return false;
    }
  }

  return { list, resolve, resolveAlias, permitsProof, hostLabel: () => readHost(root()) };
}

const local = createLocalAddresses();
export const localHostLabel = local.hostLabel;
export const listInstalledTargets = local.list;
export const resolveLocalAddress = local.resolve;
export const resolveLocalAlias = local.resolveAlias;
export const permitsLocalProof = local.permitsProof;
