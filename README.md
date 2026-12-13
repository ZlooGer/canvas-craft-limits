# Agent Limits for CanvasTTY

## Current branch: installed 2.6.0 snapshot — December 13, 2026

This update publishes the owner's installed 2.6.0 plugin, not the older 2.3.0 source candidate. It remains a review snapshot in draft PR #1; main and stable releases are unchanged.

63 runtime files retain the installed bytes: widget, services, Hermes provider, group workflow plugins and the existing native helper. The code includes background jobs, team workflows, stage relay, sign-in UI and per-account proxy routes; presence is not a new functional acceptance claim.

The private `hermes-provider/group-policy/AGENTS.md` and machine-specific `hermes-provider/host-bridge-contract.json` are deliberately excluded. No credentials, account state, proxy passwords, group data, local settings, logs or backups are included. Launch code requires both excluded files; the contract example is not executable or automatically expanded. This branch is therefore NOT a portable, install-ready package. Do not overwrite a working installation without separately preparing and qualifying your own configuration.

See [snapshot scope and checks](docs/SNAPSHOT-2.6.0.md), the [file manifest](docs/SNAPSHOT-2.6.0.files.json) and [NOT_READY.txt](NOT_READY.txt). Historical tests and screenshots do not prove 2.6.0 behavior. Native trust must not be bypassed; no automatic restart is performed.

---
## Historical documentation for 2.3.0 and earlier

The following installation instructions for main and previous test results are retained as history, not instructions or acceptance evidence for the 2.6.0 snapshot.

## Review candidate update: plugin-owned coordinator (December 10, 2026)

Adds an ordinary group-bound Hermes coordinator, owner-approved worker tasks, typed MCP operations, durable same-worker WAIT/resume and task-bound SQLite result reading. It does not use CanvasTTY's native orchestrator role or expose raw host control to the model. Includes previous browser-optional launch, readable Terminal action, pending-inventory and narrowly scoped owned-hook approval fixes, plus the long-Unicode-result buffer fix.

Not a stable release: the owner still sees the previous orchestration form without the coordinator launch button; task fields are disabled without an active coordinator. Live UI activation and acceptance remain unresolved despite renewed native service trust. Offline checks do not close this finding. The machine-qualified bridge contract is intentionally excluded; a non-executable example is included. See [docs/PLUGIN-COORDINATOR.md](docs/PLUGIN-COORDINATOR.md). This PR does not update main.


## Hermes group terminals — December 10, 2026 update

The group-header Terminal button starts the installed interactive Hermes with frozen group membership. Later UI selection does not rebind running terminals. A transport gate checks account ownership before physical sends; quota rotation stays within the launch snapshot and exhaustion refuses instead of falling back to the global pool. Plugin-owned launch settings do not store OAuth token copies.

This remains a review candidate, not a stable release. See [implementation, evidence boundaries and activation](docs/HERMES-GROUPS.md). Only plugin files changed; CanvasTTY and Hermes core are not patched. Codex/Craft services and the existing Windows native helper are preserved.

Manual file replacement in an already running CanvasTTY 2.0.0 requires an ordinary application restart when safe, followed by native-code approval. Reloading the view alone does not refresh its in-memory manifest. Activation in the current working GUI is still unverified. Installing the repository URL fetches main, not this draft branch.

## История предыдущей проверки / Previous review context

Review follow-up: [corrections, updated UI and verification boundaries](docs/REVIEW-FOLLOWUP.md). The latest candidate is no longer an exact snapshot of the installed plugin. Native helper source and build verification are included under native/.

> This branch is a 2.3.0 review candidate, NOT a finished release. See [validation and remaining limitations](docs/VALIDATION-2.3.0.md) and [NOT_READY.txt](NOT_READY.txt). It includes compact account cards, dragging, per-group color/order settings and a bounded error log. The guide and screenshots below describe stable 2.2.0. Installing the repository URL still fetches main, not this branch. Candidate minimum host version: 2.0.0.

**English** · [Русский](README.ru.md)

