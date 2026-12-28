// Every screen in a real browser: by keyboard alone, with text at twice the size, in light and dark.
//
// It needs a Chrome or Chromium: the one in CHROME, or one that is there already. Without any it is
// skipped, unless NEEDS_BROWSER=1 says that skipping is no answer. PICTURES=<folder> keeps pictures.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { readJson, root } from "../../../shared/build/lib.mjs";
import { computer, logic, pages } from "./app.mjs";
import { History, worth } from "./made-up.mjs";

function browserHere() {
  const cache = path.join(homedir(), ".cache/ms-playwright");
  const cached = (existsSync(cache) ? readdirSync(cache) : [])
    .filter((name) => name.startsWith("chromium_headless_shell-"))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .flatMap((name) => readdirSync(path.join(cache, name)).map((inside) => path.join(cache, name, inside, "chrome-headless-shell")));
  const places = [process.env.CHROME, ...cached.reverse(), "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return places.find((place) => place && existsSync(place));
}
const executablePath = browserHere();
const skip = !executablePath && process.env.NEEDS_BROWSER !== "1" && "There is no Chrome or Chromium on this computer.";

let browser;
let server;
before(async () => {
  if (skip) return;
  browser = await chromium.launch({ executablePath });
  const folder = await pages();
  const { csp } = readJson(path.join(root, "apps/meter/tauri.conf.json")).app.security;
  const kinds = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
  server = createServer((request, answer) => {
    const file = path.join(folder, request.url === "/" ? "index.html" : path.basename(request.url));
    if (!existsSync(file)) return answer.writeHead(404).end();
    // The same rules as in the app, so what they forbid is missing here too.
    answer.writeHead(200, { "content-type": kinds[path.extname(file)], "content-security-policy": csp });
    answer.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});
after(async () => {
  await browser?.close();
  server?.close();
});

const NOW = "2027-01-05T09:00:00-06:00[America/Chicago]";

/** A computer on which every part of the main screen has something to say. */
function full(t) {
  const pc = computer(t);
  const opus = (dollars) => worth(dollars, "claude-opus-5-5");
  const history = new History(pc.home);
  for (const [name, dollars] of [["Website for the spring campaign with a very long name", 90], ["Quotes", 40], ["Shop", 12], ["Notes", 7]]) {
    history.claude({ folder: `/work/${name}`, at: "2026-12-12T15:00:00Z", session: name, output: opus(dollars) });
  }
  history
    .claude({ folder: "/work/Notes", at: "2026-12-13T15:00:00Z", session: "n", model: "claude-new-9", output: 9000 })
    .codex({ folder: "/work/Quotes", at: "2026-12-13T15:00:00Z", output: worth(30, "gpt-6.2-sol") })
    .strange({ folder: "/work/Quotes", at: "2026-12-13T15:00:00Z", session: "strange" })
    .write();
  return pc;
}

async function openPage(t, { dark = false, width = 820, height = 760, large = false } = {}) {
  const pc = full(t);
  const app = logic(t, pc, { now: NOW });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light" });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on("pageerror", (problem) => problems.push(problem.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await page.exposeFunction("tell", async (command, given) => {
    if (command === "about") return { answer: { name: "Cherry Meter", version: "1.0.0", copy: "windows" } };
    return command === "meter" ? app.send(given.ask) : { answer: null };
  });
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, given) => {
        const { answer, problem } = await window.tell(command, given);
        if (problem) throw problem;
        return answer;
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  if (large) await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  return { page, app, problems };
}

/** Go to something with the Tab key only, like a person without a mouse. */
async function tabTo(page, selector, most = 80) {
  for (let step = 0; step < most; step++) {
    if (await page.evaluate((selector) => document.activeElement?.matches(selector), selector)) {
      const seen = await page.evaluate(() => {
        const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement);
        const box = document.activeElement.getBoundingClientRect();
        return { outline: outlineStyle !== "none" && parseFloat(outlineWidth) >= 1, inside: box.bottom > 0 && box.top < innerHeight };
      });
      assert.ok(seen.outline, `Nobody sees that ${selector} has the keyboard`);
      assert.ok(seen.inside, `${selector} has the keyboard outside of the window`);
      return;
    }
    await page.keyboard.press("Tab");
  }
  assert.fail(`The Tab key never reaches ${selector}`);
}
/** `key` is what a person presses there, or `null` for a field that they type into. */
async function pressKey(page, selector, key = "Enter") {
  await page.locator(selector).first().waitFor();
  await tabTo(page, selector);
  if (key) await page.keyboard.press(key);
}

