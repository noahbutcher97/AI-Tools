import { createClaudeAdapter } from "./claude-adapter.mjs";
import { createCodexAdapter } from "./codex-adapter.mjs";

export const builtinAdapters = Object.freeze([createCodexAdapter(), createClaudeAdapter()]);

export function builtinAdapter(kind) {
  return builtinAdapters.find(adapter => adapter.kind === kind);
}

const watchGrants = new Map(builtinAdapters.filter(a => a.capabilities.watchGrant).map(a => [a.kind, a]));
export const watchGrantAdapters = Object.freeze({
  has: kind => watchGrants.has(kind),
  get: kind => watchGrants.get(kind),
});

// Preserve the client entry point's historical helper exports.
export { buildDelegateInvocation, DELEGATE_PERMISSION_MODES, resolveClaudeCommand,
  encodeProjectDir, permissionClassOf, readClaudePermissionClass } from "./claude-adapter.mjs";
export { codexQueueBlock, defaultRunQueue, resolveCodexCommand, resolveCodexReference } from "./codex-adapter.mjs";
