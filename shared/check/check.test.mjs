// The install check and its pages, tried on a machine that exists only here.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mustShow } from "./picture.mjs";
import { build, desktop, empty, pretend, withWindow } from "./pretend.mjs";
import { MACHINES, PEOPLE, gather, picturePage, problems, resultJson, summary } from "./result.mjs";
import { trySteps } from "./steps.mjs";
import * as testapp from "../../apps/testapp/check.mjs";

const folder = () => mkdtempSync(path.join(tmpdir(), "check-test-"));

/** Shorter waiting: a pretend machine never needs a minute. */
process.env.CHECK_PATIENCE = "0.005";

async function check(wrong) {
  const { machine, server } = pretend(folder(), wrong);
  const seen = await trySteps(machine, build, server, testapp, { log() {} });
  return { ...seen, failed: seen.steps.filter((step) => !step.passed).map((step) => step.name) };
}

test("a machine where everything works passes every step, each with a picture", async () => {
  const { steps, planned, failed } = await check({});
  assert.deepEqual(failed, []);
  assert.deepEqual(steps.map((step) => step.name), planned);
  assert.ok(steps.every((step) => step.picture));
});

for (const [wrong, step] of [
  ["leavesFolder", "remove and delete the data"],
  ["losesDataWhenKept", "remove and keep the data"],
  ["updateLosesNote", "update"],
  ["acceptsChanged", "refuse an update (changed installer)"],
  ["hidesScreen", "install"],
]) {
  test(`notices a machine that is wrong: ${wrong}`, async () => {
    assert.ok((await check({ [wrong]: true })).failed.includes(step));
  });
}

test("without an installed app the rest was not tried", async () => {
  const { steps, planned } = await check({ neverInstalls: true });
  assert.deepEqual(steps.map((step) => [step.name, step.passed]), [["install", false]]);
  assert.ok(planned.length > 10);
});

