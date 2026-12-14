import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { HARD_DENY } from "./common.mjs";
import { configPath, migrateConfig, normalizeConfig } from "./config.mjs";

// Never forward filesystem paths, JSON excerpts or normalizeConfig's input values to the menu.
export class PolicyError extends Error {}
function safe(operation) {
  try { return operation(); } catch (err) {
    if (err instanceof PolicyError) throw err;
    throw new PolicyError("Cannot access or validate the bridge configuration.");
  }
}

function flag(value) {
  if (typeof value !== "boolean") throw new PolicyError("Expected a boolean setting.");
  return value;
}

function deadline(value) {
  if (!Number.isSafeInteger(value) || value < -1) throw new PolicyError("Invalid pause deadline.");
  return value;
}

// Older setup versions accepted literal single-segment IDs and underscores. Keep them revocable.
const literalId = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const newId = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
function bundleIds(ids, existing) {
  if (!Array.isArray(ids)) throw new PolicyError("Expected a list of bundle IDs.");
  const unique = new Map();
  for (const id of ids) {
    const pattern = existing && !existing.has(id) ? newId : literalId;
    if (typeof id !== "string" || id.length > 200 || !pattern.test(id)) {
      // Ignore unusable legacy entries on read; never accept them in a menu edit.
      if (!existing) continue;
      throw new PolicyError("Expected exact bundle IDs.");
    }
    const key = id.toLowerCase();
    if (HARD_DENY.has(key)) throw new PolicyError("This app is always blocked.");
    unique.set(key, id);
  }
  return [...unique.values()];
}

function project(raw, text, appsSupported) {
  const cfg = normalizeConfig(raw, { appsSupported });
  const { pausedUntil = 0, appsPaused = false, tabsPaused = false, ocuVisualCursor, ocuVirtualDisplay } = cfg;
  const policy = {
    revision: createHash("sha256").update(text).digest("hex"),
    appsOn: cfg.appsOn, tabsOn: cfg.tabsOn,
    pausedUntil: deadline(pausedUntil), appsPaused: flag(appsPaused), tabsPaused: flag(tabsPaused),
    allow: bundleIds(cfg.allowApps), cursor: true, agentDisplay: false,
  };
  if (typeof ocuVisualCursor === "boolean") policy.cursor = policy.cursorOverride = ocuVisualCursor;
  if (typeof ocuVirtualDisplay === "boolean") policy.agentDisplay = policy.displayOverride = ocuVirtualDisplay;
  return policy;
}

export function readPolicyFromConfig(raw, { appsSupported } = {}) {
  return safe(() => {
    // A normalized config already passed its platform check; drop its runtime functions.
    if (typeof raw?.isAllowed === "function") appsSupported ??= raw.appsOn;
    const text = JSON.stringify(raw);
    return project(JSON.parse(text), text, appsSupported);
  });
}

export function readPolicy(file, { appsSupported } = {}) {
  return safe(() => {
    const text = readFileSync(configPath(file), "utf8");
    return project(JSON.parse(text), text, appsSupported);
  });
}

function update(cfg, current, patch) {
  if (!patch || Object.getPrototypeOf(patch) !== Object.prototype || !Object.keys(patch).length) {
    throw new PolicyError("Expected a nonempty settings patch.");
  }
  for (const [key, value] of Object.entries(patch)) {
    if (!current.appsOn && ["appsPaused", "allow", "cursor", "agentDisplay"].includes(key)) {
      throw new PolicyError("App control is not configured.");
    }
    if (!current.tabsOn && key === "tabsPaused") throw new PolicyError("Tab control is not configured.");
    switch (key) {
      case "pausedUntil": cfg.pausedUntil = deadline(value); break;
      case "appsPaused": case "tabsPaused": cfg[key] = flag(value); break;
      case "allow": cfg.apps.allow = bundleIds(value, new Set(current.allow)); break;
      case "cursor": cfg.ocuVisualCursor = flag(value); break;
      case "agentDisplay": cfg.ocuVirtualDisplay = flag(value); break;
      default: throw new PolicyError("Unknown live setting.");
    }
  }
}

export function applyPolicy(file, revision, patch, { appsSupported } = {}) {
  return safe(() => {
    const target = realpathSync(configPath(file));
    const before = readFileSync(target, "utf8");
    const raw = JSON.parse(before);
    const current = project(raw, before, appsSupported);
    const stale = new PolicyError("Settings changed elsewhere. Review the latest values and try again.");
    if (current.revision !== revision) throw stale;

    // Persist only the migrated source, never normalized defaults or session-only fields.
    const { cfg } = migrateConfig(raw, appsSupported);
    update(cfg, current, patch);
    const after = JSON.stringify(cfg, null, 2) + "\n";
    const result = project(cfg, after, appsSupported);

    // Serialize local menu writers and stage both replacements on the config filesystem.
    const lock = `${target}.policy-lock`;
    try { mkdirSync(lock, { mode: 0o700 }); } catch (err) {
      if (err.code === "EEXIST") throw new PolicyError("Bridge configuration is locked. Retry after the current edit.");
      throw err;
    }
    try {
      writeFileSync(`${lock}/previous`, before, { flag: "wx", mode: 0o600 });
      writeFileSync(`${lock}/next`, after, { flag: "wx", mode: 0o600 });
      if (readFileSync(target, "utf8") !== before) throw stale;
      renameSync(`${lock}/previous`, `${target}.bak.live`);
      renameSync(`${lock}/next`, target);
    } finally {
      rmSync(lock, { recursive: true });
    }
    return result;
  });
}
