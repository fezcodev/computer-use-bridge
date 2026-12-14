import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NAME, VERSION, run, say } from "../common.mjs";
import { configPath } from "../config.mjs";
import { MAC_LOG, stableNode } from "../service.mjs";

const sources = ["Menu.swift", "AppIdentity.swift"].map((name) => fileURLToPath(new URL(name, import.meta.url)));
const monitor = fileURLToPath(new URL("monitor.mjs", import.meta.url));

// Build only on explicit request, outside the npm install. Publish the whole bundle at once.
export async function buildApp(cache) {
  const app = join(cache, `Bridge Menu ${VERSION}.app`);
  if (existsSync(app)) return app;
  if (!(await run("/usr/bin/xcode-select", ["-p"])).ok) throw new Error("menubar requires Apple's Command Line Tools (xcode-select --install)");
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(cache, "build-"));
  const stage = join(temp, "Bridge Menu.app");
  try {
    const contents = join(stage, "Contents");
    const bin = join(contents, "MacOS", "BridgeMenu");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    writeFileSync(join(contents, "Info.plist"), `<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.hank-warren.computer-use-bridge.menu</string>
<key>CFBundleName</key><string>Bridge Menu</string>
<key>CFBundleExecutable</key><string>BridgeMenu</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${VERSION}</string>
<key>LSUIElement</key><true/>
</dict></plist>`);
    const build = await run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx14.0`, ...sources, "-o", bin], 120_000);
    if (!build.ok) throw new Error(`cannot build the menu app: ${build.stderr || build.code}`);
    // The linker's signature covers only the executable, not the app's Info.plist.
    const signed = await run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", stage]);
    if (!signed.ok) throw new Error(`cannot sign the local menu app: ${signed.stderr || signed.code}`);
    renameSync(stage, app);
    return app;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function launch(opts) {
  if (process.platform !== "darwin") throw new Error("menubar is available on macOS only");
  const file = configPath(opts.config);
  if (!existsSync(file)) throw new Error(`no config at ${file}; run "${NAME} setup"`);
  const app = await buildApp(join(homedir(), "Library/Caches", NAME));
  const result = await run("/usr/bin/open", ["-g", app, "--args", stableNode(), monitor, file, MAC_LOG]);
  if (!result.ok) throw new Error(`cannot open Bridge Menu: ${result.stderr || result.code}`);
  say("Opening Bridge Menu. Quit it from its menu to stop monitoring; the bridge keeps running.");
}