test("a failed first step stays failed, and the later ones are still tried", async () => {
  const { steps, planned, failed } = await check({ cantInstall: true });
  assert.deepEqual(failed, ["install"]);
  assert.equal(steps.length, planned.length);
  assert.match(steps[1].says, /^The step before didn't .* so a command did/, "Help has to be named");
});

test("a step that this machine can't do is not tried, and the help after it is named", async () => {
  const { steps, planned, failed, leftOut } = await check({ unknownOwner: true });
  assert.deepEqual(failed, []);
  assert.deepEqual(leftOut, { "open after the permission": "Nobody knows its owner." });
  assert.deepEqual(planned.filter((name) => !steps.some((step) => step.name === name)), ["open after the permission"]);
  assert.match(steps.find((step) => step.name === "open").says, /^The step before didn't .* so a command did/);
});

test("a step that fails halfway doesn't spoil the next ones", async () => {
  assert.deepEqual((await check({ silentWhenBroken: true })).failed, ["lose the connection halfway"]);
});

test("waits for a window that needs a moment", async () => {
  assert.deepEqual((await check({ slowWindow: true })).failed, []);
});

test("an empty picture shows nothing, and a desktop shows no window", () => {
  const place = path.join(folder(), "a.png");
  const shows = (bytes, window) => () => (writeFileSync(place, bytes), mustShow(place, { window }));
  shows(withWindow, true)();
  shows(desktop, false)();
  assert.throws(shows(empty, false), /empty/);
  assert.throws(shows(desktop, true), /doesn't show the window/);
  assert.throws(shows(Buffer.from("no picture"), false), /no PNG/);
});

/** What the machines leave behind. */
function seen(change = () => {}) {
  const place = folder();
  const names = { "windows-latest": "Windows Server 2025 Datacenter, build 26100", "macos-26": "macOS 26.7, Apple chip", "macos-26-intel": "macOS 26.7, Intel chip" };
  for (const machine of Object.keys(MACHINES)) {
    const at = path.join(place, `seen-${machine}`, "testapp");
    mkdirSync(at, { recursive: true });
    writeFileSync(path.join(at, "01-install.png"), withWindow);
    writeFileSync(path.join(at, "02-store.png"), withWindow);
    const steps = [{ name: "install", passed: true, picture: "01-install.png", says: "It went well." }];
    if (machine === "windows-latest") steps.push({ name: "Store package (yes, it works)", passed: true, picture: "02-store.png", says: "Yes.", store: { works: true, reason: "It opened." } });
    const result = { app: "testapp", name: "Cherry Test", system: names[machine], steps, planned: ["install", ...(machine === "windows-latest" ? ["Store package"] : [])], leftOut: {} };
    change(machine, result, at);
    writeFileSync(path.join(at, "seen.json"), JSON.stringify(result));
  }
  return place;
}
const links = { pictures: "https://example.com/pictures", windows: "https://example.com/windows", mac: "https://example.com/mac" };
const page = (gathered) => summary({ title: "The install check", kind: "check", gathered, links });

test("the page has both files, the Store answer, the real names and what nobody tried", () => {
  const gathered = gather(seen());
  assert.equal(gathered.passed, true);
  const text = page(gathered);
  for (const words of ["Windows Server 2025 Datacenter, build 26100", "macOS 26.7, Intel chip", "Yes. It opened.", links.windows, links.mac, links.pictures, ...PEOPLE]) {
    assert.ok(text.includes(words), `“${words}” is missing`);
  }
  const pictures = picturePage({ title: "The install check", kind: "check", gathered });
  assert.equal(pictures.match(/<img /g).length, 4);
  const result = resultJson("c0ffee", gathered, []);
  assert.deepEqual(result.systems.map(({ passed }) => passed), [true, true, true]);
  assert.deepEqual(result.not_tried, PEOPLE);
  assert.equal(result.systems[0].steps[0].picture, "windows-latest-testapp/01-install.png");
});

test("two apps on one machine are one entry, and each step names its app", () => {
  const place = seen();
  for (const machine of Object.keys(MACHINES)) {
    const from = path.join(place, `seen-${machine}`, "testapp");
    const to = path.join(place, `seen-${machine}`, "cherry-meter");
    cpSync(from, to, { recursive: true });
    const other = JSON.parse(readFileSync(path.join(to, "seen.json"), "utf8"));
    if (machine === "macos-26") other.steps[0].passed = false;
    writeFileSync(path.join(to, "seen.json"), JSON.stringify({ ...other, app: "cherry-meter", name: "Cherry Meter" }));
  }
  const gathered = gather(place);
  const { systems } = resultJson("c0ffee", gathered, []);
  assert.equal(systems.length, 3);
  assert.deepEqual(systems.map(({ passed }) => passed), [true, false, true]);
  assert.deepEqual(systems[2].steps.map(({ name, picture }) => [name, picture]), [
    ["install (Cherry Meter)", "macos-26-intel-cherry-meter/01-install.png"],
    ["install (Cherry Test)", "macos-26-intel-testapp/01-install.png"],
  ]);
  assert.match(page(gathered), /Cherry Meter: Yes\. It opened\. Cherry Test: Yes\. It opened\./);
});

test("a Mac that was never tried is named, and nothing “works everywhere”", () => {
  const place = seen();
  rmSync(path.join(place, "seen-macos-26-intel"), { recursive: true });
  const gathered = gather(place);
  assert.equal(gathered.passed, false);
  const text = page(gathered);
  assert.match(text, /not everything passed/);
  assert.match(text, /## Not tried[^]*A Mac with an Intel chip/);
  assert.match(problems(gathered).join("\n"), /Not tried: A Mac with an Intel chip/);
});

test("a step without its picture, or one that never ran, counts as not tried", () => {
  const without = gather(seen((machine, result, at) => machine === "macos-26" && rmSync(path.join(at, "01-install.png"))));
  assert.equal(without.passed, false);
  assert.equal(without.systems[1].steps[0].passed, null);
  const never = gather(seen((machine, result) => machine === "macos-26" && result.planned.push("update")));
  assert.equal(never.passed, false);
  assert.match(page(never), /“update” on macOS 26\.7, Apple chip/);
});

test("the page never says that all went well when a permission didn't go through", () => {
  const gathered = gather(seen((machine, result) => {
    if (machine === "windows-latest") return;
    result.steps.push({ name: "open after the permission", passed: false, picture: "01-install.png", says: "The permission didn't go through." });
    result.planned.push("open after the permission");
  }));
  assert.equal(gathered.passed, false);
  for (const text of [page(gathered), picturePage({ title: "The install check", kind: "check", gathered })]) {
    assert.match(text, /not everything passed/);
    assert.doesNotMatch(text, /every step passed/);
    assert.match(text, /open after the permission.*failed/);
  }
  assert.match(page(gather(seen())), /every step passed on 3 test machines/);
});

test("both pages say it first when a step was left to a person", () => {
  const gathered = gather(seen((machine, result) => {
    if (machine === "windows-latest") return;
    result.planned.push("open after the permission");
    result.leftOut["open after the permission"] = "A person does this.";
  }));
  assert.equal(gathered.passed, true);
  for (const text of [page(gathered), picturePage({ title: "The install check", kind: "check", gathered })]) {
    assert.match(text, /The install check: what was tried passed on 3 test machines, but 2 steps were not tried/);
    assert.doesNotMatch(text, /every step passed/);
    assert.match(text, /“open after the permission” on macOS 26\.7, Intel chip.*A person does this\./);
  }
  assert.match(page(gathered), /\| open after the permission \| not tried \| A person does this\. \|/);
  assert.equal(resultJson("c0ffee", gathered, []).not_tried[0], "“open after the permission” on macOS 26.7, Apple chip");
});

test("the end of the log says what failed", () => {
  const gathered = gather(seen((machine, result) => {
    if (machine !== "macos-26") return;
    Object.assign(result.steps[0], { passed: false, says: "It asked for a password." });
    result.planned.push("open", "update");
  }));
  const lines = problems(gathered);
  assert.equal(lines.at(-1), "macOS 26.7, Apple chip: install: It asked for a password.");
  assert.equal(lines.length, 2);
});

test("the Store answer can also be no, with the reason", () => {
  const gathered = gather(seen((machine, result) => {
    if (machine !== "windows-latest") return;
    Object.assign(result.steps[1], { name: "Store package (no, it doesn't work)", store: { works: false, reason: "It didn't open." } });
  }));
  assert.equal(gathered.passed, true);
  assert.match(page(gathered), /No\. It didn't open\./);
});
