import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = (name) =>
  readFileSync(new URL("../" + name, import.meta.url), "utf8");
const json = (name) => JSON.parse(read(name));
const lock = json("package-lock.json");
const version = json("package.json").version;
assert.match(version, /^\d+\.\d+\.\d+$/);
for (const other of [
  lock.version,
  lock.packages[""].version,
  json("src-tauri/tauri.conf.json").version,
  read("src-tauri/Cargo.toml").match(/^version = "([^"]+)"/m)?.[1],
  read("src-tauri/Cargo.lock").match(
    /name = "paneline"\r?\nversion = "([^"]+)"/,
  )?.[1],
])
  assert.equal(other, version, "Release version mismatch");
if (process.env.GITHUB_REF_TYPE === "tag")
  assert.equal(process.env.GITHUB_REF_NAME, "v" + version, "Tag mismatch");
console.log(version);
