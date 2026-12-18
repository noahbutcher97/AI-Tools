import { createClaudeAdapter } from "./claude-adapter.mjs";
import { createCodexAdapter } from "./codex-adapter.mjs";

export const builtinAdapters = Object.freeze([createCodexAdapter(), createClaudeAdapter()]);

export function builtinAdapter(kind) {
  return builtinAdapters.find(adapter => adapter.kind === kind);
}