test("the whole way works with the keyboard alone", { skip }, async (t) => {
  const { page, app, problems } = await openPage(t);
  const says = (words) => page.getByText(words).first().waitFor({ timeout: 10_000 });
  await pressKey(page, "#find");
  await pressKey(page, "#read");
  await pressKey(page, "#pay-claude", null);
  await page.keyboard.type("100");
  await pressKey(page, "#pay-codex", null);
  await page.keyboard.type("20");
  await page.keyboard.press("Enter");
  await says("Together $120");
  await pressKey(page, "#estimates");
  await says("estimate at list prices for everything that has a price");
  const first = await page.locator("#monthly input[type=radio]").first().getAttribute("name");
  for (const name of await page.locator("#monthly fieldset").evaluateAll((all) => all.map((one) => one.querySelector("input").name))) {
    await pressKey(page, `[name="${name}"]`, name === first ? "Space" : "ArrowRight");
  }
  await pressKey(page, "#save-answers");
  await says("Saved.");
  await pressKey(page, "#guide");
  await pressKey(page, "#help");
  assert.equal((await app.opened()).length, 2);
  await pressKey(page, "#not-now");
  await says("Set aside until February 4.");
  await pressKey(page, "#projects li:nth-child(2) button");
  await pressKey(page, "#name", null);
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Offers");
  await page.keyboard.press("Enter");
  await says("Offers");
  await pressKey(page, "#time", null);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await says("What did you pay in December?");
  await pressKey(page, "#save");
  await says("Saved in your Downloads folder");
  await pressKey(page, "#report");
  await says("This is the whole email");
  await pressKey(page, "#letter", null);
  await page.keyboard.type("Hello. ");
  await pressKey(page, "#email");
  assert.match((await app.opened()).at(-1), /^mailto:.*Hello/);
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });
  await pressKey(page, "header button");
  await says("Remove this app");
  assert.deepEqual(problems, []);
});

/** What a person with weak eyes would miss: cut text, text over text, and colors too close together. */
const look = () => {
  const problems = [];
  const channel = (value) => ((value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const parse = (color) => {
    const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
    return { light: 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b), a };
  };
  const behind = (element) => {
    for (let one = element; one; one = one.parentElement) {
      const color = parse(getComputedStyle(one).backgroundColor);
      if (color.a === 1) return color.light;
    }
    return parse(getComputedStyle(document.documentElement).backgroundColor).light;
  };
  const top = document.querySelector("dialog") ?? document.body;
  if (document.documentElement.scrollWidth > innerWidth) problems.push(`The page is ${document.documentElement.scrollWidth - innerWidth} wider than the window`);
  for (const element of top.querySelectorAll("*")) {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height || element.closest("option") || element.tagName === "PROGRESS") continue;
    const own = [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent.trim()).join(" ").trim();
    const field = element.matches("input:not([type=radio], [type=checkbox]), select, textarea");
    if (!own && !field) continue;
    const name = `${element.tagName.toLowerCase()} “${(own || element.id).slice(0, 40)}”`;
    if (box.left < -1 || box.right > innerWidth + 1) problems.push(`${name} stands outside of the window`);
    if (!field && element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).display !== "inline") problems.push(`${name} is cut`);
    const style = getComputedStyle(element);
    if (element.disabled) continue;
    const [one, other] = [parse(style.color).light, behind(element)].sort((a, b) => b - a);
    const contrast = (one + 0.05) / (other + 0.05);
    const size = parseFloat(style.fontSize);
    const least = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    if (contrast < least) problems.push(`${name} has a contrast of ${contrast.toFixed(1)}, and ${least} is needed`);
  }
  return problems;
};

for (const [name, options] of [
  ["light", {}],
  ["dark", { dark: true }],
  ["text at 200% in light", { large: true }],
  ["text at 200% in dark", { large: true, dark: true }],
  ["zoomed to 200%", { width: 410, height: 380 }],
  ["the smallest window with text at 200%", { width: 420, height: 480, large: true }],
]) {
  test(`every screen can be read: ${name}`, { skip }, async (t) => {
    const { page, problems } = await openPage(t, options);
    const keep = process.env.PICTURES;
    if (keep) mkdirSync(keep, { recursive: true });
    const check = async (screen) => {
      if (keep) {
        await page.screenshot({ path: path.join(keep, `${name} - ${screen}.png`.replaceAll(/[^\w.-]+/g, "-")) });
      }
      assert.deepEqual(await page.evaluate(look), [], `${screen}, ${name}`);
    };
    const press = (selector) => page.locator(selector).first().click();
    await page.locator("#find").waitFor();
    await check("start");
    await press("#find");
    await page.locator("#read").waitFor();
    await check("found");
    await press("#read");
    await page.locator("#monthly").waitFor();
    await check("without a payment");
    await page.fill("#pay-claude", "99.50");
    await page.fill("#pay-codex", "20");
    await press("#save-payment");
    await press("#estimates");
    await page.getByText("estimate at list prices for everything that has a price").waitFor();
    await check("everything");
    for (const radio of await page.locator("#monthly input[value=not-worth-it]").all()) await radio.check();
    await press("#save-answers");
    await page.locator("#guide").waitFor();
    await page.locator("#advice").scrollIntoViewIfNeeded();
    await check("next step");
    await page.locator("#sources").scrollIntoViewIfNeeded();
    await check("the end");
    await press("#projects li button");
    await page.locator("dialog").waitFor();
    await check("project");
    await press("#close");
    await press("#report");
    await page.locator("#letter").waitFor();
    await check("report");
    await press("#close");
    await page.selectOption("#time", "2026-12");
    await page.getByText("What did you pay in December?").waitFor();
    await check("a month");
    await press("header button");
    await check("settings");
    assert.deepEqual(problems, []);
  });
}
