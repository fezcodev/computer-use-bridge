#!/usr/bin/env node
// Exercise parseArgs -> connect -> real client files, with no SSH, DNS or network.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { mock } from "node:test";

const home = mkdtempSync(join(tmpdir(), "cub-routes-"));
const oldHome = process.env.HOME;
process.env.HOME = home; // common.mjs resolves CONFIG_DIR on import.
const token = "test-only-".repeat(4);
const info = { name: "desk", version: "test", host: "127.0.0.1", port: 47800, tunnels: [], apps: [], tabs: "brave", token };
const tunnels = [{ ssh: "one", remotePort: 47801 }, { ssh: "two", remotePort: 47802 }];
const https = "https://desk-1.tail-123.ts.net:8443/mcp";
const piFile = join(home, ".pi/agent/mcp.json");
const tokenFile = (name) => join(home, ".config/computer-use-bridge", `${name}.token`);
const pi = () => JSON.parse(readFileSync(piFile, "utf8")).mcpServers;
let settings, proxy, output;
const ssh = [], requests = [];

try {
  mock.method(childProcess, "spawn", (command, args) => {
    assert.match(command, /^(?:\/usr\/bin\/)?ssh$/);
    ssh.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      child.stdout.end(JSON.stringify(settings) + "\n");
      child.emit("close", 0);
    });
    return child;
  });
  syncBuiltinESMExports(); // Covers /usr/bin/ssh on macOS as well as ssh on PATH.
  mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, init });
    if (proxy) return proxy();
    return Response.json({ version: "test" });
  });
  const { CONFIG_DIR } = await import("../src/common.mjs");
  assert.equal(CONFIG_DIR, join(home, ".config/computer-use-bridge"));
  const { parseArgs } = await import("../src/config.mjs");
  const { connect } = await import("../src/connect.mjs");

  async function run(name, args = [], overrides = {}, reply) {
    settings = { ...info, ...overrides };
    proxy = reply;
    output = "";
    ssh.length = requests.length = 0;
    const capture = mock.method(process.stdout, "write", (s) => { output += s; return true; });
    try {
      assert.equal(await connect(parseArgs(["connect", "me@warp-alias", "--name", name, ...args])), 0);
    } finally {
      capture.mock.restore();
      assert(!output.includes(token));
      assert(!JSON.stringify(ssh).includes(token));
      if (existsSync(piFile)) assert(!readFileSync(piFile, "utf8").includes(token));
    }
  }
  function checkRequest(url) {
    assert.deepEqual(requests.map((r) => r.url), [url]);
    const { init } = requests[0];
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, `Bearer ${token}`);
    assert(init.signal instanceof AbortSignal);
  }
  function checkToken(name) {
    assert.equal(statSync(tokenFile(name)).mode & 0o777, 0o600);
    assert.equal(readFileSync(tokenFile(name), "utf8"), token + "\n");
  }

  assert.throws(() => parseArgs(["setup", "--https-url", https]));
  assert.throws(() => parseArgs(["connect", "desk", "--https-url"]));
  const base = "https://desk.tail.ts.net";
  for (const url of ["", "http://desk.tail.ts.net/mcp", "https://desk.ts.net/mcp", "https://desk.tail.ts.net.evil/mcp",
    "https://a.b.c.ts.net/mcp", "https://127.0.0.1/mcp", "https://user:secret@desk.tail.ts.net/mcp",
    "https://@desk.tail.ts.net/mcp", "https://-desk.tail.ts.net/mcp", "https://desk.tail-.ts.net/mcp",
    `https://${"x".repeat(64)}.tail.ts.net/mcp`, "https://de%73k.tail.ts.net/mcp", "https://desk.\ttail.ts.net/mcp",
    ...["", "/mcp/", "/foo/../mcp", "/%6dcp", "\\mcp", "/mcp?", "/mcp#", "/mcp\n", ":/mcp", ":0/mcp", ":65536/mcp", ":0443/mcp"].map((s) => base + s)]) {
    await assert.rejects(run("bad", ["--https-url", url]), /--https-url must/);
    assert.equal(ssh.length + requests.length, 0);
  }
  await assert.rejects(run("bad", ["--https-url", https, "--tunnel-name", "one"]), /either/);
  assert.equal(ssh.length + requests.length, 0);
  assert(!existsSync(piFile) && !existsSync(tokenFile("bad")));

  await run("warp", ["--remote-config", "/remote/bridge config.json", "--remote-bin", "/bin/cub"]);
  assert.equal(ssh.length, 1);
  assert.equal(ssh[0].at(-2), "me@warp-alias");
  assert.match(ssh[0].at(-1), /'client-info' '--with-token' '--config' '\/remote\/bridge config.json'/);
  assert.equal(pi().warp.command, "ssh");
  assert.deepEqual(pi().warp.args.slice(0, -1), ["-T", "-o", "BatchMode=yes", "me@warp-alias"]);
  assert.match(pi().warp.args.at(-1), /'\/bin\/cub'.*'stdio' '--config' '\/remote\/bridge config.json'/);
  assert(!pi().warp.url && !pi().warp.headers && !existsSync(tokenFile("warp")));
  assert.equal(requests.length, 0);

  await run("direct", [], { host: "100.64.3.2" });
  assert.equal(pi().direct.url, "http://100.64.3.2:47800/mcp");
  checkToken("direct");
  checkRequest("http://100.64.3.2:47800/healthz");
  await run("offline", [], { host: "192.168.0.2" }, () => { throw new Error("offline"); });
  assert.match(output, /Warning: cannot reach/);
  assert.equal(pi().offline.url, "http://192.168.0.2:47800/mcp");
  await run("single", [], { tunnels: tunnels.slice(0, 1) });
  assert.equal(pi().single.url, "http://127.0.0.1:47801/mcp");
  await assert.rejects(run("ambiguous", [], { tunnels }), /--tunnel-name/);
  assert.equal(requests.length, 0);
  await run("named", ["--tunnel-name", "two"], { tunnels, host: "100.64.3.2" });
  assert.equal(pi().named.url, "http://127.0.0.1:47802/mcp");
  checkRequest("http://127.0.0.1:47802/healthz");

  const served = () => new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
  await run("serve", [`--https-url=${https}`], { tunnels }, served);
  checkRequest(https);
  checkToken("serve");
  assert.equal(pi().serve.url, https);
  assert.equal(pi().serve.headers.Authorization, "!echo Bearer $(cat ~/.config/computer-use-bridge/serve.token)");
  const before = readFileSync(piFile, "utf8");
  await run("preview", ["--https-url", `${base}/mcp`, "--print"], {}, served);
  checkRequest(`${base}/mcp`);
  checkToken("preview");
  assert(output.includes(`"url": "${base}/mcp"`) && output.includes(`claude mcp add --transport http preview ${base}/mcp`));
  assert(output.includes("$(cat ~/.config/computer-use-bridge/preview.token)"));
  assert.equal(readFileSync(piFile, "utf8"), before);

  await assert.rejects(run("failed", ["--https-url", https], { token: undefined }, served), /Missing bridge token/);
  assert.equal(requests.length, 0);
  await assert.rejects(run("failed", ["--https-url", https, "--print"], {}, () => Response.redirect(`${base}/mcp`)), /Serve/);
  assert(!output.includes("claude mcp add") && !existsSync(tokenFile("failed")));
  checkRequest(https);
  for (const reply of [() => Response.redirect("http://100.64.3.2/mcp", 307), () => new Response(null, { status: 401 }),
    () => new Response(null, { status: 405 }), () => new Response("proxy login"), () => { throw new Error(token); }]) {
    await assert.rejects(run("failed", ["--https-url", https], { host: "100.64.3.2" }, reply),
      (e) => !e.message.includes(token) && /Serve/.test(e.message));
    checkRequest(https);
    assert(!existsSync(tokenFile("failed")));
    assert.equal(readFileSync(piFile, "utf8"), before);
  }
  console.log("ok  connect routes: SSH stdio, direct HTTP, reverse tunnels, Tailscale Serve HTTPS and --print");
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  if (oldHome === undefined) delete process.env.HOME;
  else process.env.HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
}
