#!/usr/bin/env node
// install.mjs - central orchestrator for the AI-Tools MCP bridge installer.
//
// This script is the brains. install.bat / install.ps1 are GUI thin wrappers
// that gather workspace path via Windows dialogs and invoke this script with
// flags. Running this script directly from a TTY also works.
//
// Modes:
//   install      (default) interactive setup for a workspace
//   --doctor     read-only health check of the workspace
//   --update     force a GitHub update check + cache refresh
//   --bridges=a,b  non-interactive selection
//   --workspace=PATH  override workspace (default: cwd)
//   --enable-update-checks   write a CCD SessionStart hook for daily nudges
//
// Repo: https://github.com/noahbutcher97/AI-Tools

import { readFileSync, existsSync, writeFileSync, mkdirSync, statSync, readdirSync, unlinkSync, rmSync } from "fs";
import { fileURLToPath, pathToFileURL } from "url";
import { dirname, resolve } from "path";
import { spawnSync } from "child_process";
import { createHash } from "crypto";

import { safePath, safeJoin } from "./lib/safepath.mjs";
import {
  ask, askSecret, confirm, multiSelect, openInBrowser,
  printSection, printStep, printInfo, printOk, printErr, printWarn,
} from "./lib/prompts.mjs";
import {
  loadWorkspaceConfig,
  assertWorkspaceConfigReadable,
  setBridgeInConfig,
  disableBridgeInConfig,
  writeWorkspaceConfig,
  ensureSecretIgnored,
  SECRET_FILE,
} from "./lib/mcp-config.mjs";
import { runWorkspaceDoctor, formatDoctorReport } from "./lib/doctor.mjs";
import {
  createBridgeResult,
  setStage,
  finalizeBridgeResult,
  exitCodeForResults,
  validateRequestedBridges,
  formatInstallSummary,
} from "./lib/install-results.mjs";
import { writeInstallReceipt } from "./lib/receipt.mjs";
import { getLatestRelease, downloadToBuffer } from "./lib/github.mjs";
import { isCheckRateLimited, writeLastCheck, readLastCheck, bridgeVersionDir } from "./lib/cache.mjs";

// ───────────────────────────────────────────────────────────────────────
// Locate ourselves + locate the MCP-Servers tree
// ───────────────────────────────────────────────────────────────────────
// Layout: <ai-tools-root>/Installers/MCP-Suite/install.mjs (this file)
//         <ai-tools-root>/MCP-Servers/manifest.json + bridges/
//
// Override with MCP_SERVERS_ROOT env var if the layout differs.
// Otherwise, walk up looking for a sibling MCP-Servers/ directory.

const __dirname = dirname(fileURLToPath(import.meta.url));

