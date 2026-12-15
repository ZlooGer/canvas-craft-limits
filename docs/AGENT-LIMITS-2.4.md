# Agent Limits 2.4.3 for Windows

This review branch builds on #1. CanvasTTY core stays unchanged. Existing group terminals keep their launch profile. Save your work, fully restart CanvasTTY after updating the plugin, review its native service permissions and open new group terminals. The optional sign-in card requests `desktop:embed`, which allows listing window titles and processes and embedding a selected window.

## Accounts and groups

![Synthetic account board](board-243.png)

The numbers in the two rings show remaining short-term and weekly capacity. Each reset time belongs to its own window. A dash in the saved reset row means no data. Zero means no credits. A positive balance exposes the reset action. Confirming it can spend a real credit. The service rechecks the account, balance and route before sending one redemption request. After an uncertain response, refresh before deciding whether to retry. The subscription date is entered manually.

The terminal icon starts a group session. The adjacent tree icon opens the plugin orchestrator. Choose permitted worker groups, the project folder and concurrency. The permission belongs to this launch. Group settings control whether the group can accept new assignments. Use disjoint accounts for independent budgets. Placing two instances of one account on the board does not create two quotas.

Workers prepare allowed files separately. The reviewer checks staged results before application. Source changes and conflicting paths block application. Review and application remain separate operations. Quota waits belong to the assigned group. Direct Codex continues to use its own profiles, independent terminals and checkpoint relay. A relay needs a verified checkpoint and confirmed stop before it can start a successor. It can block when no successor is available.

## Optional Hermes proxy

![Sign-in settings with no credentials](login-243.png)

1. Select Hermes and **Войти / добавить аккаунт**. Choose a proxy or explicitly select direct access. For an existing account use **Настройки аккаунта → Прокси Hermes**.
2. Enter a host and port. Use HTTP or HTTPS with optional Basic authentication, or SOCKS5 with optional username and password. Leave both credentials empty for IP-based access. Choose a trusted proxy. Plain HTTP and SOCKS5 can expose proxy credentials on the first hop.
3. Check connectivity. The probe sends a request without the account token. An HTTP response such as 401 or 403 shows connectivity only. Complete sign-in on the provider's page in the temporary Chrome window. The card tries to attach only the Chrome window bearing its one-use title. An older host manifest can show the form inline and leave Chrome separate.
4. Hermes handles PKCE and the local callback. The plugin binds the route to the new pool ID before the entry becomes available. Refresh the board and check the new account before assigning a group.

For authenticated proxies a short-lived listener on IPv4 loopback accepts CONNECT requests for port 443 from the launched Chrome process and its Chrome descendants. The adapter authenticates upstream and forwards the tunnel. It does not terminate the target TLS session. Closing the sign-in process ends the listener. Proxy settings use Windows DPAPI for the current user. This does not isolate data from other software running as that user.

Routes cover this sign-in flow, group model calls, OAuth renewal, usage and reset requests in the Hermes integration. They do not govern standalone terminals, direct Codex, Telegram, general tools or the OS. An unavailable proxy before model delivery skips that account within the same group. Other accounts use their own settings, including direct access if configured. There is no automatic replay in the transport following an ambiguous delivery failure.

## Local verification

Tested on Windows with Node 24, Playwright 1.65.2, Chrome, and the installed Hermes Python 3.14 environment. The helpers use Hermes internals, HTTPX with SOCKS support, psutil and pywin32. Tests also use cryptography. From a disposable checkout, with Playwright available to Node, run the following PowerShell commands. Set the environment variable to the installed Hermes virtual environment's Python executable first.

```powershell
New-Item -ItemType Directory -Force .artifacts | Out-Null
node --test --test-concurrency=3 tests/*.test.cjs tests/*.test.mjs
& $env:PROXY_TEST_PYTHON -I -B tests/test_proxy.py
& $env:PROXY_TEST_PYTHON -I -B tests/test_login.py
& $env:PROXY_TEST_PYTHON -I -B tests/test_chrome_proxy.py
& $env:PROXY_TEST_PYTHON -I -B tests/matrix.py
```

The proxy matrix uses local servers, a reserved domain, a freshly generated test certificate and disposable browser profiles. Only the test browser pins that certificate. The PKCE test simulates the browser, callback and provider response in a disposable Hermes home. It does not sign in to a real account.

## Review boundaries

The example host bridge contract contains placeholders. A locally qualified contract is still required for the native group launcher. The public group policy is a generic starting point. Private machine configuration, credentials, personal instructions and production traces are excluded. Verify embedding, a real identity provider login through the intended proxy and sustained quota recovery in a qualified host before release. Several new controls use Russian labels.

Design review used [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The plugin has no runtime dependency on this skill.
