// The real screens in a small browser that only knows the page. Tauri's side is played here.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { About } from "./shared.ts";

type Answers = Record<string, (given: any) => unknown>;

const waits = () => new Promise((resolve) => setTimeout(resolve, 20));
let page: JSDOM;

/** Opens an app's window. `answers` says what each command of the app does. */
async function open(copy: About["copy"], answers: Answers = {}, save?: () => Promise<void>) {
  page = new JSDOM("<!doctype html><body><main><p>The app itself</p></main></body>");
  const { window } = page;
  const { document } = window;
  // The small browser has no real dialogs.
  window.HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  const asked: [string, any][] = [];
  Object.assign(globalThis, { window, document });
  Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, given: unknown) => {
        asked.push([command, given]);
        if (command === "about") return { name: "Cherry Test", version: "0.1.0", copy };
        if (answers[command]) return answers[command](given);
        return null;
      },
    },
  });
  const { start } = await import("./shared.ts");
  await start({ save, beforeRemoval: "Print it first." });
  await waits();
  const shown = () => {
    const from = document.querySelector("dialog") ?? document.body;
    const texts: string[] = [];
    const walk = (node: Node) => {
      if ((node as HTMLElement).hidden) return;
      if (node.nodeType === 3) texts.push(node.textContent!);
      node.childNodes.forEach(walk);
    };
    walk(from);
    return texts.join(" ").replace(/\s+/g, " ");
  };
  const press = async (name: string) => {
    const from = document.querySelector("dialog") ?? document.body;
    const button = [...from.querySelectorAll("button")].find((b) => b.textContent === name && !b.disabled);
    assert.ok(button, `There is no button “${name}” in: ${shown()}`);
    button.click();
    await waits();
  };
  return { shown, press, commands: () => asked.map(([command]) => command), asked };
}

const refuse = (problem: string) => () => {
  throw problem;
};
const offer = () => ({ version: "0.1.1", new: "Your note stays as it is." });

afterEach(() => page.window.close());

test("asks before it updates, and says what is new", async () => {
  let saved = 0;
  const app = await open("windows", { find_update: offer }, async () => void saved++);
  assert.match(app.shown(), /Cherry Test 0\.1\.1 is ready .*Your note stays as it is\. .*Do you want to update now\?/);
  assert.ok(!app.commands().includes("install_update"), "It didn't wait for the answer");
  await app.press("Update");
  assert.ok(app.commands().includes("install_update"));
  assert.equal(saved, 1, "What was typed has to be saved first");
});

test("“Not now” installs nothing", async () => {
  const app = await open("mac", { find_update: offer });
  await app.press("Not now");
  assert.ok(!app.commands().includes("install_update"));
  assert.match(app.shown(), /The app itself/);
});

test("says when an update was changed on the way", async () => {
  const words = /This update didn't check out, so nothing was changed\./;
  const found = await open("windows", { find_update: refuse("not-genuine") });
  assert.match(found.shown(), words);
  const loaded = await open("windows", { find_update: offer, install_update: refuse("not-genuine") });
  await loaded.press("Update");
  assert.match(loaded.shown(), words);
  assert.match(loaded.shown(), /The app itself/, "The app has to stay open");
});

test("a lost connection is told only to someone who asked", async () => {
  const app = await open("windows", { find_update: refuse("no-answer") });
  assert.doesNotMatch(app.shown(), /no answer/);
  await app.press("Check for updates");
  assert.match(app.shown(), /There was no answer/);
});

test("the settings ask whether to keep or delete the data", async () => {
  for (const [button, keepData] of [["Remove and keep my data", true], ["Remove and delete my data", false]] as const) {
    const app = await open("windows");
    await app.press("Settings");
    await app.press("Remove Cherry Test");
    assert.ok(!app.commands().includes("remove_app"), "It didn't wait for the answer");
    await app.press(button);
    assert.deepEqual(app.asked.at(-1), ["remove_app", { keepData }]);
  }
  const app = await open("mac");
  await app.press("Settings");
  await app.press("Remove Cherry Test");
  await app.press("Cancel");
  assert.ok(!app.commands().includes("remove_app"));
});

test("the settings say what happens to the data without that question", async () => {
  const says = async (copy: About["copy"]) => {
    const app = await open(copy);
    await app.press("Settings");
    return app;
  };
  assert.match((await says("mac")).shown(), /in the Trash instead, it doesn't ask\. Your saved data stays on this Mac\./);
  assert.match((await says("windows")).shown(), /Windows asks the same/);
  const store = await says("store");
  assert.match(store.shown(), /When you remove it, Windows deletes your saved data too\. Print it first\./);
  await assert.rejects(store.press("Remove Cherry Test"), /There is no button/);
});

test("a Store copy never looks for updates itself", async () => {
  const app = await open("store", { find_update: offer });
  assert.ok(!app.commands().includes("find_update"));
  assert.match(app.shown(), /The Microsoft Store updates this copy\./);
  await assert.rejects(app.press("Check for updates"), /There is no button/);
});

test("a Mac's disk image says where the app belongs", async () => {
  const app = await open("mac-not-installed", { find_update: offer });
  assert.match(app.shown(), /Drag Cherry Test to your Applications folder first/);
  assert.ok(!app.commands().includes("find_update"));
});
