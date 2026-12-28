// A test machine that exists only in the tests. Its window is the real one: the app's own screens and
// logic. It can be told to do one thing wrong, and the check has to notice.
import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build as testBuild, desktop, withWindow } from "../../../shared/check/pretend.mjs";
import { trySteps } from "../../../shared/check/steps.mjs";
import * as own from "../check.mjs";
import { computer, open } from "./app.mjs";

const build = { ...testBuild, app: "cherry-meter", name: "Cherry Meter", bundleId: "ai.cherrybridge.meter", older: "1.0.0", newer: "1.0.1" };

/** The time of this computer, as the app itself would ask for it. */
function now() {
  const date = new Date();
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
  const minutes = Math.abs(date.getTimezoneOffset());
  const two = (number) => String(number).padStart(2, "0");
  const sign = date.getTimezoneOffset() > 0 ? "-" : "+";
  return `${local}${sign}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}[${Intl.DateTimeFormat().resolvedOptions().timeZone}]`;
}

/**
 * What the screen reader's view of a window holds. Each system has its own way, and both are taken
 * from real machines: Windows gives a heading once, and a whole row of a list as one text without
 * spaces. A Mac gives a heading twice, and no text for a row.
 */
export function view(from, like) {
  const seen = [];
  const add = (name, value = null) => name.trim() && seen.push({ name, value });
  const text = (node) => (node.hidden || node.tagName === "OPTION" ? "" : node.nodeType === 3 ? node.textContent : [...node.childNodes].map(text).join(""));
  const walk = (node, inRow = false) => {
    if (node.hidden || node.tagName === "OPTION") return;
    if (node.nodeType === 3) return void (inRow || add(node.textContent));
    if (node.matches("input:not([type=radio], [type=checkbox]), textarea")) return void seen.push({ name: node.getAttribute("aria-label") ?? node.labels?.[0]?.textContent ?? "", value: node.value });
    if (node.matches("button, a, input")) return void add(node.getAttribute("aria-label") ?? node.textContent);
    if (node.matches("h1, h2, h3")) {
      add(node.textContent);
      if (like === "windows") return;
    }
    const row = like === "windows" && node.matches("li");
    if (row) add(text(node));
    // Inside a row only its bold parts have a text of their own.
    node.childNodes.forEach((child) => walk(child, (inRow || row) && !node.matches("strong")));
  };
  walk(from);
  return seen;
}

/** The window a moment earlier: the last 30 days are finished, and the older months aren't. */
function beforeTheOlderMonths(seen) {
  const place = (words) => seen.findIndex(({ name }) => name.startsWith(words));
  const [question, next, nothing] = ["Was it worth it in", "Next step", "Nothing to change this month."].map(place);
  if (next < 0) return seen;
  const now = seen.with(nothing < 0 ? next : nothing, { name: "Meter looks for a next step when the older months are read too.", value: null });
  return question < 0 ? now : now.toSpliced(question, next - question);
}

/**
 * `says` changes what the window says, and `closing` what happens when it closes. For the first
 * `slow` looks after each opening the older months aren't there yet. A slow machine also holds on to
 * the app's files for a moment after the app was ended.
 */
export function pretend(t, { like = "windows", slow = 0, says = (text) => text, closing = () => {} } = {}) {
  const pc = computer(t);
  Object.assign(process.env, { CHECK_HOME: pc.home, CHECK_DOWNLOADS: pc.at("downloads"), CHECK_SIZE: "0.06" });
  let app = null;
  let early = 0;
  const machine = {
    kind: "pretend", system: "Pretend", dataFolder: pc.data, settingsSay: "", leftByTheSystem: "",
    async see() {
      if (!app) return null;
      const seen = view(app.document.querySelector("dialog") ?? app.document.body, like).map((s) => ({ ...s, name: says(s.name) }));
      return seen.some(({ name }) => name === "What Meter read") && early-- > 0 ? beforeTheOlderMonths(seen) : seen;
    },
    press: async (_, name) => {
      if (!app?.has(name)) throw new Error(`nothing named “${name}” can be pressed`);
      await app.press(name);
    },
    type: (_, text, name) => app.type(name, text),
    async show(_, words) {
      assert.ok(app.text().includes(words), `Nothing says “${words}”`);
    },
    install: async () => "Installed.",
    installQuickly: async () => {},
    version: async () => "1.0.0",
    running: async () => app !== null,
    async open() {
      app = await open(t, pc, { now: now(), system: "Windows 11, build 26100" });
      early = slow;
    },
    async close() {
      await app.close();
      app = null;
      closing(pc);
    },
    async stop() {
      if (!app) return;
      await machine.close();
      if (!slow || !existsSync(pc.data)) return;
      chmodSync(pc.data, 0o500);
      setTimeout(() => chmodSync(pc.data, 0o700), 300);
    },
    async picture(file) {
      writeFileSync(path.join(pc.at(), file), app || file.startsWith("01-") ? withWindow : desktop);
      return path.join(pc.at(), file);
    },
    async emailApp(send) {
      await send();
      assert.match((await app.opened()).at(-1), /^mailto:info@cherrybridge\.ai\?subject=Problem%20report/);
      return "";
    },
    everything: async () => ({}),
    ownSteps: () => [],
  };
  return machine;
}

const server = { offer() {}, breakOff() {} };
export const run = async (machine, only) => {
  const { steps, planned } = await trySteps(machine, build, server, own, { only, log() {} });
  return { planned, failed: steps.filter((step) => !step.passed).map((step) => `${step.name}: ${step.says}`), names: steps.map((step) => step.name) };
};
export const OWN = [
  "find the AI tools, and read nothing yet",
  "ask what the person pays",
  "split the payment across the projects",
  "count both tools and show their days",
  "show all copies of one project as one",
  "say “no price yet” for a new model",
  "ask once a month if it was worth it",
  "suggest one next step",
  "keep past months when the tools delete their files",
  "save a spreadsheet",
  "prepare an email about a problem",
  "show a large history in under two minutes",
  "go back to a small history",
];
