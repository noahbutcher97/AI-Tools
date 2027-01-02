import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matches, UUID, digest } from "./delivery-protocol.mjs";
import { inventoryText, isThreadId, MAX_INPUT, pinnedFile, processAlive, processStartTime } from "./relay-leaf.mjs";

export function defaultClaudeSessionsDir() {
  return path.join(os.homedir(), ".claude", "sessions");
}

// ── Claude targets ──
//
// The sessions registry holds one <pid>.json per live session. A sibling
// <pid>.<sha>.key holds the peer-pipe auth secret; this module reads only
// *.json and has no need for key material (spec safety discipline 4).
// readFile is injectable so a test can assert on which paths were opened, not
// merely that key contents stayed out of the output — an implementation that
// read every .key file and discarded it would pass the weaker check.
export function readClaudeTargets(dir, now, readFile, warnings, purpose = "legacy") {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    warnings.push(`claude registry unreadable at ${dir}: ${err.message}`);
    return [];
  }

  const targets = [];
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    let session;
    try {
      session = JSON.parse(readFile(path.join(dir, entry), "utf8"));
    } catch (err) {
      warnings.push(`claude session file ${entry} unreadable: ${err.message}`);
      continue;
    }

    // A `claude -p` spawn — including this relay's own delegate — registers
    // like any other session: kind "interactive", a live messaging socket, and
    // a name derived from its cwd. Only entrypoint tells them apart ("sdk-cli"
    // rather than "cli"). Offering one as a target would hand the caller an
    // address that stops existing seconds later, mid-turn. This is the Claude
    // analogue of filtering Codex subagent threads, and it is filtered for the
    // same reason: it is another agent's internals, not a peer.
    if (session?.entrypoint === "sdk-cli") continue;
    const pid = session?.pid;
    let nativeId = session?.sessionId;
    if (nativeId == null || nativeId === "") {
      if (purpose === "resolve") {
        warnings.push("Claude session registry entry has no native session ID");
        continue;
      }
      if (Number.isSafeInteger(pid) && pid > 0) nativeId = String(pid);
      else if (typeof pid === "string" && /^[1-9][0-9]{0,9}$/.test(pid)) nativeId = pid;
    }
    if (!inventoryText(nativeId, 256)) {
      const warning = `claude session file ${entry} has no usable session identity`;
      if (purpose === "legacy") throw new Error(warning);
      warnings.push(warning);
      continue;
    }

    const status = session.status === "busy" ? "busy" : "idle";
    const addressable = Boolean(session.messagingSocketPath);
    targets.push({
      id: nativeId,
      // For Claude the name is also the address SendMessage takes.
      name: session.name || null,
      kind: "claude",
      status,
      // Time in the current status. Only meaningful while idle, so a busy
      // session reports null rather than a number that would read as idle time.
      idleFor: status === "idle" && session.statusUpdatedAt ? now - session.statusUpdatedAt : null,
      cwd: session.cwd || null,
      // Turn counts are not in the registry. Reporting 0 would borrow the
      // "not yet addressable" meaning that 0 carries on the Codex side.
      turns: null,
      addressable,
      reason: addressable ? null : "no messagingSocketPath in registry entry",
      pid: session.pid ?? null,
      startedAt: session.startedAt ?? null,
    });
  }
  return targets;
}

function projectsDir(options = {}) {
  return options.claudeProjectsDir ?? path.join(options.profile ?? os.homedir(), ".claude", "projects");
}

// Transcript directories replace each non-alphanumeric character with a dash.
export function encodeProjectDir(cwd) {
  return String(cwd || "").replace(/[^A-Za-z0-9]/g, "-");
}

// A Claude Code transcript records {"type":"permission-mode"} with the
// session's mode when it starts and at each turn (measured on 2.1.339; a
// session started with --permission-mode manual records "default"). The last
// such record names the class. Measured on this desktop's largest transcripts:
// up to 12.4 MB between records, and some older transcripts have none.
const PROMPTING_MODES = new Set(["default", "acceptEdits", "auto", "dontAsk", "plan"]);
const MODE_SCAN_CHUNK = 1 << 20;
const MODE_SCAN_LIMIT = 16 << 20;
const MODE_MARK = Buffer.from('"type":"permission-mode"');
// Real records are under 200 bytes. A longer line is skipped unread, so one
// huge line costs a single pass rather than a re-join per chunk.
const MODE_RECORD_MAX = 4096;
const ANSWER_MARK = Buffer.from('"type":"assistant"');
const ANSWER_RECORD_MAX = 256 * 1024;
const HEAD_BYTES = 4096;

export function permissionClassOf(mode) {
  if (mode === "bypassPermissions") return "bypass";
  return PROMPTING_MODES.has(mode) ? "prompting" : null;
}

