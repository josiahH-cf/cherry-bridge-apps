// Opens the real screens on the real logic, on a computer that exists only for a test.
//
// The logic runs in a program of its own (`core/examples/window.rs`), and the screens are the ones
// that the app carries. Only the frame around them is missing.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { root } from "../../../shared/build/lib.mjs";
import { screens } from "../../../shared/build/screens.mjs";

export const NOW = "2026-12-27T12:00:00-06:00[America/Chicago]";
/** A day before the tests' own "now", at noon. */
export const ago = (days, now = NOW) => new Date(new Date(now.replace(/\[.*/, "")).getTime() - days * 86_400_000).toISOString();

let built;
/** Build the logic and the screens once. */
export function program() {
  if (built) return built;
  const cargo = spawnSync("cargo", ["build", "--quiet", "--locked", "-p", "meter-core", "--example", "window", "-p", "meter-reader", "--bins"], { cwd: root, encoding: "utf8" });
  assert.equal(cargo.status, 0, cargo.stderr);
  const target = path.resolve(root, process.env.CARGO_TARGET_DIR ?? "target", "debug");
  built = { window: path.join(target, "examples/window"), helper: path.join(target, "cherry-meter-helper") };
  return built;
}

let made;
export async function pages() {
  if (!made) {
    const folder = mkdtempSync(path.join(tmpdir(), "meter-screens-"));
    process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
    made = screens("cherry-meter", folder).then(() => folder);
  }
  return made;
}

/** A made-up computer with one person's folder. It goes away after the test. */
export function computer(t) {
  const place = mkdtempSync(path.join(tmpdir(), "meter-test-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const at = (...names) => path.join(place, ...names);
  for (const name of ["home", "downloads"]) mkdirSync(at(name));
  return {
    at,
    home: at("home"),
    data: at("data"),
    /** Every byte that the app has saved. */
    saved: () => readdirSync(at("data")).map((name) => readFileSync(at("data", name), "latin1")).join("\n"),
    git: (folder, ...words) => {
      const done = spawnSync("git", ["-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main", ...words], { encoding: "utf8" });
      assert.equal(done.status, 0, done.stderr);
    },
    copy: (from, to) => cpSync(from, to, { recursive: true }),
  };
}

/** Start the logic. `ask` hands it one question. */
export function logic(t, place, { now = NOW, ...more } = {}) {
  const child = spawn(program().window, [JSON.stringify({ data: place.data, home: place.home, downloads: place.at("downloads"), now, ...more })], { stdio: ["pipe", "pipe", "inherit"] });
  const waiting = [];
  createInterface({ input: child.stdout }).on("line", (line) => waiting.shift()?.(JSON.parse(line)));
  child.on("exit", () => waiting.splice(0).forEach((tell) => tell({ problem: "it ended" })));
  const send = (what) => new Promise((resolve) => (waiting.push(resolve), child.stdin.write(JSON.stringify(what) + "\n")));
  const close = () => new Promise((resolve) => (child.exitCode === null ? child.on("exit", resolve) : resolve(), child.stdin.end()));
  t.after(close);
  return {
    send,
    close,
    async ask(what) {
      const { answer, problem } = await send(what);
      if (problem) throw problem;
      return answer;
    },
    /** Everything that was opened outside of the app. */
    opened: async () => (await send({ opened: true })).answer,
  };
}

let count = 0;
export const pause = (time) => new Promise((resolve) => setTimeout(resolve, time));

/** Open the app: its screens in a small browser that only knows the page, and the real logic. */
export async function open(t, place, options = {}) {
  const app = logic(t, place, options);
  const page = new JSDOM(readFileSync(path.join(await pages(), "index.html"), "utf8").replace(/<script[^]*?<\/script>|<link rel[^>]*>/g, ""), { pretendToBeVisual: true });
  const { window } = page;
  const { document } = window;
  const dialog = window.HTMLDialogElement.prototype;
  dialog.showModal = function () {
    this.open = true;
  };
  dialog.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };
  const asked = [];
  window.__TAURI_INTERNALS__ = {
    invoke: async (command, given) => {
      asked.push(command);
      if (command === "about") return { name: "Cherry Meter", version: "1.0.0", copy: "windows" };
      if (command === "meter") return app.ask(given.ask);
      return null;
    },
  };
  Object.assign(globalThis, { window, document });
  Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
  await import(`${pathToFileURL(path.join(await pages(), "main.js"))}?${count++}`);

  const top = () => document.querySelector("dialog") ?? document.body;
  const text = (from = top()) => {
    const words = [];
    const walk = (node) => {
      if (node.hidden || node.tagName === "OPTION") return;
      if (node.nodeType === 3) words.push(node.textContent);
      node.childNodes.forEach(walk);
    };
    walk(from);
    return words.join(" ").replace(/\s+/g, " ").trim();
  };
  const until = async (what, question, most = 20_000) => {
    const end = Date.now() + most;
    for (;;) {
      const answer = await question();
      if (answer) return answer;
      if (Date.now() > end) throw new Error(`Waited for ${what}, and the screen says: ${text()}`);
      await pause(20);
    }
  };
  const says = (words) => until(`“${words}”`, () => (words instanceof RegExp ? words.test(text()) : text().includes(words)));
  const named = (name) => {
    const all = [...top().querySelectorAll("button, a, input, select, textarea")];
    const of = (element) => element.getAttribute("aria-label") ?? (element.labels?.length ? text(element.labels[0]) : element.textContent);
    return all.find((element) => of(element).trim() === name);
  };
  const find = (name) => until(`something named “${name}”`, () => named(name));
  /** Give the screens time to finish what a click started. */
  const settle = async () => {
    await pause(30);
    await app.send({ opened: true });
    await pause(30);
  };
  return {
    ...app,
    document,
    asked,
    text,
    says,
    until,
    has: (name) => Boolean(named(name)),
    async press(name) {
      const element = await find(name);
      assert.ok(!element.disabled, `“${name}” can't be pressed`);
      element.click();
      await settle();
    },
    async type(name, words) {
      const field = await find(name);
      field.value = words;
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
      await settle();
    },
    async choose(name, option) {
      const select = await find(name);
      const found = [...select.options].find((o) => o.textContent === option);
      assert.ok(found, `There is no “${option}” in: ${[...select.options].map((o) => o.textContent)}`);
      select.value = found.value;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      await settle();
    },
    /** Each project on the screen with what stands beside it. */
    projects: () => Object.fromEntries([...document.querySelectorAll("#projects li")].map((row) => [row.querySelector(".name").textContent, text(row).slice(row.querySelector(".name").textContent.length).trim()])),
    /** Go through the first screens until everything is read. */
    async read() {
      await this.press("Find my AI tools");
      await this.press("Read these");
      await this.ready();
    },
    ready: () => until("everything to be read", async () => {
      const screen = await app.ask({ ask: "screen" });
      if (screen.stage !== "ready" || screen.older) return false;
      // The window looks again a moment later than the logic is done.
      return named("Report a problem") && !/Still reading|older months are read/.test(text());
    }),
    async pay(claude, chatgpt) {
      if (!named("Claude, in dollars")) await this.press("Change what you pay");
      if (claude !== undefined) await this.type("Claude, in dollars", String(claude));
      if (chatgpt !== undefined) await this.type("ChatGPT, in dollars", String(chatgpt));
      await this.press("Save");
    },
    async close() {
      await app.close();
      window.close();
    },
  };
}
