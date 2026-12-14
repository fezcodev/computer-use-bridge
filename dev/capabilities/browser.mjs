import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// Only a new session-owned blank tab. Never submit a form or accept a caller-supplied file.
export async function browser({ call, check, upload = false }) {
  const step = async (label, name, args, verify = () => true) => {
    const r = await call(name, args);
    if (name === "cdp" && !r.isError) {
      const response = JSON.parse(r.text);
      const error = response.error ?? response.result?.error ?? response.result?.exceptionDetails;
      if (error || response.ok === false) {
        r.isError = true;
        r.text = /not allowed/i.test(r.text) ? "Not allowed" : error?.exception?.className ?? "CDP command failed";
      }
    }
    const ok = !r.isError && verify(r.text);
    check(label, ok, r);
    return ok;
  };
  const cdp = (method, params) => step(params.type ?? method, "cdp", { method, params });
  const evaluate = (label, expression, expected) => step(label, "cdp", {
    method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true },
  }, (text) => JSON.parse(text).result?.result?.value === expected);
  if (!await step("name session", "name_session", { name: "Bridge fixture - OBU" })) return;
  try {
    if (!await step("open blank tab", "open_tab", { url: "about:blank" })) return;
    if (!await cdp("Emulation.setFocusEmulationEnabled", { enabled: true })) return;
    if (!await step("wait for blank tab", "wait_load", {})) return;
    if (!await evaluate("build local fixture", `(() => {
      if (location.href !== 'about:blank') return false;
      document.body.innerHTML = '<button style="position:fixed;top:0;left:0;width:100px;height:50px">Count</button><input>';
      const button = document.querySelector('button');
      button.onclick = () => { button.textContent += '!'; document.querySelector('input').focus(); };
      return 'fixture-ready';
    })()`, "fixture-ready")) return;
    for (const type of ["mousePressed", "mouseReleased"]) {
      if (!await cdp("Input.dispatchMouseEvent", { type, x: 25, y: 25, button: "left", clickCount: 1 })) return;
    }
    if (!await cdp("Input.insertText", { text: "bridge" })) return;
    if (!await evaluate("exactly one click and correct field value",
      `document.querySelector('button').textContent + ':' + document.querySelector('input').value`, "Count!:bridge")) return;
    if (upload) await selectFile({ call, check, cdp, evaluate });
  } finally {
    await step("finalize fixture tabs", "finalize_tabs", { keep: [] });
  }
}

async function selectFile({ call, check, cdp, evaluate }) {
  const r = await call("cdp", { method: "Runtime.evaluate", params: {
    expression: `location.href === 'about:blank' && document.body.appendChild(Object.assign(document.createElement('input'), {type:'file'}))`,
  } });
  const objectId = !r.isError && JSON.parse(r.text).result?.result?.objectId;
  check("create file input", !!objectId, r);
  if (!objectId) return;
  const dir = mkdtempSync(join(tmpdir(), "cub-upload-"));
  try {
    const file = join(dir, "fixture.txt");
    const marker = randomUUID();
    writeFileSync(file, marker, { mode: 0o600 });
    if (!await cdp("DOM.setFileInputFiles", { objectId, files: [file] })) return;
    if (!await evaluate("one file selected", `document.querySelector('input[type=file]').files.length`, 1)) return;
    if (!await evaluate("selected file size matches", `document.querySelector('input[type=file]').files[0].size`, marker.length)) return;
    await evaluate("selected file content matches", `document.querySelector('input[type=file]').files[0].text()`, marker);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
