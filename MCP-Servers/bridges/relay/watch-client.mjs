import { matches, UUID } from "./delivery-protocol.mjs";
import { installationRoot } from "./fleet.mjs";
import { readScheduleGrant } from "./run-handoff.mjs";
import { reportJob } from "./completion-broker.mjs";
import { branchBinding, fileBinding, scheduleBinding } from "./schedule-watch.mjs";
import { builtinAdapters, watchGrantAdapters } from "./builtin-adapters.mjs";

const watchRefusalDetail = builtinAdapters.find(a => a.capabilities.watchGrant)?.capabilities.watchRefusalDetail;

export async function subscribeWatch(to, condition, identity, { root = installationRoot(), port } = {}) {
  if (!matches(UUID, to) || !matches(UUID, condition) || identity?.id !== to || !watchGrantAdapters.has(identity?.provider)) {
    return { ok: false, state: "denied",
      detail: watchGrantAdapters.get(identity?.provider)?.capabilities.watchRefusalDetail ?? watchRefusalDetail };
  }
  try {
    const bindings = [[scheduleBinding, "activate_schedule"], [fileBinding, "activate_file"], [branchBinding, "activate_branch"]];
    for (const [binding, op] of bindings) {
      let grant;
      try { grant = readScheduleGrant(root, binding(to, condition), to, condition); }
      catch { continue; }
      await reportJob(grant, op, { session: to }, { port });
      return { ok: true, state: "subscribed", condition, target: to };
    }
  } catch { /* An uncertain acknowledgement cannot authorize another activation. */ }
  return { ok: false, state: "unconfirmed" };
}
