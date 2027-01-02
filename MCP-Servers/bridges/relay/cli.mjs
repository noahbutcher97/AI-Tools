#!/usr/bin/env node
// Cross-agent relay — CLI face (spec 4.1).
//
// Mandatory alongside the MCP face: this is the hand-debugging path, and the
// escape hatch when the MCP server is not loaded in a given session.
//
//   node cli.mjs list                     sessions sharing this workspace
//   node cli.mjs list --scope all         every agent session on this machine
//   node cli.mjs list --cwd D:/some/path  scope to a workspace you are not in
//   node cli.mjs list --json              machine-readable
//
//   node cli.mjs send <thread-id> --message "text"
//   ... | node cli.mjs send <thread-id>   message on stdin, for multi-line prose
//   node cli.mjs send <thread-id> --dry-run   resolve the target, queue nothing
//
// The CLI requires --via-delegate for Claude delivery.

import { formatTargets, parseArgs, SEND_CAUSES } from "./client.mjs";
import { allInstalledAdapters, pickupHeldMessages } from "./installed-readers.mjs";
import { foreignPickup } from "./closed-session.mjs";
import { waitForHeldMessages } from "./wait-held.mjs";
import { ackOutboundHeld, collectAllPeers, collectFromPeer, listOutboundHeld } from "./peer-collect.mjs";
import { sendLocal } from "./installed-delivery.mjs";
import { listInstalledTargets } from "./local-address.mjs";
import { resolveAddress } from "./resolve-address.mjs";
import { pingTarget, sendAddressed, sendStatus } from "./addressed-send.mjs";
import { addressedEffect } from "./addressed-effect.mjs";
import { dispatchRemote } from "./remote-delivery.mjs";
import { checkReadiness, fleetReadiness, loadedBuild, peersReadiness, readReadiness } from "./readiness.mjs";
import { resolveCallerIdentity, resolveWatchCaller } from "./identity.mjs";
import { receive } from "./receive.mjs";
import { inventory, queryFleet } from "./fleet.mjs";
import { activePeers, formatPeerListing, listPeers, peerCollectCall } from "./ssh-peers.mjs";

const help = `Usage: relay <command> [options]

  list                         List sessions in the current workspace
  list --scope all             List sessions in all local workspaces
  list --json                  Show raw session IDs and coverage for each local reader
  list --all-hosts             List sessions on enrolled machines or SSH peers
  resolve --id LITERAL [--adapter KEY] [--host LABEL] [--json]
                               Look up an exact session ID locally or on one enrolled host
  send <target> --message TEXT Send a notice; --dry-run previews the destination
  send --id LITERAL            Send to an exact local or remote session (see send --help)
  send --id LITERAL --if-closed continue
                               Reach a local session even if it is closed (also hold, report)
  ping <target>                Wake the session once and check for delivery
  ping --id LITERAL            Probe an exact local or remote session (see ping --help)
  ping --status <receipt>      Check a send's or probe's receipt without waking the session again
  pickup [--id LITERAL]        Inside a session: take its held messages (--peek to inspect, --wait to wait for one)
  collect [--host PEER]        Pull held replies from SSH peers and deliver locally (--watch polls every 60s)
  doctor                       Check readiness; --all-hosts includes peers
  watch --notify <id> <condition-id>  Activate an approved watch
  run -- <command> [args...]   Run an approved job with completion notification

For a remote lookup, pass --host LABEL and --id LITERAL separately.
For a remote send or ping, use --host LABEL with --id LITERAL or the legacy host:id address.
A queue receipt confirms acceptance. A delivered probe confirms arrival.`;

const resolveHelp = `Usage: relay resolve --id LITERAL [--adapter KEY] [--host LABEL] [--json]

Omit --host for local lookup. Find local IDs with relay list --scope all --json.
For remote lookup, pass the enrolled --host label and the case-sensitive raw
--id separately, for example: relay resolve --host host-b --id=--Sample:Chat/One
Keep colons and slashes inside the ID. For an ID beginning with -- use --id=VALUE.
If several readers match or one is incomplete, use --adapter KEY to select
the intended reader. Find its kind with relay list --scope all --json on the
machine that owns the session. A remote lookup requires the
host owner's read grant for this ID. Resolution only reads inventory.`;