[![Release](https://img.shields.io/github/v/release/ZlooGer/canvas-craft-limits)](https://github.com/ZlooGer/canvas-craft-limits/releases/latest)
![Windows](https://img.shields.io/badge/platform-Windows-blue)
![Plugin API 2](https://img.shields.io/badge/CanvasTTY-Plugin_API_2-green)

Keep Hermes and CraftAnything account limits on your canvas. Install directly from GitHub in the original [CanvasTTY](https://github.com/howdeploy/CanvasTTY); no host rebuild or separate installer is required.

![Agent Limits in English](docs/screenshots/agent-limits.en.png)

*Plugin content in the official CanvasTTY 2.0.0 renderer. All names, limits, dates and saved resets are synthetic. No email addresses or real account data are shown.*

## Features

- Separate Hermes and CraftAnything tabs, with a launcher on HOME.
- Five-hour and weekly remaining capacity, reset times and last successful refresh.
- Account aliases, manual subscription end dates and queue priority. Drag the account handle or use Alt + arrow keys to reorder.
- Saved resets directly on the matching Hermes account card: confirmation before spending, cancellation, and account/credit rechecks through the existing service.
- CraftAnything backend status and a direct Codex fallback with separate profiles, sign-in, selection and launch controls.
- English and Russian content through CanvasTTY's existing language setting, including messages, tooltips and dates.
- Compact controls, readable labels and the existing account cards and limit rings. Accidental text selection is disabled inside the plugin; name and date fields remain editable.

## Install

Requirements: Windows, original CanvasTTY with Plugin API 2 (manifest minimum: 1.8.5; tested on 2.0.0), and installed Hermes for Hermes account data. Direct Codex mode also needs Codex CLI and CraftAnything. The plugin does not install these applications.

1. Open CanvasTTY → **Settings → Plugins**.
2. Paste the repository URL:

   ```text
   https://github.com/ZlooGer/canvas-craft-limits
   ```

3. Check and install the package. CanvasTTY automatically adds the **Agent Limits** tile to HOME; click it to open the plugin window.
4. Review the services and allow the plugin's native code in **Settings → Agents → Extension native code** for local account data and actions. Without permission, the interface explains that the service is unavailable.
5. Click **Sign in / add account**, finish the normal browser sign-in, then click **Refresh**.

For updates, use the same repository in CanvasTTY's plugin settings. The installer fetches the default branch and applies its normal validation and native-service trust checks. Changed native code may require renewed permission. [GitHub Releases](https://github.com/ZlooGer/canvas-craft-limits/releases/latest) also provides a ready-to-use ZIP, source archives and SHA-256 checksums. No npm build is needed for this plugin.

## Show or hide the HOME tile

The HOME tile opens the plugin window. Once installed, it stays in your HOME layout across CanvasTTY restarts. Its label follows the host language: **Agent Limits** in English and **Лимиты Агентов** in Russian.

To hide or restore it, open **Settings → Appearance → Home screen**, scroll to **HOME composition**, and find **Лимиты Агентов** (the manifest title):

- **Remove from HOME** hides the tile.
- **Add to HOME** restores a tile you previously removed.

Changes are saved automatically. Hiding the tile leaves the plugin enabled and installed, with its accounts and settings retained. To open the window without the tile, go to **Settings → Plugins → Лимиты Агентов** and click **Open** beside its canvas app in the contributions list.

## Language and account controls

Change the language in CanvasTTY settings. HOME and canvas content follow SDK `appearance.locale`; only the plugin view reloads when the language changes. Saved aliases and subscription dates remain in SDK storage. The host-owned title comes from the manifest and keeps the plugin's Russian name.

Use the pencil, double-click or F2 to rename; **↶** restores the default name. Subscription dates are entered manually and do not change provider billing. **Use first** changes priority for new sessions; Hermes auto-balancing can change that order. Running tasks are not restarted automatically.

In Hermes mode, the Craft tab reports configured backends, not the identity or model of an active session. Direct Codex profiles use separate `CODEX_HOME` directories and the Windows credential store. Tokens are not copied from Hermes or the default Codex profile. Existing Craft backends are retained.

The existing command interface remains available:

```text
node <plugin-directory>/service/usage.mjs list
node <plugin-directory>/service/usage.mjs refresh
```

Other commands: `add`, `login ID`, `select ID`, `rename ID NAME`, `reset ID`, `prefer ID [TARGET]`, `launch`. Use IDs from `list`; command output can contain private account information and should not be posted publicly.

## SDK limits and compatibility

The official SDK does not expose background transparency, the outer window border or text selection in the host-owned title. An ineffective transparency slider is therefore omitted. Cards retain their existing styling. See [compatibility evidence and the API proposal](COMPATIBILITY.md).

Version 2.2.0 was checked against official CanvasTTY 2.0.0. Its unchanged renderer, preload and SDK passed 33 integration checks covering language changes, saved settings, cards, reset confirmation/cancellation and a 280 px layout. Service interactions used synthetic data; no real saved resets were spent. The host and installer were not rebuilt.

## Privacy

Releases contain plugin source, documentation and synthetic screenshots. Profiles, account settings, credentials and tokens are excluded. Native services work with local user data under the permissions granted in CanvasTTY; keep that data out of public issues and screenshots.

[Changelog](CHANGELOG.md) · [Русский](README.ru.md) · [Plugin SDK](https://github.com/howdeploy/CanvasTTY/blob/main/docs/plugin-api.d.ts)
