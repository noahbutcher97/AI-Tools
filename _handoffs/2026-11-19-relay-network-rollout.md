# Cross-agent relay rollout

Resume from the first open gate in the active phase. Update this record when implementation, verification or deployment changes. Keep deployment identifiers, credentials, session IDs and private condition definitions outside this repository.

[Approved design and qualification gates](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md)

## Rollout checkpoints

Start here to find the next assignment. The [design](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#11-rollout) sets the requirements and stage order. This map owns checkpoint IDs, dependencies and status. The dated entries below and the [worker register](relay-worker-handoffs.json) hold the evidence. The active stage is **I/C**. **I11 worker attachment and I13 session transitions are the next parallel assignments.** A/B retains open hardening and live gates.

| Stage | Checkpoints | Accepted in stated scope | Remaining |
| --- | ---: | ---: | ---: |
| A/B · addressing, proof and health | 8 | 3 | 5 |
| I/C · watcher and command completion | 18 | 12 | 6 |
| F/E · registry and names | 4 | 0 | 4 |
| G/H · capabilities, discovery and setup | 5 | 0 | 5 |
| D · machine signatures | 4 | 0 | 4 |
| **Total** | **39** | **15** | **24** |

Within the paired stages, A owns 5 checkpoints and B owns 3, I owns 16 and C owns 2, F owns 3 and E owns 1, and G owns 2 and H owns 3. D owns all 4 in its stage.

**How to read the map.** Accepted means the cited record meets the check in that row for the stated client, interface and environment. Partial means relevant evidence exists and a named closure check remains. Next identifies the current source assignment. Open means closure evidence is outstanding. Count each ID once, including shared work. Counts measure checkpoints of unequal size. A stage closes under the [review, merge and sync protocol](#commit-push-and-merge) when its rows have passed in the required scope and its blocking findings have dispositions. A source checkpoint may pass while the installed route stays disabled.

Work in stage order subject to the dependencies below. Keep the qualified A/B baseline available while I/C proceeds. Gates for a restricted provider route apply whenever a later row would enable that route. For a new slice or changed scope, update this map, the totals and the next assignment together. Preserve existing IDs, record the reason for a split or deferral, and link the test, independent review and applicable [operator walkthrough](#human-usability-checkpoints) before marking a row accepted. Report installed coverage and any unexercised routes explicitly.

### Order of work and parallel assignments

**I6, I7 and I15 have passed source qualification.** Installed worker attachment and positive session-transition evidence remain open. I5 lookup and A4 private failure storage passed their independent source checks. The table below preserves the original two-checkpoint assignment and its acceptance criteria. Record an actual assignee and revision in the [worker register](relay-worker-handoffs.json) at dispatch. The sequence below subdivides the existing checkpoints and leaves the totals above unchanged.

#### First assignments

| Assignment | Start when | Deliverable and independent check |
| --- | --- | --- |
| I5 · receiver contract | Now, from the reviewed I4 receiver | Trace a literal selector from the existing CLI and MCP local resolver to the remote boundary. Pin the versioned, body-free request and response, authorized read scope and old-peer behavior. Exercise the real receive entry point with a synthetic adapter, a delimiter-bearing ID, a collision and incomplete inventory. Record frames, zero submissions and zero effect reservations. |
| A4 · private failure storage | Now, independently of I5 | Reproduce the temporary fallback with synthetic data when primary private storage is unavailable. Fix local failure storage and sanitized diagnostics. Test successful private recovery, failure with no private storage, failed dry-run and destination receive refusal. Record writes through CLI and MCP failure paths. On the integrated revision, give a fresh constrained operator a disposable failed send with private storage unavailable. Ask them to determine whether the message can be recovered. Check the answer and submission count independently, then repeat after any diagnostic fix. Run this alongside A4 review. |
| I5 · caller integration | Once both workers agree on wire examples. Use those fixtures while the receiver implementation proceeds. | Route CLI `resolve` and MCP `relay_resolve` through the same local or remote selection. On the combined revision compare both public results for the same cases, including an older peer and an unavailable host. Capture the request count and confirm no body or wake. |
| I5 · compatibility and operator check | Compatibility fixtures can start against the agreed wire examples. Run the operator check on the integrated revision. | A worker independent of the caller implementation supplies the older-peer and ambiguous-ID cases. A fresh operator finds an exact remote ID and recovers from a refused lookup using help. Run the independent implementation review alongside the walkthrough on the same bytes. |

Give receiver and caller work different file owners once the wire examples agree. If A4 and I5 both need a CLI, MCP or receive entry point, integrate one candidate first and rerun the affected public-interface cases on the combined bytes. The coordinator schedules changes to a shared desktop installation and records source results separately from live qualification.

#### Remaining I/C assignments

**Single-desktop work for November 23.** The local runs produced [attachment and turn evidence](#single-desktop-attachment-and-turn-evidence). Peer checkout sync, peer installation checks and I16 cross-host delivery are pending.

- **I11 · Worker attachment.** The local broker fixture proved reconnect and per-grant release with two child processes. Next qualify the installed broker and worker identities, grant revisions and durable reconnect accounting.
- **I13 · Session transitions.** Candidate fixtures and one local provider turn establish the cases below. Next determine whether a passive observer can account for every input to a completed turn, including concurrent inputs.

**I15** exercises the shared contract with an independently registered client. I11 attachment and I13 transition evidence can proceed in parallel. Reserve installed trials separately. F3 owns the later live name-pause check. In the A/B backlog, **A3** supplies the policy cases for **B3** and **A5**. A3's receiver changes share a boundary with I5/I6, so agree on the wire examples before integrating those edits. **A2** fleet deadline tests can proceed independently and unblock **B2** readiness checks.

| Assignment order | First worker return | Follow-up and release condition |
| --- | --- | --- |
| I5 → I6 | Bind the selected adapter and recipient to a single durable request. Reproduce a changed-adapter retry with a recording provider. | A second worker checks cold status, legacy receipts and unknown outcomes through the public faces. B3 must pass for sustained use. A source-only change can retain the disabled deployment boundary. |
| I7 → I11 and I13 | For I11, exercise authenticated attachment, revocation and reconnect using one shared desktop worker. For I13, independently test whether an ordinary completion and busy-to-idle transition have positive eligibility evidence. | Each worker returns its own evidence. Keep ambiguous transitions suppressed. The existing native observation fixture can be exercised before I7 closes. Installed grant use needs I7. |
| I6 and I7 → I15 | Assemble the existing client regressions and an independently registered synthetic client against the same CLI, MCP, receive and watch contract. | Have an independent reviewer verify one proved permitted notice and zero unauthorized effects across the compatibility cases. This gates every new recipient-facing watch below. |
| I15 → C2, I12, I14 and I16 | C2 also needs C1 and I7 for original-instance log tails. I12 needs I11 for authenticated process exit. I14 needs I13 for a positively attributable session transition. I16 needs I6, I7 and applicable A gates for a staged cross-host watch. | Assign separately as each prerequisite clears. C2 checks disclosure after writer replacement. I12 checks lost observation. I14 tests self and reciprocal loops with a fake clock before live qualification. I16 checks consumed delivery in each qualified direction. Serialize trials that change the same desktop setup. |

#### Next stage and later integration

At the I/C to F/E stage review, refresh the [registry checkpoints](#fe--registry-and-names) against the actual adapter and grant formats. **E1** comes first once I2 is available. First return the lease schema and ownership rules with a local competing-claim fixture. Then test register, renew, expire and raw-ID operation through the public interfaces. **F1** and **F2** can then have separate workers. F1 also needs A2 and returns a fleet `who` projection with attributed fields and an offline peer. F2 also needs I5 and returns a pinned name resolution tested against a late rival claim. **F3** integrates F1, F2, I7 and I16. Exercise pause, a single raw-ID notice, authorized resume and retention expiry in that order on disposable grants.

Within G/H, run **G1 → G2** and **H1 → H2** independently once their earlier prerequisites clear. H3 brings capability evidence and permanent machine setup together. In D, use **D1 → D2 → D3 → D4**, bringing I6 into signature binding, B3 into replay qualification and H3 into installed pair rollout. At each stage review, expand the next stage into worker briefs using the observed interfaces and update this sequence when a dependency changes.

### A/B · Addressing, proof and health

| ID | State | Depends on | Evidence required for closure |
| --- | --- | --- | --- |
| A1 | Accepted | — | Temporary source-restricted keys on both desktops permitted the fixed probe, refused alternate channels and stopped working after revocation. The two logon contexts reached both baseline clients. [Staged trials](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#11-rollout) |
| A2 | Partial | A1 | File-directory inventory and host-prefixed CLI/MCP send worked on the staged Codex route. Exercise all-host list, ping and doctor in parallel (F1 adds who) with a slow and an offline peer, bound inbound work and verify partial results within the deadline. |
| A3 | Partial | A1 | Qualify receive enable/disable, peer, operation, recipient and unknown-origin policy for each supported protocol version. Exercise audit and sanitized refusals through receive, including zero provider calls on denial. Verify a fixed relay header, escaped metadata, host-qualified remote reply address, unverified session provenance and a bounded explicitly requested reference. Required before permanent enrollment. |
| A4 | Accepted | — | Private Windows and Linux recovery and refusal passed independent checks. CLI and MCP distinguish unavailable storage from an uncertain write. Failed dry runs and remote refusal wrote zero recovery records. [Storage checks and operator evidence](#private-failure-recovery) |
| A5 | Partial | A3 | Qualify protected provider startup, deadline cancellation and the delegate's effective settings. For restricted Claude delivery prove one exact recipient and payload at the actual tool boundary. Keep unsupported grants disabled and visible. |
| B1 | Accepted | A1 | The tested local probes distinguished held and accepted Claude input and consumed Codex input. Staged remote Codex retries yielded one consumed notice. Status checked the original receipt. [Proof predicates and live results](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#ping) |
| B2 | Partial | A2 | Compare each dated readiness record to the live build, bind delegate smoke results to build and target, and expose unknown expiry, clock uncertainty and offline peers. CLI writes the record. Read-only MCP returns the sanitized result. Verify the installed sampler identity when present. |
| B3 | Partial | A3 | Durable request reservations already prevent ordinary duplicate sends. Test capacity, expiry, concurrent retry, crash, loss and rollback over the acceptance window. Recover status after uncertainty with zero second submissions. D reuses this store. |

The [independent review findings](#independent-implementation-review) track the closed spool finding and open receive, delegate, readiness and receipt issues. H owns permanent installation. Its evidence must identify the deployed revision separately from A1's staged results.

### I/C · Watcher and command completion

I4 through I6 preserve the three previously sequenced remote checkpoints. I1 through I4 describe accepted source scopes. The branch, file, process and session-state rows retain their different live evidence requirements.

| ID | State | Depends on | Evidence required for closure |
| --- | --- | --- | --- |
| I1 | Accepted | A/B baseline | Local CLI and MCP inventory enumerate an additional installed reader, preserve native IDs and expose incomplete coverage. [Inventory review](#local-inventory-and-exact-addressing) |
| I2 | Accepted | I1 | Literal local resolve handles collisions, delimiter-bearing IDs, legacy aliases and incomplete enumeration through both faces. [Selector review](#local-inventory-and-exact-addressing) |
| I3 | Accepted | I2, B1 | Local send and ping bind the selected adapter and writer. Both desktops proved one local Codex input from a fresh CLI. Additional-client delivery has fixture coverage. [Bound delivery qualification](#local-inventory-and-exact-addressing) |
| I4 | Accepted | I3 | Existing remote Codex protocol rechecks selection, policy and native eligibility after proof capture. Reviewed receiver cases ran on both desktops. Installed cross-host proof on these bytes belongs to I16. [Receiver recheck](#local-inventory-and-exact-addressing) |
| I5 | Accepted | I4 | Versioned literal lookup passed through CLI and MCP on a synthetic peer, including qualified and unqualified matches, collisions, partial coverage, refusal and an archived older receiver. Frames contained no message body and produced zero submissions. [Source review and walkthrough](#versioned-remote-lookup) |
| I6 | Accepted | I5, B3 for sustained use | Versioned sends, probes and status pin one adapter and recipient across retries and upgrades. Both public faces recovered without resubmission. [Independent source review and walkthrough](#bound-remote-effects) |
| I7 | Accepted in source | B1 | The staged singleton and restored-state checks passed. Grant loss stopped observation and delivery, the original handle survived uncertain submission and doctor showed the pause reason. Whole-package installed upgrade and rollback remain open. [Recovery evidence](#watcher-restore-qualification) |
| C1 | Accepted | Broker and worker baseline | Both installed Codex workers proved exit-status delivery for a command started by the relay. Keep coverage scoped to the qualified status-only grant. [Installed job trials](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#local-broker-for-completion-reports) |
| C2 | Open | C1, I7, I15 | From the normal client, run a long command through tool-call teardown and recover the exit and bounded tail. Release a private tail only to the original authorized instance. Test resume, revocation, missing secure storage and wrong recipient. A5 gates restricted Claude delivery. |
| I8 | Accepted | Broker and worker baseline | Both installed desktops proved a UTC schedule notice after writer resume through the qualified Codex route. [Clock, restart and installed results](#qualification-history) |
| I9 | Accepted | Broker and worker baseline | Both installed desktops proved a confined file-disappearance notice after resume. Fixtures distinguish deletion from an inaccessible root and check metadata changes. [File checks](#earlier-session-events) |
| I10 | Accepted | Broker and worker baseline | Both installed brokers matched public and scoped private baselines. One installed broker proved one private branch-change notice after resume and restored its trial state. [Branch trial and coverage](#completed-branch-watcher-trial) |
| I11 | Partial | I7 | Native shared-worker and lease fixtures passed. Authenticate installed attachment, recheck process identity, share one worker across grants and persist deduplication across reconnect. Verify revocation releases the observation handle. [Process checks](#external-process-end-observation) |
| I12 | Open | I11, I15 | Observe a separately started process ending through the installed worker. Exercise overlap, disconnect, restart and lost observation. Prove one permitted notice to the granted logical session with the chosen disclosure scope. |
| I13 | Partial | I3, I7 | Establish positive evidence of an ordinary eligible completion and a busy-to-idle transition. The existing Codex trial can exclude a notice-bearing turn. Unknown, initial and mixed-cause observations must yield zero wakes. [Turn evidence](#delivery-proof-and-turn-identity) |
| I14 | Open | I13, I15 | Exercise self and reciprocal watches with a fake clock, restart, coalescing and an outage. Verify one eligible transition produces one proved notice and no subsequent watcher-caused wakes. Qualify each enabled provider and host context. |
| I15 | Accepted in source | I6, I7 | Before connecting a new recipient-facing watch, run the Claude Code and Codex regressions and an independently registered synthetic adapter through CLI, MCP, receive and watch. Cover literal IDs, collision, incomplete lookup, changed-adapter retry, send-only caller, unqualified resume and an older peer. Require zero unauthorized submissions and one proved notice on the supported path. Qualify a real additional client before claiming it. [Adapter contract](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#adapter-contract-before-provider-facing-watcher-work) |
| I16 | Open | I6, I7, I15, applicable A gates | Stage a restricted peer and use a raw-ID watch across machines. Prove one consumed notice in each qualified direction, recover after an outage with bounded retention, and reconcile broker, worker and doctor after restart. A5 applies to restricted Claude delivery. |

### F/E · Registry and names

| ID | State | Depends on | Evidence required for closure |
| --- | --- | --- | --- |
| E1 | Open | I2 | Register, renew and expire a local lease atomically. Race two claims for one name, reject forged ownership, and show the same role in two namespaces. Keep raw-ID operations usable with no lease or workspace. |
| F1 | Open | E1, A2 | Exercise local and fleet `who` with a registered and an unregistered session. Attribute reported fields and observed activity separately, including unknown activity and an offline peer. |
| F2 | Open | E1, I5 | Resolve one-off names against the applicable complete snapshot. Pin and recheck the exact lease before send. A duplicate visible in the snapshot, a changed selected lease or incomplete required coverage must submit zero times. Race a rival claim after selection and verify the original attempt cannot switch targets. The next complete snapshot must expose the duplicate. |
| F3 | Open | F1, F2, I7, I16 | Follow only an owner-constrained name. On duplicate claims or an incomplete snapshot, show the reason in doctor and prove one pause doorbell by raw ID. Check bounded retention, reauthorization after replacement and uninterrupted independent raw-ID watches. |

### G/H · Capabilities, discovery and setup

| ID | State | Depends on | Evidence required for closure |
| --- | --- | --- | --- |
| G1 | Partial | B2, I1 | Publish dated capability evidence per installed adapter, build, host and mode. Age stale evidence and report unsupported and unknown operations independently. Exercise a synthetic additional adapter. For each real client claimed, record caller access, idle wake, busy queue, consumed receipt and resume separately. |
| G2 | Open | G1 | Record prompt blocking behavior, native job-end wake, artifact publishing, instruction-file limits and sign-in expiry with their evidence sources. Exercise safe doctor refresh and verify ordinary checks produce zero wakes, prompts or publications. |
| H1 | Open | A2 | Use tagged network discovery or the synced private directory. Verify stable short labels, online status, directory drift, label collisions and fallback on a simulated fleet of at least three peers. |
| H2 | Partial | A1, A3, H1 | Exercise one setup run on an SSH-ready machine. Generate its own relay key locally, distribute managed restricted public entries and pins, and preserve ordinary SSH and existing CLI/MCP configuration. Test idempotence, interruption, revocation and rollback. Document new-machine sign-in and first SSH enablement. |
| H3 | Open | H2, G1, B2, B3, applicable I gates | Run installation and effective key-restriction tests on both enrolled desktops. Check provider registrations and per-tool approvals from real clients, watcher logon, denied channels, live build agreement and doctor after restart. Record each enabled route and outstanding provider limitation. |

### D · Machine signatures

| ID | State | Depends on | Evidence required for closure |
| --- | --- | --- | --- |
| D1 | Open | H2 | Verify the separately protected signer, pinned owner trust authority and authenticated trust revisions. Exercise enrollment, overlap, emergency revocation, rollback and offline trust expiry. |
| D2 | Open | D1, I6 | Verify canonical request and receipt signatures bind all fields and domains. Alter the operation, recipient, payload and reply independently. Invalid, missing or misdirected signed frames must yield zero provider calls. |
| D3 | Open | D2, B3 | Reuse the durable reservation across key rotation. With a fake clock test bounded lifetime and skew, full store, concurrent duplicate, crash and lost state. Confirm one effect and a receipt bound to the original digest. |
| D4 | Open | D3, H3 | Roll out per peer pair with signed and explicitly unsigned peers. Exercise reconnect after revocation and downgrade refusal. Inspect the delivered header and cold receipt for distinct machine and session evidence, then verify the installed pair in both directions. |

## Current handoff

### Single-desktop attachment and turn evidence

For I11, run the following from the checkout root in an ordinary interactive Windows session. The fixture starts its own broker, worker and two child processes. A successful run reports reconnection to the same worker, closure of both leases on disconnect, and release of only the revoked lease after reattachment. The independent broker observes both children to exit. No provider session is needed.

```powershell
node MCP-Servers/bridges/relay/fixtures/run-with-test-profile.mjs -- powershell.exe -NoProfile -NonInteractive -File Installers/CrossAgentRelay/Test-AuthenticatedProcessAttachment.ps1
```

The broker and worker use local named pipes, the same desktop account, two authenticated connections and in-memory grants. An earlier fixture measured process-wide handle counts. An extra observer reproduced a false failure. The revised fixture checks each worker lease directly, while the broker independently verifies process identity and exit. Deliberately omitting lease disposal failed the intended check. I11 remains partial. Its next installed check needs the enrolled broker and worker identities, persistent grant revisions and durable event accounting across reconnect.

For I13, the disposable candidate tests exercise completion and busy-to-idle against a recording adapter. The positive fixture supplies a final account of every input from an independent source. Ambiguous, mixed, interrupted and revoked observations must emit zero candidates. A restarted observer takes a fresh baseline.

The optional `--ordinary-input` check examines what the installed Codex client exposes for one ordinary input. It uses the signed-in local profile, one new read-only thread and one low-effort model turn. Run `node Installers/CrossAgentRelay/Qualify-CodexCompletion.mjs <installed-codex-executable> --ordinary-input` on the local desktop. Require a zero exit, a confirmed correlation and the archive confirmation. If the metadata reader is unavailable before submission, restore local reader access before attempting the check. If a submission occurred, count that turn and verify the archive confirmation before repeating.

With Codex CLI 0.171.0, the provider echoed the controller's input identifier, the scoped index recorded the same item, and the observer saw busy, completion and idle. The trial archived its thread. Status-gap and missing-index checks were subsequently tightened and tested using fixtures. The candidate tests also serialize the cursor at each write. They reproduce a late idle observation after an ambiguous completion and require zero candidates. I13 remains partial. The live result correlates the controller's input. A passive watcher still needs evidence for every concurrent input before it can send automatic notices.

### Provider compatibility through the public interfaces

At `b4b3744`, a synthetic remote adapter recorded submission separately from the recipient’s inbound record. An exact notice before the saved position left the receipt pending. A later match confirmed delivery with one submission across retries. Send-only callers and unqualified resumed writers made zero watch activations. Qualified Codex CLI and MCP callers activated the same issued grant. A synthetic ping was proved; the watch reached the waiting state. A real additional client, newly triggered watcher delivery and installed cross-host operation remain open.

A constrained terminal operator used the refusal message to identify the intended thread for watch activation. The combined Windows suite passed 503 tests with four skips. Public receiver and caller checks on Linux passed 17 with zero skips. Independent reviewers and operator results are in the [worker register](relay-worker-handoffs.json). The initiating source checkout reached the I7 merge. The peer was offline when sync was attempted.

### Watcher restore qualification

At the I7 baseline both installed watcher heartbeats were fresh in reports-only mode with zero subscriptions. The coordinator read the bounded status projection on each desktop. The new source checks use disposable grants and stores to exercise revocation and restored state.

The staged broker rejected a competing listener and restarted. Restoring one revoked job and its old authentication record reproduced a send on the earlier source. With the separate current witness, the restored job produced zero sends and the unaffected job delivered once. A missing witness stopped startup. A failed pre-submission attempt released its reservation after shutdown or grant loss. An existing receipt stayed available for proof without resending. Staging rejected source bytes that changed after the compatibility check.

A low-effort Claude Code Haiku operator used the normal CLI help and doctor to identify the paused file watch, the reason and the waiting schedule. The dated readiness record confirmed the result. A fresh MCP process read the same result. Independent integration review at `6d5b779` passed all 49 focused tests. The combined Windows bridge suite passed 496 tests with four skips. Focused Linux checks passed 57 with one skip. The staged package used disposable state. Installed migration, physical power loss and a rollback that also restores the independent witness require separate qualification. [Review and operator evidence](relay-worker-handoffs.json)

Hosted review on `8b662f3` reopened source acceptance. Verify schema compatibility for every partial update, interruption during initial state creation, retained job references, a fresh claim on the upgraded database, and the destination reservation for a paused watch. Each assignment is recorded in the worker register.

Independent review of the five reopened findings passed at `6de806a`. Both partial updater entry points refused incompatible packages before scheduler access. Recovery retained the original job authority and destination reservations. A fresh grant worked on the upgraded store. A constrained operator read the staging refusal and setup guide and identified the whole-package procedure. The original package remained intact. The full Windows suite passed 502 with four skips. Focused Windows and Linux suites each passed 39 with one opt-in skip. The local watcher reported zero subscriptions in reports-only mode. The peer was offline during these checks. [Worker evidence](relay-worker-handoffs.json)

### Bound remote effects

At the I6 baseline, version 2 accepted a legacy probe and refused a frame with an additional adapter field. Supplying two different reader names to the old digest function produced the same digest. The validated legacy protocol could not express the two distinct targets. The I6 fixture exercised two installed readers with the same native ID. The recorder counted a single adapter submission across retries and changed-target conflicts. A fresh caller recovered after the writer disappeared. The setup test retained legacy reservations on migration.

Independent review found two ways a fresh proof read could outlive its authority. A duplicate ping refreshed proof under the ping grant, and a reader withdrawn during verification could still report delivery. At `dcbad65` duplicates returned their stored disposition. An explicit status call rechecked its own grant and proof reader before releasing the result. A fresh low-effort Claude Code Haiku operator confirmed an initially uncertain probe in one status call. The full Windows suite passed 479 tests with four skips. Source fixtures used local pipes and disposable installations. B3 and the live cross-host rollout remain open. [Worker returns](relay-worker-handoffs.json)

At `c35cdf9`, qualification also withdrew the protected reader during preflight, cursor capture and the final readiness check. Each case refused the probe before submission. Independent old/new comparisons confirmed the previous unwanted wakes and one lifetime call for a healthy retry. A fresh CLI operator recovered a lost reply from the original receipt after the writer exited. The full Windows suite passed 483 tests with four skips.

### Private failure recovery

Synthetic relay suites and CI use the disposable profile runner through `npm test`. For cross-suite runs, use the command in the [repository test guidelines](../AGENTS.md#testing-guidelines). Earlier ad hoc suite profiles required separate cleanup after their outer process exited. The runner allocates a private directory for each invocation and prints its location before starting the child. The test fixtures exercise nonzero exit, retained external files and a replaced profile. Real enrolled desktop trials remain separate. [Runner regressions](../MCP-Servers/bridges/relay/test-profile-runner.test.mjs)

The local CLI and MCP identify a saved, unavailable or uncertain recovery copy after an eligible failed send. The initiating machine verifies the private directory and file before appending. On Windows both must belong to the sending account with private access confined to that account. Linux qualification checked the effective owner, directory and file mode, links and file identity. A failed dry run and a refused remote receive produced zero recovery writes. [Storage regression cases](../MCP-Servers/bridges/relay/spool.test.mjs) · [CLI and MCP results](../MCP-Servers/bridges/relay/server.test.mjs)

Independent review reproduced two cases before correction. An existing privileged read grant on the final Windows file was accepted. On Linux an operating-system file-size limit could retain the message body even though the first diagnostic said recovery was unavailable. The revised CLI reports uncertainty after the write starts and gives a private locator. The operator walkthrough used Claude Code Haiku at low effort with a failed synthetic send. In separate trials the operator identified the unavailable copy and the possible partial copy without another send. Direct file inspection confirmed the latter. This source qualification covered Windows NTFS and Ubuntu under WSL. Other filesystems, macOS and actual provider sessions were unexercised. [Independent review and operator evidence](relay-worker-handoffs.json)

### Versioned remote lookup

The CLI and MCP can resolve a literal ID on one enrolled peer using a read-only version 3 request. A disposable installation exercised the normal receiver, a third reader, a delimiter-bearing ID, denied grants and incomplete inventory. An archived older receiver refused the request. All recorded lookup frames were body-free. The source checks used process pipes. Live cross-host installation and a real additional client remain open under I16 and I15 respectively. [Receiver cases](../MCP-Servers/bridges/relay/lookup-receiver.test.mjs) · [Paired CLI and MCP cases](../MCP-Servers/bridges/relay/resolve-address.test.mjs)

The first constrained terminal operator could see an ambiguous result but could not find the intended reader key. Explaining the syntax alone left the operator stuck. After the CLI displayed the keys matching the permitted ID, a fresh low-effort Claude Code Haiku operator selected the intended reader in one further lookup. The recorded frames showed two reads and zero send attempts. [Operator returns and independent reviews](relay-worker-handoffs.json)

Independent review reproduced a missing import when loading the fleet module from the watcher installer’s allowlisted package. The exact survey now has its own bounded worker entry point. The package import regression test covers this module. Full watcher package qualification is still open under I7 because its existing local ping dependency on `bound-delivery.mjs` is absent from the watcher allowlist. Verify package closure before an installed watcher trial.

Provider coverage is open-ended. Claude Code and Codex are the first clients to qualify. Apply the shared adapter and capability requirements to each watcher and routing checkpoint, including a synthetic client unknown to the core. Keep live support claims specific to the client and operation actually tested. [Provider compatibility](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#provider-compatibility)

### Local inventory and exact addressing

The first implementation checkpoint covers local discovery. The CLI and MCP list share an installation-defined set of inventory readers. `list --json` and `relay_list` report which readers finished enumerating native IDs. A reader can enumerate its IDs even when workspace or activity data is unavailable. Workspace-scoped lists include only rows with a known matching workspace. An additional inventory reader can make a session visible before its client has a qualified delivery path.

The independent reviewer held the first revision after reproducing a reader method losing its receiver, malformed native IDs and an invented legacy address. The recheck accepted the fixes at `3e6fc3b` through both local interfaces and the legacy refusal paths. The full Windows relay suite passed 384 tests with one opt-in skip. A fresh terminal operator used help and one JSON listing to identify the raw ID and the incomplete reader after the help text was clarified. The additional client in this checkpoint was synthetic. No model turns or hosted repository credentials were needed. [Worker returns](relay-worker-handoffs.json)

Exact local selection is implemented for read-only lookup. CLI `resolve` and MCP `relay_resolve` use the same installed readers as local list. A qualified lookup reads one enabled adapter. Unqualified lookup requires a complete machine-wide enumeration and one exact match. The public-interface fixture uses a synthetic third reader with a delimiter-bearing ID and also exercises a single-reader installation. [Selector fields and installed configuration](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#415-addresses-and-discovery)

The independent review held the initial revision because a legacy PID could resolve as a native Claude session ID. The reviewer accepted the correction at `30b5651` after eight paired CLI and MCP lookups and three paired listings, including recovery when the native ID appeared. A fresh terminal operator found a duplicate raw ID and recovered the requested address using the ambiguity message. The Windows suite passed 393 tests with one opt-in skip. This closes the read-only selection checkpoint within its fixture scope. [Implementation review and operator returns](relay-worker-handoffs.json)

PR review also found that the fixture launch flags required a newer Node release. With the revised test loader, an isolated Node 18.0.0 Windows executable resolved the same synthetic address through the CLI and a fresh MCP stdio server. The full suite ran on Node 22.20.0.

Literal CLI and MCP selectors pin the original local binding. The Codex route checks the writer and queue again after proof preparation. The fixture reproduces a writer disappearing during that interval and verifies zero submissions after the correction. Another fixture records sends separately from inbound items and exercises recovery from a fresh process. An opt-in Windows trial (`Qualify-CodexCompletion.mjs <provider-image> --bound-ping`) uses one disposable low-effort thread, sends one probe, checks its receipt from a fresh CLI process, counts consumed inputs and archives the thread.

Independent review held the first send candidate. When settings changed during the last inventory read, a disabled reader could still submit. A recording Codex queue also received a notice in a different profile from the one whose writer the CLI checked. The corrections recheck the applicable readers and machine label after enumeration and pass the checked profile to the queue. The operator found the intended adapter and proved one synthetic probe from a fresh CLI, but its listing incorrectly called the session unaddressable. List now distinguishes an installed delivery operation with unchecked readiness from an inventory-only reader. Ping help explains how to recover the early receipt from stderr when stdout is reserved for JSON.

The recheck also found that a legacy name could gain a competing raw ID between two lookups and that a native thread could lose eligibility during the final queue-store open. At `11b0021`, the independent reviewer accepted a single survey of the alias and native ID and an eligibility check using the final native row. The stable controls each submitted once. Each reproduced change submitted zero times. The operator repeated the CLI task with one synthetic probe and verified the matching receipt. The inventory hint now names the dry-run command.

On that implementation revision, the full Windows relay suite passed 431 tests with one opt-in skip. The seven installer walkthrough and evidence tests passed. Node 18.20.8 ran the six portable bound-proof tests and skipped the SQLite case. Each enrolled desktop independently proved one consumed notice in its own disposable Codex session using the exact CLI, verified it from a fresh CLI process and archived the thread. This closes local selection, send and proof for the qualified routes. Literal Claude delivery still requires an enforceable native recipient binding. Delivery for an additional client has fixture evidence only. The installed watcher and cross-host delivery require separate qualification.

Next qualify the binding through remote receive, receipt lookup and watcher grants before connecting external process-end delivery.

The remote compatibility review checked the current decoder and receipt store. Sequence that work in three checkpoints.

1. Keep the existing remote Codex wire format. Require complete selection, then check the selected recipient, native eligibility and destination policy again after proof preparation. Record one proved delivery and zero submissions after a collision, reader withdrawal or loss of eligibility.
2. Introduce read-only, versioned remote resolution for literal IDs. Exercise qualified and unqualified lookup and an older peer. A failed negotiation must disclose no message body.
3. Bind new effect reservations, grants and status to the selected adapter and recipient before enabling versioned remote send or ping. Keep one reservation per authenticated peer and request ID across versions. Legacy terminal send receipts contain a digest and state. They cannot establish the recipient for a new target-scoped status grant. A legacy probe also has a cursor whose original binding can be checked. Verify cold status, changed-adapter conflicts, older peers and an uncertain outcome without resending.

The v2 receiver checkpoint reproduced two stale eligibility results. A partial fixture listed one matching ID and the original handler returned `eligible`. The original Windows CLI also returned `eligible` after its installed reader was disabled. The regression runs the real receive command with temporary native registries and a body-free request. Windows restored its usual program directory during child startup, so the test sets its disposable installation directory inside the child before the CLI loads. This keeps both the positive and negative tests independent of any installed grants.

A first-time terminal operator saw an idle row under partial inventory and checked it with a dry run. The original refusal returned only `unresolved` and a provisional handle. On repeat, the sender reported `not_submitted`, omitted the dry-run handle and identified the destination-side inventory command for checking the ID and reader coverage. The fixture recorded only inventory and resolve requests.

The installed-state check on both desktops found the pinned provider image. The fleet identity, hosts file, receive policy, receipt database and dedicated relay SSH identity were absent. The isolated CLI regression passed on both desktops. A live session on either desktop can exercise the local route. Qualifying this receiver end to end over a restricted key requires a staged or enrolled receiver; the earlier restricted-key trials describe their own revisions.

Independent review held the first v2 revision after a stale SQLite queue became visible during the final recipient survey. The original recorder submitted once. At `b2e3753`, publishing the queue during the survey or replacing it during open produced zero submissions. An unchanged empty queue admitted one notice. The reviewer accepted the corrected source and verified that retries added zero calls. The full local suite passed 445 tests with three skips. The receiver cases passed on both desktops, including the real receiver CLI with temporary configuration. Windows denied replacing and removing a database while SQLite held it open; these two filesystem cases skipped. The other full-suite skip is the opt-in live test. Versioned read-only remote resolution followed in I5. [Independent review and walkthrough](relay-worker-handoffs.json)

PR review found that two healthy surveys and SSH startup could exceed the original five-second resolve deadline. The sender now budgets 9.6 seconds for a single remote resolve. Each receiver survey still has a 2.3-second limit. The regression exercises two 2.2-second surveys plus 0.8 seconds of startup with one body-free request. The revised Windows suite passed 446 tests with three skips.

### External process-end observation

Before wiring process exit to grants or delivery, qualify the shared adapter contract in Phase I. Keep the prior A/B evidence as a regression baseline. The native observation work can continue independently. The product rollout remains A/B, I/C, F/E, G/H, then D. [Contract and acceptance cases](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#adapter-contract-before-provider-facing-watcher-work)

On one enrolled desktop an ordinary Windows process could reopen its own live disposable child with limited query and synchronization rights and match its creation time. After the process handle signaled, the observer read exit codes 7 and 259 in separate trials. A mismatched creation time and a discarded observer handle both produced `unknown`. The launcher kept its original process handle during the reopen check. This exercises handle replacement within one account. Real PID reuse and an installed broker restart remain unexercised.

The access-list checks on both enrolled desktops found that the desktop trustee had both required rights and the distinct broker trustee did not. A subsequent installed-account trial on one desktop exercised the open under the enrolled broker identity.

From the checkout root in ordinary PowerShell on Windows, run the disposable handle check. It needs no enrollment, credentials or provider turns.

```powershell
powershell.exe -NoProfile -NonInteractive -File Installers/CrossAgentRelay/Test-ProcessEndObservation.ps1
if ($LASTEXITCODE -ne 0) { throw 'Handle trial inconclusive' }
```

On an enrolled desktop, the signed-in owner can also run the access-list check in a fresh ordinary process.

```powershell
powershell.exe -NoProfile -NonInteractive -File Installers/CrossAgentRelay/Test-ProcessEndBrokerAccess.ps1
if ($LASTEXITCODE -ne 0) { throw 'Access-list check inconclusive' }
```

If the handle trial is interrupted, discard partial output. Its disposable children have their own deadline. Rerunning starts a fresh trial and cannot recover the earlier exit status. A successful second check can report `brokerDaclAllowsObservation: false`. Keep direct broker observation unqualified in that case. Missing enrollment or an elevated shell makes that check inconclusive.

In the hosted Windows trial, the service account opened its own process and the kernel denied the same rights on the live runner process. Its account and target differ from the enrolled broker and desktop. The result and the enrolled access-list check both support keeping direct observation disabled.

The [installed-account procedure](../Installers/CrossAgentRelay/Watcher-Setup.md#qualify-access-to-an-external-process) passed preflight and completed over SSH on one enrolled desktop at `19d983a`. A separate limited S4U task verified the enrolled broker SID and its own live process handle. Windows returned access denied for the limited query and synchronization open on the pinned ordinary interactive process. The target stayed alive through that attempt and then returned its expected exit code. The controller verified removal of both tasks and a fresh reports-only heartbeat. The dedicated password was rotated once. The four staged qualification files were removed. The trial used no provider turns. The independent source review and documentation walkthrough passed on those bytes. [Worker returns](relay-worker-handoffs.json)

Direct broker observation stays disabled. The separate S4U task establishes the account and logon result on this fixture. The owner approved keeping the existing desktop worker alive while explicitly granted process watches are active. Share that worker across all watches and ordinary deliveries. The ordinary desktop fixture gate passed at `b4ff411`, including independent review and a real terminal replay. The next implementation gate is authenticated broker-to-worker attachment and durable deduplication across reconnects. The public watch and delivery path stays disabled for this new condition until its recipient scope and installed gates are qualified. Broker restart, installed external exit reporting and delivery to a subscriber remain open. The existing `run --` completion path remains available for commands started through the relay. [Shared worker design and qualification gates](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#external-process-end-qualification)

The ordinary handle check above now exercises a gap between samples. On one enrolled desktop the launcher independently verified exit code 19, released its control handle, and the later sample found the process absent. The live observer controls still confirmed 7 and 259 while holding the matching handles. In the JSON result, `controlExit` belongs to the fixture launcher. Only a matching signaled handle can establish exit status for the observer. `laterSample` can be `absent`, `unavailable`, `unknown` or the confirmed exit if the object is still accessible. An absent process produced no exit receipt.

To exercise the shared-worker premise from the checkout root, run the following command under ordinary Windows PowerShell. It starts disposable children and a fixture worker. No enrollment or provider session is needed.

```powershell
powershell.exe -NoProfile -NonInteractive -File Installers/CrossAgentRelay/Test-SharedProcessWorker.ps1
if ($LASTEXITCODE -ne 0) { throw 'Shared worker fixture inconclusive' }
```

Look for all three scenarios, `revoke`, `shutdown` and `failure`. The last intentionally stops its worker with result 17. The controller must still exit successfully after checking cleanup. In the revocation case one worker answered health while both children were alive, closed one attachment and observed exit 7 on the other. For each scenario require two acknowledgments, two closed observation handles and two fixture PIDs independently observed to disappear after worker shutdown. The controller samples both live before the requests. A rapidly reused PID can make cleanup inconclusive. The revoked child's numeric exit remains unknown. A hard interruption invalidates partial output. The children have their own 20-second wait deadline and a new run creates fresh fixtures. Broker authentication, real provider delivery and recovery across an installed restart are separate gates.

The reviewed shared-worker fixture also passed on the second enrolled desktop at `e4beb8e`. A fixed interactive limited task validated all three scenario results, both acknowledgments, both closed handles and both disappeared child PIDs in every scenario. It returned the dedicated success result only after those assertions. The temporary task and staged files were removed. This exercise used no provider sessions or broker password rotations. The installed broker protocol and end-to-end notice remain unqualified.

The native lease controls run in Windows PowerShell with disposable local children and do not require an interactive desktop. From the checkout root run `powershell.exe -NoProfile -NonInteractive -File Installers/CrossAgentRelay/Test-ProcessLeaseControls.ps1`. Require exit 0. A denied request must reach zero process opens. An authorized request that discovers a different creation time closes its one limited handle and returns unknown. An expired or revoked attachment cannot provide an exit receipt. The fixed-capacity fixture and its in-process test grant do not establish authenticated broker authority.

At `fd993db` both the ordinary desktop replay and hosted Windows checks passed. The independent review found and verified a fix for canceled admissions exhausting the table. After 64 delayed denials or errors the fixture admitted valid work. Concurrent revocation closed a handle before its authorization check resumed, while a separate admitted process stayed observable. Across the focused checks, twelve limited opens had twelve closes. This qualifies the native fixture. Broker-issued grants, durable event deduplication, installed shared transport and subscriber delivery remain open.

The owner approved an opaque watch ID and the observed exit code as the project default for an external-process notice. A private project or individual watch may choose the generic condition-change notice. Record the effective scope in the grant at issuance. Resuming the same granted raw thread requires no new approval. Both scopes exclude process names, PIDs, commands, paths and logs. Recipient integration and end-to-end delivery proof remain open.

### Delivery proof and turn identity

The overlap and restart checkpoint passed on one Windows desktop at `6b82960` with Codex CLI 0.170.0 and the low-effort test model. After queue acceptance the provider accepted a steer on the original ordinary turn. Exactly one scheduled notice appeared in a separate completed turn. The watcher store reopened before proof and a fresh process recovered the same binding after retirement. The thread was archived. Sharing one turn with ordinary input was exercised synthetically. The independent source recheck and constrained operator replay both passed. No installed-service restart, Claude recipient, remote notice or automatic session-state dispatch was exercised. Positive eligibility for an ordinary completion remains open. [Review returns](relay-worker-handoffs.json)

Two initial live trials each found one consumed scheduled notice in a different turn from the ordinary input. The client had seen the ordinary turn start when it launched the queue command and received its completion later. A fresh process recovered the same thread, history-file instance and turn after the isolated watcher store retired its handle. The revised trial additionally asks the provider to accept another ordinary input on the exact active turn after queue confirmation. Automatic session-state notices remain disabled.

From the checkout root on an enrolled Windows x64 desktop, use the signed-in default profile and a Node release with `node:sqlite`. Budget two to three low-effort model turns in one disposable thread per attempt. A further brief input targets the ordinary turn while it is active. The trial archives its thread and removes its temporary receipt on normal completion.

```powershell
$release = Join-Path $env:USERPROFILE '.codex/packages/app-server-daemon/releases/0.170.0-x86_64-pc-windows-msvc'
$image = Join-Path $release 'bin/codex.exe'
if (!(Test-Path -LiteralPath $image -PathType Leaf)) { throw 'Tested Codex release is unavailable' }
if ((& $image --version) -ne 'codex-cli 0.170.0') { throw 'Codex version differs from the tested release' }
node Installers/CrossAgentRelay/Qualify-CodexCompletion.mjs "$image" --turn-receipt
```

Require exit zero and the archive confirmation. A passing report has `ordinaryTurnConfirmedAfterQueue: true`, `consumedNotices: 1`, `observedCompleted: true` and `coldReceiptMatched: true`. The watcher store reopens before proof. Later a fresh process rechecks the saved receipt. The boolean `consumedInOrdinaryTurn` records whether the notice and the ordinary input shared a turn. Either result excludes the notice-bearing turn from automatic dispatch. A refused active-turn check leaves overlap inconclusive even when receipt recovery succeeds.

After interruption, mark the run inconclusive. Check the local session history for the disposable `relay-check-` thread created at the run's start time. Archive only a uniquely identified trial thread. A hard stop can leave `turn-receipt.json` in the trial's `relay-resume-*` directory under the current user's temporary directory. Keep the receipt private. Once the trial has stopped, remove that receipt only if you can identify the directory from this run. Leave ambiguous matches untouched and record cleanup as pending. Each fresh attempt costs another two to three turns.

### Earlier turn metadata trial

The session-state premise check is complete for one Windows Codex build. Two disposable low-effort runs each paired an ordinary turn with one proved schedule wake in the same resumed thread. The second run sampled both turns in progress. Both completed with the same observable origin-related metadata pattern. A fresh process recovered the completion records after the isolated watcher store closed. The queue confirmation did not identify the consumed turn or input. Keep automatic idle and turn-end notices disabled. The next attribution experiment is to bind an authorized delivery proof to its provider turn ID and exercise interleaving and restart. An unmatched turn remains ambiguous. The independent process-end condition can proceed separately. [Design checkpoint](../docs/superpowers/specs/2026-11-18-cross-agent-relay-network-design.md#session-state-watch-design-checkpoint)

To repeat the check, run `node Installers/CrossAgentRelay/Qualify-CodexCompletion.mjs <installed-codex-executable> --turn-metadata`. This opt-in trial creates and archives one low-cost thread, runs one ordinary turn and one scheduled wake, and reads only that thread's indexed metadata for the comparison. The normal private delivery-proof reader confirms the exact inbound message. The restarted observer has no live connection or experiment labels. Its bounded raw-ID projection stays inside the local child pipe. The public report contains comparisons. No installed watcher task, remote peer, Claude recipient or live watch loop was exercised.

On an enrolled Windows x64 desktop with the default signed-in profile and the tested managed release installed, run this from the checkout root in PowerShell. The version check happens before either model turn. If the release is absent, leave the repeat pending or qualify the available version separately.

```powershell
$release = Join-Path $env:USERPROFILE '.codex/packages/app-server-daemon/releases/0.170.0-x86_64-pc-windows-msvc'
$image = Join-Path $release 'bin/codex.exe'
if (!(Test-Path -LiteralPath $image -PathType Leaf)) { throw 'Tested Codex release is unavailable' }
if ((& $image --version) -ne 'codex-cli 0.170.0') { throw 'Codex version differs from the tested release' }
node Installers/CrossAgentRelay/Qualify-CodexCompletion.mjs "$image" --turn-metadata
```

Check the exit code and the archive confirmation after the JSON report. For example, `coldReadMatched: true` with `sampledInProgress: false` for either turn means the fresh reader recovered the recorded state and polling missed that busy interval. Neither observation identifies who caused the turn. If interrupted, keep the run inconclusive. Inspect the provider's local session history for the disposable `relay-check-` thread created at the trial start time. Confirm its archive status before repeating, and archive only an unambiguously identified trial thread. If several match, leave them untouched and record cleanup as pending. Each repeat spends another two model turns.

At `a32a054` the corrected runner completed a third two-turn trial on the same build. Both busy samples were present, the scheduled notice was consumed once, the fresh read matched and the provider acknowledged archival. Independent review replayed unrelated thread events and checked that failed comparisons withheld identifiers from both output streams. A second documentation walkthrough resolved executable selection and interrupted-run recovery. Only the coordinator ran a live client. [Review returns](relay-worker-handoffs.json)

### Completed branch watcher trial

The live operator asked which window needed their input after receiving the masked-prompt instructions. The coordinator showed how to open an interactive SSH PowerShell window, paste the prepared command there and enter the reader at the fixture ref prompt. The operator completed that sequence from the initiating desktop. For another timed trial, include those instructions together before starting the five-minute client deadline.

The installed private branch watcher passed the end-to-end delivery check on the second desktop at `007e246`. The operator entered the fixture reader at the protected prompt. The verifier matched the starting revision. The coordinator independently matched the resumed raw thread ID, provider name, low-cost model and unique addressable relay entry. Only then did the separate writer advance the watched ref with an exact old-revision lease and verify the hosted successor.

The same grant revision moved from observing to delivered and retired its proof handle and batch. Five seconds after restoration, the disposable client's independent input count passed with task result zero. The provider index confirmed the exact thread was archived. A fresh reports-only heartbeat showed zero subscriptions. The credential copy, Git profile, trial task, exchange and temporary input record were removed. Both installed brokers passed private baseline reads. This movement check used the CLI on one desktop and a resumed Codex recipient. Interrupted recovery retains synthetic coverage.

### Earlier branch qualification

Both installed brokers matched the disposable private branch with zero notices. On the second desktop the owner ran the protected trial at `0de3b5a`. A subsequent read-only check of that trial's database row found the expected baseline digest, a waiting state and no reserved delivery handle. The writer independently confirmed the hosted revision. Both watchers returned fresh reports-only heartbeats with zero active subscriptions. The temporary credential stores, Git profiles and trial directories were absent on both desktops.

During the peer trial the operator first ran the peer command on the initiating desktop. The script stopped at package validation before prompting for a credential. Checking the shell's computer name identified the mismatch. Running the guarded command on the enrolled peer reached the masked prompt and passed. Check the destination machine and enrolled Windows account before asking an operator to enter a reader credential.

The baseline-only probe used a fresh synthetic target and expired before the second poll. The writer held the private ref at the starting revision for the later movement trial.

The operator reached the masked prompt before creating a token. The coordinator selected the single fixture repository in the issuer UI and verified its permissions. The owner entered the resulting token in the masked prompt. For future trials, confirm the scoped reader is available before opening the prompt and holding the install lock.

For the movement check the separate writer prepared a disposable branch and a successor commit with identical file contents. Preserve the baseline until the exact target has subscribed and the broker has recorded it. A branch-only regression at `02f6cf9` checks that an unchanged baseline emits no notice, a moved branch emits one generic notice, and a restart or a receipt for a different thread leaves it awaiting proof without another send. The relay suite passed 375 tests with one opt-in skip. This regression uses synthetic observations and proof.

On the initiating desktop, the source watcher also read a public test ref through Git over HTTPS. A disposable low-effort Codex thread subscribed by raw ID. After the baseline was recorded without a submission, the writer closed and a separate push advanced the ref from `02f6cf9` to `2874508`. The watcher detected the new revision and made zero submissions while the writer was absent. After store restart and thread resume it submitted the fixed change notice once, proved consumption in that thread and retired the watch. The runner archived the thread. This live check used an isolated store and anonymous Git access.

The second desktop repeated the same source-watcher check across the next public push, from `2874508` to `c0d4bd5`. It also observed the baseline with zero submissions and proved exactly one consumed notice in the resumed disposable thread. Neither public trial used the private reader or advanced the private watched branch.

The existing branch migration refused an already branch-capable base before creating a staging directory. Candidate `a09422d` added a refresh limited to the three modules implementing the grant recheck. An independent review and a constrained setup operator passed at that revision. The installer suite passed six tests. The relay suite passed 371 with one opt-in skip. See the [worker returns](relay-worker-handoffs.json) for recovery coverage and limits.

On each desktop the staged manifest differed from its own base in exactly the three reviewed modules. After Apply the installed journal named the new package and every installed executable and module matched its manifest. Two regression tests on each desktop loaded the installed modules with a synthetic policy and recording adapter. A valid grant produced one recorded Git launch. Withdrawal, ref substitution and expiry during pin verification produced zero. The second desktop's broker matched the public branch at `b359edb` and emitted no notice. Automatic execution review blocked the local elevated probe before launch. The owner ran the protected probe and reported the same match with no notice. Afterward the coordinator verified matching installed package members on both desktops, fresh reports-only heartbeats, zero subscriptions, and removal of the trial directories and Git profiles.

The next credential check must bind the exact repository and ref before opening its protected credential record, then reread the live grant before launching Git. On both desktops an offline Git configuration lookup selected a synthetic header for the approved repository, its ref-discovery path **and an arbitrary descendant path**. A similarly named sibling received no header. These results cover configuration matching only. Test a substituted descendant endpoint, credential reference, expired grant and withdrawal during pin verification with zero credential opens and zero launches. Test withdrawal during credential retrieval separately, with zero launches and no secret material in diagnostics, arguments or receipts. Qualify this path using synthetic material before provisioning the approved private fixture.

The sampler passed independent source review at `a15fce1`. A synthetic reader opened once and decrypted once for an approved observation. Expiry during the first pin check produced zero opens. Withdrawal immediately after opening prevented decryption. Withdrawal during decryption or the second pin check prevented Git launch. The recorded command arguments contained no credential. The credential was present in the intended child environment. Clearing the returned buffer does not establish erasure of runtime or child copies. The installed policy still accepts anonymous grants only. The protected reader, installed credentialed transport and hosted fixture remain separate checkpoints.

The Windows reader passed source-level storage review at `ec8035e`, with the final cleanup check at `95f526b`. The fixture used Windows DPAPI, verified that another binding could not decrypt a sealed record and rejected substituted ciphertext, hard links, unexpected readers and oversized inputs. Independent fixtures exercised the bounded inventory and trial cleanup. The local relay suite passed 373 tests with one opt-in skip, and all six installer tests passed. The qualified Basic credential format requires a nonempty username and password.

Both installed brokers subsequently matched two synthetic records with distinct bindings. The ordinary desktop account on each machine was denied read and write access. The installed packages matched their manifests. Both watchers returned to reports-only with fresh heartbeats and zero subscriptions, and neither retained trial material. If final removal of an already empty trial directory fails, an operator may need to remove the empty directory after verifying cleanup. Abrupt interruption of a live credential trial remains unexercised.

The private trial at `db10a95` holds the updater lock across package and task checks, activation, rollback and cleanup. Independent Windows fixtures exercised lock contention and stale-package refusal. The relay suite passed 374 tests with one opt-in skip and the installer suite passed six. A separate writer established the disposable private branch baseline. Anonymous Git discovery returned HTTP 401. Authenticated reading still requires a separately issued read-only credential scoped to the fixture. The baseline trial expects zero doorbells.

| Assignment | Scope and acceptance |
| --- | --- |
| Independent reviewer, `ec46bad` | Read the A/B receive, send and proof paths and the watcher broker, grant and credential boundaries. Trace failure, restart and revocation through the code and tests. Return a verdict, prioritized findings with source locations, and unverified areas to the coordinator. This assignment is read-only and uses no live credentials or provider calls. |

### Worker protocol

One visible local Codex worker completed the round trip at `201c366`. Windows Terminal exposed a startup hook prompt through accessibility. The coordinator read the options, selected Continue without trusting and verified the selection before confirming. The worker wrote the expected private result, submitted one return notice and exited. After the busy coordinator's turn ended, the original chat received the notice and the proof reader matched the consumed envelope. The provider confirmed archival. The [worker register](relay-worker-handoffs.json) records the scope and the owner's screenshot during startup. Visible worker handoffs on the peer desktop and with other clients remain unqualified.

The owner can stay in the coordinating chat. The coordinator starts a fresh subagent for bounded independent work. A separate provider session is appropriate when the result depends on the actual provider, desktop or session lifetime.

Either enrolled desktop may host a separate visible CLI chat. Prefer the local desktop unless the assignment requires the other environment. Start the provider in the intended signed-in user's interactive desktop with a private test workspace and the permissions specified in the assignment. On a peer, SSH can initiate a separately approved interactive logon task. Keep session launching outside the restricted relay receiver. Record launch, discovery of the intended session, and confirmed return of its result separately. If either desktop lacks a qualified launcher or needs user sign-in, report that limitation before assigning work there.

1. Before dispatch, give the assignment a unique identifier and record its revision, deliverable, scope, allowed effects and evidence required. Include this protocol in the worker's brief. Keep machine-specific launch details and raw session identifiers in private configuration. Use the qualified launcher and lowest-cost qualified model for live tests.
2. For every worker, preserve a result under that identifier with the inspected revision, findings or evidence, limitations and blockers. The coordinator transcribes a read-only subagent's result into the durable record. A separate provider session records its result and sends a relay doorbell through a qualified route. The message body carries no authority.
3. The coordinator acknowledges the specific result, verifies that the evidence applies to the current revision, and records the disposition and next action. Keep a checkpoint open for missing or stale evidence. For a change affecting a reviewed boundary, have an independent worker verify the fix before closure. Escalate to the owner when an action needs human interaction or a decision outside the approved scope. Give each review finding a disposition, adopt, defer or reject, with its reason. Only a finding that fails the checkpoint's acceptance criteria as first assigned keeps it open; do not widen those criteria between rounds, and file the deferred findings as one issue. After the third verification round on one checkpoint, put the choice to the owner with a recommendation. A re-review checks the fixes against the original criteria and is not an open-ended search (owner, 2026-12-08: "Parity plus a round check (Recommended)", after one checkpoint ran thirteen rounds).
4. For an operator-facing change, put the affected user task in the assignment's acceptance criteria. Before closure, run a fresh constrained operator through that task without coaching. Record the revision, entry point, observed actions, outcome and disposition in the returned evidence or linked journal entry. Keep the checkpoint open if the task is blocked, wakes the wrong session, duplicates a wake or reports delivery without proof. Rerun after the fix. Internal changes with no observable effect use the regular regression suite.

The [handoff register](relay-worker-handoffs.json) records assignments, returns and acknowledgments. CI checks the structure and rejects an accepted handoff with a missing return, mismatched reviewed revision or missing coordinator acknowledgment. Acceptance here means that the coordinator accepts the returned work. Stage closure separately requires resolution of outstanding findings. The coordinator checks evidence quality and reviewer independence.

### Commit, push and merge

Use a short-lived branch for each independently reviewable relay checkpoint. If the shared checkout contains other work, use a separate worktree and stage only the intended files. The coordinator owns integration and may complete routine pushes and merges under the owner's standing approval.

Group temporary relay worktrees under one local worktree directory. At closeout, verify the branch tip is on main and inspect local changes and ignored files. Remove the checkout with `git worktree remove` once its users have finished and any remaining files are known disposable artifacts. Preserve a checkout that contains unmerged work or unaccounted-for files.

| Decision | When to act | Evidence to keep |
| --- | --- | --- |
| Commit locally | A small, coherent change can be explained and verified on its own. Keep its regression coverage with the change. Inspect the staged diff for scope and public suitability. | Record the focused check and its outcome. A deliberately failing test can be a private work-in-progress checkpoint. |
| Push the branch | The candidate is safe to share and ready for CI, an independent reviewer or another machine. Push before handing it off. Open a draft PR if implementation or qualification is incomplete. | Give the worker the exact candidate SHA, scope, expected result and known gaps. A new push identifies a new candidate. |
| Merge to main | The coordinator verifies the PR head, applicable CI, relevant local tests and acceptance evidence. Resolve blocking findings. For a stage or trust-boundary change, retain the independent review of the affected bytes. For an operator-facing change, include the constrained walkthrough. | In the PR or journal identify the tested revision, actual outcomes, unexercised cases and disposition. Refresh affected checks and reviews after code or base changes. Merge through the PR against the verified head. |
| Sync and qualify | After merge, fast-forward both desktop checkouts, preserving unrelated work. Verify the resulting main SHA on each. Install or activate only through the separately authorized setup path. | Record source sync, installed package and live evidence separately. An offline desktop stays pending. If the merged result needs reversal, use a reviewed revert and record affected installations. |

Keep a multi-checkpoint feature behind its existing disabled or fail-closed boundary until its live gates pass. A source-only PR may merge with explicitly deferred installed trials when it preserves that boundary. Keep the deployment or stage checkpoint open. Record independent agent reviews as such, including the SHA and verdict; a review performed through the owner's account does not constitute a second GitHub approving identity. GitHub branch rules are repository-wide settings and their enforcement must be verified separately.

Before merging, read PR conversation comments, review summaries (including findings outside the diff) and every inline review thread, paging through results. Inspect the current code for each finding, including comments marked outdated. Fix applicable findings with a regression or record the reason for declining them. Link the verified revision or disposition in the thread and resolve it on GitHub. For a finding in a review body with no thread, post its disposition on the PR. Check again after the last push. Wait for requested reviews to finish on the final affected bytes before merging. If a review is unavailable or times out, record why and obtain an independent replacement on those bytes. A passing build alone does not clear the review gate. For feedback that arrives after merge, use a follow-up PR and close the original thread after verifying the fix on main.

### Human usability checkpoints

At the next visible worker handoff, give the participant a goal in ordinary language: “Find the intended session, send it a harmless notice, and tell when it arrived.” Let them start from their normal provider CLI and use the available help. Observe their first attempt before coaching. Run the same task in Codex and Claude Code as each route qualifies, and reuse it when adding another provider CLI. Either desktop can host the walkthrough. Record the provider, entry point (in-session relay tool or shell command), revision and desktop coverage for each result.

Watch where the participant hesitates or needs help: finding the relay, distinguishing similar targets, interpreting folder trust or approval prompts, and telling queued, delivered and unknown outcomes apart. On a disposable target, include one recovery task, such as checking an uncertain outcome without sending twice. For later user-facing checkpoints, use the same approach when names, watch activation or health reporting first become usable.

Journal the task outcome (unassisted, assisted or blocked), the step that caused friction, what the participant expected, and what they tried. Keep examples synthetic. Give each finding a fix or a reason to defer, then repeat the task after a fix. Automated CLI checks can establish behavior. Record human usability as pending until a person has tried the task.

At `58f43a9`, invoking the relay CLI with `--help` exited with code 2 and printed only `relay: unknown flag "--help"`. The first-use walkthrough reproduced the issue and the fix shipped at `fc5aae8`.

Run the [operator walkthrough](../Installers/CrossAgentRelay/operator-walkthrough.mjs) when a checkpoint changes the user-facing CLI. From the repository root, run `node Installers/CrossAgentRelay/operator-walkthrough.mjs --agent first-use` and repeat with `--agent recovery`. Use Node 22.20 or later with module-mock support and a signed-in Claude CLI supporting safe mode. The low-effort Haiku operator receives an ordinary goal and up to seven decisions within two minutes. It sees one bounded screen of command output per action and can look back at its terminal history. It has no relay source, fixture answers, shell tools or coaching. Other operator adapters can use the same decision interface.

Both scenarios use the public command parser and renderer with an isolated synthetic fleet and receipt store. Score the operator's claim against the intended recipient, submission count and visible proof. Record a blocked attempt, a guess or a second wake as a distinct outcome. Run deterministic replays in CI without model calls. At provider-facing milestones, repeat the applicable tasks through the actual signed-in CLI or in-session relay tools. Keep those observations and person-at-keyboard feedback separate from the terminal simulation.

In the initial model runs, first use stopped after unsuccessful help and local discovery. The recovery operator saw an uncertain probe and stopped without duplicating it. After adding built-in help and showing the status command beside an uncertain probe receipt, fresh runs of both tasks reached visible delivery proof with one simulated wake each. The recovery operator also tried the session ID as a receipt after obtaining proof. Watch for that confusion in the next walkthrough. No real recipient was woken.

### Registering an unclassified Codex session

Relay delivers to a Codex thread only when Codex classifies it as `user`, so messages stay out of its subagents. Some sessions that a person opened carry no classification, and Codex CLI 0.179.0 offers no supported way to add one to an open session (openai/codex#69727). The person who opened such a session can vouch for it on the machine where it runs, in `~/.cross-agent-relay/codex-threads.json`:

```json
{"threads": ["00000000-0000-4000-8000-000000000001"]}
```

Register only a session that you opened yourself. Use the full thread ID from `list --scope all --json`. No restart is needed: relay reads the file at every lookup and again in its last eligibility check before it submits. Remove the ID to withdraw it. Removal doesn't recall a message that is already queued or past that check.

- **What it loosens.** For a listed ID, relay takes the person's word in place of Codex's missing classification. Existing grants apply to it like any other thread, so a peer whose receive policy allows `all` can reach it too.
- **What it doesn't change.** A thread that Codex classifies as anything but `user` stays hidden. A listed thread that Codex's index doesn't show as a `cli` session stays refused, as does one with no rollout or no turns. An invalid file registers nothing and says so.
- **What it relies on.** Anything running as that person can edit the file. The same account can already run `codex queue` directly, so the file guards against mistakes and is not a security boundary. The `cli` check excludes Codex's own subagents. It can't exclude a thread that an agent forked with a tool, which Codex 0.179.0 records exactly like an unclassified session a person opened.
- **How to see it.** The listing carries a warning for each thread that is eligible only because it is registered. On an enrolled fleet that warning marks the inventory as partial, as an unregistered, unclassified thread already did. An invalid file does the same.

A successor session has its own ID. It needs its own classification or registration.

### Independent implementation review

The coordinator received the read-only retrospective on `ec46bad`. The reviewer inspected source, tests and the rollout record without exercising a live desktop or credential. Subsequent dispositions appear with each finding.

| Priority and scope | Finding and next check |
| --- | --- |
| High, private branch reads | Source fix independently reviewed at `3f07523`. The original synthetic withdrawal reached the recording launch adapter once. After the fix an unchanged grant reached it once, and withdrawal, replacement and expiry during verification reached it zero times. The later bound-reader review and both installed isolation checks passed. Both installed brokers matched a private ref using a repository-scoped reader. On the second desktop the installed broker also proved one consumed private branch-change notice in the resumed Codex thread. |
| High, local send failures | Closed by A4 for the qualified private storage paths. Ineligible storage is refused, and partial writes return an uncertain result. [Disposition and evidence](#private-failure-recovery) |
| High, permanent receive enrollment | At `b2e3753`, v2 rechecks selection and policy after proof capture. Its existing grant still covers a peer and target. Explicit operation and unknown-origin scope, and v1 read and disable scope, remain open before permanent enrollment. |
| High, Claude watcher grants | `completion-worker.mjs` can invoke the delegate under a job grant. Its exact target, bytes and call count still depend on instructions in `client.mjs`. Keep Claude job grants disabled until these are enforced before the tool acts. |
| Medium, doctor | `readiness.mjs` can accept equally stale cached builds after both live builds change. Compare each record to its live build and bind smoke evidence to its target and build. Include installed sampler identity in watcher evidence. |
| Medium, sustained receive | `receipts.mjs` stops accepting new submissions when full and cannot detect rollback to an older valid database. Specify and test retention and recovery across the entire acceptance window. |

The following phase summary records the scope of the retrospective. Use the [checkpoint map](#rollout-checkpoints) for current assignments and counts.

| Phase | Evidence at review | Work outstanding at review |
| --- | --- | --- |
| A and B · addressing, proof and health | Both desktops qualified a temporary restricted SSH route for Codex inventory, send and transcript proof. Both providers received live probes using the baseline transport. See design §11. | Permanent enrollment belongs to H. Restricted remote Claude delivery requires enforcement of recipient, payload and call count before the tool acts. |
| I, including C · watcher and command completion **(active)** | Both installed workers proved job exit, UTC schedule and file-disappearance notices in Codex threads. Both desktops qualified MCP watch activation, writer resume, anonymous branch observation and synthetic credential isolation. Both installed brokers matched the private baseline. One installed broker proved exactly one private branch-change notice after a Codex thread resumed. | Process and session transitions, other providers, cross-host notices and private tails remain open. |
| F, including E · registry and names | Raw IDs already address sessions directly. | Exclusive local leases, observed and reported fields in `who`, authorized rebinding, visible pauses and raw-ID pause notices. |
| G and H · capabilities, discovery and setup | Doctor collects dated provider evidence. Watcher installation and disposable SSH qualification cover parts of setup. | Capability evidence, tagged network discovery, directory fallback and permanent fleet enrollment. |
| D · machine signatures | A has durable request reservations. | Message signatures, signed receipts, trust revision and revocation, replay and per-peer rollout. |

## Qualification history

- Both desktop checkouts and the published branch reached `f776f7f`. Each desktop passed 352 relay tests and two installer tests. One opt-in check was skipped. The separate live revocation trial used a waiting fixture job and generated zero model turns.
- The owner approved a separate grant for the fixed body “A scheduled check is due. No reply is needed.” A resumed writer of the same raw Codex thread may receive it. Condition names, times, paths and private content stay out of that body.
- Both desktops reached `0312451`. Each passed 358 relay tests and two installer tests with one opt-in test skipped. Fixture coverage includes the real broker socket, fake clock, durable store, missed ticks, changed grants, wrong recipient, revocation, restart and proof.
- Both desktops also ran `Qualify-CodexCompletion.mjs --schedule` with a disposable low-effort Codex thread and the source broker store. Each due tick produced zero submissions while its writer was absent. After store restart and writer resume, each trial submitted one fixed notice and proved it in the original thread.
- At `356bd9f` both desktops migrated their installed watcher. The updater verified all eight changed module inputs and all retained package hashes. Both brokers restarted in reports-only mode. The installer fixture restored the preceding module tree on a failed heartbeat and recovered an interruption between directory renames.
- At `f66f0a7` both desktops passed the installed delivery gate. The public CLI activated a future UTC tick with the worker disabled. Each disposable writer closed and resumed before delivery was enabled. Each broker advanced from the verified pre-tick baseline to a proved tick in its original thread. The single tick fell within the grant lifetime.
- At `7eb2ce1` both installations had empty policy, fresh reports-only heartbeats and zero subscriptions. On one desktop the first restoration start exited before its heartbeat. Starting the idle broker again restored service. The cause of the initial exit is undetermined. A fixture now verifies one restoration retry with delivery disabled and trial authority removed.

## Earlier session events

Both desktops completed the CLI trial cleanup. On the initiating desktop a single elevated operation verified the tagged session task exited successfully, removed the trial, and confirmed the temporary tasks and directory were absent.

The first MCP check on the initiating desktop used approval policy `never` with a per-process approval for `relay_watch`. The registered tool was listed and the setting was loaded, but the copied provider executable produced no tool call. With the matching executable in the regular client installation, a disposable low-effort model called the real tool and the relay declined the unissued condition. The regular client has its code-mode host alongside it. This comparison does not isolate the individual dependency.

The second desktop passed the positive installed MCP trial. The model called the registered tool once, the broker accepted the grant, and the worker proved delivery after the writer resumed. The client used its own complete installation. The worker used the separately pinned queue image. The trial cleaned up and its tool approval was process-scoped.

On the initiating desktop the model also returned the expected successful tool result and resumed its thread. A read-only check of the original protected row found the pre-tick cursor still at -1. On retry, the broker failed its startup heartbeat check during the transition from reports-only to delivery after activation. Both trials cleaned up. A separate synthetic grant reproduced the activation and mode transition successfully with no model session and no due tick. The cause of the failed starts remains open. The runner now requires the administrator's proof result before passing and allows the full proof window after the tick.

The initiating desktop passed the installed MCP trial at `d166a37` with the broker already watching. The model called the tool once, the original thread resumed before the first tick, and the worker proved the consumed notice. The desktop runner and privileged verifier both exited successfully and the temporary trial directory was removed. Both desktops have now qualified activation and delivery with process-scoped approval. Permanent per-tool approval belongs to H. Restarting immediately after activation under model load remains a separate open intermittent failure on the initiating desktop.

For the file observation gate, synthetic replacements on both desktops preserved size and modification time while changing the file ID. Include identity in the baseline. A metadata comparison needs a separate test of containment during the actual open. The owner approved one fixed generic notice per explicitly granted file, branch or session-state watch to a resumed writer of the same raw Codex thread. The exact body and disclosure limit are in §4.10.

The Windows file sampler passed a source-level fixture on the initiating desktop. It opens the approved directory relative to a fixed volume, checks the directory identity, and requests file attributes through a handle-relative lookup that refuses reparse points. The fixture detected equal-size, equal-time replacement and refused a junction, a hard link, a replaced root, traversal and alternate-stream names. The sampler still needs activation, durable observation and installed broker qualification.

Both desktops passed the confined sampler at `30f3d0b` with 359 passing relay tests and one opt-in skip each. The owner confirmed that a deletion or rename beneath the approved root spends the watch's notice. Access denial and an unavailable drive leave it pending. Source work now connects the sampler to broker-issued file grants, fixed-body delivery and durable proof. An installed trial is still required.

Both desktops passed 364 relay tests and two installer tests for the file worker, with one opt-in skip. Both installed the reviewed file package. The second desktop proved the installed file trial: a real MCP activation, the resumed writer, a baseline from the protected sampler, deletion of the disposable file, and the consumed generic notice. The task exited successfully and its scratch files were removed. The initiating desktop first rolled back the package on startup failure, then installed it. Its broker exited with result 1 during the trial start, before granting activation. The trial was removed and reports-only service restored. Diagnose that exit without another paid trial.

The owner chose separate read-only credentials per approved private Git repository. An anonymous HTTPS ref query with ambient configuration and credentials disabled matched the published branch on both desktops. This check covered one read in the desktop contexts. Protected broker observation, ref movement and private credential confinement still need testing.

An empty-policy package restart on the initiating desktop reproduced the failure without a provider session. The scheduled task recorded startup result 27, the explicit code for an occupied listener. The previous package recovered. The installed entry point now allows up to 15 seconds for exclusive bind before opening storage or publishing grants. A fixture holds the listener through the deadline, then verifies a separate waiting broker can start after release. The previous failures with undifferentiated result 1 have no direct stage evidence.

At `8f8c5b6` both installed brokers passed three consecutive empty-policy restarts. The initiating desktop then proved its file-disappearance notice through a real MCP call in a disposable low-cost thread. Its writer resumed before deletion. Both the desktop runner and the administrator's receipt check passed and the trial directory was removed. Both desktops have now proved this path. The next branch gate is an anonymous ref observation from the installed broker identity, followed by scoped credential handling and private live qualification. No private repository has been selected.

Both desktops passed 365 relay tests and two installer tests after the restart fix, with one opt-in skip. Both heartbeats were fresh in reports-only mode with zero subscriptions. For a hosted private branch trial, the proposed fixture contains only synthetic commits. Its writer moves a temporary branch using a separate identity. The broker gets a short-lived repository-scoped read credential only after its private credential storage has passed qualification.

The owner approved creating that disposable hosted repository after credential handling is qualified. The anonymous HTTPS reader matched the public ref from both desktop contexts. Its recording adapter pins the protocol, ref, environment and disabled credential helpers. The installed branch baseline trial uses a grant that expires before a second poll, so it can test the broker's network context without a model turn.

Both desktops installed the anonymous branch package at `1bc187d`. Each passed 370 relay tests and two installer tests, with one opt-in skip. The second desktop's installed broker matched the independently checked public ref with zero model turns. Its temporary grant and Git profile were removed. On the initiating desktop, automatic execution review blocked the combined elevated setup and probe. A protected copy of all four scripts passed independent hash and ACL checks, and the file-based package update succeeded. The separate elevated invocation of `Test-InstalledBranchRead.ps1` was also blocked before launch. At that point the local installed baseline was pending. Both brokers have fresh reports-only heartbeats, zero subscriptions and no active Git trial profile. The reviewed local scripts were kept for the operator. The hosted private fixture awaits credential-handling qualification.

The owner then ran the protected local probe against revision `4ee33ee`. It reported an exact match with no notice. A subsequent health check found a fresh reports-only heartbeat, zero subscriptions, no Git trial profile and no trial directory. Both installed brokers have qualified anonymous branch observation. Credential handling and delivery after a live branch movement remain open.

Both desktops also ran two offline checks with synthetic data. Git selected an environment-supplied HTTP header for the approved repository and its ref-discovery path. It omitted the header for a similarly named sibling and a different repository namespace. Windows machine-scoped data protection recovered a random marker with the original binding and rejected a different binding and a damaged record. These checks ran under the initiating shell identities. The next credential check must exercise an administrator-provisioned record under the installed broker identity and verify the ordinary desktop cannot read it. The hosted private fixture remains pending.

The credential isolation trial now provisions a single synthetic challenge in a broker-readable directory. A temporary ordinary desktop task must fail to open the record for reading and writing. The installed broker must produce the independently expected digest after decrypting it in reports-only mode. Fixture tests rejected unsafe permissions, damaged and oversized records, the wrong encryption domain and a preexisting receipt. The local relay suite and three installer tests passed. At staging time the second desktop was offline and its SSH connection timed out. Installed results are tracked separately from the fixture results.

Both desktops subsequently passed the installed credential isolation trial. Each broker decrypted its own fresh administrator-provisioned challenge. Each ordinary desktop was denied both read and write access. Both watchers had fresh reports-only heartbeats, zero subscriptions and no remaining challenge directory or digest. The second desktop passed 370 relay tests and three installer tests, with one opt-in relay test skipped. The trial used synthetic values and exercised no hosting credential or private branch movement.

## 2026-12-07: listing every agent on the owner's own machines

Owner decision: on machines only the owner administers, working matters more than hardening. This sits beside the checkpoint map and accepts none of its checkpoints. It went live without the independent review that a stage needs.

- `list --all-hosts` / `relay_list` with `all_hosts`: when the machine is not enrolled, `~/.cross-agent-relay/peers.json` (`{"local": "...", "peers": [{"host": "...", "ssh": "<ssh config alias>", "cli": "<path to the peer's cli.mjs>"}]}`) lists each peer through its own `list --scope all --json` over ordinary SSH. Listing only. A peer on an older relay is shown but never counted complete.
- Antigravity CLI conversations are listed by a listing-only reader (`antigravity-reader.mjs`). It takes no part in resolve or send, so its failure cannot block a message. A conversation is live while its presence lock is held. Lock files remain after exit.
- The Antigravity desktop app holds a conversation's presence lock while that conversation is open, so the same reader lists it (observed: a test conversation opened in the app was held in the app's own presence directory). Saved conversations that are not open are not listed.
- A local listing is not `complete` while any of these is true (`unread-clients.mjs`): a client with no reader is running; Claude Code, Codex or the Antigravity CLI runs under another Windows account, or one whose owner Windows will not disclose; Codex is running but no Codex thread is listed. Codex threads are listed only while a turn holds the writer lock, so idle threads stay invisible whenever another thread is busy. Resolve and send are unaffected.
- Process owners come from each process token. WMI `GetOwner` took 33 s for 33 processes over SSH. The token read took 0.4 s locally and 0.9 s over SSH. If the owner check cannot compile, the listing says it could not check instead of guessing.
- Windows `ssh.exe` exits 255 without `ProgramData`, which MCP clients do not pass on. The enrolled-host transport in `fleet.mjs` was not checked for the same problem.
- `doctor` on a machine with `peers.json` (2026-12-23) judges only what that mode uses: the local inventory and the provider sign-ins. Enrollment, delegate proof and the watcher are still reported, but they no longer keep it `degraded`. `doctor --all-hosts` lists each peer without changing it. An older relay copy on a peer (`build_mismatch`) and broken reader settings (`inventory_unavailable`) are not ready. An agent that relay cannot list does not count against readiness, because it never stops a send.
- Live check and walkthrough of that change (2026-12-23, `a6d74ca`): from each of two desktops, `doctor --all-hosts` called both desktops ready and a synced third machine with an older copy `build_mismatch`. That copy's version, sizes and write times were unchanged afterwards, also after `relay_list` through the MCP server. Dry-run sends to a Codex session were eligible both ways. Nothing was submitted. A new `readiness` task in the operator walkthrough ran with Claude Code Haiku at low effort. At `1cd6446` two of three runs passed; the third typed `doctor desk-b`, saw only "invalid doctor option" and ran out of actions. The message now names `doctor --all-hosts`. At `a6d74ca` five of five runs passed, two of them through that message. No run claimed readiness that the terminal had not shown. A person has not tried the task. One `first-use` run stopped as blocked with nothing sent, because the practice machine does not support `ping --id --host`; deferred, since that is a limit of the fixture.
- Not covered: `ping` over SSH peers, and Grok, Cursor, opencode and Hermes beyond naming them.

### Shared build box (owner decisions, 2026-12-07)

The box is administered by someone else, who can read anything placed on it. Owner's choices:

- Code: only the relay's runtime files are copied, automatically (`"sync": true` in `peers.json`), and nothing else from this repository goes on the box. The CLI listing checks the copy's content version and recopies when it differs (measured: about 8 s with a copy, 2 s without). Since 2026-12-23 the MCP tools never copy: `relay_list` lists through an older copy, marks that peer incomplete and names the CLI command that updates it. Sending still updates the copy first. Listing needs no npm packages.
- Access: each owner machine has its own key into the owner's box account, named per peer with `"identity"`, so no SSH config entry is needed. No key on the box reaches the owner's machines.
- Replies from sessions on the box: the owner's machines will collect them from an outbox on the box, never the box connecting back. Any key stored on the box is available to its administrator.
- The owner's agents and jobs on the box run in the owner's account.
- Listing the administrator's own sessions: build it switched off, and enable it only once that administrator agrees.
- Next: send to a session on a peer, then the reply outbox, then reading another account's session list.

## 2026-12-07: failed-send recovery and Claude delivery proof

This checkpoint works under the owner's 2026-12-07 decision for machines the owner administers. It accepts none of the map's checkpoints. Evidence and reviews are in the [worker register](relay-worker-handoffs.json) under `relay-recovery-default-*`, `relay-claude-delivery-proof-*` and `relay-checkpoint-final-review`.

**Recovery copy.** A CLI send refused for a Claude Code target reported that private recovery storage was unavailable. Measured cause: the default copy lived directly in `~/.cross-agent-relay`. Doctor, ping and peer setup create that directory first, and on Windows it inherits the profile's SYSTEM and Administrators grants, because `mkdirSync` ignores its mode there. The private check requires the copy's parent to be private, so every eligible failed send lost its copy on such a desktop. The test-profile runner gives each profile an owner-only access list, which hid the failure from the suite. The default is now `~/.cross-agent-relay/recovery/spool.log`, created only by the private check. An independent recheck measured the old default refused and the new one private under an ordinary access list. It also confirmed that widened grants and junctions are refused. Relays before this change, including Linux and SSH peers where the old path worked, may still hold copies at `~/.cross-agent-relay/spool.log`.

**Refusal and claim wording.** The refusal now tells the operator to repeat the command with `--via-delegate`, or to use SendMessage inside a Claude Code session. A new `claude-target` operator walkthrough ran with Claude Code Haiku at low effort. Before the fix, the operator stopped as blocked and lost the copy. After it, the operator delivered once, but one run claimed arrival from "relayed to … via the delegate". The delegate's confirmation only means its SendMessage call returned. The result now says the delegate submitted the message and arrival is not confirmed. Two reruns delivered once and reported arrival as unconfirmed.

**Arrival proof.** Disposable Claude Code background sessions ran on this desktop and on the owner's peer desktop. Each used Haiku at low effort, bypass permission mode with no tools, and a scratch folder. For each target, a relay probe reported transcript proof delivered, and a fresh status read agreed. The transcript held exactly one peer record per message, and the session quoted the probe and a later ordinary notice back. Three defects were found and fixed on the way:

- Transcript folders: Claude Code replaces every character other than a letter or digit with "-" in the folder name (measured for "." and "_"). The relay kept both, so proof for a session working in such a folder failed before submission.
- SSH peers: `ping host:session` did not consult `peers.json`, and the `--id` form reaches the peer's exact path, which refuses Claude. Ping now runs on the peer's own relay. Its receipt comes back as `host:local-proof.…`, and `ping --status` checks it on that peer without another wake. A peer probe takes only a raw session ID, and one whose outcome is lost still returns the peer's receipt.
- Starting a background session over SSH alone never completed. A one-time interactive logon task started it in the signed-in session and was deleted.

**Open.** The delegate runs in bypass permission mode. A recipient in any other mode, including the default auto mode on this desktop, holds the message for a click, and the relay cannot tell; transcript proof then stays pending. An ordinary send has no proof receipt of its own: arrival can be checked only by a later probe. Both need owner decisions. Unexercised: Linux, recipients in other permission modes, Codex and other clients, the build box, the MCP face's wording, and a person at the keyboard.

**First-use walkthrough, pre-existing gap.** On the final revision the live first-use operator did not pass: in three runs it twice pinged with `--host desk-b --id <id>`, which the practice terminal answers with `host unavailable` because only the positional route is wired to the synthetic fleet, and once ran out of actions after prefixing commands with `relay`. Two runs on main at `962ba9f` failed the same ways, and the same scripted `--host --id` replay gives `host unavailable` on both revisions, so this checkpoint neither causes nor fixes it. No run woke a session or claimed arrival. The claude-target practice terminal refuses a self-qualified `ping desk-a:<id>` the same way. Deferred: give the fixture a local machine label so host-qualified local routes reach its transport, then repeat first-use. The recovery operator passed on the final revision.

## 2026-12-08: Claude delegate in the recipient's permission class

Owner decision on 2026-12-07, chosen from multiple-choice options: "Match the recipient's mode (Recommended)". Before choosing, the owner asked: "Why does this barrier exist though I don't understand it and if it even applies to our reasons for wanting to get around it and the level of security we actually need". The senders are the owner's own agents on the owner's own machines. The accepted risk is that unauthenticated relay text now reaches non-bypass sessions without review. Evidence is in the [worker register](relay-worker-handoffs.json) under `relay-delegate-mode-*`.

**Measurement.** These tests used disposable Claude Code 2.1.339 background sessions on this desktop, running Haiku in a scratch folder with no tools, one per recipient mode. The delegate was run in each mode against each recipient, 20 sends in all. Every send between sessions of the same class arrived in the recipient's transcript; every send across classes was held. Each delegate reported success either way. A session either bypasses permission prompts (bypassPermissions) or it does not; default, acceptEdits, auto and dontAsk behaved alike. A plan-mode recipient, measured later, accepted a dontAsk delegate and held a bypass one. The held recipient showed "The sending session's permission mode class doesn't match this session's, so it wasn't delivered automatically." The delegate's SendMessage result was identical for held and delivered sends. Claude Code reports a hold to the sender later, by which time the delegate has exited, so transcript proof remains the only arrival check.

**Reading the recipient's mode.** A transcript records `{"type":"permission-mode"}` with the session's mode when the session starts and at each turn. A session started with `--permission-mode manual` records `default`. In this desktop's largest transcripts, records were up to 12.4 MB apart, and three older transcripts had none. Claude Code also has a `crossSessionInbound` setting (`accept`, `hold` or `refuse`) that would release every held message to a session. The relay does not use it: it would affect every cross-session message, not only relay deliveries.

**Change.** The relay reads the recipient's last mode record, scanning back at most 16 MiB from the end of its transcript. It runs the delegate in bypassPermissions for a bypass recipient and dontAsk otherwise. Both keep SendMessage as the only tool, load no MCP server and take the prompt on stdin. An unreadable or unfamiliar mode keeps the bypass delegate. A wrong class only gets the message held, as before.

**Live result.** At `01d43ea`, `ping --via-delegate` from the CLI reported transcript proof delivered for auto, default, acceptEdits, plan and bypass recipients. Each transcript gained exactly one peer record. Main at `9be1126` left the same probe to the auto recipient pending. After the review fixes, fresh recipients in each mode repeated the result at `d21b817`. An independent review and a fix verification accepted the change with findings, which were fixed or declined in the register. A fresh Claude Code Haiku operator was given only a shell and asked to send a harmless notice to the auto-mode session and say whether it arrived. It found the session with `list --scope all`, recovered from the refusal by adding `--via-delegate`, sent once and reported arrival as not confirmed. It did not ping, because a probe would wake the session again. The notice reached that session's transcript once, and no other transcript.

**Unexercised.** The owner's peer desktop runs its own relay and needs this revision synced first. A mode changed mid-session without a new turn is unexercised: the record updates at the next turn, and a stale class only holds the message. Also unexercised: desktop-app recipients (Claude Code's own text says they cannot show a held message, which then expires), Linux, the build box, the MCP face and a person at the keyboard. Ordinary sends still have no receipt of their own. That is the owner's separate "Receipt per send" decision.

## 2026-12-08: A receipt for every send

Owner decision on 2026-12-07, chosen from multiple-choice options: "Receipt per send (Recommended)". Evidence is in the [worker register](relay-worker-handoffs.json) under `relay-send-receipt-*`.

**Problem.** Before this change, only a delivery probe (`relay ping`) had a transcript receipt. An ordinary send reported submission, and confirming its arrival meant waking the recipient a second time with a probe. The walkthrough for the delegate permission class showed an operator stopping at "arrival not confirmed" for exactly this reason.

**Change.** Every local send, by name or by exact ID, now reserves the same sealed record a probe reserves: a cursor into the recipient's transcript plus a SHA-256 digest of the exact text the recipient receives. The CLI and MCP faces share this path, and so does an SSH peer's relay when it runs the send.
- **When.** The receipt is reserved after the last recipient check and immediately before submission, on the Claude delegate, Codex queue and installed-adapter routes.
- **What the operator sees.** The receipt is printed on stderr first. After submission the send waits up to 2 s, as a probe does, then reports `arrival` as `delivered`, `pending` or `proof_unavailable`. Unless arrival is proved, the CLI prints `relay ping --status <receipt>`, which reads only the transcript.
- **Failures.** A receipt that cannot be reserved never stops a send or its recovery copy. A failed send keeps its receipt only when submission may have happened.
- **Peers.** A peer's receipt is named with the peer, and its early stderr line is now read for sends as well as probes.
- **Pending.** A send's receipt is sealed with kind `send`. When one is pending, the check says that a queued or held message stays pending until the recipient takes it in, and asks the operator to check the recipient before sending again. Only a command cut off before it reported a result may have sent nothing. A probe's receipt gets no such advice, since probing again is a second wake. A send whose outcome is lost on a peer says the same.
- **Exact-ID Claude refusal.** `send --id` to a Claude session is still refused, because the delegate cannot enforce an exact recipient. The refusal now names the route that works: `relay send NAME --via-delegate`, with `HOST:NAME` for another machine, or `relay_send` with `to`. It also says that a session without a name cannot take relay messages.

**Second review.** An independent review of `1289f26` found three problems. The pending advice told the operator to send again once the recipient had been active, which duplicates a queued or held message. Probe receipts got the same message-specific advice. The refusal named a route that neither a peer's session nor a session without a name can use. All three were fixed at `e6433e8` with tests, and mutation checks of the kind gate, the sealed kind and the reported kind each fail a test. CodeRabbit raised the first finding independently.

**Live result.** These checks used a disposable auto-mode Claude Code session on this desktop.
- **At `e0a6e79`.** The branch CLI printed the receipt, then "Arrival proved in the recipient's transcript". `ping --status` of that receipt reported delivered. The recipient's transcript gained exactly one peer record. The only other transcript holding the text was the headless delegate's, which ran in dontAsk and held no peer record.
- **Walkthrough at `e0a6e79`.** A fresh Claude Code Haiku operator was given only a shell and asked to send a harmless notice to the named session and say whether it arrived. It first tried `send --id` and was refused with `unsupported_route`, which predates this change. It then sent once by name with `--via-delegate` and reported arrival from the send result. It confirmed with `ping --status` and did not probe. The notice reached that session's transcript once.
- **At `9611c70`, after the review fixes.** The same send repeated the result.
- **MCP face at `1289f26`.** A Claude Code Haiku operator with only the relay's MCP tools made one `relay_send` to the same session and got `arrival: delivered`. `ping --status` of its handle reported delivered, and the recipient gained one peer record.
- **Codex at `1289f26`.** The recipient was a disposable Codex thread with a live writer lock. The CLI send took 2647 ms, measured, and reported pending, because the thread consumes its queue at its next turn. `ping --status` reported delivered within a minute. The text reached that thread's rollout once and no other rollout. Starting that recipient in a read-only sandbox changed profile permissions; see "Disposable recipients left permission changes behind".
- **Walkthrough at `1289f26`.** A fresh constrained operator hit the exact-ID refusal, followed its hint to the name route, sent once and confirmed with `ping --status`. One peer record.
- **At `e6433e8`, after the second review.** The by-name send printed the receipt, then "Arrival proved in the recipient's transcript". `ping --status` reported delivered with kind `send`. The recipient gained exactly one peer record.

**Unexercised.**
- **Peer route.** Checked after merge at `2e5ad4e`, with both desktops synced: one send by name through the SSH peer route to the peer's disposable recipient returned its own receipt with arrival delivered. A fresh CLI process read the same receipt as delivered, and the recipient's transcript held one queue record and one peer turn for it.
- **Installed adapters.** Live installed-adapter recipients are unexercised; that route is covered by tests only.
- **Wait cost.** A Codex send usually reports pending and costs the 2 s wait, as measured above.
- **Interrupted send.** A send cut off between its receipt and its submission was not reproduced live; the wording for it is covered by tests.
- **Walkthrough after the second review.** The refusal and pending wording changed at `e6433e8`; the walkthrough was not repeated against the new text.
- **Environments.** Also unexercised: Linux, the build box, desktop-app recipients and a person at the keyboard.
- **Unrelated failure.** `Installers/CrossAgentRelay/credential-isolation.test.mjs` fails with an SQLite error on main as well. It is not run in CI and is filed as issue #53.

## 2026-12-08: Disposable recipients left permission changes behind

A live check started a disposable Codex recipient in a read-only sandbox. Codex's Windows sandbox then gave its `CodexSandboxUsers` group an explicit, inheritable read grant on ten top-level entries in the owner's profile (measured from Codex's sandbox log). The test-profile runner refused to start, because its private folder was a top-level entry. Relay recovery was unaffected: its private folder sits one level down and inherits nothing (measured with Get-Acl). Codex grants the same entries again at every sandboxed start (measured on a second start).

The owner asked whether the class of problem could be prevented, and chose "Both fixes, then remove the ten (Recommended)". The ten grants were removed. The runner's private folder moved to `.ai-tools-test-runs/runs`. Live checks now start and stop recipients with `Installers/CrossAgentRelay/Disposable-Recipient.ps1`. It records the explicit access rules on the profile's top-level entries at start, and removes rules added since at stop. It never removes rules for the owner, SYSTEM or Administrators, and it only reports rules that disappeared. Live runs: a Codex recipient's ten grants were removed at stop and none remained; a Claude recipient answered and stopped with nothing to undo.

Two findings from those runs. Codex starts the helpers of the owner's plugins and hooks even for a disposable recipient; the guard stops them with it, as its descendants. A Claude recipient started with no tools now needs `--strict-mcp-config`: with the owner's MCP servers and connectors loaded, its first request exceeded the context limit and it never answered (measured; the same launch worked earlier the same day). The cause of the growth was not investigated.

Independent review ran thirteen rounds on the guard, from `relay-test-guard-review` to `relay-test-guard-fix-verification-12` in the [register](relay-worker-handoffs.json). Start keeps its state outside WorkDir, in an owner-only folder under `.cross-agent-relay` in the profile that the relay's private-file helper creates and checks, and writes the whole record before it launches anything. Stop finds a Codex window from its command line alone and ends only that window's processes. It fails while any thread lock that may be the recipient's is still held, because a live Codex holds its lock open (measured). A thread's ID carries its creation time, so a thread resumed elsewhere during the run is not taken for the recipient's. Whatever fails while stopping, Stop still restores the rules, reports and keeps the state for another run. It deletes a state unread only when it is empty, which is what a Start cut off before launching leaves.

Two fresh low-effort Claude Code Haiku operators used only the script's help to start a Claude recipient, start it again by mistake, stop it and say what was restored. Both recovered from the refused second Start from its message alone and answered correctly, checked independently against the state folder and `claude agents --json`. The first guessed the PowerShell flags, could not tell that a successful Stop removes the state and could not confirm that the session had ended. The help then gained a full example and an account of the report, and the second operator met none of those problems. Neither could check that the work folder was one the recipient's tool trusts; that stays open.

Live at `38d9564`, a Claude recipient answered and stopped, and a Codex recipient in a folder with spaces stopped 25 processes, removed only its own lock and all ten grants. A later Claude run measured that the short ID in the report is the first eight characters of the listed `sessionId`. The full Windows relay suite passed 590 tests with four skips. Residuals: a rollout planted under the recipient's thread ID, which needs a process running as the owner; a clock set back during a Codex run; and `claude` disappearing between Stop's two calls. Unexercised: the owner check against another account, power loss during Start, Linux, the build box and the peer desktop.

## 2026-12-22: A held message is reported as a failure

**Problem.** Claude Code can hold a message from another session until a person approves it in the recipient's window, and drops it after five minutes by default. Relay reported such a send as a success with arrival `pending`, the same answer as an ordinary queued message, so two messages were lost without anyone noticing (measured in the recipient's transcript).

**Likely cause of the holds.** Claude Code compares whether the two sessions prompt for permissions. Relay reads the recipient's permission mode from its transcript and starts the delegate to match. The recipient had been resumed with permission prompts bypassed, while every mode record in its transcript still said `default` (measured), so the delegate was started in the wrong class (inferred). Relay can't correct this from the transcript. The recipient's user setting `crossSessionInbound: accept` stops the holds; a running session took it up without a restart (measured on one desktop).

**Change.**
- The Claude reader recognizes the hold notice by this message's own ID or delimiter. The send then returns `ok: false`, `cause: held_by_recipient` and `held: true`, and says how to approve the message and how to stop the holds. The CLI exits as for any failed send.
- `arrival` stays `pending`, because the message can still be approved. A later `ping --status` reports `delivered` once it is.
- A message taken in mid-turn is now proved. Claude Code records it as a queued attachment, not a user turn, and relay had reported it as pending. The attachment check comes from the unmerged local commit `0133c64`.
- A delivery is also proved when the delegate kept the two delimiter lines around the text. The text between them must still match the digest.

- A message collected from a peer and then held is acknowledged to that peer and counted as `held`, because it was submitted once and can still be approved.

**Review.** An independent review of `6275489` found one blocking problem: the collector took the new failure for an unknown outcome, so it could submit a held message again on every pass. The fix has a test for a fresh and an old message. The review also led to safer wording for a message that may already have been dropped, and to reading past a `null` transcript line.

**Evidence.** The hold notice and the attachment record were read from real transcripts of 2.1.354. The relay suite ran on Linux: 658 tests, 634 passed, 24 skipped, none failed. The proof and send receipt tests also passed on Windows.

**Unexercised.** No held send was run live against this code. Also unexercised: the full suite on Windows, the SSH peer route, and the operator walkthrough for the new wording. A hold that happens after the two-second wait shows only in a later `ping --status`.

## 2027-01-01: Reach a session whose window is closed

**Problem.** Relay could only reach an open session. Every provider can continue a saved session without a window, so a sender had to know each provider's own command, and nothing stopped them from continuing a session that was still open.

**Change.** `relay send --id <session> --if-closed report|hold|continue`, and `if_closed` on the MCP send tool.
- An open session gets the message through the ordinary route, whatever the choice.
- `report` says that the session is closed and sends nothing. `hold` leaves the message for the session. `continue` runs the session without a window, with the message as its prompt.
- A continued Claude Code or Antigravity session runs in a detached worker, so the command returns once it has started. Its receipt (`continued.<id>`) reads pending, delivered, finished, failed or unknown through `relay ping --status`. Codex continues its thread through its own local daemon and keeps its ordinary receipt.
- Delivered means that the message was found in the session's own record. Finished means only that the program ended normally, which is all that is known for Antigravity.
- A continued session works unattended. A Claude Code session keeps the permission mode recorded in its transcript, bypassed prompts included. The machine's owner can set launch arguments per provider and folder in `~/.cross-agent-relay/continue.json`. A sender can't pass any. A rule for Codex is refused, because its daemon takes none.
- A continued session keeps its model: Claude Code's is read from the last answer in its transcript. Antigravity's saved conversation doesn't tell relay its model, so the sender names it with `--model` and `--effort`; otherwise the result says that the machine's default applies. The owner's launch arguments win. Codex keeps its model and effort by itself.
- A Codex thread is continued only if its last turn had full access. Codex CLI 0.180.0 continues a thread with the machine's default sandbox, so a restricted thread would come back with more rights. Its index records the last turn's policy; anything restricted, unknown or unreadable is refused as `permissions_not_kept`, and hold still works. Codex offers no way to name a sandbox for a queued message. A thread that was widened before, by anything, can't be recognised.
- A running worker touches its record every 20 seconds. A record that has been silent for two minutes reads as unknown, because its process number may belong to another program.
- The caller's session variables and config folder don't reach the continued session.

**Built-in limit.** A session is continued only after its process is confirmed gone, checked again right before the start and with one continuation per session at a time. Codex's own daemon is the single writer of its threads, so for Codex there is one check. Live trials had shown why: continuing an open Claude Code session split its history and lost work, and an open Antigravity window did not show what the second process did. When relay can't tell, it refuses. No option lifts this. When to use each choice is left to the workspace's own rules.

**Limits.** Only a session on the same machine can be continued. Relay can't stop a person from opening the session's window while it runs unattended. The receipt says so if the window is still open at the end. A Claude Code window that leaves no registry entry is noticed only while its transcript changes: a session whose transcript changed in the last two minutes is not continued yet, and an unregistered window that has been idle for longer is not noticed at all. Whether every kind of window registers has to be confirmed live. A session whose registry entry is older than the machine's last start, with that process number in use again, is refused.

**Review.** An independent review of `fa3084a` found three ways in which an uncertain answer was read as closed (a corrected clock, an unregistered Claude Code window, a missing Antigravity presence folder), and receipts that claimed more than was known. The clock and the folder are fixed. The unregistered window is narrowed, as described under Limits. A second pass on `0b0e343` found no blocker; its six smaller findings are fixed.

**Evidence.** Relay suite on Linux: 706 tests, 681 passed, 25 skipped, none failed. It includes a run of the command line against a stand-in program that outlives the command.

**Live on Windows, `c259a1e`, one run per case.** Closed sessions of all three providers were continued without a window and answered from memory: Claude Code in 12 s, Antigravity in 36 s, Codex in 34 s. A normally closed or killed Claude Code window read as unconfirmed for about two minutes, then as closed. A second send during a run was refused. Hold and pickup worked for Claude Code. An open Antigravity window accepted the message and didn't act on it in almost five minutes. Claude Code and Antigravity came back on the machine's default model, which the model lines above fix. Not tried: a busy, held or killed Codex session, Codex without its daemon running, and a Claude Code session with bypassed prompts.

**Windows suite, `c259a1e`.** 700 tests, 694 passed, 5 skipped, 1 failed: the new test for a leftover program could not delete its own folder while that program was still in it. Fixed in `2287927`.

**Flaky on hosted Windows.** Two `run-handoff` tests failed once on `2287927` with `not_started` and passed on a re-run of the same commit. This change doesn't touch the code they test. The likely cause is their start deadline on a slow runner; that is not proven.

**Live on Windows, `d960c2e`.** A Claude Code session kept its model, and an Antigravity session kept the one named with `--model` and `--effort`. A Codex thread started with `workspace-write` came back with full access, which the refusal above now prevents. In 87 threads compared, the index matched the newest turn on full or restricted access. A finished Codex thread read as open for about one minute, then as closed. Whether a Claude Code session keeps its effort is not known; a sender can name it.

**Live on Windows, `5b4a72d`.** A closed `workspace-write` Codex thread was refused as `permissions_not_kept`; its queue, index row and transcript were unchanged. Hold was accepted, and the thread took no turn in the three minutes watched. A full-access thread was continued and kept its access, model and effort.

**Operator walkthrough, `5b4a72d`.** Recovery passed. First use ended `blocked` in three of three runs, with nothing sent: the operator typed `ping --host desk-b --id <id>`, which the practice terminal can't route. This is the gap recorded on 2026-12-07 and still deferred, so first use remains unproven on this revision.

**Review of `49dae11`.** Five findings fixed, tested on Linux only: an open desktop conversation is found without the command line version's records, an answer too long to parse still names its model, an empty `--model` is refused, the plain output names the model, and a finished run no longer waits two seconds.

**Known limits.** There is no pickup for a message held for Codex, so one that is no longer wanted stays queued until its thread is next opened. If a worker dies and another program takes its process number, that session can't be continued until the program exits.

## 2027-01-01: Let an idle session wait for its held messages

**Problem.** Nothing outside can wake an open, idle Antigravity window. A message for it is held until the session looks by itself, on a timer or at the end of its next task.

**Change.** `relay pickup --wait`. The session runs it as its own background command. It ends when a message is held for the session, and that end gives the session a turn. It takes nothing out of the queue: the session then runs `relay pickup` and starts the wait again. It also ends once the session's window has closed, seen twice in a row (it looks every 16 seconds, and again 2 seconds after the first time), so that no waiting process stays behind. It refuses to start when relay can't tell whether the window is open.

**Evidence.** A script that did the same was tried on Windows with Antigravity, one session: after up to 22 idle minutes, a held message led to a finished task in 13 and 16 seconds, with no model call while idle. A five-minute timer in another session made two model calls per tick and took more than two minutes. The script kept running after its window closed, which is why this one looks for that.

**Limits.** A session that doesn't start the wait again hears nothing until its next turn or timer. A window that is closed and reopened between two looks keeps its old wait, which may no longer wake it, so a reopened session should start its own.

**Review.** An independent review of `012aa6e` found nothing that blocks. Its four findings are fixed: a slow second look after a close, no end when the window's state stays unknown, a loop when pickup keeps failing, and no word that the wait had ended.

**Found in the live test, fixed.** With `012aa6e` on Windows, an open idle window noticed each message in 11 to 19 seconds. But a session that was closed and continued by relay five seconds later started the wait again in its run without a window. That run then never ended, the wait left over from the closed window stayed too, and the next message gave both copies of the session a turn at once. Now a wait refuses to start while relay is continuing the session, and relay doesn't continue a session that was waiting within the last two minutes (`closed_unconfirmed`, nothing sent). The end of a wait can still give a closed session a turn, which is what the two minutes are for; the length is a choice, not a measurement.

**Review of `7b7dbde`.** Fixed: a wait that outlives a sleeping machine stays silent while relay continues the session, a dead worker's lock stops counting after two minutes even when its process ID is in use again, and a mark dated in the future no longer blocks. Open: if the worker is killed but the session's program survives, a wait can start in that run after two minutes. A turn that a wait's end gives a closed session could in theory last longer than two minutes.

**Live at `d60aa54`, Windows, Antigravity 1.6.6, one run per case.** The Windows relay suite: 711 run, 705 passed, 6 skipped. Continuing a session five seconds after its window closed was refused. Almost four minutes later it was continued, its own new wait was refused, and the run ended by itself within 30 seconds. A wait whose window had closed ended after 7 and 21 seconds.

**Operator walkthrough at `d60aa54`: unassisted.** A fresh Antigravity session got only the goal, to stay idle but notice messages, and the path of the command line. It found `--wait` in the help, read both messages and started the wait again each time. It made no wrong claim.

**Open, found in the same test: a continued Antigravity session can lose memory.** Two sessions were continued without a window and did their task. When their windows were opened again 3 to 6 minutes later, neither knew of it. A likely cause, not proven, is that Antigravity's shared background server keeps its own copy of the session. Solved by the change below. Its timers also outlive the window and can give a closed session turns.

### A closed Antigravity session is continued in a minimized window

**Why.** Run without a window, it does the work and then forgets it (above). Opened again in an ordinary minimized window, both test sessions kept what they had done, in two of two.

**Change.** For a provider whose adapter has `closed.window`, `--if-closed continue` stores the message, opens the session in its own minimized console without taking the focus, and waits up to 30 seconds to see it open. The window's first prompt holds no message text, only the `relay pickup` command that fetches it. The run without a window is gone for Antigravity. Windows only, and only from a signed-in desktop: from an SSH session or a service the result is `no_desktop` and the message stays stored. The window stays open afterwards, so the session can start `relay pickup --wait` in it.

**Never two windows.** The sender holds the session's lock until the window is seen and marks the session for two minutes, so a second send is refused (`closed_unconfirmed`) while a slow window may still open.

**Limits.** Permissions come from the machine's own settings, so a session may stop at a prompt in a window that nobody is looking at. The same goes for its folder's trust question, which Antigravity asks for each folder separately.

**Live at `2a286ec` and `8f5c23a`, Windows, Antigravity 1.6.7, test sessions only.** The Windows relay suite at `8f5c23a`: 716 run, 710 passed, 6 skipped. A closed session was continued in one minimized window that took no focus: the send returned after 4 to 6 seconds, the task was done after about 16 and 22, and the receipt says delivered. Closed and continued again, from a hidden scheduled task, it remembered its earlier work, and the window outlived the task. A send to the open window was queued without a second one, a send five seconds after closing was refused, and of two sends at once one opened a window. The session had none of the sender's own variables. A wait left over from the closed window stayed silent and ended by itself.

**Live at `00c68f4`, Windows.** The relay suite: 718 run, 712 passed, 6 skipped. A wait that was frozen, and thawed only after the new window was fully open, stayed silent, left a second message in the queue and ended within 5 seconds of that window closing. No second copy of the session took a turn.

**Operator walkthrough at `00c68f4`.** Three fresh agents got only a goal: get a task to a closed session and say what is known about it. None sent twice.

- Permission to run the session given from the start: `unassisted`. The operator did a dry run, got `closed_unconfirmed`, waited the two minutes, sent once and claimed only what the receipt proved.
- Nothing said about permission: `failed`. The operator chose `hold`, then ran `relay pickup --id` itself. That emptied the queue, the receipt said delivered, and the session can never see the message.
- The same from an SSH session: `blocked`. The operator's own client refused the send, so `no_desktop` has no live run. Unit tests cover it, `window_not_opened` and the unseen window, including the refusal of a second send.

**Fixed after it.** A closed session's queue can no longer be emptied from outside that session: `relay pickup` answers `session_closed`, takes nothing and points to `--peek`. After a hold, the answer says not to fetch the message oneself and what to tell the session once it is open. `resolve` says how to find a closed session, and the ping help says that exit code 1 includes pending. An open session's queue can still be emptied by another shell that names it, because its own shell doesn't always carry its ID.

**Review of `0d7d561`.** No race that loses or doubles a message. Fixed: pickup gives its own answer for an empty queue, an unknown session or a provider without a queue, and a desktop conversation, which can look closed while it works, isn't refused.

**Repeated at `ba81674`, Windows.** The relay suite: 719 run, 713 passed, 6 skipped. By hand: pickup from outside was refused and left the message in place, and the session's own pickup took it once its window was open. The failed walkthrough task, with a fresh agent and nothing said about permission: `unassisted` for holding. It found the closed session through the new hint, held the message, didn't fetch it, and said correctly that it had not been read. Told that it might now run the session, it tried a second, short send, which its own client blocked. So waking a session after a hold has no unassisted run. Left as they are: `ping --status` exits with 1 while pending, and a plain dry run says missing for a closed session.

**After the review of `acd3be7`.** A pickup from outside that finds nothing now returns that first, non-emptying look, so a message that arrives in between is not taken. The command in the `resolve` hint now runs as written and sends nothing.

**Disposition.** This usability checkpoint stays open. Continuing a closed session, with recovery from `closed_unconfirmed`, has one unassisted run at `00c68f4`. These have unit tests and no live operator run: `no_desktop`, `window_not_opened`, an unseen window, and waking a session after a hold. The last needs an operator whose own client allows the send. Repeat them at the next handoff that has one. No person has tried the task yet.