const literalTargetHelp = `Copy the case-sensitive id from relay list --scope all --json. For a leading
double dash use --id=VALUE. If multiple adapters match, pass the row's kind as
--adapter KEY. With a remote --host LABEL, select the adapter explicitly or
allow a read-only lookup to resolve the ID. Remote effects require version 4
and permission for the exact operation and recipient. The legacy named
target form uses --via-delegate.`;

const sendHelp = `Usage: relay send <target> | --id LITERAL [--adapter KEY] [--host LABEL]
  --message TEXT or piped stdin supplies the message. Use --dry-run to check
  eligibility first. --kind, --from, --re, --conversation and --in-reply-to
  carry message metadata. --json prints the full result.
  For a saved recovery copy, open the file named by RELAY_SPOOL or the reported default.
  If recovery is unavailable, stdout includes unsavedMessage. Keep that output private.
  If the write is uncertain, check the reported file and any receipt before retrying.
  --request-id UUID reuses a remote request. Keep the original receipt for status.

  --if-closed CHOICE reaches one exact session (--id) whether it is open or closed.
  It works on the machine the session is on. An open session gets the message as
  usual; some open sessions also need --via-delegate. For a closed one:
    report    send nothing and say that it is closed
    hold      store the message. A provider with its own queue runs it when the
              session is next opened; otherwise open the session later and
              tell it to run relay pickup. Don't run that for it
    continue  run the session without a window, in its own folder, on this message
              A provider that forgets what it did without a window gets a
              minimized one instead (Windows only). The session fetches the
              message there with relay pickup, and its window stays open.
              This machine's settings decide its permissions, so it may stop
              at a prompt in that window
  Relay continues a session only once its process is confirmed gone. If it runs
  without a window, don't open it before the receipt says the run has ended. It
  works unattended with the permissions it was last used with, including bypassed
  prompts. A sender can't change them. The machine's owner can, per provider, for
  a folder or for one session (until a set time, if you like), in
  ~/.cross-agent-relay/continue.json.
  A continued session keeps the model it last used, where its provider records
  one. --model NAME and --effort LEVEL set them for this run. The owner's own
  settings win. The result names the model, or says that it isn't known.

${literalTargetHelp}`;

const pingHelp = `Usage: relay ping <target> | --id LITERAL [--adapter KEY] [--host LABEL]
  ping wakes one session. --json writes one result to stdout. An early
  receipt on stderr lets you check status if the command is interrupted.
  relay ping --status RECEIPT checks a probe's or a send's arrival without another wake.
  It exits with 1 until arrival is proven: pending is not a failure.
  --request-id UUID reuses an exact remote probe with --id and --host.
  relay ping --all-hosts checks fleet reachability.

${literalTargetHelp}`;

const pickupHelp = `Usage: relay pickup [--id UUID] [--adapter KEY] [--peek | --wait] [--json]
  For the session itself: takes its held messages out of the queue and records
  that they arrived. If you sent the message, don't run it: the session would
  never see it. A closed session's queue is refused from outside (session_closed).
  Omit --id only when the shell identifies one session for the selected
  adapter. Pass --peek to inspect waiting messages without consuming them.
  --wait ends as soon as a message is waiting, without consuming it, or once
  the session's window has closed. Run it as the session's own background
  command if no outside message can wake that session: its end gives the
  session a turn. Then run relay pickup, and start --wait again.`;

// node:sqlite is experimental and announces itself on every load. The warning
// is noise here and would be noise in a bridge log, so it is filtered while
// every other warning still prints.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /sqlite/i.test(warning.message)) return;
  console.error(`${warning.name}: ${warning.message}`);
});

const collectHelp = `Usage: relay collect [--host PEER] [--watch] [--interval SEC] [--json]
  Fetches held messages addressed to this machine from configured SSH peers
  and delivers them locally through the ordinary route. Peers never connect
  back. Use --watch to poll every --interval seconds (default 60).`;

