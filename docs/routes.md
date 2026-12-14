# Choosing a client route

`computer-use-bridge connect SSH_HOST` always uses SSH to read the server settings and token.
These routes carry the engines’ MCP tools only. The Mac menu writes local settings; the server and
SSH stdio processes read those settings before dispatch. No management requests travel over MCP.

| Selection | Route used after setup |
| --- | --- |
| Explicit `--https-url` | The specified Tailscale Serve HTTPS endpoint, even if the bridge binds to loopback or has tunnels. |
| Otherwise, reverse SSH tunnel(s) | HTTP on `127.0.0.1` at the tunnel's remote port. With multiple tunnels, pass `--tunnel-name SSH_HOST` for this client. |
| Otherwise, non-loopback listener | Direct HTTP at the configured address and port. `setup --host tailscale` selects a Tailscale IPv4 address, not HTTPS. |
| Otherwise, `127.0.0.1` | MCP stdio over `ssh -T` using the same SSH destination and local SSH configuration, including aliases reachable over Cloudflare WARP. No client token file is needed. |

## Use an existing Tailscale Serve endpoint

```sh
computer-use-bridge connect desk --name desk-https --https-url https://desk.example-tail.ts.net/mcp
computer-use-bridge connect desk --name desk-https --https-url https://desk.example-tail.ts.net:8443/mcp --print
```

Use the **trusted Serve URL for the same bridge** you queried over SSH. The SSH alias can differ
from the machine's DNS name; `connect` cannot establish that they identify the same machine.
It sends the bearer token to the URL you supply, including with `--print`. Use a private tailnet
endpoint, not a public Funnel. This option does not start a listener, configure Tailscale, or
change the server.

- Use exactly `https://<machine>.<tailnet>.ts.net[:port]/mcp`. Both labels must be lowercase ASCII
  DNS labels. Omit the port for 443, or use 1–65535 without leading zeros. No credentials, query,
  fragment, trailing slash or `--tunnel-name`.
- Serve must forward `/mcp` unchanged, including the `Authorization` header. `connect` checks the
  exact URL with an authenticated GET. The bridge checks the token and replies `405` with POST in
  `Allow`, without opening a session. No `/healthz` proxy is needed. TLS errors, redirects and
  unexpected responses stop setup before saving anything; there is no HTTP or SSH fallback.
  Subsequent MCP requests come from your MCP client, so use a direct, non-redirecting endpoint.
- As with direct HTTP, `connect` saves `~/.config/computer-use-bridge/<name>.token` (mode 600).
  Use a distinct name for each server. `--print` prints configuration referencing that file
  instead of editing pi's `mcp.json`; it still writes the token file.

Run `node dev/routes-test.mjs` for offline route tests with mocked SSH and proxy responses.
