// Publishing, launching and taking back, with made-up apps and a GitHub that lives in memory.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, test } from "node:test";
import { readApp, tauri } from "../build/lib.mjs";
import { fakeGithub } from "./fake-github.mjs";
import { LISTS, apply } from "./lists.mjs";
import { files, publish, ready } from "./release.mjs";

const folder = () => mkdtempSync(path.join(tmpdir(), "release-test-"));
const app = (id, version = "1.0.0") => ({
  id, name: `Test ${id}`, line: "Made up.", published: true, version, page: `https://cherrybridge.ai/apps/${id}`,
  new: { "1.0.0": ["First version."], "1.0.1": ["A fix."], "1.1.0": ["Something new."] },
});
let keyFile;

before(() => {
  const place = folder();
  tauri(["signer", "generate", "--ci", "-p", "test", "-w", path.join(place, "key")], { stdio: "ignore" });
  process.env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(path.join(place, "key"), "utf8").trim();
  process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "test";
  keyFile = path.join(place, "key.pub");
});

/** The whole way from finished builds to a pre-release. */
function release(hub, id, version) {
  const [from, out] = [folder(), path.join(folder(), "made")];
  const it = app(id, version);
  ready(it, version, hub, { ref: "refs/heads/main", keyFile });
  for (const [system, names] of [["windows", ["setup.exe"]], ["mac", ["universal.dmg", "universal.app.tar.gz"]]]) {
    const place = path.join(from, `built-${system}`, "files");
    mkdirSync(place, { recursive: true });
    for (const name of names) writeFileSync(path.join(place, `${id}_${version}_${name}`), `${id} ${version} ${name}`);
    writeFileSync(path.join(from, `built-${system}`, "build.json"), JSON.stringify({ update: `${id}_${version}_${names.at(-1)}`, signature: `signature of ${system}` }));
  }
  files(it, version, from, out, hub);
  publish(it, version, out, hub, "c0ffee");
}

const list = (hub) => JSON.parse(hub.release(LISTS).assets.find(({ name }) => name === "apps.json").bytes);
const names = (hub, tag = LISTS) => hub.release(tag).assets.map(({ name }) => name).sort();

test("a release is a pre-release with one installer for each system, and changes no list", () => {
  const hub = fakeGithub();
  release(hub, "one", "1.0.0");
  const made = hub.release("one-v1.0.0");
  assert.equal(made.prerelease && !made.draft, true);
  assert.equal(made.commit, "c0ffee");
  assert.deepEqual(names(hub, "one-v1.0.0"), [
    "one-update.json", "one-update.json.sig", "one_1.0.0_setup.exe", "one_1.0.0_universal.app.tar.gz", "one_1.0.0_universal.dmg",
  ]);
  assert.equal(hub.release(LISTS), null);
  const update = JSON.parse(made.assets.find(({ name }) => name === "one-update.json").bytes);
  assert.equal(update.app, "one");
  assert.equal(update.platforms["darwin-aarch64"].url, update.platforms["darwin-x86_64"].url);
  assert.match(update.platforms["windows-x86_64"].url, /one-v1\.0\.0\/one_1\.0\.0_setup\.exe$/);
});

test("refuses what can't be published", () => {
  const hub = fakeGithub();
  release(hub, "one", "1.0.1");
  const main = { ref: "refs/heads/main", keyFile };
  const refused = (it, version, more, words) => assert.throws(() => ready(it, version, hub, { ...main, ...more }), words);
  refused(app("one", "1.0.1"), "1.0.1", {}, /published already/);
  refused(app("one", "1.0.0"), "1.0.0", {}, /published already/);
  refused(app("one", "1.1.0"), "1.0.2", {}, /not 1\.0\.2/);
  refused(app("one", "1.1.0"), "1.1.0", { ref: "refs/heads/other" }, /Only main/);
  refused(app("one", "1.1.0"), "1.1.0", { keyFile: "/missing" }, /update-key\.pub is missing/);
  refused({ ...app("one", "1.2.0") }, "1.2.0", {}, /what is new/);
  refused(readApp("testapp"), "0.1.0", {}, /never published/);
  ready(app("one", "1.1.0"), "1.1.0", hub, main);
});

test("launches the newest version, and takes it back to the one before", () => {
  const hub = fakeGithub();
  release(hub, "one", "1.0.0");
  apply(app("one"), "launch", hub);
  assert.equal(list(hub).apps[0].version, "1.0.0");
  assert.deepEqual(names(hub), ["apps.json", "apps.json.sig", "one-update.json", "one-update.json.sig"]);

  release(hub, "one", "1.0.1");
  assert.equal(list(hub).apps[0].version, "1.0.0", "Publishing alone launches nothing");
  apply(app("one"), "launch", hub);
  const [entry] = list(hub).apps;
  assert.equal(entry.version, "1.0.1");
  assert.deepEqual(entry.new, ["A fix."]);
  assert.match(entry.previous, /one-v1\.0\.0$/);
  assert.match(entry.files["windows-x64"].sha256, /^[0-9a-f]{64}$/);

  apply(app("one"), "launch", hub);
  assert.deepEqual(list(hub).apps[0].earlier, ["1.0.0"], "Launching twice is the same as once");

  apply(app("one"), "take-back", hub);
  assert.equal(list(hub).apps[0].version, "1.0.0");
  const update = JSON.parse(hub.release(LISTS).assets.find(({ name }) => name === "one-update.json").bytes);
  assert.equal(update.version, "1.0.0");
});

test("taking back a first version hides the app, and its files stay", () => {
  const hub = fakeGithub();
  release(hub, "one", "1.0.0");
  apply(app("one"), "launch", hub);
  apply(app("one"), "take-back", hub);
  assert.deepEqual(list(hub).apps, []);
  assert.deepEqual(names(hub), ["apps.json", "apps.json.sig"]);
  assert.ok(hub.release("one-v1.0.0"));
  assert.throws(() => apply(app("one"), "take-back", hub), /nothing to take back/);
});

test("other apps that changed since stay as they are", () => {
  const hub = fakeGithub();
  release(hub, "one", "1.0.0");
  apply(app("one"), "launch", hub);
  release(hub, "one", "1.0.1");
  apply(app("one"), "launch", hub);
  release(hub, "two", "1.0.0");
  apply(app("two"), "launch", hub);
  const two = list(hub).apps[1];
  const file = hub.release(LISTS).assets.find(({ name }) => name === "two-update.json").bytes;

  apply(app("one"), "take-back", hub);
  assert.deepEqual(list(hub).apps.map(({ id, version }) => `${id} ${version}`), ["one 1.0.0", "two 1.0.0"]);
  assert.deepEqual(list(hub).apps[1], two);
  assert.deepEqual(hub.release(LISTS).assets.find(({ name }) => name === "two-update.json").bytes, file);
});

test("the test app is never in the public list", () => {
  const hub = fakeGithub();
  assert.throws(() => apply(readApp("testapp"), "launch", hub), /never published/);
  assert.equal(hub.releases.size, 0);
});
