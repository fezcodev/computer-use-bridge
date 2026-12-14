import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConfig } from "../src/config.mjs";
import { McpChild } from "../src/engines/mcp-child.mjs";
import { ocuChild } from "../src/engines/native.mjs";
import { readPolicyFromConfig } from "../src/live-policy.mjs";
import { Session, textResult } from "../src/session.mjs";

const app = "com.example.One";
const other = "com.example.Two";
const tools = (names) => names.map((name) => ({ name, inputSchema: { properties: { app: {} } } }));
const text = (result) => result.content[0].text;

async function fixture(t) {
  const source = { apps: { engine: "open-computer-use", allow: [app] }, tabs: { engine: "open-browser-use" } };
  const cfg = normalizeConfig(source, { appsSupported: true });
  cfg.readPolicy = () => readPolicyFromConfig(source, { appsSupported: true });
  const calls = [], tabs = [], apps = [];
  const s = new Session(cfg, "live", { start: async (kind) => {
    const c = kind === "apps" ? ocuChild(s.cfg, "fixture") : new McpChild({ name: "fake" });
    (kind === "apps" ? apps : tabs).push(c);
    c.tools = tools(kind === "apps" ? ["click", "list_apps"] : ["tabs"]);
    c.notify = () => {};
    c.request = async (_, { name, arguments: a }) => {
      calls.push({ name, app: a.app });
      if (name === "list_apps") return textResult(`One — ${app} [running]\nTwo — ${other} [running]`);
      return textResult("ok");
    };
    return c;
  } });
  t.after(() => s.close());
  await s.listTools();
  return { s, source, calls, tabs, apps };
}

test("queued app work is reauthorized at dispatch, including after name resolution", async (t) => {
  const { s, source, calls, apps } = await fixture(t);
  // Hold the actual McpChild queue until after the allowlist changes.
  let release;
  apps[0].queue = new Promise((resolve) => { release = resolve; });
  const pending = s.callTool("click", { app });
  await new Promise(setImmediate);
  source.apps.allow = [other];
  release();
  assert.match(text(await pending), /no longer allowed/);
  assert.deepEqual(calls, []);
  assert.match(text(await s.callTool("click", { app: "One" })), /not allowed/);
  assert.equal(text(await s.callTool("click", { app: "Two" })), "ok");
  assert.equal(calls.at(-1).app, other);
  assert.equal(text(await s.callTool("list_apps")), `Two — ${other} [running]`);
  assert.equal(apps.length, 1);
});

test("timed and individual pauses gate cached tools; broken config fails closed and recovers", async (t) => {
  const { s, source } = await fixture(t);
  source.tabsPaused = true;
  assert.match(text(await s.callTool("tabs")), /Browser control is paused/);
  assert.equal(text(await s.callTool("click", { app })), "ok");
  source.appsPaused = true;
  source.tabsPaused = false;
  assert.match(text(await s.callTool("list_apps")), /App control is paused/);
  assert.equal(text(await s.callTool("tabs")), "ok");
  source.pausedUntil = Date.now() + 30000;
  assert.match(text(await s.callTool("tabs")), /Agent access is paused/);
  source.pausedUntil = Date.now() - 1;
  assert.equal(text(await s.callTool("tabs")), "ok");
  source.pausedUntil = "invalid";
  assert.match(text(await s.callTool("tabs")), /Cannot read live settings/);
  source.pausedUntil = 0;
  assert.equal(text(await s.callTool("tabs")), "ok");
});

test("cursor and display changes replace only the idle desktop engine, never an in-flight action", async (t) => {
  const { s, source, apps, tabs } = await fixture(t);
  assert.deepEqual(apps[0].env, {});
  let release;
  apps[0].request = () => new Promise((resolve) => { release = resolve; });
  const pending = s.callTool("click", { app });
  await new Promise(setImmediate);
  source.ocuVisualCursor = false;
  source.ocuVirtualDisplay = true;
  assert.equal(text(await s.callTool("tabs")), "ok");
  assert.match(text(await s.callTool("click", { app })), /settings changed/);
  assert.equal(apps[0].dead, false);
  release(textResult("finished"));
  assert.equal(text(await pending), "finished");
  await s.listTools();
  assert.equal(apps[0].dead, true);
  assert.deepEqual(apps[1].env, { OPEN_COMPUTER_USE_VISUAL_CURSOR: "0", OPEN_COMPUTER_USE_VIRTUAL_DISPLAY_ENABLED: "true" });
  source.ocuVirtualDisplay = false;
  await s.callTool("list_apps");
  assert.equal(apps[2].env.OPEN_COMPUTER_USE_VIRTUAL_DISPLAY_ENABLED, "false");
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0].dead, false);
});
