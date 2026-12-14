# computer-use-bridge

Remote MCP transport for [open-computer-use](https://github.com/iFurySt/open-computer-use) (macOS
apps) and [open-browser-use](https://github.com/iFurySt/open-browser-use) (Brave/Chrome tabs on
macOS and Linux). Run the bridge on the machine agents should control; agents on any other machine
(VPS, VM, laptop) connect over [Tailscale](https://tailscale.com) or SSH with a bearer token and an
app allowlist, and receive the engines' own MCP tools unchanged.

| Engine | What it drives | Platforms |
|---|---|---|
| [open-computer-use](https://github.com/iFurySt/open-computer-use) | Apps via accessibility, background clicks/keys, and screenshots | macOS 14+ |
| [open-browser-use](https://github.com/iFurySt/open-browser-use) | Browser tabs via its browser extension | macOS, Linux |

**Same machine?** You don't need the bridge — install `open-computer-use` and `open-browser-use`
directly and register their `mcp` commands with your client.

## Quick start

### Prerequisites

- **Server** (controlled machine): macOS 14+ (apps and tabs) or Linux (tabs only), Node 20+, Brave
  or Chrome for tabs.
- **Client** (agent machine): Node 20+ and an MCP client (pi, Claude Code, Codex).
- **Network + SSH:** Tailscale (or LAN) reachability, plus passwordless SSH key login from client
  to server (`ssh you@server true`). On macOS, enable System Settings > General > Sharing > Remote
  Login.
- **No-sudo `npm i -g`:** if global install hits `EACCES`, run
  `npm config set prefix ~/.npm-global` and add `~/.npm-global/bin` to `PATH` (or use Homebrew/nvm).

### On the server

```bash
npm i -g computer-use-bridge
computer-use-bridge setup
```

`setup` configures apps/browser/network, installs the pinned engines, registers the LaunchAgent
(macOS) or systemd user unit (Linux), and runs checks. Two manual steps remain if not already done:

- **macOS permissions:** grant Accessibility and Screen Recording to Open Computer Use (`setup` /
  `open-computer-use doctor` opens the prompts).
- **Browser extension:** install
  [Open Browser Use](https://chromewebstore.google.com/detail/open-browser-use/bgjoihaepiejlfjinojjfgokghnodnhd)
  in the target browser profile, then quit and reopen the browser.

Non-interactive setup (for scripts/agents; see [AGENTS.md](AGENTS.md)):

```bash
computer-use-bridge setup --yes --apps open-computer-use \
  --allow com.hnc.Discord,com.tinyspeck.slackmacgap --tabs brave --host tailscale
computer-use-bridge status --json
```

`setup` and `status` exit `0` when ready or `3` when manual steps remain.

### Optional macOS menu bar

On the Mac running the server, run `computer-use-bridge menubar` (or add `--config FILE`).
The first run per version builds a native Swift app using Apple's Command Line Tools
(`xcode-select --install` if missing). It opens without a Dock icon. It doesn't install a login
item or start a server. Upgrade the server and reconnect older SSH stdio clients before relying
on live controls. Use the same configuration file for the menu and every bridge process.

- **Pause** is available on every tab for 15 minutes, an hour, or until resumed. Extend a timed
  pause indefinitely without resuming first. **Access** lets you pause either configured engine
  independently. This blocks new and queued tool calls, not actions already dispatched or tool
  discovery. It does not stop SSH access to the Mac itself.
- **Allowed Apps**: pick an application to allow or remove one from the list. The Mac resolves
  names and icons locally. Access applies to every copy with the same bundle ID, shown below
  the name. Missing apps remain removable by ID. The hard-deny list still applies. App access and browser tab access are separate. An explicit stdio
  `--approve-all` session ignores the allowlist but still respects pauses and hard denies.
- **Show agent cursor** and **Allow Agent Display** change the desktop engine on the next
  request when the session is idle. Browser engines and connections stay open. Observe the app
  again and refresh the tool list after changes. Allowing a virtual monitor is experimental:
  it permits an agent to park a window, not automatic placement or guaranteed focus isolation.
- Expanding access in the menu requires confirmation and macOS device-owner authentication.
  These controls use a local process pipe, not an MCP tool or network administration endpoint.
  They are not a security boundary against users with shell access to the same account: protect
  the config and SSH access. Writes check the config revision, replace the file atomically and
  retain the previous copy at `<config>.bak.live`. Invalid or missing config blocks tool dispatch.
- **Diagnostics**: check the installed engines and permissions, or open the server log.

- **Desktop**: connected to the server. **Lightning bolt**: an open session has tool calls
  in flight or completed a call in the last four seconds. These include reads and queued calls, not just input.
  The menu distinguishes in-flight calls from recent activity. Counts cover this server's
  HTTP sessions, including idle sessions, not stdio processes or unique users.
- **Warning**: check the menu for a tunnel, configuration, or diagnostic issue. A server that
  predates activity reporting or a mismatched token shows **Activity unavailable**, not idle.
  **Cross**: server offline or monitor stopped.
- The companion polls `/healthz` every two seconds. Session and call counts require the server
  token. It doesn't open an MCP session. Click the icon and choose **Check now** to check local
  engine versions, Accessibility, Screen Recording and extension connectivity. The panel stays
  open and shows a timestamp when checks complete. Run the check again after a fix.
  **Open Server Log** appears when the LaunchAgent log exists.

**Quit Bridge Menu** stops only the companion. Quit and reopen it after updates or to switch
configs. After quitting, cached app bundles in `~/Library/Caches/computer-use-bridge/` can be
removed without affecting the server.

### On the client

```bash
npm i -g computer-use-bridge
computer-use-bridge connect my-mac --name my-mac
```

`connect` fetches the URL and token over SSH (never prints the token), saves the token to
`~/.config/computer-use-bridge/<name>.token` (mode 600), and adds `<name>` to pi's
`~/.pi/agent/mcp.json` (after backing it up). Omit `--name` to use the server's hostname.

For an existing private Tailscale Serve proxy, use
`computer-use-bridge connect my-mac --https-url https://my-mac.example-tail.ts.net/mcp`.
Only supply a trusted endpoint for that same Mac; the bridge token is sent there.
This does not change the default direct HTTP, SSH stdio or reverse SSH tunnel routes.
See [route selection](docs/routes.md) for details, including SSH through Cloudflare WARP.

For **Claude Code** or **Codex**, pass `--print` to save the token and print the server URL (or
SSH stdio command if the server listens on `127.0.0.1`):

```bash
# Claude Code (HTTP)
claude mcp add --transport http my-mac http://100.x.y.z:47800/mcp \
  --header "Authorization: Bearer $(cat ~/.config/computer-use-bridge/my-mac.token)"

# Codex (HTTP — bearer token comes from an env var set where Codex starts)
codex mcp add my-mac --url http://100.x.y.z:47800/mcp --bearer-token-env-var MY_MAC_BRIDGE_TOKEN
echo 'export MY_MAC_BRIDGE_TOKEN="$(cat ~/.config/computer-use-bridge/my-mac.token)"' >> ~/.zshrc
export MY_MAC_BRIDGE_TOKEN="$(cat ~/.config/computer-use-bridge/my-mac.token)"

# Either client over SSH stdio (server on 127.0.0.1; $REMOTE is the last arg from --print)
claude mcp add my-mac -- ssh -T -o BatchMode=yes my-mac "$REMOTE"
codex mcp add my-mac -- ssh -T -o BatchMode=yes my-mac "$REMOTE"
```

Reload the agent and verify with `list_apps` (apps) and `ping` (tabs).

## Configuration

Stored at `~/.config/computer-use-bridge/config.json`. The menu updates access, allowed apps, cursor and display settings without restarting the service. Re-run `computer-use-bridge setup --yes` for changes to networking or configured engines.

```json
{
  "host": "100.101.136.127",
  "port": 47800,
  "tokenFile": "/Users/me/.config/computer-use-bridge/token",
  "apps": { "engine": "open-computer-use", "allow": ["com.hnc.Discord", "com.tinyspeck.slackmacgap"] },
  "tabs": { "engine": "open-browser-use", "browser": "brave" }
}
```

| Key | Meaning |
|---|---|
| `host`, `port` | Listen address (default port `47800`). |
| `apps.engine` | `open-computer-use` or `off` (Linux: `off`). |
| `apps.allow` | Allowed macOS bundle IDs (`osascript -e 'id of app "Slack"'`). |
| `tabs.engine` | `open-browser-use` or `off`. Separate from putting a browser in `apps.allow`. |
| `tabs.browser` | `brave` or `chrome` (where `setup` registers the native messaging host). |
| `tunnels` | Reverse SSH tunnels, e.g. `[{"ssh": "devvm", "remotePort": 47801}]`. |
| `idleMinutes` | Close idle client sessions after N minutes (default `30`). |
| `maxSessions` | Max concurrent client sessions; the least recently used one with no call in flight is evicted, and a new session gets `503` while every one is mid-call (default `4`). |
| `engineIdleMinutes` | Stop a session's engines after N idle minutes; next call restarts them (default `10`; `0` never). |
| `turnEndSeconds` | Auto-send `notifications/turn-ended` to open-computer-use after N idle seconds for clients that don't send it (default `120`; `0` never). |
| `ocuVisualCursor` | `false` hides open-computer-use's on-screen cursor; unset keeps the engine default (on). |
| `ocuVirtualDisplay` | Explicitly allow or disallow OCU's agent display; absent inherits the engine setting (normally off). |
| `pausedUntil` | Global pause: 0 for running, -1 until resumed, or an absolute Unix timestamp in milliseconds. |
| `appsPaused`, `tabsPaused` | Independently pause desktop or browser tool calls (default false). |
| `ocuCommand`, `obuCommand` | Explicit engine binary paths if not on the service `PATH`. |
| `obuSocket` | Specific open-browser-use socket when multiple browsers run the extension (`ls /tmp/open-browser-use`). |

Other engine-specific settings (e.g. `ocu config set image.format jpg`) are
configured directly on the server; see
[open-computer-use configuration](https://github.com/iFurySt/open-computer-use/blob/main/docs/configuration.md).
Reload agents so new sessions pick them up. Older 0.x/1.x configs still load and are migrated by
`setup`.

## Tools and bridge guarantees

Each client session runs its own `open-computer-use mcp` and `open-browser-use mcp` child
processes and exposes their tools, schemas, and results unchanged:

- **open-computer-use** (macOS): `list_apps`, `get_app_state`, `click`, `type_text`, `select_text`,
  `press_key`, `scroll`, `set_value`, `drag`, `perform_secondary_action`, `query`.
- **open-browser-use**: `open_tab`, `navigate`, `wait_load`, `page_info`, `cdp`, `run_action_plan`,
  `tabs`, `user_tabs`, `claim_tab`, `history`, `finalize_tabs`, `name_session`, `turn_ended`,
  `wait_file_chooser`, `set_file_chooser_files`, `move_mouse`, `call`, `ping`, `info`.

What the bridge adds:

- **App allowlist & hard deny:** every open-computer-use call must name an allowed app (bundle ID
  or name) not on the hard-deny list; `list_apps` is filtered to allowed apps, and any OCU tool
  without an `app` argument is hidden.
- **Per-session tab groups & fallback instructions:** each session gets its own open-browser-use
  session ID (kept across idle restarts). When open-browser-use sends no MCP `instructions`, the
  bridge provides a short remote-tab lifecycle summary.
- **Turn-end forwarding:** `notifications/turn-ended` is forwarded to open-computer-use (or
  auto-fired after `turnEndSeconds` idle) to clear per-turn state.
- **Pinned engines:** `setup` and `update` install the tested engine versions from
  `src/engines/install.mjs`.

## Safety

- HTTP binds only to the configured `host`, requires a constant-time-checked bearer token, and
  rejects requests carrying a browser `Origin` header.
- Shells, script runners, password managers, Keychain, System Settings, Mail, and Messages are
  always blocked, even if listed in `apps.allow` or under `--approve-all`.
- open-browser-use's full tool set (tabs, history, `cdp`, `call`) is exposed by design. Share only
  a browser profile you are comfortable letting agents use, or set `tabs.engine` to `off`.

## Commands

| Command | What it does |
|---|---|
| `setup` | Configure, install pinned engines and service, run checks (`--yes`, `--apps`, `--allow`, `--tabs`, `--host`, `--port`, `--tunnel`, `--no-service`, `--no-install`). |
| `status [--json]` | Check config, engines, permissions, extension, service, and server; print fixes. |
| `menubar [--config FILE]` | Open the optional [macOS controls and status menu](#optional-macos-menu-bar). |
| `update` | Install `computer-use-bridge@latest`, refresh pinned engines, and restart the service. |
| `uninstall [--yes]` | Stop/remove the service and delete config + token (revoking all clients). |
| `connect HOST` | Client-side: fetch URL + token over SSH and add to pi (`--name`, `--print`, `--pi-config`, `--remote-config`, `--remote-bin`, `--tunnel-name` or `--https-url`). |
| `serve`, `stdio` | Run the HTTP server (used by the service) or stdio MCP transport (`--approve-all`). |

## Reverse SSH tunnels

When a client cannot reach the server directly (e.g. a VM behind a one-way VPN), configure a
reverse tunnel (`setup --tunnel devvm:47801`). The server needs passwordless SSH to the VM (on
macOS, set `UseKeychain yes` and `AddKeysToAgent yes` in `~/.ssh/config`). The bridge exposes
`http://127.0.0.1:<port>/mcp` on the VM and reconnects automatically; give each user on a shared VM
their own port.

If the server listens on `127.0.0.1` without tunnels, `connect` configures `computer-use-bridge
stdio` over SSH instead.

## Upgrading and uninstalling

- **From 1.x / 2.x:** run `computer-use-bridge update` on the server, then reload agents.
- **From Homebrew (0.x):** Homebrew is deprecated at `0.6.0`. Install on npm (`npm i -g
  computer-use-bridge`), run `computer-use-bridge setup` (stops the brew service, migrates config,
  keeps the token), verify with `status`, then `brew uninstall computer-use-bridge && brew untap
  hank-warren/computer-use-bridge` (keep Homebrew's `node`).
- **Uninstall:** `computer-use-bridge uninstall` removes the service, config, and token, and prints
  remaining manual cleanup (npm packages, extension, permissions, client `mcp.json`/token).
- **Rotate token only:** delete the token file, run `computer-use-bridge setup --yes`, and re-run
  `connect` on each client.

## Troubleshooting

- Run `computer-use-bridge status` first.
- Logs: `~/Library/Logs/computer-use-bridge.log` (macOS) or
  `journalctl --user -u computer-use-bridge -f` (Linux).
- **Node path changed / missing:** run `computer-use-bridge setup --yes`.
- **Linux service stops on logout:** `sudo loginctl enable-linger $USER`.
- **Extension not connected:** ensure the browser is open with the extension enabled, then quit and
  reopen it. With multiple browsers, set `obuSocket`.
- **`app not allowed`:** add the bundle ID to `apps.allow` and restart (`setup --yes`).
- **Screen lock blocks app control:** run `open-computer-use locked-use enable` on the Mac (requires
  an admin prompt and OCU Guardian permissions); `computer-use-bridge status` reports its state.

## Development

```bash
npm run check                                                             # syntax + engine-free tests
node dev/live-test.mjs -- node bin/computer-use-bridge.mjs stdio --config ./config.json
node dev/mcp-call.mjs --list '[]' -- node bin/computer-use-bridge.mjs stdio --config ./config.json
```

See [AGENTS.md](AGENTS.md) for architecture, boundaries, live testing, and release steps.
The [capability checks](dev/capabilities/README.md) exercise disposable browser and macOS fixtures and compare reports across engine versions.

## License

MIT
