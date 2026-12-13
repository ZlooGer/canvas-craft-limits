# Shared account proxies and Codex stages

Windows review build 2.5.0. All changes live in the plugin. Keep the existing per-machine host contract and group policy on upgrades. Close and reopen CanvasTTY after updating trusted native code.

## Use a single proxy setting

1. Configure the OpenAI account in the Hermes card. See [the sign-in guide](AGENT-LIMITS-2.4.md).
2. On the Codex tab, use a CLI profile signed in to the same account. Refresh limits. Compare the eight-character proxy tags on both cards. A tag identifies a saved revision and changes when you save new settings. It is not an IP address.
3. For file-backed profiles the service reads only the local identity hint from the saved token claims. For keyring profiles it matches the email digest learned on an earlier successful check. If unknown, open the account settings, enter the matching email and choose “Связать с Hermes”. The CLI must report the same address before launch. The digest is local metadata, not a secret.
4. Launch a new terminal from the plugin. Existing processes keep their initial route. Restart the terminal after changing a proxy. The service refuses ambiguous identities, unavailable route settings and changed revisions. Unassigned accounts can still use their normal connection.

Hermes and Codex keep separate sign-ins. The plugin does not copy tokens between them. The stock Codex login browser, external terminals, existing sessions, other tools and the desktop application are outside the route guarantee. The CLI wrapper supplies proxy environment variables and a process-bound loopback CONNECT adapter for HTTPS on port 443. This is not an OS firewall. An upstream provider can still rotate an IP. Do not rely on this mechanism for machine-wide traffic isolation.

## Run a staged task

Open the Codex group relay, choose a Git repository root with an initial commit, and review each editable stage in group order. The new form starts stages by goal completion. Existing legacy relay records retain their original semantics. No stage is automatically skipped when a profile is unavailable.

Each batch reads a brief and acknowledges its SHA-256 and the preceding checkpoint before receiving the work prompt. The model reports progress and goal alignment after one to five actions. The plugin checks receipts, declared step counts, Git HEAD, changed files, digests and referenced logs. This checks consistency, not the truth of a report or the model's understanding. Model actions are self-reported. A finished stage must stop and pass a second checkpoint check before its successor starts.

The brief and reports in `.agent-limits/` may contain private task details. Keep that folder out of Git and avoid secrets in task text. An acknowledgement times out after two minutes and a checkpoint after thirty minutes. On a blocked task, inspect any live terminal before restarting. A blocked relay prevents further handoffs and does not guarantee that the current process has stopped.

## Verification scope

Local tests use synthetic profiles, a real Codex CLI against a rejecting local proxy, a simulated CanvasTTY host, real temporary Git repositories, and local Chrome/TLS fixtures. Live account handoffs, real upstream proxies and end-to-end operation in a restarted CanvasTTY require separate verification.
