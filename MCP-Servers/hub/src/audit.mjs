/**
 * Structured JSON audit logger for Cloudflare Workers Logs.
 * Logs metadata only — never tokens, Authorization headers, tool arguments,
 * or upstream message bodies.
 */
export function logAuditEvent(fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    service: "ai-tools-remote-mcp-hub",
    ...fields,
  };
  console.log(JSON.stringify(entry));
}