export function readClaudePermissionClass(target, options = {}) {
  return permissionClassOf(readClaudePermissionMode(target, options));
}

// The mode itself, or null when the transcript records none.
export function readClaudePermissionMode(target, options = {}) {
  return lastInTranscript(target, options, { mark: MODE_MARK, max: MODE_RECORD_MAX, pick: record =>
    record.type === "permission-mode" && record.sessionId === target.id
      ? { value: permissionClassOf(record.permissionMode) ? record.permissionMode : null } : null });
}

// The model that wrote the session's last answer, or null. Claude Code marks
// its own notices, such as an API error, with the model "<synthetic>".
export function readClaudeModel(target, options = {}) {
  return lastInTranscript(target, options, { mark: ANSWER_MARK, max: ANSWER_RECORD_MAX, pickLong: longAnswer, pick: record =>
    record.type === "assistant" && record.sessionId === target.id && !record.isSidechain &&
      typeof record.message?.model === "string" && /^[A-Za-z0-9]/.test(record.message.model) ? { value: record.message.model } : null });
}

// An answer too long to parse names its model before its text. Quotes inside a
// text are escaped, so these patterns match only the record's own fields. One
// whose model can't be read counts as unknown: an older one may be wrong.
function longAnswer(head) {
  if (/"isSidechain":\s*true/.test(head)) return null;
  const model = /"message":\s*\{\s*"model":\s*"([A-Za-z0-9][^"\\]*)"/.exec(head)?.[1];
  return model ? { value: model } : /"(type|role)":\s*"assistant"/.test(head) ? { value: null } : null;
}

// The value `pick` takes from the newest transcript record it accepts. A line
// over `max` is skipped, or judged by `pickLong` from its first bytes.
function lastInTranscript(target, options, { mark, max, pick, pickLong }) {
  if (!isThreadId(target?.id) || !target.cwd) return null;
  const folder = encodeProjectDir(target.cwd);
  if (!folder) return null;
  const file = path.join(projectsDir(options), folder, target.id + ".jsonl");
  if (path.relative(file, fs.realpathSync.native(file)) !== "") return null;
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    // Scan backwards a chunk at a time, splitting on newline bytes so no
    // character is decoded across a cut. The line cut at a chunk's start is
    // carried into the next, earlier chunk; carry is null while that line is
    // already too long to be a record. A partly written last line fails to
    // parse and is skipped.
    let end = size, carry = Buffer.alloc(0);
    while (end > 0 && size - end < MODE_SCAN_LIMIT) {
      const start = Math.max(0, end - MODE_SCAN_CHUNK);
      const chunk = Buffer.alloc(end - start);
      if (fs.readSync(fd, chunk, 0, chunk.length, start) !== chunk.length) return null;
      const buf = carry ? Buffer.concat([chunk, carry]) : chunk;
      let hi = buf.length, overlong = carry === null;
      for (;;) {
        const newline = hi > 0 ? buf.lastIndexOf(10, hi - 1) : -1;
        if (newline === -1 && start > 0) break;
        const lo = newline + 1;
        if (!overlong && hi - lo <= max && buf.subarray(lo, hi).includes(mark)) {
          let record;
          try { record = JSON.parse(buf.toString("utf8", lo, hi)); } catch { record = null; }
          const found = record && pick(record);
          if (found) return found.value;
        }
        if (pickLong && (overlong || hi - lo > max)) {
          const head = Buffer.alloc(HEAD_BYTES);
          const found = pickLong(head.toString("utf8", 0, fs.readSync(fd, head, 0, HEAD_BYTES, start + lo)));
          if (found) return found.value;
        }
        overlong = false;
        if (newline === -1) break;
        hi = newline;
      }
      carry = overlong || hi > max ? null : Buffer.from(buf.subarray(0, hi));
      end = start;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

// Whether a session is running, from the process behind its registry entry.
// The entry outlives a window that was closed or killed, so the file alone
// proves nothing, and its process number may belong to another program by now:
// only a start time that differs from the recorded one shows that. Anything
// that can't be read for a live process is unknown: continuing a session whose
// window is open splits its history. A window that ended normally leaves no
// entry, so a missing one reads as closed. Nothing reads as closed while the
// transcript is fresh: an unregistered window may be writing it. One that is
// unregistered and idle can't be seen.
const FRESH_TRANSCRIPT_MS = 2 * 60 * 1000;
function transcriptIsFresh(id, options, now) {
  const root = projectsDir(options);
  return fs.readdirSync(root).some(folder => {
    const stat = fs.statSync(path.join(root, folder, id + ".jsonl"), { throwIfNoEntry: false });
    return stat !== undefined && Math.abs(now - stat.mtimeMs) < FRESH_TRANSCRIPT_MS;
  });
}

export function readClaudePresence(id, {
  claudeSessionsDir = defaultClaudeSessionsDir(), alive = processAlive, startedOf = processStartTime, now = Date.now(), bootTimeMs = now - os.uptime() * 1000, ...options
} = {}) {
  let entries;
  try { entries = fs.readdirSync(claudeSessionsDir); } catch { return "unknown"; }
  let presence = "closed";
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    let session = null;
    try { session = JSON.parse(fs.readFileSync(path.join(claudeSessionsDir, entry), "utf8")); } catch { /* judged by its process */ }
    const pid = Number(session?.pid ?? entry.slice(0, -".json".length));
    const live = Number.isSafeInteger(pid) && pid > 0 ? alive(pid) : true;
    if (!live) continue;
    if (session?.sessionId && session.sessionId !== id) continue;
    const recorded = typeof session?.procStart === "string" && /^\d+$/.test(session.procStart) ? session.procStart : null;
    const started = recorded && startedOf(pid);
    if (started && started !== recorded) continue;
    if (!session?.sessionId) { if (presence === "closed") presence = "unknown"; continue; }
    // Older than this boot, and no start time to compare: another process may
    // hold the number now, or the clock was corrected since. Neither can be
    // told from the other.
    if (!started && Number.isFinite(session.startedAt) && session.startedAt < bootTimeMs) { presence = "unknown"; continue; }
    if (session.entrypoint !== "sdk-cli") return "open";
    presence = "running";
  }
  if (presence === "closed") {
    try { if (transcriptIsFresh(id, options, now)) return "unknown"; } catch { return "unknown"; }
  }
  return presence;
}

// Whether the session's transcript holds this relay message.
export async function claudeTranscriptHas(id, messageId, options = {}) {
  const root = projectsDir(options);
  const { createInterface } = await import("node:readline");
  for (const folder of fs.readdirSync(root)) {
    const file = path.join(root, folder, id + ".jsonl");
    if (!fs.existsSync(file)) continue;
    const stream = fs.createReadStream(file, { encoding: "utf8" });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of lines) if (line.includes('"user"') && line.includes(messageId)) return true;
    } finally { lines.close(); stream.destroy(); }
  }
  return false;
}

