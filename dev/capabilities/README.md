# Capability checks

These are opt-in modes of `dev/live-test.mjs`, separate from the Calculator and example.com smoke tests. Use a fresh stdio process and temporary config on the target, never a running service. See [the isolated install procedure](../../AGENTS.md#working-on-the-code). Put the test prefix's `bin` first on `PATH`; check the engine version in the bridge startup log. Run from a private scratch directory with `repo` set to the absolute path of the checkout on that host.

## Browser

Use a dedicated test profile with the OBU extension connected and nobody taking over. This opens and finalizes one new blank tab. It creates the controls in memory, dispatches mouse events, inserts text and verifies both effects in the DOM. It doesn't navigate to an external site.

```sh
printf '%s\n' '{"apps":{"engine":"off"},"tabs":{"engine":"open-browser-use"}}' > browser.json
node "$repo/dev/live-test.mjs" --browser-fixture --machine "$(hostname)" --os "$(uname -sr)" \
  --obu "$(open-browser-use --version)" --out browser-run -- computer-use-bridge stdio --config "$PWD/browser.json"
```

Optional `--upload-fixture` alongside `--browser-fixture` **on the browser machine** tests direct CDP file selection only. It creates a temporary marker file, checks its contents through the input, deletes the file and submits nothing. It does not test a website's chooser or grant access. A browser refusal is a failed capability, not a reason to change permissions.

## macOS windows (supervised)

Use a disposable graphical session. The two panels are designed to stay in the background, but launching a GUI app can still change focus. Leave the mouse, keyboard and clipboard idle. Don't run against a personal session without explicit permission. Quit any previous receiver first. Requires Xcode command line tools and an OCU build exposing `list_windows`.

```sh
sh "$repo/dev/capabilities/build-receiver.sh"
printf '%s\n' '{"apps":{"engine":"open-computer-use","allow":["dev.fezco.CUBReceiver"]},"tabs":{"engine":"off"},"ocuVisualCursor":false}' > receiver.json
node "$repo/dev/live-test.mjs" --windows --machine "$(hostname)" --os "$(sw_vers -productVersion)" \
  --ocu "$(open-computer-use --version)" --out mac-run -- computer-use-bridge stdio --config "$PWD/receiver.json"
```

The receiver checks the two fields and counters independently of engine read-back. It exits on observed activation or frontmost app change and has a 90-second lifetime limit. Focus and pointer are sampled, not continuously traced. Clipboard checks use the change counter, never clipboard contents. A user action can also fail isolation checks. This does not test Spaces, virtual displays or lock/unlock.

## Reports

Use a new `--out` directory for each run. Version labels (`--machine`, `--os`, `--ocu`, `--obu`, `--browser`) are operator-supplied; the bridge version comes from initialization. Compare like-for-like runs with `node "$repo/dev/capabilities/compare.mjs" before/report.json after/report.json`. Missing or failed checks in the second run produce a nonzero exit. Reports omit tool payloads; keep output directories private because the live test also saves any returned screenshots.
