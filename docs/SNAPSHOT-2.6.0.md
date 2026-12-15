# Installed 2.6.0 review snapshot / Снимок установленной 2.6.0

Date: 2026-12-13. Destination: existing draft PR #1, branch `update/agent-limits-2.3.0-regions`. The historical branch name is retained; the current plugin manifest says **2.6.0**.

## Result and provenance

The owner explicitly selected the installed 2.6.0 plugin as the source, excluding personal data and local settings. The older 2.3.0 workspace and its uncommitted changes are not the publication source and were not altered. Preparation uses a fresh checkout of the existing remote branch, preserving its history and unrelated files.

The public file manifest lists **63 installed runtime files** and their SHA-256 values. Their bytes are not rebuilt, normalized or rewritten. `.gitattributes` preserves binary/exact-byte content. `native/job-control.exe` matches the fetched base commit; the existing native source/build metadata are retained, without a new reproducible-build claim.

The current files include group/provider launch paths, plugin coordinator, task/team/stage-relay code, background jobs, sign-in UI, per-account proxy handling and Windows terminal notifications. These are descriptions of included code, not claims that all behavior has passed acceptance testing.

## Privacy exclusions and installation barrier

Not published:

- `hermes-provider/host-bridge-contract.json`: machine-qualified configuration with an installation-specific path.
- `hermes-provider/group-policy/AGENTS.md`: the owner's private agent workflow rules.
- Account/auth stores, SDK storage, group/task data, proxy credentials, logs, backups, `.development`, `.test-output`, caches or dependency trees.

Generic source code for the two group workflow plugins is included; the owner's policy text is not. Current `launch_home.py` requires the omitted `AGENTS.md`; `bootstrap.py` and `task-relay.mjs` require the omitted machine contract. The retained `host-bridge-contract.example.json` is documentation only, not a supported executable substitute. No placeholder expansion or policy generation is implemented by this publication.

Consequently this is **a privacy-filtered review snapshot, NOT an exact complete installed package and NOT a portable install-ready release**. A recipient must separately prepare their own policy and qualify their own host contract, including hashes/runtime compatibility, before launch acceptance can be attempted. This upload neither performs nor proves that qualification. Installing the ordinary repository URL continues to select main, not this draft branch.

## Publication checks and limits

The publication workflow checks syntax of all included Python/JS modules without importing or starting them, parses the manifest and local widget assets, checks the explicit file allowlist/privacy patterns, compares the Git index to frozen installed bytes and compares the entire downloaded exact-commit archive to the approved index. Final counts and archive SHA are posted in the PR evidence comment after upload.

Publication preflight passed: 16 Python AST parses, 33 JS syntax checks, 7 manifest entries and 14 local HTML asset references. The actual manifest HOME entry rendered synthetic account cards, and Hermes/Craft/Codex tabs activated in an isolated headless Chrome run: no JavaScript page errors and no external network requests. This is a limited entry smoke check, not full product acceptance. Native services were not started; real sign-in, provider routing and workers were not exercised. No screenshots or desktop controls were used.

`git diff --check` reports inherited whitespace in installed runtime files. It is not reported as a passing style gate: exact installed bytes are deliberately retained instead of changing code during publication.

Previous 2.3.0 test counts, installed receipts and screenshots do not qualify changed 2.6.0 bytes. Full product tests, live UI activation, native consent, real provider requests, background/team/relay recovery and full WAIT/reset/resume are not established by this publication. Existing tests remain historical development material; this snapshot has no newly certified full-suite/CI result.

## Notices

The preserved Instrument Sans font matches the previously recorded component font. Its SIL OFL is included in `licenses/Instrument-Sans-OFL.txt`; the retained SL UI CSS/component material carries `licenses/SL-UI-MIT.txt`. Unused retained assets are not evidence of a current UI redesign.

## Safety and scope

No changes to main, merge, release, tags, force push, installed plugin, CanvasTTY/Hermes core, auth/group stores, Windows settings, native trust or user processes. The existing draft review history remains intact.
