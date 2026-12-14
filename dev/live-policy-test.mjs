import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { normalizeConfig } from "../src/config.mjs";
import { applyPolicy, readPolicy, readPolicyFromConfig } from "../src/live-policy.mjs";

const mac = { appsSupported: true };
const linux = { appsSupported: false };
const both = {
  apps: { engine: "open-computer-use", allow: ["com.example.App", "com.apple.Terminal"], future: 7 },
  tabs: { engine: "open-browser-use", browser: "chrome" },
  tokenFile: "/private/fixture", future: { untouched: true },
};

function fixture(t, raw = both) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify(raw));
  return file;
}
const contents = (file) => readFileSync(file, "utf8");

test("projection excludes config, filters hard deny, and distinguishes missing overrides", (t) => {
  const file = fixture(t);
  const policy = readPolicy(file, mac);
  assert.equal(typeof policy.revision, "string");
  assert.deepEqual(policy, {
    revision: policy.revision, appsOn: true, tabsOn: true, pausedUntil: 0, appsPaused: false, tabsPaused: false,
    allow: ["com.example.App"], cursor: true, agentDisplay: false,
  });
  assert.deepEqual(readPolicyFromConfig(both, mac), policy);
  const cfg = normalizeConfig(both, mac);
  assert.deepEqual(readPolicyFromConfig(cfg).allow, policy.allow);
});

test("legacy literal IDs can be kept or revoked, but never added back through the menu", (t) => {
  const legacy = ["SingleSegment", "com.example.old_app"];
  const file = fixture(t, { apps: { ...both.apps, allow: [...legacy, "COM.APPLE.TERMINAL"] } });
  const start = readPolicy(file, mac);
  assert.deepEqual(start.allow, legacy);
  const keep = applyPolicy(file, start.revision, { allow: [legacy[1], "com.example.App"] }, mac);
  assert.deepEqual(keep.allow, [legacy[1], "com.example.App"]);
  const revoked = applyPolicy(file, keep.revision, { allow: [] }, mac);
  for (const id of [...legacy, "com.apple.Terminal"]) {
    assert.throws(() => applyPolicy(file, revoked.revision, { allow: [id] }, mac));
  }
});

test("partial updates preserve unrelated fields and atomically replace a private config and rolling backup", (t) => {
  const file = fixture(t);
  const backup = `${file}.bak.live`;
  const before = contents(file);
  const inode = statSync(file).ino;
  const start = readPolicy(file, mac);
  const pausedUntil = Date.now() + 60000;
  const patch = { pausedUntil, appsPaused: true, tabsPaused: true, allow: ["com.example.New-app"], cursor: false, agentDisplay: true };
  const next = applyPolicy(file, start.revision, patch, mac);
  assert.notEqual(next.revision, start.revision);
  assert.deepEqual(next, { ...start, ...patch, revision: next.revision, cursorOverride: false, displayOverride: true });
  assert.deepEqual(readPolicy(file, mac), next);
  assert.deepEqual(JSON.parse(contents(file)), {
    ...both, apps: { ...both.apps, allow: patch.allow }, pausedUntil, appsPaused: true, tabsPaused: true,
    ocuVisualCursor: false, ocuVirtualDisplay: true,
  });
  assert.notEqual(statSync(file).ino, inode);
  assert.equal(contents(backup), before);
  for (const path of [file, backup]) assert.equal(statSync(path).mode & 0o777, 0o600);
  const saved = contents(file);
  const paused = applyPolicy(file, next.revision, { pausedUntil: -1, allow: [] }, mac);
  assert.equal(contents(backup), saved);
  assert.equal(paused.pausedUntil, -1);
  assert.deepEqual(paused.allow, []);
  const resumed = applyPolicy(file, paused.revision, { pausedUntil: 0, cursor: true, agentDisplay: false }, mac);
  assert.equal(resumed.pausedUntil, 0);
  assert.equal(resumed.appsPaused, true);
  assert.equal(resumed.cursorOverride, true);
  assert.equal(resumed.displayOverride, false);
});

test("rejects malformed patches, unknown keys and hard deny without partial changes", (t) => {
  const file = fixture(t);
  const before = contents(file);
  const { revision } = readPolicy(file, mac);
  for (const patch of [
    null, [], {}, { pausedUntil: -2 }, { pausedUntil: 1.5 }, { pausedUntil: Infinity }, { pausedUntil: "0" },
    { tabsPaused: 1 }, { appsPaused: null }, { cursor: "yes" }, { agentDisplay: undefined }, { allow: "com.foo" },
    { pausedUntil: -1, appsOn: true }, { approve: "all" }, { tokenFile: "fixture" }, JSON.parse('{"__proto__":{}}'),
    ...["", "Slack", "com.*", "com..foo", "com.foo ", "com.foo\n", "/private/fixture", "COM.APPLE.TERMINAL", 3].map((id) => ({ allow: ["com.example.New", id] })),
  ]) assert.throws(() => applyPolicy(file, revision, patch, mac));
  assert.equal(contents(file), before);
  assert.deepEqual(readdirSync(dirname(file)), ["config.json"]);
});