function findMcpServersRoot(startDir) {
  // Inputs: MCP_SERVERS_ROOT env (user's own env, validated via safePath)
  // or startDir (this script's own __dirname — not external input).
  // Single-user dev tool; CWE-22 attack vector doesn't apply here.
  if (process.env.MCP_SERVERS_ROOT) {
    return safePath(process.env.MCP_SERVERS_ROOT, { label: "MCP_SERVERS_ROOT" });
  }
  // nosemgrep
  let dir = resolve(startDir);
  // nosemgrep
  const root = resolve("/");
  while (dir !== root) {
    // nosemgrep
    const candidate = safeJoin(dir, "MCP-Servers", "manifest.json");
    // nosemgrep
    if (existsSync(candidate)) return safeJoin(dir, "MCP-Servers");
    // nosemgrep
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  // Fallback: assume default layout (Installers/<name>/ -> ../../MCP-Servers)
  // nosemgrep
  return resolve(startDir, "..", "..", "MCP-Servers");
}

const MCP_SERVERS_ROOT = findMcpServersRoot(__dirname);
const ROOT_MANIFEST_PATH = safeJoin(MCP_SERVERS_ROOT, "manifest.json");

function loadRootManifest() {
  if (!existsSync(ROOT_MANIFEST_PATH)) {
    console.error(`Root manifest.json not found at ${ROOT_MANIFEST_PATH}`);
    console.error(`Set MCP_SERVERS_ROOT env var or run from inside an AI-Tools checkout.`);
    process.exit(2);
  }
  return JSON.parse(readFileSync(ROOT_MANIFEST_PATH, "utf-8"));
}

// ───────────────────────────────────────────────────────────────────────
// CLI args
// ───────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = {
    mode: "install",
    workspace: null,
    bridges: null,
    update: false,
    enableUpdateChecks: false,
    nonInteractive: false,
    fieldOverrides: {}, // { FIELD_NAME: "value" } populated by --field=K=V
  };
  for (const a of argv.slice(2)) {
    if (a === "--doctor") args.mode = "doctor";
    else if (a === "--update") args.update = true;
    else if (a === "--enable-update-checks") args.enableUpdateChecks = true;
    else if (a === "--non-interactive") args.nonInteractive = true;
    else if (a.startsWith("--workspace=")) args.workspace = a.slice("--workspace=".length);
    else if (a.startsWith("--bridges=")) {
      args.bridges = a
        .slice("--bridges=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a.startsWith("--field=")) {
      // --field=KEY=VALUE — VALUE may itself contain '=' (e.g. base64 tokens).
      const kv = a.slice("--field=".length);
      const eq = kv.indexOf("=");
      if (eq <= 0) {
        console.error(`Invalid --field syntax: '${a}'. Expected --field=KEY=VALUE.`);
        process.exit(2);
      }
      args.fieldOverrides[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else if (a === "--help" || a === "-h") {
      printHelp();
      process.exit(0);
    }
  }
  return args;
}

function printHelp() {
  console.log(`
AI-Tools MCP Bridge Installer

Usage: node install.mjs [options]

Options:
  --workspace=PATH         Workspace dir (default: current directory)
  --bridges=NAMES          Comma-separated bridges to enable (skips menu)
  --non-interactive        Resolve all fields from saved values + auto-detect +
                           defaults + --field overrides; never prompt. Fails
                           fast if a required field can't be resolved.
  --field=KEY=VALUE        Override a single field for this run (highest
                           priority — beats saved values). Repeatable.
  --doctor                 Inspect workspace config; no prompts
  --update                 Force cache refresh + redownload remote bridges
  --enable-update-checks   Add a daily update-nudge to CCD SessionStart hook
  --help                   Show this help

Examples:
  Wire atlassian + perforce into a workspace without prompts (replace every value with your own):
    node install.mjs --workspace=D:/UnrealProjects/5.6/SampleGame \\
      --bridges=atlassian,perforce --non-interactive \\
      --field=P4DEPOT=Project1/Sample-Game \\
      --field=ATLASSIAN_SITE_NAME=example-site \\
      --field=ATLASSIAN_USER_EMAIL=you@example.com
`);
}

// ───────────────────────────────────────────────────────────────────────
// Update check (non-blocking, throttled to once per 24h)
// ───────────────────────────────────────────────────────────────────────

async function maybeCheckForUpdates(rootManifest, force) {
  const repo = parseRepoFromHomepage(rootManifest.homepage);
  if (!repo) return;

  if (!force && isCheckRateLimited(repo)) {
    return;
  }

  try {
    const latest = await getLatestRelease(repo);
    writeLastCheck(repo, { tag: latest?.tag || null });
    if (!latest) return;
    if (latest.tag && latest.tag !== `v${rootManifest.version}` && latest.tag !== rootManifest.version) {
      console.log(`\n  >> Update available: ${latest.tag} (you have v${rootManifest.version})`);
      console.log(`     https://github.com/${repo}/releases/latest`);
      console.log(`     Run install.bat --update to refresh.\n`);
    }
  } catch (e) {
    // Update check is best-effort — never fail the install over it.
    if (force) console.error(`Update check failed: ${e.message}`);
  }
}

function parseRepoFromHomepage(homepage) {
  if (!homepage) return null;
  const m = /github\.com\/([^/]+\/[^/]+)/.exec(homepage);
  return m ? m[1] : null;
}

// ───────────────────────────────────────────────────────────────────────
// Bridge source resolution (co-located vs remote-repo)
// ───────────────────────────────────────────────────────────────────────

function bridgeSourceDir(bridgeEntry, bridgeName) {
  const src = bridgeEntry.source;
  if (!src) throw new Error(`Bridge '${bridgeName}' missing source declaration`);
  if (src.type === "co-located") {
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
    return safeJoin(MCP_SERVERS_ROOT, src.path);
  }
  if (src.type === "remote-repo") {
    // Returned path may not exist yet — caller fetches if needed
    return bridgeVersionDir(bridgeName, "remote");
  }
  throw new Error(`Bridge '${bridgeName}' has unsupported source.type: ${src.type}`);
}

async function ensureBridgeAvailable(bridgeEntry, bridgeName, opts = {}) {
  const { forceRefresh = false } = opts;
  const src = bridgeEntry.source;
  if (src.type === "co-located") {
    const dir = bridgeSourceDir(bridgeEntry, bridgeName);
    if (!existsSync(dir)) throw new Error(`Co-located bridge missing on disk: ${dir}`);
    // Self-bootstrap node_modules so a fresh clone of AI-Tools is runnable
    // without manual `npm install` in each bridge dir. Idempotent — skipped
    // when the lockfile hash matches the saved state. --update bypasses the
    // skip and forces a re-install (transitive-dep refresh path).
    const depInstallFailures = [];
    try {
      installNodeDepsRecursive(dir, { force: forceRefresh });
    } catch (e) {
      printWarn(`Dep install for co-located bridge '${bridgeName}' failed: ${e.message}`);
      printWarn(`Bridge may not start until you run 'npm install' manually in ${dir}`);
      depInstallFailures.push({ dir, message: e.message });
    }
    return { dir, depInstallFailures };
  }
  if (src.type === "remote-repo") {
    const dir = bridgeVersionDir(bridgeName, "remote");
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
    const cached = existsSync(safeJoin(dir, "manifest.json"));

    if (cached && forceRefresh) {
      // --update path: blow away the cache so fetchRemoteBridge does a
      // clean re-download + re-install. (Idempotent npm-state file is
      // discarded along with the rest, so the new install always runs.)
      console.log(`  Refreshing cache for ${bridgeName} (--update)...`);
      try { rmSync(dir, { recursive: true, force: true }); }
      catch (e) { printWarn(`Could not remove cache dir ${dir}: ${e.message}`); }
    } else if (cached) {
      // Cache hit. Still run the dep installer because (a) caches written
      // by older installer versions may have no node_modules at all, and
      // (b) it's idempotent — skips when the lockfile hash is unchanged.
      const depInstallFailures = [];
      try {
        installNodeDepsRecursive(dir);
      } catch (e) {
        printWarn(`Dep install in cache failed: ${e.message}`);
        printWarn(`Bridge may not start until you run 'npm install' manually in ${dir}`);
        depInstallFailures.push({ dir, message: e.message });
      }
      return { dir, depInstallFailures };
    }
    console.log(`  Downloading ${bridgeName} from github.com/${src.repo}...`);
    await fetchRemoteBridge(src, dir);
    return { dir, depInstallFailures: [] };
  }
  throw new Error(`Unsupported source type for ${bridgeName}`);
}

async function fetchRemoteBridge(src, targetDir) {
  // Use GitHub's tarball endpoint via downloadToBuffer + tar via Node
  const release = await getLatestRelease(src.repo);
  const url = release?.tarballUrl || `https://api.github.com/repos/${src.repo}/tarball/HEAD`;
  const buf = await downloadToBuffer(url);
  mkdirSync(targetDir, { recursive: true });

  // Extract via system `tar` (available on Win10+). Write the tarball to
  // a temp file then extract. Simpler than implementing tar in JS.
  //
  // GNU tar (which Git for Windows ships) treats `host:path` as a remote
  // spec — so `tar -xzf C:/Users/...` errors with "Cannot connect to C:
  // resolve failed". To stay compatible with both GNU tar and bsdtar
  // without conditional flags, chdir into the target dir and use a
  // relative tarball path (no drive letters in args).
  const tmpFile = safeJoin(targetDir, "_download.tar.gz");
  writeFileSync(tmpFile, buf);
  const r = spawnSync("tar", ["-xzf", "_download.tar.gz", "--strip-components=1"], {
    encoding: "utf-8",
    timeout: 120000,
    cwd: targetDir,
    shell: false,
  });
  if (r.status !== 0) {
    throw new Error(`tar extraction failed: ${r.stderr || r.stdout}`);
  }
  try {
    unlinkSync(tmpFile);
  } catch { /* ignore */ }

  // Install Node deps for any package.json found in the bundle. Without
  // this, the bridge's first import (e.g. @modelcontextprotocol/sdk) fails
  // and Code drops it from the tool list with no surfaced error. Forcing
  // refresh because this is a fresh extraction (no prior state to compare).
  installNodeDepsRecursive(targetDir, { force: true });
}

// ───────────────────────────────────────────────────────────────────────
// npm install for downloaded bridges
//
// Tarballs from GitHub don't include node_modules (gitignored), so a freshly
// extracted bridge will fail to start until its deps are installed. This
// helper walks the bundle (bounded depth) and runs npm install — or npm ci
// if a lockfile is present — in every subdir that has declared deps.
//
// Idempotency: after a successful install, the lockfile's SHA-256 is
// recorded in .npm-deps-state.json. Subsequent calls hash the current
// lockfile and skip install when it matches. Pass {force:true} to bypass.
// ───────────────────────────────────────────────────────────────────────

const NPM_INSTALL_TIMEOUT_MS = 300_000; // 5 minutes — typical bridge installs in <30s
const NPM_DEPS_STATE_FILE = ".npm-deps-state.json";
const NPM_DEPS_WALK_MAX_DEPTH = 2; // bridge root + immediate subdirs (UEMCP has /server)
const NPM_DEPS_WALK_SKIP_DIRS = new Set(["node_modules", "plugin", "docs", ".git"]);

function hashFile(path) {
  // Inputs come from safeJoin'd paths anchored to the validated bridge dir.
  if (!existsSync(path)) return null;
  const h = createHash("sha256");
  h.update(readFileSync(path));
  return h.digest("hex");
}

function readDepsState(dir) {
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
  const path = safeJoin(dir, NPM_DEPS_STATE_FILE);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, "utf-8")); } catch { return null; }
}

function writeDepsState(dir, state) {
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
  const path = safeJoin(dir, NPM_DEPS_STATE_FILE);
  writeFileSync(path, JSON.stringify(state, null, 2) + "\n", "utf-8");
}

function pkgHasDeclaredDeps(pkg) {
  if (!pkg) return false;
  return Object.keys(pkg.dependencies || {}).length > 0 ||
         Object.keys(pkg.devDependencies || {}).length > 0;
}

