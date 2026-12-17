# Agent Limits for CanvasTTY

**2.12.1 · Review candidate.** Team brings Hermes and Codex together. More exposes the other tabs. This version retains chat, persistent jobs and drafts, and restores fixes for sign-in, card removal, the error log, background launches and checkpoint handling.

The CLI card uses the [bundled MCP server](codex/agent_limits_mcp.py). Point Desktop to the same script using the [setup guide](codex/README.md). Embedded chat uses the scheduler directly. Group launches require a locally qualified `host-bridge-contract.json`.

**English** · [Русский](README.ru.md) · [Release 2.7.1](https://github.com/ZlooGer/canvas-craft-limits/releases/tag/v2.7.1) · [Install](#install)

**Manage Hermes and Codex accounts, organize groups by task and launch terminals from the CanvasTTY canvas.** Compare five-hour and weekly capacity and reset times before you start work.

![Hermes board with Development and Review groups, four accounts and their reset times](docs/screenshots/agent-limits.en.png)

*Version 2.7.1 with synthetic names, limits and dates. Some controls still use Russian labels.*

## What you can do

| Task | How it works |
| --- | --- |
| Organize groups | Create Development and Review groups, choose colors, and order accounts. One account can belong to multiple groups. |
| Launch a terminal | Choose a Hermes group or a separate Codex profile for a new terminal. Changing priority does not restart active sessions. |
| Run background work | Choose a working directory, enter a task and confirm the launch. For multi-stage jobs, configure handoffs between workers. |
| Resume after a quota limit | Automatic handoff requires a verified checkpoint. Without one, review the files and stage history before resuming manually. |
| Track subscriptions | Set account names and expiration dates. Available Hermes resets appear on the card and require confirmation before use. |
| Sign in | Direct mode uses the default browser. Proxy mode opens a separate Chrome window. |
| Check CraftAnything | Inspect the configured Hermes backend or use independent Codex profiles in fallback mode. Configuration alone does not identify the account serving a running task. |

**Before launching Hermes groups**, configure the [local CanvasTTY bridge](docs/HERMES-SETUP.md). The machine-specific contract is not distributed. [Groups and terminals](docs/HERMES-GROUPS.md) · [Models and background tasks](docs/AGENT-LIMITS-2.7.md) · [Coordinator](docs/PLUGIN-COORDINATOR.md)

## Example: implementation and review in the background

In **Codex**, set the group models for Codex and Claude Code. Open **Background task**, select a Git repository with an initial commit and enter a shared goal. Assign implementation to Codex and review to Claude Code. You control stage order and write permissions.

Choose models manually or delegate model selection to a lead stage. The orchestrator selects models, not assignments. Its request can consume quota. Claude Code uses your current sign-in. A background task requires a group of 1–8 profiles. You can close the panel, but CanvasTTY must stay open. Execution stops when quota runs out.

## Card removal and error log

- Removing a duplicate removes only the selected card. Other cards and sign-in stay intact.
- **Removing the last Hermes card also removes its saved sign-in** after confirmation. Craft fallback only removes the listing.
- Expand the error log below the board to clear recorded errors without removing accounts.

## Install

Check the version offered by the repository. The default branch may still contain the previous release until the PR is merged.

Requirements: Windows, original CanvasTTY with Plugin API 2 (minimum host version 2.0.0), and installed Hermes for Hermes account data. Direct Codex mode also needs Codex CLI and CraftAnything. The plugin does not install these applications.

1. Open CanvasTTY → **Settings → Plugins**.
2. Paste the repository URL:

   ```text
   https://github.com/ZlooGer/canvas-craft-limits
   ```

3. Check and install the package. CanvasTTY automatically adds the **Agent Limits** tile to HOME; click it to open the plugin window.
4. Review the services and allow the plugin's native code in **Settings → Agents → Extension native code** for local account data and actions. Without permission, the interface explains that the service is unavailable.
5. Click **Sign in / add account**, finish the normal browser sign-in, then click **Refresh**.

Update from the same repository in CanvasTTY settings. No ZIP or npm build is required. Native code changes may require renewed approval.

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

## Project authors

- [@ZlooGer](https://github.com/ZlooGer) — project founder and developer.
- [@jtgpt33-jpg](https://github.com/jtgpt33-jpg) — project co-author and developer.

## Verification and limits

Run `node tests/verify-release.mjs` from the extracted plugin root on Windows with Hermes, the Codex runtimes, Playwright and Edge. The widget uses a simulated CanvasTTY API. MCP runs over stdio. Live accounts, external proxy OAuth and real quota recovery require separate verification. [Compatibility history](COMPATIBILITY.md).

## Privacy

Releases contain plugin source, documentation and synthetic screenshots. Profiles, account settings, credentials and tokens are excluded. Native services work with local user data under the permissions granted in CanvasTTY; keep that data out of public issues and screenshots.

[Changelog](CHANGELOG.md) · [Русский](README.ru.md) · [Plugin SDK](https://github.com/howdeploy/CanvasTTY/blob/main/docs/plugin-api.d.ts)