// The saved session and the folder it must be continued in, or null.
export async function locateClaudeSession(id, options = {}) {
  const root = projectsDir(options);
  let folders;
  try { folders = fs.readdirSync(root); } catch (err) { if (err.code === "ENOENT") return null; throw err; }
  const found = folders.filter(folder => fs.existsSync(path.join(root, folder, id + ".jsonl")));
  if (!found.length) return null;
  if (found.length > 1) return { cwd: null };
  const { createInterface } = await import("node:readline");
  const stream = fs.createReadStream(path.join(root, found[0], id + ".jsonl"), { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes('"cwd"')) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      // A session can change folder, but its transcript stays where it began.
      if (record?.sessionId === id && typeof record.cwd === "string" && encodeProjectDir(record.cwd) === found[0]) return { cwd: record.cwd };
    }
  } finally { lines.close(); stream.destroy(); }
  return { cwd: null };
}

export async function resolveClaudeReference(target, options, re, limit) {
  if (!isThreadId(target.id) || !target.cwd) return { ok: false, detail: "invalid Claude transcript binding" };
  const root = projectsDir(options);
  const folder = encodeProjectDir(target.cwd);
  if (!folder || folder === "." || folder === "..") return { ok: false, detail: "invalid transcript folder" };
  const file = path.join(root, folder, target.id + ".jsonl");
  try {
    if (path.relative(file, fs.realpathSync.native(file)) !== "") throw new Error();
    // Stream one record at a time. Stop as soon as the requested record is found.
    const { createInterface } = await import("node:readline");
    const stream = fs.createReadStream(file, { encoding: "utf8" });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (!line.includes(re)) continue;
        let record;
        try { record = JSON.parse(line); } catch { continue; }
        if (record.uuid !== re || record.sessionId !== target.id || record.isSidechain || record.isMeta ||
            !["user", "assistant"].includes(record.type) || record.message?.role !== record.type) continue;
        const content = record.message.content;
        const text = typeof content === "string" ? content : Array.isArray(content) ?
          content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n") : "";
        if (!text) break;
        return { ok: true, turnId: re, excerpt: text.slice(0, limit), truncated: text.length > limit,
          status: null, ts: record.timestamp ? Date.parse(record.timestamp) : null };
      }
    } finally { lines.close(); stream.destroy(); }
  } catch { return { ok: false, detail: "referenced transcript unavailable" }; }
  return { ok: false, detail: "no quoted text for that record in the selected session" };
}

// Claude Code writes this notice when a session holds a message for a person's
// approval instead of giving it to Claude. Its preview is one line with quotes
// removed and shows only the start of the text, so it is matched by this
// message's own ID, or by the delimiter when the delegate kept that line too.
// Measured on 2.1.354.
function isHeldNotice(record, marks) {
  return Array.isArray(marks) && record.type === "system" && record.subtype === "informational" &&
    typeof record.content === "string" && record.content.startsWith("Held peer message") &&
    marks.some(mark => record.content.includes(mark));
}