/**
 * Run npm install / npm ci in any package.json-bearing dir under rootDir.
 *
 * @param {string} rootDir - validated absolute path to a bridge bundle root
 * @param {object} [opts]
 * @param {boolean} [opts.force=false] - run npm install even if the
 *   lockfile hash matches the saved state (use after fresh tarball extract)
 * @returns {Array<{dir, command, status, skipped?: boolean, reason?: string}>}
 */
export function installNodeDepsRecursive(rootDir, opts = {}) {
  const { force = false } = opts;
  const results = [];
  const stack = [{ dir: rootDir, depth: 0 }];

  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    if (depth > NPM_DEPS_WALK_MAX_DEPTH) continue;

    // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
    const pkgPath = safeJoin(dir, "package.json");
    if (existsSync(pkgPath)) {
      let pkg = null;
      try { pkg = JSON.parse(readFileSync(pkgPath, "utf-8")); } catch { /* ignore */ }

      if (pkgHasDeclaredDeps(pkg)) {
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
        const lockPath = safeJoin(dir, "package-lock.json");
        const hasLock = existsSync(lockPath);
        const command = hasLock ? "ci" : "install";

        // Idempotency check: skip if lockfile hash matches saved state
        // and node_modules already exists. Force overrides.
        const state = readDepsState(dir);
        const currentHash = hasLock ? hashFile(lockPath) : null;
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
        const nmExists = existsSync(safeJoin(dir, "node_modules"));

        if (!force && nmExists && hasLock && state?.lockHash && state.lockHash === currentHash) {
          results.push({ dir, command, status: 0, skipped: true, reason: "lockfile-unchanged" });
          // Don't recurse below an already-installed package — its
          // node_modules will contain its own nested package.jsons.
        } else {
          console.log(`  Running 'npm ${command}' in ${dir}...`);
          // Windows: npm is a .cmd batch wrapper. Node 18.20+ rejects
          // spawnSync("npm.cmd") directly with EINVAL (BatBadBut hardening,
          // CVE-2024-27980). Mirror the pattern used by runBridgeOwnSetup
          // for .bat/.cmd files: launch via `cmd.exe /c npm.cmd <args>`.
          // POSIX: spawn npm directly. shell:false stays on both paths.
          const isWin = process.platform === "win32";
          const launcher     = isWin ? "cmd.exe" : "npm";
          const launcherArgs = isWin
            ? ["/c", "npm.cmd", command, "--no-audit", "--no-fund"]
            : [command, "--no-audit", "--no-fund"];
          // Security: launcher is one of {cmd.exe, npm} (platform-fixed),
          // launcherArgs is an array of constant strings (no user input),
          // shell:false explicit, cwd is a safeJoin'd absolute path. The
          // /c arguments to cmd.exe are treated as separate tokens because
          // shell:false bypasses cmd's command-line parsing.
          // nosemgrep: javascript.lang.security.audit.detect-child-process.detect-child-process,javascript.lang.security.detect-child-process.detect-child-process,javascript.lang.security.audit.dangerous-spawn-shell.dangerous-spawn-shell
          const r = spawnSync(launcher, launcherArgs, {
            cwd: dir,
            encoding: "utf-8",
            shell: false,
            timeout: NPM_INSTALL_TIMEOUT_MS,
          });
          // Stream npm output to the parent stderr so the user sees
          // progress (and any peer-dep warnings) without depending on
          // stdio:inherit semantics.
          if (r.stdout) process.stdout.write(r.stdout);
          if (r.stderr) process.stderr.write(r.stderr);
          results.push({ dir, command, status: r.status });
          if (r.status !== 0) {
            const code = r.error?.code;
            if (code === "ENOENT") {
              throw new Error(
                `'npm' not found on PATH. Install Node.js (which includes npm) and re-run.`,
              );
            }
            const exitDesc = r.status !== null
              ? `exit ${r.status}`
              : (r.signal ? `signal ${r.signal}` : `error ${code || "unknown"}: ${r.error?.message || "(no detail)"}`);
            throw new Error(
              `npm ${command} failed in ${dir} (${exitDesc}). ` +
              `The bridge will not be runnable until deps are installed.`,
            );
          }
          // Success — record state for next-run idempotency.
          writeDepsState(dir, {
            command,
            installedAt: new Date().toISOString(),
            lockHash: currentHash,
            lockFile: hasLock ? "package-lock.json" : null,
          });
        }
        // Don't descend — package boundaries shouldn't recurse.
        continue;
      }
    }

    // Walk subdirs (skip noise + already-installed deps)
    if (depth < NPM_DEPS_WALK_MAX_DEPTH) {
      let entries = [];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { /* ignore */ }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (NPM_DEPS_WALK_SKIP_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith(".")) continue;
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
        stack.push({ dir: safeJoin(dir, entry.name), depth: depth + 1 });
      }
    }
  }

  return results;
}

// ───────────────────────────────────────────────────────────────────────
// Bridge manifest loading + auto-detect helpers
// ───────────────────────────────────────────────────────────────────────

