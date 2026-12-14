import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const app = "dev.fezco.CUBReceiver";

export async function windows({ call: send, check, rpc, tools }) {
  if (!tools.some((t) => t.name === "list_windows")) return check("list_windows offered", false);
  const receiver = spawn("./CUBReceiver.app/Contents/MacOS/CUBReceiver", [], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: receiver.stdout })[Symbol.asyncIterator]();
  receiver.on("error", (err) => receiver.stdout.destroy(err));
  if ((await lines.next()).value !== "ready") throw new Error("receiver stopped during launch");
  const call = async (...args) => {
    if (receiver.exitCode !== null) throw new Error("receiver stopped");
    return send(...args);
  };
  try {
    for (const name of ["get_app_state", "query"]) {
      check(`${name} exposes window_id`, !!tools.find((t) => t.name === name)?.inputSchema.properties.window_id);
    }
    const denied = await call("list_windows", { app: "com.apple.Terminal" });
    check("list_windows respects hard deny", denied.isError && /not allowed/.test(denied.text));
    const list = await call("list_windows", { app });
    if (list.isError) return check("list receiver windows", false, list);
    const entries = JSON.parse(list.text).windows;
    const ids = [0, 1].map((i) => entries.find((w) => w.title === `Receiver ${i}`)?.window_id);
    const distinct = entries.length === 2 && ids.every(Number.isInteger) && ids[0] !== ids[1];
    check("two distinct receiver windows", distinct, list);
    if (!distinct) return;
    const state = (window_id) => call("get_app_state", { app, window_id, include_screenshot: false });
    const query = (window_id, text) => call("query", { app, window_id, text, exact: true });
    const index = (r, id) => {
      if (r.isError) return;
      const { matches, window_id } = JSON.parse(r.text);
      if (window_id === id && matches.length === 1) return matches[0].index;
    };
    for (const i of [0, 1]) {
      const r = await state(ids[i]);
      check(`observe only window ${i}`, !r.isError && r.text.includes(`Initial ${i}`) && !r.text.includes(`Initial ${1 - i}`), r);
    }
    // Both buttons have the same name. Query the opposite window from the last observation.
    const button = await query(ids[0], "Count 0");
    const b = index(button, ids[0]);
    check("query button in first window", b != null, button);
    if (b != null) {
      const click = await call("click", { app, element_index: String(b), click_method: "accessibility" });
      check("click read-back follows first window", !click.isError && click.text.includes("Count 1") && click.text.includes("Initial 0"), click);
    }
    const field = await query(ids[1], "Initial 1");
    const f = index(field, ids[1]);
    check("query field in second window", f != null, field);
    if (f != null) {
      const write = await call("set_value", { app, element_index: String(f), value: "Edited" });
      check("edit read-back follows second window", !write.isError && write.text.includes("Edited") && write.text.includes("Count 0"), write);
    }
    const stale = index(await query(ids[1], "Count 0"), ids[1]);
    await rpc("notifications/turn-ended", {}, true);
    if (stale == null) return check("turn recovery query", false);
    const expired = await call("click", { app, element_index: String(stale), click_method: "accessibility" });
    check("turn end invalidates old index", expired.isError && /expired|no longer available/.test(expired.text), expired);
    const fresh = await state(ids[1]);
    check("reobserve same window after turn end", !fresh.isError && fresh.text.includes("Edited"), fresh);
    const invalid = await state(2147483647);
    check("unknown window rejected without fallback", invalid.isError && /window/i.test(invalid.text), invalid);
  } finally {
    if (!receiver.stdin.destroyed) receiver.stdin.end();
    const line = await lines.next();
    if (line.done) throw new Error("receiver stopped before isolation checks completed");
    const result = JSON.parse(line.value);
    check("receiver: only first counter changed", result.clicks.join() === "1,0");
    check("receiver: only second field changed", result.fields.join() === "Initial 0,Edited");
    check("frontmost app stable", !result.frontChanged);
    check("pointer stationary", !result.pointerMoved);
    check("clipboard unchanged", !result.clipboardChanged);
  }
}