function claudeHoldMarks(text) {
  const id = /^RELAY-META .*?"message_id":"(m-[0-9a-f]{8})"/m.exec(text)?.[1];
  const nonce = /^RELAY-([0-9a-f-]{36})-BODY-BEGIN$/m.exec(text)?.[1];
  return [id && `message_id:${id}`, nonce && `RELAY-${nonce}-DELIVER-BEGIN`].filter(Boolean);
}

const HELD_DETAIL = "Held, not delivered: the recipient's window asked a person to approve this message." +
  " Unanswered, it is dropped, by default after five minutes. Check that window before sending it again." +
  " Approve it there if it is still waiting. To stop these holds, set crossSessionInbound to accept in the recipient's Claude Code user settings.";

// A message that arrives mid-turn is recorded as a queued attachment rather
// than as a user turn.
function peerText(record, id) {
  if (record.type === "user" && record.isMeta === true && record.message?.role === "user") {
    const content = record.message.content;
    return { origin: record.origin, text: typeof content === "string" ? content :
      Array.isArray(content) ? content.filter(p => p?.type === "text").map(p => p.text).join("\n") : "" };
  }
  const queued = record.type === "attachment" ? record.attachment : null;
  if (queued?.type !== "queued_command" || queued.isMeta !== true || queued.commandMode !== "prompt" ||
      record.session_id !== id || record.renderedRole !== "system" || !Array.isArray(record.rendered) ||
      typeof queued.origin?.body !== "string" || typeof queued.prompt !== "string" ||
      !queued.prompt.includes(queued.origin.body)) return {};
  return { origin: queued.origin,
    text: record.rendered.map(part => typeof part?.content === "string" ? part.content : "").join("\n") };
}

// The delegate sometimes keeps the two delimiter lines it was told to remove.
// The text between them is still byte for byte what was sent.
function sentBodies(body) {
  const inner = /^RELAY-([0-9a-f-]{36})-DELIVER-BEGIN\n([\s\S]*)\nRELAY-\1-DELIVER-END\n?$/.exec(body)?.[2];
  return inner === undefined ? [body] : [body, inner];
}

function readClaude(root, id, folder, cursor, expected) {
  if (!folder || !/^[A-Za-z0-9_.-]+$/.test(folder) || folder === "." || folder === "..") throw new Error("invalid directory");
  const file = pinnedFile(root, path.join(folder, id + ".jsonl"));
  const fd = fs.openSync(file.file, "r");
  try {
    const offset = cursor?.offset ?? file.size;
    const anchor = Buffer.alloc(Math.min(offset, 128));
    if (fs.readSync(fd, anchor, 0, anchor.length, offset - anchor.length) !== anchor.length ||
        (offset && anchor.at(-1) !== 10)) throw new Error("incomplete cursor");
    if (!cursor) return { kind: "claude", id, folder, instance: file.instance, offset, anchor: digest(anchor) };
    if (cursor.instance !== file.instance || digest(anchor) !== cursor.anchor || file.size < offset ||
        file.size - offset > MAX_INPUT) return "proof_unavailable";
    const data = Buffer.alloc(file.size - cursor.offset);
    if (fs.readSync(fd, data, 0, data.length, cursor.offset) !== data.length) return "proof_unavailable";
    const lines = data.toString("utf8").split("\n");
    lines.pop(); // A partial last record may complete during the next check.
    let held = false;
    for (const line of lines) {
      if (!line.trim()) continue;
      const record = JSON.parse(line);
      if (record?.isSidechain !== false || record.sessionId !== id) continue;
      if (isHeldNotice(record, cursor.marks)) { held = true; continue; }
      const { origin, text } = peerText(record, id);
      if (origin?.kind === "peer" && origin.verifiedLocal === true && typeof origin.body === "string" &&
          sentBodies(origin.body).some(body => digest(body) === expected) && text.includes(origin.body)) return "delivered";
    }
    return held ? "held" : "pending";
  } finally { fs.closeSync(fd); }
}

export const claudeProof = Object.freeze({
  validateId: id => matches(UUID, id),
  capture(target, options = {}) {
    return readClaude(projectsDir(options), target.id, encodeProjectDir(target.cwd));
  },
  // What a hold notice for this exact text would show, kept with the cursor.
  marks: claudeHoldMarks,
  heldDetail: HELD_DETAIL,
  verify(cursor, expected, options = {}) {
    if (!Number.isSafeInteger(cursor.offset) || cursor.offset < 0) return "proof_unavailable";
    return readClaude(projectsDir(options), cursor.id, cursor.folder, cursor, expected);
  },
});
