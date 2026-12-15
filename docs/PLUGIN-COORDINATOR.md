# Plugin-owned Hermes coordinator — draft review snapshot

## Implementation / реализация

- A coordinator is an ordinary Hermes card on its own frozen group pool, not CanvasTTY's native orchestrator role. This avoids the native orchestration shared-configuration refusal without changing the host or closing the owner's current chat.
- `service/coordinator-ticket.mjs` issues one-use scoped launch tickets. The existing selected launch contributor routes coordinator and worker launches through normal group environments.
- `service/coordinator.mjs` exposes authenticated typed task operations through a local broker. Owner approval, task/group/revision identity and eligible-group checks use the existing task store. The model receives no raw host orchestration capability.
- WAIT/resume preserves the existing worker identity and group. The broker does not repeatedly call a model to poll quota state.
- `read_task_result.py` reads only the task-bound worker's private SQLite database in read-only mode; the broker requires an idle worker before reporting a ready reply.
- Review found that JSON-escaped Cyrillic/supplementary Unicode exceeded the stdout buffer. A real SQLite regression reproduced ERR_CHILD_PROCESS_STDIO_MAXBUFFER. `readTaskResult` now uses maxBuffer 262144; the 12000-character output limit is unchanged.
- Earlier local fixes included in this snapshot: optional browser handoff for ordinary group coding, readable Terminal button, pending-inventory guard and only five owned hooks registered through native approval. Arbitrary shell auto-approval is not enabled.

## Observed owner issue / открытое замечание

The owner still sees the older “Оркестратор и задачи” form, not the new “Координатор и задачи” section with “Запустить координатор на этой группе”. On that old form, no coordinator session means every task input is deliberately disabled. This is not established as a mouse or terminal-titlebar settings failure. Current installed bytes and renewed native service trust were checked, but do not prove which document is displayed. Reopening UI was suggested and did not establish a working result. The precise stale/incorrect UI activation cause remains unresolved; do not mark it fixed by this PR.

The new form also disables task inputs until a coordinator exists. Removing disabled flags alone would not create a coordinator or satisfy owner approval. Do not treat a checked “Разрешить НОВЫЕ задачи оркестратора” as launching one.

## Evidence and limits

The final installed-file run executed four tests: 4 PASS, 0 FAIL, 0 SKIP:

1. One-use ticket launches an ordinary group card, never native orchestrator.
2. Authenticated broker refuses bad tokens/unapproved tasks, dispatches once, persists WAIT and resumes the same child under a fake clock.
3. Actual group settings UI -> actual Hermes and Codex service entries -> stock interactive Hermes coordinator MCP -> approved task -> stock Hermes worker on another group -> owned result read. Host sessions API was a bounded headless driver; physical provider replies were synthetic. No external model requests. Both owned test homes/process trees were cleaned, survivors=0.
4. A real private SQLite database returned the full permitted Cyrillic and supplementary Unicode reply. The earlier RED and extracted GREEN were retained; this installed combined run includes the fix.

These are local evidence from the exact installed code, not a new CI/full historical-suite pass or live CanvasTTY acceptance. Candidate/extracted runs before the buffer fix are historical only. WAIT/reset/resume with a real provider, the current user-visible activation, broad recovery/delegate coverage, screenshot acceptance and final owner approval remain unverified. Desktop control/capture was prohibited; no new screenshots are presented as acceptance. Existing older screenshots are not evidence for this UI.

## Distribution boundary

The 19 changed/new executable runtime files are copied byte-for-byte from the final verified extracted package, preserving previously reviewed native helper bytes and unrelated upstream Git blobs. Runtime source is published here; development logs, actual accounts, credentials, private launch homes, screenshots and local test workspaces are not.

`hermes-provider/host-bridge-contract.json` contains installation-specific absolute paths and qualification hashes. It is intentionally not published. `host-bridge-contract.example.json` replaces the installation root with `<CANVASTTY_INSTALL_DIR>` and is NOT executable configuration; bootstrap does not expand that placeholder. A local contract must be produced and qualified against the actual installed host before group startup. No portable contract generator or portable installer is claimed in this snapshot. This is an additional explicit reason for NOT_READY, not a silent fallback or an install-ready package claim. Do not copy the example to the runtime filename and expect it to work.

No CanvasTTY or Hermes core changes, user auth/config/priority edits, native trust bypass, host restart, force push, merge, tag or stable release are part of this publication. Native `job-control.exe`, its provenance and existing review history are preserved. Codex service entry changes only where needed for the shared typed-ticket launch contribution; the existing Codex/Craft account stores are not replaced.

## Review acceptance checklist

- [ ] Resolve the owner-visible old form/missing coordinator button and validate actual input availability through the normal live application entry.
- [ ] Launch the coordinator through the group button and execute an approved task on the selected worker group in live CanvasTTY.
- [ ] Qualify the bridge contract on another installation and supply a reviewed portable generation path before claiming install readiness.
- [ ] Verify actual-provider WAIT/reset/resume, cleanup and task identity retention.
- [ ] Complete remaining owner/reviewer visual and recovery acceptance without violating desktop/capture restrictions.

This PR remains draft. Updating its head does not update the default branch or the ordinary installer's stable download.