test("external changes invalidate the entire revision; competing writers and backup failure leave config intact", (t) => {
  const file = fixture(t);
  const old = readPolicy(file, mac);
  const edited = JSON.stringify({ ...both, future: 2 });
  writeFileSync(file, edited);
  const pause = (policy) => applyPolicy(file, policy.revision, { pausedUntil: -1 }, mac);
  assert.throws(() => pause(old), /changed/);
  const current = readPolicy(file, mac);
  mkdirSync(`${file}.policy-lock`);
  assert.throws(() => pause(current));
  rmSync(`${file}.policy-lock`, { recursive: true });
  mkdirSync(`${file}.bak.live`);
  assert.throws(() => pause(current));
  assert.equal(contents(file), edited);
});

test("Linux tabs only and macOS apps only reject controls for missing engines", (t) => {
  const file = fixture(t, { tabs: both.tabs });
  const start = readPolicy(file, linux);
  assert.equal(start.appsOn, false);
  assert.deepEqual(start.allow, []);
  for (const patch of [{ appsPaused: false }, { allow: ["com.example.App"] }, { cursor: true }, { agentDisplay: true }]) {
    assert.throws(() => applyPolicy(file, start.revision, patch, linux), /not configured/);
  }
  const next = applyPolicy(file, start.revision, { tabsPaused: true }, linux);
  assert.equal(next.tabsPaused, true);
  assert.deepEqual(JSON.parse(contents(file)), { tabs: both.tabs, tabsPaused: true });
  const appFile = fixture(t, { apps: both.apps });
  assert.throws(() => applyPolicy(appFile, readPolicy(appFile, mac).revision, { tabsPaused: false }, mac), /not configured/);
});

test("migrates old allowApps before edits so removing a browser ID does not change the tabs engine", (t) => {
  const file = fixture(t, { allowApps: ["com.brave.Browser"], future: 1 });
  assert.equal(readPolicy(file, linux).appsOn, false);
  const next = applyPolicy(file, readPolicy(file, mac).revision, { allow: [] }, mac);
  assert.equal(next.tabsOn, true);
  assert.deepEqual(JSON.parse(contents(file)), {
    apps: { engine: "open-computer-use", allow: [] }, tabs: { engine: "open-browser-use", browser: "brave" }, future: 1,
  });
});

test("legacy non-IDs and ignored overrides do not disable valid engines", (t) => {
  const raw = { ...both, apps: { ...both.apps, allow: ["Visual Studio Code", "/private/fixture", "com.example.App"] },
    ocuVisualCursor: null, ocuVirtualDisplay: "false" };
  const file = fixture(t, raw);
  const p = readPolicy(file, mac);
  assert.deepEqual(p.allow, ["com.example.App"]);
  assert.equal(p.cursorOverride, undefined);
  assert.equal(p.displayOverride, undefined);
  assert.equal(readPolicyFromConfig({ tabs: both.tabs, ocuVisualCursor: "false" }, linux).tabsOn, true);
  for (const patch of [{ cursor: null }, { agentDisplay: "true" }, { allow: ["Visual Studio Code"] }]) {
    assert.throws(() => applyPolicy(file, p.revision, patch, mac));
  }
  applyPolicy(file, p.revision, { tabsPaused: true }, mac);
  assert.deepEqual(JSON.parse(contents(file)), { ...raw, tabsPaused: true });
});

test("invalid config and filesystem errors do not expose values or paths", (t) => {
  const file = fixture(t);
  const safe = (err) => !/fixture|bridge-policy-|private|config\.json/.test(err.message) && !err.cause && !err.path;
  assert.throws(() => readPolicy(`${file}.missing`, mac), safe);
  for (const text of ["fixture not JSON", JSON.stringify({ tabs: { engine: "/private/fixture" } }),
    JSON.stringify({ ...both, pausedUntil: "fixture" }),
    JSON.stringify({ ...both, apps: { ...both.apps, allow: [null] } })]) {
    writeFileSync(file, text);
    assert.throws(() => readPolicy(file, mac), safe);
    assert.throws(() => applyPolicy(file, "fixture", { pausedUntil: 0 }, mac), safe);
  }
});