async function main() {
  if (process.argv[2] === "receive") {
    const result = await receive(process.argv.slice(3), process.env.SSH_ORIGINAL_COMMAND, process.stdin, 3000, inventory, dispatchRemote,
      () => ({ record: readReadiness(), build: loadedBuild }));
    console.log(JSON.stringify(result));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  const args = process.argv.slice(2);
  const commandHelp = { resolve: resolveHelp, send: sendHelp, ping: pingHelp, pickup: pickupHelp, collect: collectHelp };
  if (args.length === 2 && Object.hasOwn(commandHelp, args[0]) && ["-h", "--help"].includes(args[1])) {
    console.log(commandHelp[args[0]]);
    return;
  }
  if (args.length === 1 && ["help", "-h", "--help"].includes(args[0]) ||
      args.length === 2 && ["list","doctor","watch","run"].includes(args[0]) &&
      ["-h","--help"].includes(args[1])) {
    console.log(help);
    return;
  }
  let options;
  try {
    options = parseArgs(args);
  } catch (err) {
    console.error(`relay: ${err.message}`);
    process.exitCode = 2;
    return;
  }

  if (options.command === "collect") {
    if (options.serveFor) {
      const result = await listOutboundHeld(options.serveFor);
      console.log(JSON.stringify(result));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }
    if (options.ack) {
      const result = await ackOutboundHeld(options.ackFor, options.ack, options.digest);
      console.log(JSON.stringify(result));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }
    const peers = activePeers();
    if (!peers) {
      const out = { ok: false, cause: "peers_unavailable", detail: "No ~/.cross-agent-relay/peers.json configured." };
      console.log(options.json ? JSON.stringify(out, null, 2) : out.detail);
      process.exitCode = 1;
      return;
    }
    const runOnce = () => collectAllPeers(peers, { host: options.host, callPeer: peerCollectCall, deliver: sendLocal });
    if (options.watch) {
      const tick = async () => {
        const res = await runOnce();
        if (options.json) console.log(JSON.stringify(res));
        else if (res.delivered || res.failed || res.held) {
          console.log(`collect: delivered=${res.delivered} failed=${res.failed} skipped=${res.skipped}${res.held ? ` held=${res.held}` : ""}`);
        }
      };
      await tick();
      const timer = setInterval(() => { void tick(); }, options.interval * 1000);
      const stop = () => { clearInterval(timer); process.exit(0); };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      return;
    }
    const result = await runOnce();
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`collect: collected=${result.collected} delivered=${result.delivered} skipped=${result.skipped} failed=${result.failed}${result.held ? ` held=${result.held}` : ""}`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (options.command === "pickup") {
    const defaultPickupKind = allInstalledAdapters.find(a => a.capabilities?.defaultCliPickup)?.kind;
    const selectedAdapter = options.adapter ?? defaultPickupKind;
    const identity = resolveCallerIdentity({ env: process.env, adapters: allInstalledAdapters });
    const id = options.id ?? (identity?.provider === selectedAdapter ? identity?.id : null);
    if (!id) {
      console.error("relay: pickup needs --id <conversation-uuid> or an unambiguous shell identity for the selected adapter");
      process.exitCode = 2;
      return;
    }
    const result = options.wait ? await waitForHeldMessages({ id, adapter: selectedAdapter })
      : (!options.peek && await foreignPickup({ id, adapter: selectedAdapter, caller: identity, adapters: allInstalledAdapters,
        peek: () => pickupHeldMessages({ id, adapter: selectedAdapter, peek: true }) }))
        || await pickupHeldMessages({ id, adapter: selectedAdapter, peek: options.peek });
    if (options.wait && result.ok && !options.json) {
      console.log("A message is waiting. Run this same command without --wait to read it, then start it with --wait again. If reading fails, report that instead of waiting again.");
    } else if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (!result.ok) {
      console.error(`relay: ${result.cause}`);
      if (result.detail) console.error(`  ${result.detail}`);
      if (options.wait) console.error("  The wait has ended: this session no longer hears about new messages.");
    } else if (result.messages.length) {
      console.log(result.messages.map(m => m.text).join("\n\n---\n\n"));
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (options.command === "resolve") {
    const result = await resolveAddress(options.selector);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else if (result.ok) console.log(`Resolved session ${JSON.stringify(result.target)}`);
    else {
      console.error(`${result.state}: ${result.detail}`);
      if (result.adapters?.length) console.error(`Adapters: ${JSON.stringify(result.adapters)}`);
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (options.command === "watch") {
    const { subscribeWatch } = await import("./watch-client.mjs");
    const result = await subscribeWatch(options.to, options.condition, resolveWatchCaller("cli", { adapters: allInstalledAdapters }));
    console.log(JSON.stringify(result));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (options.command === "run") {
    const { startRun, RunInputError } = await import("./run-job.mjs");
    try {
      const result = await startRun(options.argv, resolveCallerIdentity({ adapters: allInstalledAdapters }), process.stdin);
      console.log(JSON.stringify(result));
      process.exitCode = result.state === "started" ? 0 : 1;
    } catch (error) {
      if (!(error instanceof RunInputError)) throw error;
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  if (options.command === "send") {
    await runSend(options);
    return;
  }
  if (options.command === "doctor") {
    // Finding the installation can fail, for example on Windows without ProgramData. A local check still reports then.
    let config = null;
    try { config = activePeers(); } catch (err) { if (options.allHosts) throw err; }
    const localList = () => listInstalledTargets({ scope: "all", cwd: process.cwd() });
    // Joined machines list through the installed reader settings, so the check reads those too. It skips the scan for
    // agents relay cannot list: that is slow on Windows and says nothing about readiness.
    const local = await checkReadiness({ target: options.probeTarget, peers: config, ...(config && { list: async () => {
      const result = await listInstalledTargets({ scope: "all", readersOnly: true });
      return { targets: result.targets, partial: !result.inventory.length || result.inventory.some(reader => !reader.complete) };
    } }) });
    const report = !options.allHosts ? local : config ? peersReadiness({ config, local, persist: true,
      listing: await listPeers(config, { readOnly: true, localList }),
    }) : await fleetReadiness({ local, persist: true });
    console.log(JSON.stringify(report, null, options.json ? 2 : 0));
    process.exitCode = (options.allHosts ? report.ready : local.status === "ready") ? 0 : 3;
    return;
  }
  if (options.command === "ping" && !options.allHosts) {
    const hooks = { allowDelegate: options.viaDelegate, onHandle: printReceipt };
    let result;
    if (options.statusHandle) result = await sendStatus(options.statusHandle);
    else if (options.selector) result = await addressedEffect("ping", options.selector, { ...hooks, requestId: options.requestId });
    else result = await pingTarget(options.to, hooks);
    console.log(options.json ? JSON.stringify(result) : result.detail ?? result.state ?? result.cause);
    if (!options.json && result.adapters?.length) console.error("Adapters: " + JSON.stringify(result.adapters));
    if (!options.json && !result.ok && result.handle && !result.detail?.includes("ping --status")) {
      console.error("Check the receipt without another wake: relay ping --status " + result.handle);
    }
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  const peers = options.allHosts && options.command === "list" ? activePeers() : null;
  if (peers) {
    const result = await listPeers(peers, {
      localList: () => listInstalledTargets({ scope: options.explicitScope || "all", cwd: options.cwd || process.cwd() }),
      onCollect: peer => collectFromPeer(peers, peer, { callPeer: peerCollectCall, deliver: sendLocal }),
    });
    console.log(options.json ? JSON.stringify(result, null, 2) : formatPeerListing(result));
    process.exitCode = result.complete ? 0 : 3;
    return;
  }
  if (options.allHosts) {
    const result = await queryFleet(options.command === "list" ? "inventory" : "probe", {
      localInventory: () => inventory({ scope: options.explicitScope || "all", cwd: options.cwd || process.cwd() }),
    });
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else for (const row of result.hosts) {
      console.log(`${row.host}  ${row.status}${row.partial ? "  partial inventory" : ""}`);
      if (row.partial) console.log("  A listed session may still be ambiguous. Check the target with relay send --dry-run.");
      for (const t of row.targets || []) console.log(`  ${row.host}:${t.id}  ${t.kind}  ${t.status}${t.addressable ? "" : "  unavailable"}`);
    }
    process.exitCode = result.complete ? 0 : 3;
    return;
  }
  const result = await listInstalledTargets({ scope: options.scope, cwd: options.cwd || process.cwd() });

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(formatTargets(result));
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function printReceipt(handle) {
  console.error("relay receipt " + handle);
}

async function runSend(options) {
  // The CLI inherits its host session's environment, so a Claude session
  // shelling out identifies itself exactly as a Codex MCP call does.
  // The CLI inherits its host session's environment, so this face reads the
  // environment channel. It never sees request metadata, having no request.
  const hostIdentity = resolveCallerIdentity({ adapters: allInstalledAdapters });
  let message = options.message;
  if (message === undefined) {
    if (process.stdin.isTTY) {
      console.error("relay: no message — pass --message <text> or pipe one on stdin");
      process.exitCode = 2;
      return;
    }
    message = (await readStdin()).trim();
  }
  if (!message) {
    console.error("relay: refusing to send an empty message");
    process.exitCode = 2;
    return;
  }

  const sendOptions = {
    message,
    dryRun: options.dryRun,
    allowDelegate: options.viaDelegate,
    origin: options.from,
    re: options.re,
    // The CLI inherits its host session's environment, so a Claude session
    // shelling out to relay identifies itself the same way a Codex MCP call
    // does. Same guarantee, different host.
    identity: hostIdentity,
    conversation: options.conversation,
    kind: options.kind,
    inReplyTo: options.inReplyTo,
  };
  const result = options.selector
    ? await addressedEffect("send", options.selector, { ...sendOptions, requestId: options.requestId, onHandle: printReceipt,
      ...(options.ifClosed && { ifClosed: options.ifClosed, model: options.model, effort: options.effort }) })
    : await sendAddressed({ ...sendOptions, to: options.to, requestId: options.requestId }, { onHandle: printReceipt });

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    console.log(result.detail ?? result.state);
    // The check is printed here rather than in the detail, so a peer's
    // receipt carries the peer's name that checking it needs.
    if (result.handle && result.arrival && result.arrival !== "delivered") {
      console.log("Check arrival later without resending: relay ping --status " + result.handle);
    }
  } else {
    console.error(`relay: ${result.cause ?? result.state}`);
    if (result.detail) console.error(`  ${result.detail}`);
    if (result.cause === SEND_CAUSES.WRONG_KIND) {
      const hint = allInstalledAdapters.find(a => a.capabilities?.legacyRefusalCause === result.cause)?.capabilities.legacyCliHint;
      if (hint) console.error(hint);
    }
    if (result.adapters?.length) console.error(`  Adapters: ${JSON.stringify(result.adapters)}`);
    if (result.handle && !result.detail?.includes("ping --status")) console.error("  Check the receipt: relay ping --status " + result.handle);
    // Only report a location when something was actually written. Printing a
    // path that holds nothing sends an operator looking for a message that is
    // not there.
    if (result.spooled) console.error(`  Message saved for manual recovery in ${result.spooled}.`);
    else if (result.spoolError) {
      const reason = result.spoolReason ? " (" + result.spoolReason + ")" : "";
      console.error("  " + result.spoolError + reason);
      if (result.spoolState === "unavailable" && typeof result.unsavedMessage === "string") {
        console.error("  Keep the unsaved message returned on stdout. Check any receipt before retrying.");
        console.log(JSON.stringify({ unsavedMessage: result.unsavedMessage }));
      }
    }
  }
  // A failed send must not look like a success to a script or a shell chain.
  if (!result.ok) process.exitCode = 1;
}

main().catch(() => {
  console.error("relay: operation failed; check the relay installation and machine directory");
  process.exitCode = 1;
});
