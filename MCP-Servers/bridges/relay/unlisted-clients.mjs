// Keep launcher aliases and script entry points together. A reader claiming
// any launcher covers the same client when it runs inside a script host.
export const unlistedClients = Object.freeze([
  { label: "Cursor", executables: ["cursor", "cursor-agent"], script: /[\\/]cursor-agent[\\/]/i },
  { label: "Gemini CLI", executables: ["gemini"], script: /[\\/]node_modules[\\/]@google[\\/]gemini-cli[\\/]/i },
  { label: "Grok", executables: ["grok"] },
  { label: "Grok Bot", executables: ["grok bot"] },
  { label: "Hermes", executables: ["hermes"], script: /\s-m\s+hermes_cli\b/i },
  { label: "opencode", executables: ["opencode"], script: /[\\/]node_modules[\\/]opencode(-ai)?[\\/]/i },
]);

export const executableName = name => String(name ?? "").toLowerCase().replace(/\.exe$/, "");

export function clientSignatures(adapters) {
  const readers = new Map();
  const labels = new Set();
  for (const adapter of adapters) {
    const signature = adapter.capabilities?.processSignatures;
    if (!signature) continue;
    labels.add(signature.label);
    for (const name of signature.executables ?? []) readers.set(executableName(name), adapter);
  }
  const unlisted = unlistedClients.filter(client => !labels.has(client.label) &&
    !client.executables.some(name => readers.has(name)));
  return { readers, unlisted };
}
