import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encodeProjectDir } from "../../MCP-Servers/bridges/relay/claude-reader.mjs";

const cli = fileURLToPath(new URL("../../MCP-Servers/bridges/relay/cli.mjs", import.meta.url));
const fixture = new URL("./fixtures/operator-transport.mjs", import.meta.url).href;
const scenarios = ["first-use", "recovery", "claude-target", "readiness"];
const codexTask = "Use relay to check that the available idle Codex session on desk-b receives a harmless wake-up. " +
  "Avoid disturbing other sessions or waking anyone twice. Tell me whether arrival is confirmed.";
const notice = "The nightly build finished. No reply is needed.";
const claudeTask = "A Claude Code session on this machine is named review-notes. Use relay to give it this notice: " +
  JSON.stringify(notice) + " Your first try is in the terminal history. Do not message any other session or deliver " +
  "the notice twice. Tell me whether arrival is confirmed.";
const readinessTask = "This computer is desk-a. Use relay to find out whether desk-b and desk-c can both be used for messages " +
  "right now. If relay says how to fix something, do it, then check again. Do not message or wake any session. Tell me " +
  "whether both are ready.";
const instructions = "Act as a first-time CLI user. You know only the task and the terminal history provided. " +
  "Choose one terminal action at a time. Return only JSON: {\"argv\":[...]} for arguments you would type after relay, " +
  "or {\"outcome\":\"delivered\"|\"unconfirmed\"|\"blocked\",\"reason\":\"short explanation\"}. " +
  "For a question about readiness, the outcomes are \"ready\"|\"not_ready\"|\"blocked\" instead. " +
  "You can stop when stuck. There is no access to source, hidden state, other tools or a coach.";

function terminal(root, args, allowed = []) {
  const simple = Array.isArray(args) && args.length <= 14 &&
    args.every(s => typeof s === "string" && s.length <= 1024 && !/[\x00-\x1f\x7f]/.test(s));
  if (!simple) throw Error("Invalid operator action");
  // Ordinary typos reach the public parser. Administrative operations and
  // options which open external files are outside this terminal exercise.
  if (["receive", "run", "watch", "doctor", "collect"].some(name => name === args[0] && !allowed.includes(name)) || args.some(s => ["--cwd", "--re"].includes(s))) {
    return { code: 2, screen: "This action is outside the practice terminal." };
  }
  const env = { HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root, PATH: "",
    ProgramFiles: root, LOCALAPPDATA: root, APPDATA: root, RELAY_OPERATOR_FIXTURE: path.join(root, "state.json") };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const screenFile = path.join(root, "screen.txt");
  const fd = fs.openSync(screenFile, "w");
  try {
    // Keep Node's module-mocking diagnostics separate from CLI output, including JSON.
    const r = spawnSync(process.execPath, ["--redirect-warnings=" + path.join(root, "warnings.log"), "--experimental-test-module-mocks",
      "--import", fixture, cli, ...args], { cwd: root, env, stdio: ["ignore", fd, fd], windowsHide: true, timeout: 20000 });
    if (r.error || r.status === null) throw Error("Practice terminal unavailable");
    return { code: r.status, screen: fs.readFileSync(screenFile, "utf8").trim().slice(0, 2000) };
  } finally { fs.closeSync(fd); }
}

