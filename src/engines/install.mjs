import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { lastLine, run } from "../common.mjs";
import { BROWSER_IDS } from "../config.mjs";
import { findObu, findOcu, obuChild } from "./native.mjs";

// The engine versions this release is tested with. setup installs these; status warns when the
// installed version differs.
export const ENGINES = {
  "open-computer-use": { pin: "1.1.6", find: findOcu, repo: "https://github.com/iFurySt/open-computer-use" },
  "open-browser-use": { pin: "1.1.0", find: findObu, repo: "https://github.com/iFurySt/open-browser-use" },
};

export const OBU_STORE = "https://chromewebstore.google.com/detail/open-browser-use/bgjoihaepiejlfjinojjfgokghnodnhd";
const MAC = process.platform === "darwin";
const OBU_HOST = "NativeMessagingHosts/com.ifuryst.open_browser_use.extension.json";

// The npm package version behind an installed command, from its package.json.
export function installedVersion(name, cfg = {}) {
  const cmd = ENGINES[name].find(cfg);
  if (!existsSync(cmd)) return null;
  let d = dirname(realpathSync(cmd));
  for (let i = 0; i < 6; i++, d = dirname(d)) {
    try {
      const p = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
      if (p.name === name) return p.version;
    } catch {}
  }
  return "unknown";
}

export const engineCheck = (name, cfg) => {
  const v = installedVersion(name, cfg);
  const pin = ENGINES[name].pin;
  if (!v) return { ok: false, what: `${name} is not installed`, fix: `npm i -g ${name}@${pin} (or let "setup" install it)` };
  if (v !== "unknown" && v !== pin) return { ok: true, warn: true, what: `${name} ${v} (this release is tested with ${pin})`, fix: `npm i -g ${name}@${pin}` };
  return { ok: true, what: `${name} ${v}` };
};

// npm beside this node, so globals land where this node's npm puts them.
export const npmPath = () => {
  const p = join(dirname(process.execPath), "npm");
  return existsSync(p) ? p : "npm";
};
export async function npmInstall(specs) {
  // Their install scripts only place native helpers; npm 11 asks for them to be allowed.
  const r = await run(npmPath(), ["i", "-g", ...specs, `--allow-scripts=${specs.map((s) => s.replace(/@[^@]*$/, "")).join(",")}`], 300_000);
  if (r.ok) return null;
  // Older npm does not know --allow-scripts.
  if (/allow-scripts/.test(r.stderr)) {
    const r2 = await run(npmPath(), ["i", "-g", ...specs], 300_000);
    if (r2.ok) return null;
    return lastLine(r2.stderr) || `npm exited ${r2.code}`;
  }
  return lastLine(r.stderr) || `npm exited ${r.code}`;
}

// Where the browser looks for open-browser-use's native host. Brave on macOS reads Chrome's folder.
export function obuManifest(browser) {
  if (MAC) return join(homedir(), "Library/Application Support/Google/Chrome", OBU_HOST);
  return browser === "brave" ? join(homedir(), ".config/BraveSoftware/Brave-Browser", OBU_HOST) : join(homedir(), ".config/google-chrome", OBU_HOST);
}
export async function registerObuHost(cfg, browser) {
  const out = obuManifest(browser);
  const args = MAC || browser === "chrome" ? ["install-manifest", "--browser", "chrome"] : ["install-manifest", "--output", out];
  const r = await run(findObu(cfg), args, 60_000);
  return r.ok && existsSync(out) ? null : lastLine(r.stderr || r.stdout) || `exit ${r.code}`;
}
export function obuManifestCheck(browser) {
  const f = obuManifest(browser);
  if (!existsSync(f)) return { ok: false, what: "open-browser-use native host is not registered", fix: `"setup" registers it (open-browser-use install-manifest ${MAC || browser === "chrome" ? "--browser chrome" : `--output ${f}`})` };
  try {
    const host = JSON.parse(readFileSync(f, "utf8")).path;
    if (!existsSync(host)) return { ok: false, what: `open-browser-use native host points at a missing file (${host})`, fix: `run "setup" again to re-register it (it moves when Node or npm's prefix changes)` };
  } catch {}
  return { ok: true, what: `open-browser-use native host registered (${f})` };
}

// Asks open-browser-use's own MCP server for its backend info, as an agent's first call would.
export async function extensionCheck(cfg, child = obuChild) {
  const name = cfg.tabs?.browser === "chrome" ? "Chrome" : "Brave";
  const fail = (why) => ({ ok: false, human: true, what: `open-browser-use extension is not connected: ${why}`, fix: `in ${name}, install Open Browser Use from ${OBU_STORE} (one profile, the one agents should use), then quit and reopen ${name}` });
  let c;
  try {
    c = await child(cfg, "check", "computer-use-bridge-check").start();
    const r = await c.call("info", {}, 15_000);
    const text = (r?.content ?? []).filter((x) => x.type === "text").map((x) => x.text).join(" ");
    if (r?.isError) return fail(text || "no answer");
    let info = r?.structuredContent?.result;
    try { info ??= JSON.parse(text).result; } catch {}
    const what = [info?.name ?? info?.browserName, info?.version ?? info?.extensionVersion].filter(Boolean).join(" ");
    return { ok: true, what: `open-browser-use extension connected${what ? ` (${what})` : ""}` };
  } catch (e) {
    return fail(e.message);
  } finally {
    await c?.close();
  }
}

