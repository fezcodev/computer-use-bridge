import { readFileSync } from "node:fs";

const paths = process.argv.slice(2);
if (paths.length !== 2) throw new Error("usage: node compare.mjs before/report.json after/report.json");
const [before, after] = paths.map((path) => {
  const { checks, ...versions } = JSON.parse(readFileSync(path, "utf8"));
  console.log(path, versions);
  const byLabel = new Map(checks.map((check) => [check.label, check]));
  if (!checks.length || byLabel.size !== checks.length) throw new Error(`empty or duplicate checks in ${path}`);
  return byLabel;
});
const status = (r) => !r ? "missing" : r.ok ? "pass" : "fail";
for (const label of new Set([...before.keys(), ...after.keys()])) {
  const a = before.get(label), b = after.get(label);
  const delta = a?.ms != null && b?.ms != null ? ` (${b.ms - a.ms} ms delta)` : "";
  console.log(`${status(a)} -> ${status(b)}: ${label}${delta}`);
  if (!b?.ok) process.exitCode = 1;
}
