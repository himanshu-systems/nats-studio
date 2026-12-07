// `tauri build` refuses to run when a Tauri Rust crate and its npm package
// are on different major.minor versions, but nothing else in CI runs it, so a
// one-sided Dependabot bump only fails at release time. Check it on every PR.
import { readFileSync } from "node:fs";

const lock = readFileSync(new URL("../Cargo.lock", import.meta.url), "utf8");
const crateVersion = (name) =>
  lock.match(new RegExp(`\\[\\[package\\]\\]\\nname = "${name}"\\nversion = "([^"]+)"`))?.[1];
// Read the installed package.json directly: some plugins don't export it.
const npmVersion = (name) =>
  JSON.parse(readFileSync(new URL(`../apps/desktop/node_modules/${name}/package.json`, import.meta.url), "utf8")).version;
const mm = (v) => v?.split(".").slice(0, 2).join(".");

const pairs = [
  ["tauri", "@tauri-apps/api"],
  ["tauri-plugin-dialog", "@tauri-apps/plugin-dialog"],
  ["tauri-plugin-process", "@tauri-apps/plugin-process"],
  ["tauri-plugin-updater", "@tauri-apps/plugin-updater"],
];
let bad = 0;
for (const [crate, pkg] of pairs) {
  const r = crateVersion(crate);
  const n = npmVersion(pkg);
  const ok = r && mm(r) === mm(n);
  console.log(`${ok ? "ok  " : "FAIL"} ${crate} ${r ?? "(missing)"}  <->  ${pkg} ${n}`);
  if (!ok) bad++;
}
if (bad) {
  console.error(`\n${bad} Tauri crate/npm pair(s) differ in major.minor; \`tauri build\` will refuse to release. Bump both sides together.`);
  process.exit(1);
}