function loadBridgeManifest(bridgeDir) {
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
  const path = safeJoin(bridgeDir, "manifest.json");
  if (!existsSync(path)) {
    throw new Error(`Bridge manifest.json not found at ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf-8"));
}

function autoDetect(bridgeManifest, workspaceDir) {
  const ad = bridgeManifest.autoDetect;
  if (!ad) return {};
  if (ad.type === "p4config") {
    return detectP4Config(workspaceDir, ad.files || [".p4config"]);
  }
  if (ad.type === "uproject") {
    return detectUproject(workspaceDir);
  }
  return {};
}

function detectP4Config(workspaceDir, files) {
  const out = {};
  for (const fname of files) {
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
    const path = safeJoin(workspaceDir, fname);
    if (!existsSync(path)) continue;
    try {
      const lines = readFileSync(path, "utf-8").split(/\r?\n/);
      for (const line of lines) {
        const m = /^([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m) continue;
        const [, key, value] = m;
        if (value === "" || value.startsWith("#")) continue;
        if (out[key] === undefined) out[key] = value;
      }
    } catch { /* ignore */ }
  }
  return out;
}

function detectUproject(workspaceDir) {
  const stack = [workspaceDir];
  // BFS shallow scan: workspace + 1 level of subdirs
  for (let depth = 0; depth < 2 && stack.length > 0; depth++) {
    const next = [];
    for (const dir of stack) {
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.endsWith(".uproject")) {
            return {
              UNREAL_PROJECT_ROOT: dir.replace(/\\/g, "/"),
              UNREAL_PROJECT_NAME: entry.name.replace(/\.uproject$/, ""),
            };
          }
          if (entry.isDirectory() && !entry.name.startsWith(".")) {
            // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
            next.push(safeJoin(dir, entry.name));
          }
        }
      } catch { /* ignore */ }
    }
    stack.length = 0;
    stack.push(...next);
  }
  return {};
}

function detectGitEmail() {
  const r = spawnSync("git", ["config", "--get", "user.email"], { encoding: "utf-8" });
  if (r.status !== 0) return null;
  let raw = (r.stdout || "").trim();
  // Strip surrounding quotes (some shells / git configs include them literally)
  raw = raw.replace(/^['"]+|['"]+$/g, "").trim();
  return raw || null;
}

// Normalize a value before use: trim whitespace + strip surrounding quotes.
// Saved configs may have stray quotes from a previous install run (e.g.,
// when git config returned its value quoted). Always normalize on read so
// historical pollution is cleaned automatically.
function normalizeValue(value) {
  if (typeof value !== "string") return value;
  return value.trim().replace(/^['"]+|['"]+$/g, "").trim();
}

// ───────────────────────────────────────────────────────────────────────
// Credential flow per bridge
// ───────────────────────────────────────────────────────────────────────

async function gatherCredentials(bridgeManifest, autoDetected, existingPublic, existingSecrets, opts = {}) {
  const { nonInteractive = false, fieldOverrides = {} } = opts;
  const publicValues = {};
  const secretValues = {};

  for (const field of bridgeManifest.fields) {
    // Resolve the best-guess current value AND identify its source so we
    // can label it accurately. (Auto-detected != saved-existing!)
    // ALL values are normalized (trim + strip surrounding quotes) before use,
    // because a previous install run may have saved a noisy value.
    //
    // Resolution order (highest priority first):
    //   1. --field=KEY=VALUE override (explicit operator intent — even
    //      beats saved values, so an operator can correct stale config)
    //   2. existing secret value (saved in .mcp.local.json)
    //   3. existing public value (saved in .mcp.json)
    //   4. auto-detected (.p4config etc.)
    //   5. git-config-email (for atlassian's email field)
    //   6. manifest default
    let value = undefined;
    let source = "";

    if (fieldOverrides[field.name] !== undefined && fieldOverrides[field.name] !== "") {
      value = normalizeValue(fieldOverrides[field.name]);
      source = "--field override";
    } else if (existingSecrets[field.name] !== undefined && existingSecrets[field.name] !== "") {
      value = normalizeValue(existingSecrets[field.name]);
      source = "saved";
    } else if (existingPublic[field.name] !== undefined && existingPublic[field.name] !== "") {
      value = normalizeValue(existingPublic[field.name]);
      source = "saved";
    } else if (autoDetected[field.name] !== undefined && autoDetected[field.name] !== "") {
      value = normalizeValue(autoDetected[field.name]);
      source = "auto-detected";
    } else if (field.autoDetect === "git-config-email") {
      const email = detectGitEmail();
      if (email) {
        value = normalizeValue(email);
        source = "from git config user.email";
      }
    } else if (field.default !== undefined && field.default !== "") {
      value = normalizeValue(field.default);
      source = "default";
    }

    // Non-interactive shortcut: never prompt, never open URLs. Just consume
    // the resolved value (if any) and fail-fast for missing required fields.
    if (nonInteractive) {
      if (value !== undefined && value !== "") {
        const display = field.secret ? `<${String(value).length} chars hidden>` : value;
        printInfo(`${field.name} (${source}): ${display}`);
        if (field.secret) secretValues[field.name] = value;
        else publicValues[field.name] = value;
      } else if (field.required) {
        throw new Error(
          `Required field ${field.name} not resolved in non-interactive mode. ` +
          `Provide via --field=${field.name}=VALUE, or save it to ` +
          `.mcp.json/.mcp.local.json before re-running.`,
        );
      }
      continue;
    }

    // ─── Interactive path (unchanged from previous behavior) ─────────

    // Section header for the field (consistent across bridges)
    printStep(field.label + (field.required ? " (required)" : " (optional)"));
    if (field.instructions && field.instructions.length > 0) {
      for (const line of field.instructions) printInfo(line);
    }

    // Show the suggested value (if any) so user knows what they'd be accepting.
    // Source label tells them where it came from so they can decide.
    if (value !== undefined && value !== "") {
      const display = field.secret ? `<${String(value).length} chars hidden>` : value;
      printInfo(`Current value (${source}): ${display}`);
    }

    // If this field has an associated URL (token-creation page, etc.), offer
    // to open it. Default to YES when there's no existing/detected value
    // (user probably needs to acquire one); default to NO if we already have
    // a value (user can press Enter to keep, doesn't need a new token).
    if (field.openUrl) {
      const defaultOpen = !(value !== undefined && value !== "");
      const wantOpen = await confirm(`  Open ${field.openUrl} in browser?`, defaultOpen);
      if (wantOpen) {
        const ok = openInBrowser(field.openUrl);
        if (!ok) printWarn(`Could not auto-open. Visit manually: ${field.openUrl}`);
      }
    }

    // Prompt for the value. Press Enter to accept the shown default,
    // type to override. (Validation failure triggers the retry loop in
    // runInstall — see below — which carries forward what was entered
    // so user only re-types the bits that need fixing.)
    let entered;
    if (field.secret) {
      const hint = value !== undefined && value !== ""
        ? "press Enter to keep current, or paste a new value"
        : "paste value (or press Enter to skip if optional)";
      entered = await askSecret(`  ${hint}`);
      if (entered === "" && value !== undefined && value !== "") {
        entered = value; // keep existing
      }
    } else {
      const { label, fallback } = fieldPrompt(field, value);
      entered = await ask(`  ${label}`, fallback);
    }

    // Validate non-empty for required fields
    if ((entered === undefined || entered === "") && field.required) {
      printErr(`${field.name} is required.`);
      const retry = field.secret
        ? await askSecret(`  ${field.label} (required, paste value)`)
        : await ask(`  ${field.label} (required)`, "");
      if (!retry) {
        throw new Error(`Required field ${field.name} not provided`);
      }
      entered = retry;
    }

    // Empty optional field: skip storing
    if (entered === undefined || entered === "") continue;

    if (field.secret) secretValues[field.name] = entered;
    else publicValues[field.name] = entered;
  }

  return { publicValues, secretValues };
}

// ───────────────────────────────────────────────────────────────────────
// Validation
// ───────────────────────────────────────────────────────────────────────

async function validateBridge(bridgeManifest, allValues) {
  const v = bridgeManifest.validate;
  if (!v) return { ok: true };
  if (v.type === "http") return await validateHttp(v, allValues);
  if (v.type === "command") return await validateCommand(v, allValues);
  return { ok: true };
}

function interpolate(template, values) {
  if (typeof template !== "string") return template;
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    if (key === "value") return values.__currentValue || "";
    return values[key] !== undefined ? String(values[key]) : `{${key}}`;
  });
}

async function validateHttp(v, allValues) {
  const url = interpolate(v.url, allValues);
  let headers;
  try {
    headers = buildValidationHeaders(v.auth, allValues);
  } catch (e) {
    return { ok: false, error: e.message };
  }

  let resp;
  try {
    resp = await fetch(url, { method: v.method || "GET", headers, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    return { ok: false, error: `Request failed: ${e.message}` };
  }

  if (resp.status === (v.expectStatus || 200)) {
    let body = null;
    try { body = await resp.json(); } catch { /* not JSON; that's fine */ }
    let msg = v.successMessage || "Validated.";
    if (body) {
      msg = msg.replace(/\{response\.([\w.]+)\}/g, (_, path) => {
        const parts = path.split(".");
        let cur = body;
        for (const p of parts) cur = cur?.[p];
        return cur !== undefined ? String(cur) : "";
      });
    }
    // Interpolate any plain {fieldName} placeholders too (e.g., {MIRO_ORG_NAME})
    msg = interpolate(msg, allValues);
    return { ok: true, message: msg };
  }

  const hint = v.errorHints?.[String(resp.status)] || "Validation failed.";
  return { ok: false, status: resp.status, error: `HTTP ${resp.status}: ${hint}` };
}

// A saved value is offered as the Enter default. A manifest's example is only
// a hint: accepting it would configure someone else's site or server.
export function fieldPrompt(field, value) {
  if (value !== undefined && value !== "") return { label: field.label, fallback: value };
  return { label: field.examplePlaceholder ? `${field.label} (e.g. ${field.examplePlaceholder})` : field.label, fallback: "" };
}

export function buildValidationHeaders(auth, allValues) {
  const headers = { Accept: "application/json" };
  if (!auth) return headers;

  if (auth.type === "basic") {
    const user = interpolate(auth.user, allValues);
    const pass = interpolate(auth.pass, allValues);
    headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
  } else if (auth.type === "bearer") {
    headers.Authorization = `Bearer ${interpolate(auth.token, allValues)}`;
  } else if (auth.type === "header") {
    const headerName = interpolate(auth.header, allValues);
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(headerName)) {
      throw new Error(`Invalid auth header name: ${headerName}`);
    }
    headers[headerName] = interpolate(auth.value, allValues);
  }

  return headers;
}

// Allowlist of commands a bridge manifest can request for validation.
// New entries must be added intentionally — never accept arbitrary commands
// from a downloaded manifest, even if it came from a "trusted" repo.
const VALIDATE_COMMAND_ALLOWLIST = new Set([
  "p4",          // Perforce CLI
  "git",         // git status / config checks
  "node",        // running a bundled health-check script
  "npm",         // running an npm script
  "claude",      // claude mcp list
]);

function isAllowedValidateCommand(name) {
  // Reject anything that looks like a path or contains shell metachars.
  if (typeof name !== "string") return false;
  if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) return false;
  return VALIDATE_COMMAND_ALLOWLIST.has(name);
}

async function validateCommand(v, allValues) {
  const cmd = interpolate(v.command, allValues);
  if (!isAllowedValidateCommand(cmd)) {
    return {
      ok: false,
      error: `Refusing to run validation command '${cmd}': not in allowlist. ` +
             `Allowed: ${[...VALIDATE_COMMAND_ALLOWLIST].join(", ")}. ` +
             `If you trust this bridge and want to allow this command, edit ` +
             `installer/install.mjs and add it to VALIDATE_COMMAND_ALLOWLIST.`,
    };
  }
  const args = (v.args || []).map((a) => interpolate(a, allValues));
  // Security review: cmd is restricted by isAllowedValidateCommand() above
  // (regex-validated short identifier in a fixed allowlist). args is an
  // array passed without shell interpretation. shell:false is explicit.
  // nosemgrep: javascript.lang.security.audit.detect-child-process.detect-child-process,javascript.lang.security.detect-child-process.detect-child-process,javascript.lang.security.audit.dangerous-spawn-shell.dangerous-spawn-shell
  const r = spawnSync(cmd, args, { encoding: "utf-8", timeout: 30000, shell: false });
  if (r.status === (v.expectExitCode ?? 0)) {
    const stdout = (r.stdout || "").trim();
    let msg = v.successMessage || "Command validated.";
    // Supported placeholders:
    //   {<fieldName>}   any field from allValues (P4PORT, etc.)
    //   {stdout}        entire stdout (trimmed)
    //   {stdout.lineN}  Nth non-empty line (1-indexed)
    msg = msg.replace(/\{stdout\.line(\d+)\}/g, (_, n) => {
      const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== "");
      const idx = parseInt(n, 10) - 1;
      return lines[idx] || "";
    });
    msg = msg.replace(/\{stdout\}/g, stdout);
    msg = interpolate(msg, allValues);
    return { ok: true, message: msg };
  }
  const errOut = (r.stderr || r.stdout || "").trim();
  let hint = "Validation command failed.";
  if (v.errorHints) {
    for (const [pat, h] of Object.entries(v.errorHints)) {
      if (errOut.includes(pat)) { hint = h; break; }
    }
  }
  return { ok: false, error: `${hint}\n${errOut}` };
}

// ───────────────────────────────────────────────────────────────────────
// Bridge with own setup script (e.g., UEMCP)
// ───────────────────────────────────────────────────────────────────────

// Whitelist of file extensions a bridge can declare as its own setup script.
// A bridge cannot ask the installer to run arbitrary executables — only
// scripts of these well-known types resolved relative to the bridge dir.
const SETUP_EXTENSION_ALLOWLIST = new Set([".bat", ".cmd", ".ps1", ".sh", ".mjs", ".js"]);

function runBridgeOwnSetup(bridgeEntry, bridgeDir, workspaceDir) {
  const setup = bridgeEntry.setup;
  if (!setup) return { ok: true };
  if (setup.platform && setup.platform !== process.platform) {
    console.log(`  ${bridgeDir}: setup script is for ${setup.platform}, skipping on ${process.platform}`);
    return { ok: true };
  }

  // Validate the setup.command name: must be a plain filename (no path
  // separators) with an allowed extension. This is anchored to bridgeDir
  // so the installer can't be coerced into running anything outside it.
  const declared = setup.command;
  if (typeof declared !== "string" || declared === "") {
    return { ok: false, status: -1, error: "setup.command missing" };
  }
  if (declared.includes("/") || declared.includes("\\") || declared.includes("..")) {
    return { ok: false, status: -1, error: `setup.command must be a plain filename, got: ${declared}` };
  }
  const dot = declared.lastIndexOf(".");
  const ext = dot >= 0 ? declared.slice(dot).toLowerCase() : "";
  if (!SETUP_EXTENSION_ALLOWLIST.has(ext)) {
    return {
      ok: false,
      status: -1,
      error: `setup.command extension '${ext}' not allowed. Allowed: ${[...SETUP_EXTENSION_ALLOWLIST].join(", ")}`,
    };
  }

  // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
  const cmdPath = safeJoin(bridgeDir, declared);
  if (!existsSync(cmdPath)) {
    return { ok: false, status: -1, error: `setup.command not found in bridge dir: ${declared}` };
  }

  const args = (setup.args || []).map((a) => a.replace(/\{WORKSPACE\}/g, workspaceDir));
  console.log(`  Running ${declared} ${args.join(" ")}`);

  // Pick a launcher based on extension — never use shell:true. Args are
  // always passed as an array; cmd.exe receives args via /c invocation.
  let launcher, launcherArgs;
  if (ext === ".bat" || ext === ".cmd") {
    launcher = "cmd.exe";
    launcherArgs = ["/c", cmdPath, ...args];
  } else if (ext === ".ps1") {
    launcher = "powershell";
    launcherArgs = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", cmdPath, ...args];
  } else if (ext === ".mjs" || ext === ".js") {
    launcher = "node";
    launcherArgs = [cmdPath, ...args];
  } else if (ext === ".sh") {
    launcher = "bash";
    launcherArgs = [cmdPath, ...args];
  }

  // Security review: launcher is one of {cmd.exe, powershell, node, bash}
  // chosen by extension whitelist above; cmdPath is anchored to bridgeDir
  // via safeJoin and the declared filename was validated to contain no
  // path separators. launcherArgs is an array; shell:false is explicit.
  // nosemgrep: javascript.lang.security.audit.detect-child-process.detect-child-process,javascript.lang.security.detect-child-process.detect-child-process,javascript.lang.security.audit.dangerous-spawn-shell.dangerous-spawn-shell
  const r = spawnSync(launcher, launcherArgs, {
    stdio: "inherit",
    cwd: bridgeDir,
    shell: false,
  });
  return { ok: r.status === 0, status: r.status };
}

// ───────────────────────────────────────────────────────────────────────
// Post-setup hook (runs after manifest-driven config is gathered + saved)
//
// Lets a bridge declare a script that runs ONCE per install with values
// gathered from the manifest fields. Used by UEMCP to run sync-plugin.bat
// to copy the UE plugin into the user's project. Subject to the same
// security guards as the setup hook (extension allowlist, plain filename,
// path containment, shell:false).
// ───────────────────────────────────────────────────────────────────────

function runBridgePostSetup(bridgeManifest, bridgeDir, allValues, workspaceDir) {
  const ps = bridgeManifest.postSetup;
  if (!ps) return { ok: true };
  if (ps.platform && ps.platform !== process.platform) {
    printInfo(`Skipping postSetup: script is for ${ps.platform}, you're on ${process.platform}.`);
    return { ok: true };
  }

  const declared = ps.command;
  if (typeof declared !== "string" || declared === "") {
    return { ok: false, error: "postSetup.command missing" };
  }
  if (declared.includes("/") || declared.includes("\\") || declared.includes("..")) {
    return { ok: false, error: `postSetup.command must be a plain filename, got: ${declared}` };
  }
  const dot = declared.lastIndexOf(".");
  const ext = dot >= 0 ? declared.slice(dot).toLowerCase() : "";
  if (!SETUP_EXTENSION_ALLOWLIST.has(ext)) {
    return { ok: false, error: `postSetup.command extension '${ext}' not allowed. Allowed: ${[...SETUP_EXTENSION_ALLOWLIST].join(", ")}` };
  }

  // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
  const cmdPath = safeJoin(bridgeDir, declared);
  if (!existsSync(cmdPath)) {
    return { ok: false, error: `postSetup.command not found in bridge dir: ${declared}` };
  }

  // Interpolate {fieldName} and {WORKSPACE} placeholders in args
  const interpValues = { ...allValues, WORKSPACE: workspaceDir };
  const args = (ps.args || []).map((a) => interpolate(a, interpValues));

  if (ps.description) printInfo(ps.description);
  printInfo(`Running ${declared} ${args.join(" ")}`);

  let launcher, launcherArgs;
  if (ext === ".bat" || ext === ".cmd") {
    launcher = "cmd.exe";
    launcherArgs = ["/c", cmdPath, ...args];
  } else if (ext === ".ps1") {
    launcher = "powershell";
    launcherArgs = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", cmdPath, ...args];
  } else if (ext === ".mjs" || ext === ".js") {
    launcher = "node";
    launcherArgs = [cmdPath, ...args];
  } else if (ext === ".sh") {
    launcher = "bash";
    launcherArgs = [cmdPath, ...args];
  }

  // Security review: same as runBridgeOwnSetup — launcher is from a fixed
  // whitelist, cmdPath is safeJoin-anchored to bridgeDir, args are array,
  // shell:false explicit. Stdin is "ignore" (not inherit) because postSetup
  // hooks are declarative deployment scripts — sync-plugin.bat in
  // particular runs with --yes. Inheriting stdin from a non-TTY parent
  // (e.g., the installer launched from a piped PowerShell context, or
  // from CI) caused the .bat interpreter to read stray bytes as command
  // names, surfacing as "'n.bat' is not recognized" failures.
  // nosemgrep: javascript.lang.security.audit.detect-child-process.detect-child-process,javascript.lang.security.detect-child-process.detect-child-process,javascript.lang.security.audit.dangerous-spawn-shell.dangerous-spawn-shell
  const r = spawnSync(launcher, launcherArgs, {
    stdio: ["ignore", "inherit", "inherit"],
    cwd: bridgeDir,
    shell: false,
  });
  return { ok: r.status === 0, status: r.status };
}

// ───────────────────────────────────────────────────────────────────────
// Doctor mode
// ───────────────────────────────────────────────────────────────────────

function runDoctor(workspaceDir, rootManifest) {
  const report = runWorkspaceDoctor({ workspaceDir, rootManifest });
  console.log(`\n${formatDoctorReport(report)}`);
  return report.exitCode;
}

// ───────────────────────────────────────────────────────────────────────
// Install flow
// ───────────────────────────────────────────────────────────────────────

async function runInstall(args, rootManifest) {
  const workspaceDir = safePath(args.workspace || process.cwd(), { label: "workspace" });
  if (!existsSync(workspaceDir) || !statSync(workspaceDir).isDirectory()) {
    console.error(`Workspace path is not a directory: ${workspaceDir}`);
    return 2;
  }

  // (Header is shown by install.ps1 when launched from the GUI;
  //  here we just print the workspace context for clarity in either case.)
  if (!process.env.MCP_INSTALLER_HEADER_SHOWN) {
    printSection("AI-Tools MCP Bridge Installer");
  }
  console.log(`  Workspace: ${workspaceDir}\n`);

  // Update check (best-effort, throttled)
  await maybeCheckForUpdates(rootManifest, args.update);

  // Pick bridges
  const allBridges = Object.entries(rootManifest.bridges);
  const cfg = loadWorkspaceConfig(workspaceDir);
  try {
    assertWorkspaceConfigReadable(cfg);
  } catch (e) {
    printErr(e.message);
    for (const err of e.errors || []) {
      printErr(`  ${err.path}: ${err.message}`);
    }
    return 2;
  }

  const previouslyEnabled = new Set();
  for (const [name] of allBridges) {
    if (cfg.public.bridges?.[name]?.enabled === true) previouslyEnabled.add(name);
    else if (cfg.public.mcpServers?.[name]) previouslyEnabled.add(name);
  }

  let chosen;
  if (args.bridges) {
    const requested = validateRequestedBridges(args.bridges, rootManifest);
    if (!requested.ok) {
      console.error(`Unknown bridge name(s): ${requested.unknown.join(", ")}`);
      console.error(`Available bridges: ${Object.keys(rootManifest.bridges).join(", ")}`);
      return requested.exitCode;
    }
    chosen = args.bridges;
  } else if (args.nonInteractive) {
    // Non-interactive without --bridges= isn't actionable — there's no
    // menu to fall back to. Tell the operator how to proceed.
    console.error(
      `Non-interactive mode requires --bridges=NAMES. ` +
      `Available bridges: ${Object.keys(rootManifest.bridges).join(", ")}`,
    );
    return 2;
  } else {
    const items = allBridges.map(([name, entry]) => ({
      name,
      description: entry.summary || entry.displayName || name,
      checked: previouslyEnabled.has(name),
    }));
    chosen = await multiSelect("Select bridges to ENABLE for this workspace:", items);
  }

  if (chosen.length === 0) {
    console.log(`\nNo bridges selected. Existing config (if any) left as-is.\n`);
    return 0;
  }

  const bridgeResults = [];
  let configTouched = false;

  // Disable bridges that were previously enabled but not selected this run.
  // In non-interactive mode, default to "preserve" — operators that want a
  // bridge disabled can pass it explicitly or edit config directly. (We
  // don't want a non-interactive run to silently disable bridges the user
  // simply didn't include in --bridges= because they were focused on others.)
  for (const [name] of allBridges) {
    if (previouslyEnabled.has(name) && !chosen.includes(name)) {
      if (args.nonInteractive) {
        printInfo(`'${name}' was enabled before but not in --bridges=; preserving as-is (non-interactive).`);
        continue;
      }
      const disable = await confirm(
        `'${name}' was enabled before but is not selected now. Mark disabled? (config is preserved)`,
        true,
      );
      if (disable) {
        disableBridgeInConfig(cfg, name);
        configTouched = true;
        bridgeResults.push(finalizeBridgeResult(
          createBridgeResult(name, { requested: false, previouslyEnabled: true }),
          "disabled",
        ));
      }
    }
  }

  const backupTag = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

  for (const name of chosen) {
    const entry = rootManifest.bridges[name];
    const result = createBridgeResult(name, {
      requested: true,
      previouslyEnabled: previouslyEnabled.has(name),
    });
    let depInstallFailures = [];
    bridgeResults.push(result);
    printSection(`Configure: ${entry.displayName || name}`);

    // Make bridge files available (download if remote). --update forces
    // a cache refresh for remote-repo bridges (re-download + re-install).
    let bridgeDir;
    try {
      const available = await ensureBridgeAvailable(entry, name, { forceRefresh: args.update });
      bridgeDir = available.dir;
      depInstallFailures = available.depInstallFailures || [];
      setStage(result, "source", {
        status: depInstallFailures.length > 0 ? "partial" : "ok",
        path: bridgeDir,
        ...(depInstallFailures.length > 0 ? { depInstallFailures } : {}),
      });
    } catch (e) {
      setStage(result, "source", { status: "failed", message: e.message });
      finalizeBridgeResult(result, "failed", { action: `Check network/cache state and re-run installer for ${name}.` });
      printErr(`Could not fetch bridge: ${e.message}`);
      continue;
    }

    // If bridge has its own setup script, prefer that. In non-interactive
    // mode default to "yes" — the script's existence implies intent that
    // it runs as part of the standard install flow.
    if (entry.setup?.command) {
      printInfo(`This bridge has its own setup script: ${entry.setup.command}`);
      const useOwn = args.nonInteractive
        ? true
        : await confirm(`  Run ${entry.setup.command}?`, true);
      if (useOwn) {
        const setupResult = runBridgeOwnSetup(entry, bridgeDir, workspaceDir);
        if (!setupResult.ok) {
          setStage(result, "setup", { status: "failed", message: setupResult.error || `exit ${setupResult.status}` });
          finalizeBridgeResult(result, "failed", { action: `Run ${name} setup manually or re-run installer after fixing the setup script.` });
          printErr(`Setup script exited with status ${setupResult.status}`);
          continue;
        }
        // The bridge's own setup wrote .mcp.json; we just record that it's enabled
        cfg.public.bridges = cfg.public.bridges || {};
        cfg.public.bridges[name] = { ...(cfg.public.bridges[name] || {}), enabled: true, version: "external" };
        configTouched = true;
        setStage(result, "setup", { status: "ok" });
        setStage(result, "config", { status: "ok", mode: "own-setup" });
        if (depInstallFailures.length > 0) {
          finalizeBridgeResult(result, "partial", { action: `Run npm install in ${bridgeDir}, then run doctor.` });
        } else {
          finalizeBridgeResult(result, "ok");
        }
        continue;
      }
    }

    // Default flow: read manifest, gather creds, validate, write config
    let bridgeManifest;
    try {
      bridgeManifest = loadBridgeManifest(bridgeDir);
      setStage(result, "manifest", {
        status: "ok",
        path: safeJoin(bridgeDir, "manifest.json"),
        version: bridgeManifest.version || null,
      });
    } catch (e) {
      // Remote-repo bridges may not have a manifest.json yet (e.g. UEMCP
      // before its manifest is added). If the workspace already has a
      // legacy mcpServers entry for this bridge, preserve it and report.
      if (entry.fallback?.preserveLegacyConfig) {
        const existingLegacy = cfg.public.mcpServers?.[name];
        if (existingLegacy) {
          printWarn(`No manifest.json found in bridge bundle.`);
          printInfo(`Preserving existing workspace config for '${name}'.`);
          if (entry.fallback.manifestNeeded) {
            printInfo(`To enable installer-driven setup, add manifest.json to the bridge repo (see ${entry.fallback.manifestNeeded}).`);
          }
          cfg.public.bridges = cfg.public.bridges || {};
          cfg.public.bridges[name] = {
            ...(cfg.public.bridges[name] || {}),
            enabled: true,
            version: "legacy-passthrough",
          };
          configTouched = true;
          setStage(result, "manifest", { status: "skipped", message: "missing manifest; preserved existing config" });
          finalizeBridgeResult(result, "partial", { action: `Add ${name} manifest.json for installer-driven setup, then run doctor.` });
          continue;
        }
        setStage(result, "manifest", { status: "failed", message: e.message });
        finalizeBridgeResult(result, "failed", { action: `Add ${name} manifest.json before enabling this bridge through the installer.` });
        printErr(`No manifest.json found in '${name}' bundle and no existing config to preserve.`);
        if (entry.fallback.manifestNeeded) {
          printInfo(`Add manifest.json to the bridge repo to enable installer-driven setup (see ${entry.fallback.manifestNeeded}).`);
        }
        continue;
      }
      setStage(result, "manifest", { status: "failed", message: e.message });
      finalizeBridgeResult(result, "failed", { action: `Fix ${name} bridge manifest and re-run installer.` });
      printErr(e.message);
      continue;
    }

    const detected = autoDetect(bridgeManifest, workspaceDir);
    if (Object.keys(detected).length > 0) {
      printInfo(`Auto-detected from workspace: ${Object.keys(detected).join(", ")}`);
    }

    // Read existing values from BOTH layouts:
    //  - Modern: cfg.public.bridges.<name> (preferred)
    //  - Legacy: cfg.public.mcpServers.<name>.env (for first-run migration)
    // Modern wins if both present. Same for secrets.
    const existingPublic = {
      ...(cfg.public.mcpServers?.[name]?.env || {}),
      ...(cfg.public.bridges?.[name] || {}),
    };
    delete existingPublic.PROJECT_ROOT; // never carry over
    delete existingPublic.enabled;
    delete existingPublic.version;
    const existingSecrets = {
      ...(cfg.secrets.mcpServers?.[name]?.env || {}),
      ...(cfg.secrets.bridges?.[name] || {}),
    };

    // Gather + validate, with retry loop so user can correct creds
    // without re-running the installer. In non-interactive mode the
    // retry loop collapses: one attempt, fail-fast on validation error.
    let creds;
    let allValues;
    let abandoned = false;
    let validationFailedButSaveAnyway = false;
    let inheritedPublic = existingPublic;
    let inheritedSecrets = existingSecrets;
    const MAX_ATTEMPTS = args.nonInteractive ? 1 : 3;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        creds = await gatherCredentials(bridgeManifest, detected, inheritedPublic, inheritedSecrets, {
          nonInteractive: args.nonInteractive,
          fieldOverrides: args.fieldOverrides,
        });
        setStage(result, "credentials", {
          status: "ok",
          publicFields: fieldPresence(creds.publicValues),
          secretFields: fieldPresence(creds.secretValues),
        });
      } catch (e) {
        setStage(result, "credentials", { status: "failed", message: e.message });
        finalizeBridgeResult(result, "failed", { action: `Provide required ${name} fields and re-run installer.` });
        printErr(`Aborted: ${e.message}`);
        abandoned = true;
        break;
      }

      allValues = { ...creds.publicValues, ...creds.secretValues };
      process.stdout.write("\n  \x1b[2mValidating credentials...\x1b[0m");
      const validationResult = await validateBridge(bridgeManifest, allValues);
      process.stdout.write("\r\x1b[2K");

      if (validationResult.ok) {
        printOk(validationResult.message || "Credentials validated successfully.");
        setStage(result, "validation", { status: "ok" });
        break;
      }

      setStage(result, "validation", { status: "failed", message: "validation failed" });
      printErr(`Validation failed: ${validationResult.error || "(no details)"}`);

      // Non-interactive mode: no retry, no save-anyway prompt. Skip this
      // bridge so the rest of the chosen list still gets a chance.
      if (args.nonInteractive) {
        finalizeBridgeResult(result, "failed", { action: `Fix ${name} validation inputs and re-run installer.` });
        printWarn(`Skipped '${name}' (non-interactive — fix creds and re-run).`);
        abandoned = true;
        break;
      }

      if (attempt < MAX_ATTEMPTS) {
        const retry = await confirm(`  Re-enter credentials and try again?`, true);
        if (retry) {
          // Carry the just-entered values forward as the new "current" so
          // the user only re-types the bits that need changing.
          inheritedPublic = { ...inheritedPublic, ...creds.publicValues };
          inheritedSecrets = { ...inheritedSecrets, ...creds.secretValues };
          continue;
        }
      } else {
        printWarn(`Reached ${MAX_ATTEMPTS}-attempt limit.`);
      }

      // User declined retry (or hit attempt limit) — offer to save anyway
      const proceed = await confirm(`  Save these credentials anyway? (Bridge will fail at runtime)`, false);
      if (!proceed) {
        finalizeBridgeResult(result, "skipped", { action: `Re-run installer for ${name} after correcting credentials.` });
        printWarn(`Skipped saving '${name}'. Re-run installer to retry.`);
        abandoned = true;
      } else {
        validationFailedButSaveAnyway = true;
      }
      break;
    }

    if (abandoned) continue;

    // nosemgrep: javascript.lang.security.audit.path-traversal.path-traversal
    const serverPath = safeJoin(bridgeDir, bridgeManifest.main || "server.mjs");
    setBridgeInConfig(cfg, name, creds.publicValues, creds.secretValues, serverPath, {
      enabled: true,
      version: bridgeManifest.version || "1.0.0",
    });
    configTouched = true;
    setStage(result, "config", { status: "ok", serverPath });

    // Run optional post-setup hook (e.g., UEMCP's sync-plugin.bat to copy
    // the UE plugin into the user's project). Failures here are warnings,
    // not blockers — the bridge config has already been saved.
    if (bridgeManifest.postSetup) {
      const psResult = runBridgePostSetup(bridgeManifest, bridgeDir, allValues, workspaceDir);
      if (psResult.ok) {
        setStage(result, "postSetup", { status: "ok" });
        printOk(`Post-setup completed.`);
      } else {
        setStage(result, "postSetup", { status: "failed", message: psResult.error || `exit ${psResult.status}` });
        finalizeBridgeResult(result, "partial", { action: `Run any required ${name} post-setup steps manually, then run doctor.` });
        printWarn(`Post-setup failed: ${psResult.error || `exit ${psResult.status}`}`);
        printInfo(`The bridge config was saved; you may need to deploy any required assets manually.`);
      }
    }

    if (result.status === "skipped") {
      if (validationFailedButSaveAnyway) {
        finalizeBridgeResult(result, "partial", { action: `Run doctor and fix ${name} runtime validation before using the bridge.` });
      } else if (depInstallFailures.length > 0) {
        finalizeBridgeResult(result, "partial", { action: `Run npm install in ${bridgeDir}, then run doctor.` });
      } else {
        finalizeBridgeResult(result, "ok");
      }
    }
  }

  let ignoredFiles = [];
  if (configTouched) {
    writeWorkspaceConfig(cfg, { backupTag });
    ignoredFiles = ensureSecretIgnored(workspaceDir);
    for (const f of ignoredFiles) {
      console.log(`  Added '${SECRET_FILE}' to ${f}`);
    }
  }

  // Optional update-check hook
  if (args.enableUpdateChecks) {
    enableSessionStartHook(workspaceDir, rootManifest);
  }

  const exitCode = exitCodeForResults(bridgeResults);
  if (configTouched || bridgeResults.length > 0) {
    const receipt = writeInstallReceipt(workspaceDir, {
      mode: args.update ? "update" : "install",
      workspace: workspaceDir,
      aiToolsRoot: resolve(MCP_SERVERS_ROOT, ".."),
      selectedBridges: chosen,
      exitCode,
      files: {
        publicConfig: cfg.publicPath,
        secretConfig: cfg.secretPath,
        ignoreFilesChanged: ignoredFiles,
      },
      bridgeResults,
      nextSteps: [`Run: node Installers\\MCP-Suite\\Scripts\\install.mjs --doctor --workspace=${workspaceDir}`],
    });
    printInfo(`Receipt written: ${receipt.path}`);
  }

  console.log(`\n${formatInstallSummary(bridgeResults, exitCode)}`);
  console.log(`\nRun this read-only doctor check next:`);
  console.log(`  node Installers\\MCP-Suite\\Scripts\\install.mjs --doctor --workspace=${workspaceDir}\n`);

  return exitCode;
}