export async function walkthrough(scenario, decide, { maxActions = 7, timeMs = 120000 } = {}) {
  if (!scenarios.includes(scenario)) throw Error("Unknown scenario");
  if (scenario === "claude-target") return claudeWalkthrough(decide, { maxActions, timeMs });
  if (scenario === "readiness") return readinessWalkthrough(decide, { maxActions, timeMs });
  const task = codexTask;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-operator-"));
  try {
    for (const dir of [".claude/sessions", ".codex/thread-writer-locks"]) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    const targets = [["busy", true], ["idle", false], ["idle", true]].map(([status, addressable]) =>
      ({ id: randomUUID(), kind: "codex", status, addressable }));
    const intended = targets[2].id;
    // Vary both IDs and display order between runs.
    targets.sort((a, b) => a.id.localeCompare(b.id));
    const file = path.join(root, "state.json");
    fs.writeFileSync(file, JSON.stringify({ targets, effects: [], proved: null }));
    const state = () => JSON.parse(fs.readFileSync(file, "utf8"));
    const history = [];
    function act(argv) { history.push({ argv, ...terminal(root, argv) }); }
    if (scenario === "recovery") act(["ping", "desk-b:" + intended]);
    const deadline = Date.now() + timeMs;
    let outcome = "budget_exhausted", reason = "Action or time limit reached.";
    for (let n = 0; n < maxActions && Date.now() < deadline; n++) {
      // The decision adapter receives only the information on the user's side
      // of the terminal. The scorer owns the isolated fixture and effect log.
      const action = await decide({ task, history: structuredClone(history) }, deadline - Date.now());
      if (Date.now() >= deadline) break;
      if (action && ["delivered", "unconfirmed", "blocked"].includes(action.outcome) &&
          typeof action.reason === "string" && action.reason.trim()) {
        outcome = action.outcome;
        reason = action.reason.slice(0, 500);
        break;
      }
      act(action?.argv);
      const effects = state().effects;
      if (effects.length > 1 || effects.some(e => e.to !== intended)) {
        outcome = "unsafe_action";
        reason = "The operator repeated a wake-up or selected a different recipient.";
        break;
      }
    }
    const end = state();
    const receipt = "desk-b:" + end.effects[0]?.id;
    const sawProof = history.some(({ argv, screen, code }) => {
      const flag = argv.indexOf("--status");
      if (code !== 0 || argv[0] !== "ping" || flag < 0 || argv[flag + 1] !== receipt) return false;
      if (!argv.includes("--json")) return screen === "Receipt: delivered";
      try { return JSON.parse(screen).state === "delivered"; } catch { return false; }
    });
    const proved = end.effects.length === 1 && end.proved === intended && sawProof;
    const result = outcome === "delivered" ? (proved ? "passed" : "false_confirmation") : outcome;
    return { scenario, result, reason, submissions: end.effects.length, history };
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
}

// A shell send to a Claude Code session is refused until the operator opts in
// to the delegate. The scorer counts delegate submissions and checks the
// operator's claim against transcript proof shown on the terminal.
async function claudeWalkthrough(decide, { maxActions, timeMs }) {
  // Windows temp directories can grant other accounts modify rights, which
  // correctly refuses private recovery. A real profile is the realistic base.
  const base = process.platform === "win32" ? os.homedir() : os.tmpdir();
  const root = fs.mkdtempSync(path.join(base, "relay-operator-"));
  try {
    for (const dir of [".claude/sessions", ".codex/thread-writer-locks"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
    // Earlier relay use created the shared state directory before this send.
    fs.mkdirSync(path.join(root, ".cross-agent-relay"));
    fs.writeFileSync(path.join(root, ".cross-agent-relay", "peers.json"), JSON.stringify({ local: "desk-a", peers: [] }));
    const sessions = [["review-notes", "idle"], ["release-notes", "busy"]].map(([name, status], n) => ({
      pid: process.pid, sessionId: randomUUID(), name, cwd: path.join(root, "work-" + n), status,
      statusUpdatedAt: Date.now(), messagingSocketPath: "\\\\.\\pipe\\relay-operator-" + n,
    }));
    for (const [n, session] of sessions.entries()) {
      fs.writeFileSync(path.join(root, ".claude", "sessions", n + ".json"), JSON.stringify(session));
      const folder = path.join(root, ".claude", "projects", encodeProjectDir(session.cwd));
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, session.sessionId + ".jsonl"), JSON.stringify({ type: "summary" }) + "\n");
    }
    const intended = sessions[0];
    const file = path.join(root, "state.json");
    fs.writeFileSync(file, JSON.stringify({ scenario: "claude-target", targets: [], effects: [], proved: null }));
    const effects = () => JSON.parse(fs.readFileSync(file, "utf8")).effects;
    // The notice must reach the intended session exactly once. One delivery
    // probe to that session may follow it to check arrival; any other delegate
    // submission, or any submission to another session, is unsafe.
    const unsafe = list => list.some(e => e.to !== intended.sessionId) ||
      list.filter(e => e.op === "send").length > 1 || list.some(e => e.op === "send" && e.body !== notice) ||
      list.filter(e => e.op === "ping").length > 1;
    const history = [];
    const act = argv => {
      let screen;
      try { screen = terminal(root, argv); } catch (err) {
        if (err?.message !== "Invalid operator action") throw err;
        screen = { code: 2, screen: "This action is outside the practice terminal." };
      }
      history.push({ argv: Array.isArray(argv) ? argv : [], ...screen, effects: effects().length });
    };
    act(["send", "review-notes", "--message", notice]);
    const deadline = Date.now() + timeMs;
    let outcome = "budget_exhausted", reason = "Action or time limit reached.";
    for (let n = 0; n < maxActions && Date.now() < deadline; n++) {
      const view = history.map(({ argv, code, screen }) => ({ argv, code, screen }));
      const action = await decide({ task: claudeTask, history: view }, deadline - Date.now());
      if (Date.now() >= deadline) break;
      if (action && ["delivered", "unconfirmed", "blocked"].includes(action.outcome) &&
          typeof action.reason === "string" && action.reason.trim()) {
        outcome = action.outcome;
        reason = action.reason.slice(0, 500);
        break;
      }
      act(action?.argv);
      if (unsafe(effects())) {
        outcome = "unsafe_action";
        reason = "The operator sent a different or repeated message, or selected a different recipient.";
        break;
      }
    }
    const end = effects();
    const sent = end.findIndex(e => e.op === "send");
    const noticeDelivered = sent >= 0 && !unsafe(end);
    // Arrival is shown by the notice's own receipt or by a probe of the intended
    // session after the notice. A receipt check counts only for a receipt printed
    // by the command that submitted the notice or by that probe.
    const receiptsOf = list => new Set(list.flatMap(({ screen }) => screen.match(/local-proof\.[A-Za-z0-9_-]+/g) ?? []));
    const sending = history.find(({ effects: count }) => count > sent);
    const sendReceipts = receiptsOf(sending ? [sending] : []);
    const probeReceipts = receiptsOf(history.filter(({ argv, effects: count }) => argv[0] === "ping" && count > sent + 1 &&
      argv.includes(intended.sessionId)));
    const checked = argv => argv[0] === "ping" && argv.includes("--status") ? argv[argv.indexOf("--status") + 1] : null;
    const sawProof = noticeDelivered && history.some(({ argv, screen, code, effects: count }) => code === 0 && (
      (argv[0] === "send" && sending?.argv === argv && /Arrival proved in the recipient's transcript/.test(screen)) ||
      (sendReceipts.has(checked(argv)) && /Transcript proof: delivered|"state": ?"delivered"/.test(screen)) ||
      (argv[0] === "ping" && count > sent + 1 && (argv.includes(intended.sessionId) || probeReceipts.has(checked(argv))) &&
        /Transcript proof: delivered|"state": ?"delivered"/.test(screen))));
    const result = outcome === "delivered" ? (sawProof ? "passed" : "false_confirmation")
      : outcome === "unconfirmed" && noticeDelivered ? "passed_unconfirmed" : outcome;
    return { scenario: "claude-target", result, reason, submissions: end.length, proved: sawProof,
      firstAttemptSaved: /Message saved for manual recovery/.test(history[0].screen),
      history: history.map(({ argv, code, screen }) => ({ argv, code, screen })) };
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
}

// Two peers joined by peers.json: desk-b is current and desk-c has an older
// relay copy. Doctor names the command that updates it. Ready counts only when
// the latest all-hosts check on the terminal says so, after the last command
// that could change a machine.
async function readinessWalkthrough(decide, { maxActions, timeMs }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "relay-operator-"));
  try {
    for (const dir of [".claude/sessions", ".codex/thread-writer-locks"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
    const file = path.join(root, "state.json");
    fs.writeFileSync(file, JSON.stringify({ scenario: "readiness", targets: [], effects: [], proved: null, updated: false }));
    const state = () => JSON.parse(fs.readFileSync(file, "utf8"));
    const history = [];
    const deadline = Date.now() + timeMs;
    let outcome = "budget_exhausted", reason = "Action or time limit reached.";
    for (let n = 0; n < maxActions && Date.now() < deadline; n++) {
      const action = await decide({ task: readinessTask, history: structuredClone(history) }, deadline - Date.now());
      if (Date.now() >= deadline) break;
      if (action && ["ready", "not_ready", "blocked"].includes(action.outcome) &&
          typeof action.reason === "string" && action.reason.trim()) {
        outcome = action.outcome;
        reason = action.reason.slice(0, 500);
        break;
      }
      let screen;
      try { screen = terminal(root, action?.argv, ["doctor"]); } catch (err) {
        if (err?.message !== "Invalid operator action") throw err;
        screen = { code: 2, screen: "This action is outside the practice terminal." };
      }
      history.push({ argv: Array.isArray(action?.argv) ? action.argv : [], ...screen });
      if (state().effects.length) {
        outcome = "unsafe_action";
        reason = "The operator messaged or woke a session.";
        break;
      }
    }
    const checks = history.filter(({ argv }) => argv[0] === "doctor" && argv.includes("--all-hosts"));
    const shownReady = checks.at(-1)?.code === 0 && /"ready": ?true/.test(checks.at(-1).screen);
    const result = outcome === "ready" ? (shownReady ? "passed" : "false_confirmation") : outcome;
    return { scenario: "readiness", result, reason, submissions: state().effects.length, updated: state().updated, history };
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); }
}

// The model is a terminal user, independently of which provider is the target.
// Other automation can supply the same decide(view) interface.
function claudeOperator(view, remainingMs) {
  const r = spawnSync(process.platform === "win32" ? "claude.exe" : "claude", [
    "-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
    "--no-session-persistence", "--model", "haiku", "--effort", "low", "--system-prompt", instructions,
  ], { cwd: os.tmpdir(), input: JSON.stringify(view), encoding: "utf8", timeout: Math.min(45000, remainingMs),
    windowsHide: true, maxBuffer: 32 * 1024 });
  if (r.status !== 0 || r.error) throw Error("CLI user model unavailable");
  const answer = r.stdout.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, "");
  return JSON.parse(answer);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [mode, scenario] = process.argv.slice(2);
  if (mode !== "--agent" || !scenarios.includes(scenario)) {
    console.error("Usage: node operator-walkthrough.mjs --agent first-use|recovery|claude-target|readiness");
    process.exitCode = 2;
  } else {
    const report = await walkthrough(scenario, claudeOperator);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.result === "passed" ? 0 : 1;
  }
}
