# AGENTS.md: computer-use-bridge

computer-use-bridge lets MCP clients (pi, Claude Code, Codex) use one machine's apps (macOS) and
browser tabs (macOS, Linux) through the native MCP servers of open-computer-use and
open-browser-use, when the agent runs elsewhere. There are two roles: the **server**, the machine agents will
control, and the **client**, the machine the agent runs on. Both need Node 20+ and the npm package.

## Setting it up for a user

Follow the README's "Quick start". In short:

1. **Ask first:** client and server machines, macOS app bundle IDs to allow (`osascript -e 'id of
   app "Slack"'`; never add unrequested apps), browser (`brave` or `chrome`), and client (pi,
   Claude Code, Codex).
2. **Same machine or Homebrew 0.x?** Same-machine agents don't need the bridge (use the engines
   directly). If `brew list computer-use-bridge` succeeds, follow the README's "Upgrading and
   uninstalling" Homebrew note so the existing token is kept.
3. **Prerequisites:** Node 20+ on both machines (ask before installing/switching Node), no-sudo
   `npm i -g`, Tailscale/LAN reachability, and passwordless SSH (`ssh -o BatchMode=yes <server>
   true`). Leave password, sudo, and GUI steps to the user.
4. **Server:**

   ```bash
   npm i -g computer-use-bridge
   computer-use-bridge setup --yes --apps open-computer-use --allow <ids> --tabs brave --host tailscale
   # Linux: --apps off (apps are macOS only)
   computer-use-bridge status --json
   ```

   Exit `0` = ready; exit `3` = relay any "Needs a person" items (macOS Accessibility/Screen
   Recording via `open-computer-use doctor`, Open Browser Use extension + browser restart, or
   `sudo loginctl enable-linger $USER` on Linux after asking), then re-run `status --json`.
5. **Client:** `computer-use-bridge connect <ssh-host> --name <name>` for pi, or add `--print` and
   run the README's `claude mcp add` / `codex mcp add` command.
6. **Verify:** after agent reload, call `list_apps` (apps) and `ping` (tabs).

Rules:
- Never print, `cat`, echo, or paste tokens.
- Never run setup/install with `sudo`, and never hand-edit the LaunchAgent or systemd unit (re-run
  `setup --yes`).
- Removal: `computer-use-bridge uninstall` on the server, then remove each client entry.

## Working on the code

**Keep the bridge dead simple: it is a remote transport for the engines' own MCP servers.** Agents
must get `ocu mcp` and `obu mcp` tools exactly as those engines publish them. Do not add, rename,
wrap or re-describe tools, reshape results, or work around engine behaviour in the bridge; report
engine bugs upstream and bump the pin when they are fixed. The bridge's own logic is limited to
transport (HTTP with a token, stdio, tunnels), sessions and engine processes, the app allowlist,
and setup/status/update/service.

| Path | What |
|---|---|
| `bin/computer-use-bridge.mjs` | CLI entry. |
| `src/config.mjs` | Arguments, config v2 (`apps`, `tabs`), 0.x migration, validation. |
| `src/session.mjs` | One MCP session: engine processes, tool/instruction pass-through (with fallback OBU instructions when the engine sends none), app allowlist, and turn-end forwarding. |
| `src/server.mjs` | HTTP (bearer token) and stdio transports, reverse SSH tunnels. |
| `src/engines/mcp-child.mjs` | MCP client for an engine's stdio server. |
| `src/engines/native.mjs` | How each engine's server is found and started. |
| `src/engines/install.mjs` | Tested versions (`ENGINES` pins), installs, permission and extension checks. |
| `src/service.mjs` | LaunchAgent (macOS) and systemd user unit (Linux). |
| `src/setup.mjs`, `src/connect.mjs` | `setup`, `status`, `update`; `connect` and `client-info`. |
| `dev/logic-test.mjs` | Engine-free tests with fake engines and a fake MCP server; `npm test`. CI runs it on macOS and Linux. |
| `dev/live-test.mjs` | The native tools through the bridge against real engines over stdio or HTTP: Calculator for apps, example.com for tabs, and the allowlist. |
| `dev/mcp-call.mjs` | Small MCP client for driving a server over stdio by hand. |

- **The boundary.** `HARD_DENY` (in `src/common.mjs`) and `apps.allow` gate every
  open-computer-use call through its `app` argument, and an open-computer-use tool without `app` is
  not offered; the HTTP token comparison stays constant-time. open-browser-use's tools pass
  through in full, by decision. `.github/pi/review.md` lists what review blocks on.
- **Engine output contracts.** The bridge parses only `list_apps` lines, `doctor --json`,
  `locked-use status --json` and open-browser-use's `info`; changing that needs a test in
  `dev/logic-test.mjs`. Bump an `ENGINES` pin only after `dev/live-test.mjs` passes against the new
  version.
- **Config compatibility.** Older config files must keep loading: extend `migrateConfig`.
- **Live tests never touch the user's running service.** `npm pack`, copy the tarball to the
  target, `npm i -g --prefix /tmp/cubtest <tgz>`, then `setup --yes --no-service --config
  /tmp/cubtest/config.json --port 47899` and `dev/live-test.mjs` over SSH against
  `.../bin/computer-use-bridge.mjs stdio --config /tmp/cubtest/config.json` (allow
  `com.apple.calculator`). Test HTTP with `--url` and `--token-file`. Clean up afterwards.
- **Versions** live only in `package.json`.

## Releasing

1. Bump `version` in `package.json` in the pull request and merge it.
2. `git tag vX.Y.Z origin/main && git push origin vX.Y.Z`. The release workflow checks the tag
   matches `package.json`, creates the GitHub release and publishes to npm through trusted
   publishing (no token; provenance attached).
3. On each server: `computer-use-bridge update`.

The Homebrew formula in `Formula/` is deprecated at 0.6.0 and is no longer updated.
