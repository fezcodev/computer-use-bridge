// Private child of the menu app. Its only input is a request to run local diagnostics.
import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";
import { loadConfig } from "../config.mjs";
import { extensionCheck, installedVersion, ocuPermissions } from "../engines/install.mjs";
import { servicePath } from "../service.mjs";
import { health } from "../setup.mjs";

const config = process.argv[2];
process.env.PATH = servicePath(process.execPath);
const send = (event) => process.stdout.write(JSON.stringify(event) + "\n");
const read = () => loadConfig({ mode: "serve", config });

async function poll() {
  try {
    const cfg = read();
    const host = ["localhost", "0.0.0.0"].includes(cfg.host) ? "127.0.0.1" : cfg.host;
    // Don't follow a LAN address to another machine when this Mac changes networks.
    if (!Object.values(networkInterfaces()).flat().some((nic) => nic?.address === host)) {
      return send({ state: "Address unavailable" });
    }
    const h = await health(host, cfg.port, 0, cfg.tokenFile);
    if (!h?.ok) return send({ state: "Server offline" });
    const state = !h.activity ? "Activity unavailable" : h.tunnels?.some((t) => !t.up) ? "Tunnel down" : "Running";
    send({ state, version: h.version, sessions: h.activity?.sessions, calls: h.activity?.calls, recent: h.activity?.recent });
  } catch {
    send({ state: "Check configuration" });
  } finally {
    setTimeout(poll, 2000);
  }
}

async function diagnostics() {
  const cfg = read();
  const rows = [];
  if (cfg.appsOn) {
    const version = installedVersion("open-computer-use", cfg);
    rows.push({ label: `Computer Use · ${version ?? "not installed"}`, ok: !!version });
    if (version) {
      const permissions = await ocuPermissions(cfg);
      if (permissions.accessibility === undefined) rows.push({ label: "Permission check failed", ok: false });
      else {
        rows.push({ label: "Accessibility", ok: permissions.accessibility });
        rows.push({ label: "Screen Recording", ok: permissions.screenCapture });
      }
    }
  } else rows.push({ label: "App control off", ok: true });
  if (cfg.tabsOn) {
    const version = installedVersion("open-browser-use", cfg);
    rows.push({ label: `Browser Use · ${version ?? "not installed"}`, ok: !!version });
    if (version) {
      const { ok } = await extensionCheck(cfg);
      const browser = cfg.tabs.browser === "chrome" ? "Chrome" : "Brave";
      rows.push({ label: `${browser} extension ${ok ? "connected" : "unavailable"}`, ok });
    }
  } else rows.push({ label: "Browser control off", ok: true });
  return rows;
}

let checking = false;
const input = createInterface({ input: process.stdin });
input.on("close", () => process.exit(0));
input.on("line", async (line) => {
  if (line !== "check" || checking) return;
  checking = true;
  try { send({ checks: await diagnostics() }); }
  catch { send({ checks: [{ label: "Diagnostics unavailable", ok: false }] }); }
  finally { checking = false; }
});
void poll();
