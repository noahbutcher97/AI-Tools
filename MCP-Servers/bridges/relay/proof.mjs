import { builtinAdapter } from "./builtin-adapters.mjs";

export async function captureCursor(target, options = {}) {
  const reader = builtinAdapter(target.kind)?.proof;
  if (!reader) throw new Error("unsupported provider");
  if (!reader.validateId(target.id)) throw new Error("invalid target");
  return reader.capture(target, options);
}

export async function prove(cursor, expected, options = {}) {
  const reader = builtinAdapter(cursor?.kind)?.proof;
  if (!reader?.validateId(cursor.id) || !/^[0-9a-f]{64}$/.test(expected)) return "proof_unavailable";
  try {
    return await reader.verify(cursor, expected, options);
  } catch { return "proof_unavailable"; }
}
