# Changelog

## 2.12.1

- Preserve sign-in and neighboring cards when removing one duplicate. Reject stale confirmations. Restore Hermes removal, Craft unlisting and error log clearing.
- Use the default browser for direct sign-in and reauthentication. Keep proxy sign-in isolated in Chrome.
- Restore background launch in sandboxed frames, checkpoint deadlines and both quota windows.
- Validate and use the bundled MCP server before creating a CLI card. Retain Team, chat and drafts from 2.12.0. Add an unpacked distribution check.

## 2.7.1

Thanks to project co-author [@jtgpt33-jpg](https://github.com/jtgpt33-jpg) for PRs #1 and #2. His contributions include launching terminals from Hermes groups and running background tasks.

Additional fixes cover system-browser sign-in without a proxy, removing a duplicate card without signing out, Hermes account removal and clearing the error journal.

## 2.6.0 installed review snapshot — 2026-12-13

- Publishes 63 byte-identical runtime files from the explicitly selected installed 2.6.0 plugin, including background/team/stage-relay/sign-in/proxy and notification code.
- Excludes private agent rules and the machine host contract; this draft snapshot is NOT a portable install-ready release. No main/merge/tag/release update.
- Publication checks: 16 Python AST parses, 33 JS syntax checks, 7 manifest entries and 14 local HTML asset references. Actual manifest widget entry and three tabs pass a headless smoke check with synthetic host/account boundaries, no JS errors or external requests.
- Full/live acceptance is not established; old test counts are not carried forward. File hashes, privacy exclusions and qualification barriers: docs/SNAPSHOT-2.6.0.md.

## Historical entries (2.3.0 and earlier)

## Review candidate update: plugin-owned coordinator (December 10, 2026)

Adds an ordinary group-bound Hermes coordinator, owner-approved worker tasks, typed MCP operations, durable same-worker WAIT/resume and task-bound SQLite result reading. It does not use CanvasTTY's native orchestrator role or expose raw host control to the model. Includes previous browser-optional launch, readable Terminal action, pending-inventory and narrowly scoped owned-hook approval fixes, plus the long-Unicode-result buffer fix.

Not a stable release: the owner still sees the previous orchestration form without the coordinator launch button; task fields are disabled without an active coordinator. Live UI activation and acceptance remain unresolved despite renewed native service trust. Offline checks do not close this finding. The machine-qualified bridge contract is intentionally excluded; a non-executable example is included. See [docs/PLUGIN-COORDINATOR.md](docs/PLUGIN-COORDINATOR.md). This PR does not update main.


**English** · [Русский](CHANGELOG.ru.md)

## 2.3.0 — candidate update, 2026-12-10

- Added ordinary interactive Hermes terminals with frozen groups, per-send principal gates and fail-closed exhaustion.
- Updated group dragging, selected-group styling and guarded delete confirmation.
- Packaged concurrent PTY A/B passed with a synthetic physical boundary; one separate real request passed. Current GUI activation, two distinct live groups and full acceptance remain unverified.
- Existing native helper and Codex/Craft services preserved. See docs/HERMES-GROUPS.md for evidence and activation. Draft PR only; no main merge or stable release.

## 2.3.0 — review candidate, not released

- Snapshot of the locally installed plugin: compact four-column layouts, whole-card dragging, alignment guides and individual group color/name/order settings.
- Added the bounded error-log overlay and retained empty groups without automatic deletion.
- Includes the installed group/Codex/relay services and Windows process helper, not a claim that runtime isolation is complete.
- Existing installed UI passed 32 headless checks with synthetic service boundaries. Publication compares the reviewed package against its exact remote commit archive.
- NOT_READY remains: runtime isolation, independent review and owner application acceptance are pending. Earlier live color-action failure and blur are not proven fixed; outer HOME resizing is not implemented. See docs/VALIDATION-2.3.0.md.
- Published for review on a separate branch; main and existing releases remain unchanged.

## 2.2.0 — 2026-12-05

- Added English UI through CanvasTTY's locale context: HOME, controls, messages, tooltips and dates. Saved aliases and subscription dates survive language changes.
- Kept the compact toolbar, readable text, account cards and limit rings. Disabled accidental selection inside the plugin while retaining editable fields.
- Verified saved resets from the matching Hermes card, with confirmation, cancellation and existing account/credit checks.
- Removed unsupported host styling and custom window messages. The plugin uses the official SDK on original CanvasTTY. Omitted the ineffective transparency slider; documented missing window appearance APIs.
- Added bilingual READMEs and changelogs, synthetic screenshots and an SDK proposal for background transparency, outer borders and host title selection.
- Validated on official CanvasTTY 2.0.0 without rebuilding the host or installer: 33 renderer/SDK checks with synthetic service data.

Versions 2.1.2–2.1.5 were local candidates, not GitHub releases.

## 2.1.1

- Improved Hermes sign-in feedback and account card alignment.

## 2.1.0

- Added CraftAnything → Hermes integration status with a direct Codex fallback.
