import { createInstalledDelivery } from "../../../MCP-Servers/bridges/relay/installed-delivery.mjs";
import { installedAdapters, permitsLocalProof, resolveLocalAddress, resolveLocalAlias } from "./local-inventory-install.mjs";

const installed = createInstalledDelivery({
  resolve: resolveLocalAddress, resolveAlias: resolveLocalAlias, checkProofBinding: permitsLocalProof, adapters: installedAdapters,
});
export const { sendBound, pingBound, sendLocal, pingLocal, sendSession, status: localReceiptStatus } = installed;

// Exercise the exact selector's result forwarding with a recovery-producing
// local sender. Production bound sends skip recovery on the receiving side.
export function sendExact(selector, options) {
  if (selector.adapter === "recovery-fixture" && process.env.RELAY_TEST_SPOOL_FAULT) {
    return sendLocal({ ...options, to: selector.id, exactId: true });
  }
  return installed.sendExact(selector, options);
}