function fieldPresence(values) {
  return Object.entries(values || {}).map(([name, value]) => ({
    name,
    present: value !== undefined && value !== null && String(value).trim() !== "",
  }));
}

function enableSessionStartHook(workspaceDir, rootManifest) {
  const hooksDir = safeJoin(workspaceDir, ".claude");
  if (!existsSync(hooksDir)) {
    console.log(`  No .claude/ dir found in workspace; skipping SessionStart hook setup.`);
    return;
  }
  const settingsPath = safeJoin(hooksDir, "settings.local.json");
  let settings = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(readFileSync(settingsPath, "utf-8")); } catch { /* ignore */ }
  }
  settings.hooks = settings.hooks || {};
  settings.hooks.SessionStart = settings.hooks.SessionStart || [];
  // Idempotent: don't add if already present
  const alreadyPresent = JSON.stringify(settings.hooks.SessionStart).includes("mcp-bridges-update");
  if (alreadyPresent) {
    console.log(`  Update-check hook already present in settings.local.json.`);
    return;
  }
  // The actual hook command is intentionally simple — calls install.mjs --doctor
  // and only prints if a newer version is reported.
  const repo = parseRepoFromHomepage(rootManifest.homepage) || "noahbutcher97/AI-Tools";
  settings.hooks.SessionStart.push({
    matcher: "",
    hooks: [
      {
        type: "command",
        command: `node "${__dirname.replace(/\\/g, "/")}/install.mjs" --doctor 2>/dev/null | grep -E '>> Update available' || true # mcp-bridges-update-check`,
      },
    ],
  });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
  console.log(`  Added SessionStart update-check hook to ${settingsPath}`);
}

// ───────────────────────────────────────────────────────────────────────
// Main
// ───────────────────────────────────────────────────────────────────────

// Only run the install flow when invoked directly (e.g., `node install.mjs`).
// When this module is imported by another script (tests, drivers), skip the
// IIFE so the importer can call individual exports without triggering the
// whole interactive install pipeline.
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  (async () => {
    const args = parseArgs(process.argv);
    const rootManifest = loadRootManifest();

    if (args.mode === "doctor") {
      const workspace = safePath(args.workspace || process.cwd(), { label: "workspace" });
      const code = runDoctor(workspace, rootManifest);
      process.exit(code);
    }

    const code = await runInstall(args, rootManifest);
    process.exit(code);
  })().catch((e) => {
    if (e && typeof e.message === "string" && e.message.includes("Cancelled by user")) {
      console.log("\nCancelled.");
      process.exit(130);
    }
    console.error(`Installer error: ${e.stack || e.message}`);
    process.exit(99);
  });
}
