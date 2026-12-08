# Repository Guidelines

## Project Structure & Module Organization

This repository is a Windows-oriented AI tooling suite. `MCP-Servers/` contains the bridge catalog, shared runtime helpers, and bridge implementations. Update `MCP-Servers/manifest.json` when adding or removing bridges. Put bridge code in `MCP-Servers/bridges/<name>/`, with its own `manifest.json`, `server.mjs`, `package.json`, and lockfile. Shared bridge utilities live in `MCP-Servers/lib/`; installer-only helpers live in `Installers/MCP-Suite/Scripts/lib/`. `Installers/MCP-Suite/` contains double-clickable installer and updater entrypoints. `Tools/Flatten-UEProject/` holds standalone PowerShell/batch utilities. `_handoffs/` is for durable audit or incident notes, named `YYYY-MM-DD-short-dash-name.md`.

## Build, Test, and Development Commands

- `Installers\MCP-Suite\Install-MCP-Suite.bat`: launch the guided installer.
- `Installers\MCP-Suite\Update-MCP-Suite.bat`: refresh already-enabled workspace bridges.
- `node Installers/MCP-Suite/Scripts/install.mjs --doctor --workspace=D:/path/to/workspace`: run a read-only workspace health check.
- `cd MCP-Servers/bridges/perforce; npm test`: run the current unit test suite.
- `git ls-files "MCP-Servers/**/*.mjs" | % { node --check $_ }`: syntax-check tracked bridge JavaScript from PowerShell.
- `cd MCP-Servers/bridges/<bridge>; npm ci --dry-run`: verify package and lockfile consistency.

## Coding Style & Naming Conventions

Use Node 18+ ESM (`.mjs`) for bridge and installer JavaScript. Keep JavaScript indentation at two spaces and PowerShell indentation at four spaces. Prefer clear camelCase function names, bridge IDs matching their folder names, and lower-case dash-separated handoff filenames. Keep comments brief and focused on non-obvious behavior or operational constraints.

## Testing Guidelines

Use `npm test` from the relay bridge for synthetic relay suites. For a focused run, use `npm test -- spool.test.mjs`. Both commands create a disposable profile and remove it when the child exits.

For future test runs, operator fixtures and other disposable processes that need a scratch profile, use the same runner from the repository root:

```sh
node MCP-Servers/bridges/relay/fixtures/run-with-test-profile.mjs -- node --test path/to/suite.test.mjs
```

Pass an executable followed by its arguments. The child keeps the current working directory and receives private home, application-data and temporary directories. Use trusted fixture commands and place run-owned artifacts in those locations. The child retains its usual filesystem permissions, and tool-specific path overrides still apply. The runner prints its newly allocated directory at startup. It forwards handled interrupt and termination signals and waits for the child to exit before cleanup. If a forced termination or cleanup failure leaves a profile behind, retain that path for separate inspection. Existing paths and files outside the allocated profile stay under their owning workflow. Use the ordinary environment for live trials that require an enrolled profile.

For cross-agent relay work, start with the [rollout journal and worker protocol](_handoffs/2026-11-19-relay-network-rollout.md). Record the assignment before dispatch and the returned evidence and disposition before stage closure. A stage or new trust boundary needs an independent review tied to the implementation revision. Keep the checkpoint open while findings that block its acceptance remain unresolved.

When a relay change affects what an operator sees, types, approves or must infer, include a [constrained operator walkthrough](_handoffs/2026-11-19-relay-network-rollout.md#human-usability-checkpoints) in that checkpoint's acceptance criteria. Record the result and repeat the affected task after fixing friction.

Tests use Node's built-in `node:test` and should sit beside the code they cover as `*.test.mjs`. Add focused tests for parser logic, config resolution, manifest behavior, and any regression-prone bridge output handling. Before submitting bridge changes, run the relevant bridge tests, `node --check` on tracked `.mjs` files, and `npm ci --dry-run` for any package you changed.

## Commit & Pull Request Guidelines

Recent history uses short, scoped commits such as `installer: add Update-MCP-Suite.bat` or `perforce: add guarded p4_reconcile mutation tool`. Follow `area: imperative summary`, and keep areas aligned with folders or bridges. PRs should include the user-facing change, affected paths, verification commands with results, and any workspace or credential assumptions. Include screenshots only for installer UI changes.

## Public Repository

This repository is public. Commits, issues, PRs and files never contain private names, company or game-project names, people, network addresses, machine names or paths outside the repository. Loopback and documentation-reserved addresses, such as `127.0.0.1` in a test, name no machine and are fine. Use synthetic examples only. Machine-specific configuration, such as peers, identities and launch details, stays in private user configuration such as `~/.cross-agent-relay/`, never in the repository. Before every commit, check the staged diff for public suitability, as the [commit, push and merge table](_handoffs/2026-11-19-relay-network-rollout.md#commit-push-and-merge) requires.

## Security & Configuration Tips

Do not commit secrets. Public MCP config belongs in `.mcp.json`; tokens and passwords belong in `.mcp.local.json`. Installer changes must preserve existing workspace config instead of overwriting it, especially `.mcp.json` and `.mcp.local.json`.
