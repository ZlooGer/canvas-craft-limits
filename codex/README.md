# Agent Limits 2.12.1 · Codex on Windows

The CLI card uses the [bundled stdio MCP server](agent_limits_mcp.py). Desktop can point to the same file. Embedded Team chat uses the scheduler directly.

## Runtime layout

This package expects the following local components. Keep the existing account and project permissions on the target machine.

| Component | Location or dependency |
| --- | --- |
| CanvasTTY | Host API 2, plugin ID `local.agent-limits`. The bridge starts `%APPDATA%\canvastty\plugins\local.agent-limits\service\persistent-mcp.mjs`. |
| Bundled MCP server | Use `%APPDATA%\canvastty\plugins\local.agent-limits\codex\agent_limits_mcp.py`. Expand environment variables before entering the path in TOML. The CLI checks the script, the Node adapter and both runtimes before opening a terminal. |
| Codex runtimes | Under `%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies`, verify `python\python.exe` and `node\bin\node.exe`. The bridge uses Python's standard library and the Node service uses built-in modules. The CLI card resolves this Python location itself. |
| Worker runtime | The service calls `%LOCALAPPDATA%\hermes\bin\hermes.exe --print-runtime-command` and resolves the selected Hermes Python environment through `pm.environments`. This runtime is also used for Codex workers. Keep the corresponding Hermes source tree and environment together. |
| Codex CLI | A compatible Windows `codex.exe` with app-server support. [Executable discovery](../service/codex.mjs) checks the local Codex installation and the npm Windows distribution. |
| Host integration | Group launches require the [locally qualified host bridge](../docs/HERMES-SETUP.md). The example contract is a schema reference. Keep live contracts and private policy files local. |

The companion was checked with Python 3.12.16 and Node 24.24.0. The host adapters use the separate Hermes environment, including `psutil`, `websockets.sync.client` for the CLI card, and `httpx`, `openai` and Windows `win32crypt` (pywin32) on the relevant provider and proxy paths. These are environment checks, not new dependencies to install globally or into the stdio process.

## Connect a project

1. **Desktop.** Merge [the example table](config.example.toml) into your local Codex configuration, usually `%USERPROFILE%\.codex\config.toml`. Replace both placeholders with the full expanded paths above. For an existing AgentLimits table, back up the config and update only the script path in its args. Keep a previous external script until older sessions have ended. Do not copy the whole file over an existing configuration or add a duplicate table.
2. In **Team → Codex Desktop** select a project and authorize the intended group. Open a new local chat in that same working directory. Check `persistent_status` once. An unconnected directory should report `DISABLED`.
3. **CanvasTTY CLI.** Launch a new orchestrator card from Team. [The launcher](../service/orchestrator.mjs) prepares its own `CODEX_HOME`, one session binding and a config with `--cli` followed by the session ID. Keep those generated values out of the Desktop table.
4. **Embedded chat.** Choose the chat in Team. This path shares the scheduler and worker driver without invoking the external MCP server.

A fresh MCP connection should expose 12 tools, including `persistent_inspect` with `full` and `persistent_apply` with `reviews`. A stale client can retain an earlier schema. Reconnect after preserving any ongoing work. If only the two summary tools appear, check the Node executable and the installed service path. Restore missing files from the same package version and verify both runtimes under the dependencies directory before trying again.

## What the orchestrator receives

The [Node adapter](../service/persistent-mcp.mjs) forwards project-scoped calls to [fleet](../service/fleet.mjs). The [scheduler](../service/persistent.mjs) hands jobs to [the driver](../service/persistent-run.mjs) and [the Python worker host](../hermes-provider/persistent_host.py).

- Submit independent jobs as one batch. The default call waits for completion or a blocker. With `wait=false`, join once with `persistent_status(wait=true)`. The engine wait is bounded at 7,200 seconds. The client timeout of 7,500 seconds leaves time to return the result.
- Review new paths and changed content from `stageRoot` and `files`. Matching paths and hashes preserve prior review. Binary results stay on disk. `persistent_inspect` can return text changes or the full text on request.
- To confirm an exact stage, pass `names` and `reviews` entries containing `name` and `reviewId` to `persistent_apply`. The engine rechecks staged and project files before writing. Run the final integration checks before finishing.
- Preserve the original job on quota waits. If a checked draft is available, a separate remaining stage can be handed off. Check the existing job after a disconnect before resubmitting anything.

Run `node tests/verify-release.mjs` from the extracted plugin root on Windows with Hermes, the Codex runtimes, Playwright and Edge installed. It exercises both MCP modes, the embedded chat with a simulated worker, the original regression suites and synthetic sign-in tests. Authenticated worker execution is a separate check.