// doctor --json (1.1+) reads permissions without opening onboarding; plain doctor opens it when
// something is missing, which setup uses on purpose.
export async function ocuPermissions(cfg) {
  const fix = 'run "open-computer-use doctor" on this Mac and grant Accessibility and Screen Recording to Open Computer Use in System Settings > Privacy & Security';
  const r = await run(findOcu(cfg), ["doctor", "--json"], 30_000);
  let ax, sr;
  try {
    const j = JSON.parse(r.stdout);
    ax = j.accessibilityTrusted ? "granted" : "missing";
    sr = j.screenCaptureGranted ? "granted" : "missing";
  } catch {
    const m = /accessibility=(\w+), screenRecording=(\w+)/.exec(r.stdout + r.stderr);
    if (!m) return { ok: false, what: `open-computer-use doctor failed: ${lastLine(r.stderr || r.stdout) || `exit ${r.code}`}`, fix: `npm i -g open-computer-use@${ENGINES["open-computer-use"].pin}` };
    [, ax, sr] = m;
  }
  const ok = ax === "granted" && sr === "granted";
  return { ok, human: !ok, accessibility: ax === "granted", screenCapture: sr === "granted", what: `open-computer-use permissions: Accessibility ${ax}, Screen Recording ${sr}`, fix };
}
export const ocuOnboard = (cfg) => run(findOcu(cfg), ["doctor"], 60_000);

// locked-use status --json (1.1+): opt-in macOS feature that lets open-computer-use operate while
// the screen is locked. Advisory (ok: true, warn: true when off or degraded) so unlocked setups
// still pass setup and status.
export async function ocuLockedUse(cfg) {
  const r = await run(findOcu(cfg), ["locked-use", "status", "--json"], 30_000);
  let j;
  try {
    j = JSON.parse(r.stdout);
  } catch {
    return {
      ok: true, warn: true,
      what: `open-computer-use Locked Use: status unavailable (${lastLine(r.stderr || r.stdout) || `exit ${r.code}`})`,
      fix: 'run "open-computer-use locked-use status" on this Mac',
    };
  }
  if (!j || typeof j !== "object" || typeof j.available !== "boolean") {
    return {
      ok: true, warn: true,
      what: "open-computer-use Locked Use: unexpected status output",
      fix: 'run "open-computer-use locked-use status" on this Mac',
    };
  }
  const lockedNote = j.session?.state === "locked" ? " [screen currently locked]" : "";
  const installed = typeof j.installedPluginVersion === "string" && j.installedPluginVersion ? j.installedPluginVersion : null;
  const bundled = typeof j.bundledPluginVersion === "string" && j.bundledPluginVersion ? j.bundledPluginVersion : null;
  const versionMismatch = installed && bundled && installed !== bundled;
  if (j.available && !versionMismatch) {
    return { ok: true, what: `open-computer-use Locked Use: enabled${installed ? ` (plugin ${installed})` : ""}${lockedNote}` };
  }
  if (versionMismatch) {
    return {
      ok: true, warn: true, human: true,
      what: `open-computer-use Locked Use: ${j.available ? "enabled" : j.stage || "unavailable"}, plugin ${installed} differs from bundled ${bundled}${lockedNote}`,
      fix: 'run "open-computer-use locked-use disable && open-computer-use locked-use enable" on this Mac',
    };
  }
  if (j.stage === "not-installed" || (!j.enabled && !j.brokerInstalled && !j.pluginInstalled)) {
    return {
      ok: true, warn: true, human: true,
      what: `open-computer-use Locked Use: not enabled (screen lock blocks app control)${lockedNote}`,
      fix: 'optional: run "open-computer-use locked-use enable" on this Mac to allow app control while locked',
    };
  }
  const issues = [];
  if (!j.enabled) issues.push("disabled");
  if (j.authenticationPolicyIntact === false) issues.push("auth policy not intact");
  if (j.clientApproved === false) issues.push("client not approved");
  if (j.guardianAccessibility === false) issues.push("Guardian Accessibility missing");
  if (j.guardianInputMonitoring === false) issues.push("Guardian Input Monitoring missing");
  return {
    ok: true, warn: true, human: true,
    what: `open-computer-use Locked Use: ${j.stage || "unavailable"}${issues.length ? ` (${issues.join(", ")})` : ""}${lockedNote}`,
    fix: 'run "open-computer-use locked-use status" on this Mac (or "open-computer-use locked-use enable" to repair)',
  };
}

export const browserId = (cfg) => BROWSER_IDS[cfg.tabs?.browser ?? "brave"];
