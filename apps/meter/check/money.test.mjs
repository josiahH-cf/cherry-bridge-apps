// What the person pays, the estimate, and usage without a price.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { ago, computer, open } from "./app.mjs";
import { History, workedExample, worth } from "./made-up.mjs";

const places = { website: "/work/Website", quotes: "/work/Quotes" };

test("O4 the example: $100 and $20 become Website $80 and Quotes $40, together $120", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { ...places, at: ago(3) }).write();
  const app = await open(t, pc);
  await app.read();
  await app.pay(100, 20);
  assert.deepEqual(app.projects(), { Website: "$80", Quotes: "$40" });
  await app.says("You pay $120 a month. Most of it went to Website.");
  await app.says("Last 30 days: November 28 to December 27");
  await app.says("Together $120");
  assert.doesNotMatch(app.text(), /\$240|\$160|estimate at list prices for/, "The estimate shows without a click");
  await app.press("Show the estimate at list prices");
  await app.says("$240 estimate at list prices");
  await app.says("Fees for web search are left out.");
  // Never "spent $240": every amount that nobody billed says so.
  for (const [amount] of app.text().matchAll(/\$(240|160|150|80|50|30|10)\b[^$]*/g)) {
    if (/^\$80 At|^\$80 Quotes/.test(amount)) continue; // the share of the payment
    assert.match(amount, /^\$\d+ estimate/, amount);
  }
  assert.doesNotMatch(app.text(), /\bspent\b|\bsaved?\b(?! as)/i);
  // It survives a restart.
  await app.close();
  const again = await open(t, pc);
  await again.ready();
  assert.deepEqual(again.projects(), { Website: "$80", Quotes: "$40" });
});

test("O4 the same answer in a second conversation counts once", async (t) => {
  const pc = computer(t);
  const output = worth(60, "claude-opus-5-5");
  new History(pc.home)
    .claude({ folder: "/work/Website", at: ago(3), session: "first", id: "same", output })
    .claude({ folder: "/work/Website", at: ago(3), session: "continued", id: "same", output })
    .write();
  const app = await open(t, pc);
  await app.read();
  assert.deepEqual(app.projects(), { Website: "$60 estimate" });
});

test("O4 the exact payment stays, and the whole dollars say that they are rounded", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { ...places, at: ago(3) }).write();
  const app = await open(t, pc);
  await app.read();
  // The nearest whole dollar of both together, and the projects add up to it.
  for (const [claude, chatgpt, whole, exact] of [["99.50", "$19.99", 119, "$119.49"], ["100.49", "20.02", 121, "$120.51"], ["0.40", "0.40", 1, "$0.80"]]) {
    await app.pay(claude, chatgpt);
    await app.says(`Together $${whole}, rounded from ${exact}`);
    await app.says(`You pay $${whole} a month.`);
    const sum = Object.values(app.projects()).reduce((sum, amount) => sum + Number(amount.match(/^\$(\d+)$/)?.[1] ?? 0), 0);
    assert.equal(sum, whole);
    await app.press("Change what you pay");
    assert.equal(app.document.querySelector("#pay-claude").value, claude);
  }
});

test("O4 a price that changed in the middle of the 30 days counts from its day on", async (t) => {
  const pc = computer(t);
  // The price of this model went up on November 22. The clock stands on December 10.
  const now = "2026-12-10T12:00:00-06:00[America/Chicago]";
  new History(pc.home)
    .codex({ folder: "/work/Before", at: "2026-11-21T12:00:00Z", session: "a", model: "gpt-5.6-sol", output: 1_000_000 })
    .codex({ folder: "/work/After", at: "2026-11-22T12:00:00Z", session: "b", model: "gpt-5.6-sol", output: 1_000_000 })
    .write();
  const app = await open(t, pc, { now });
  await app.read();
  assert.deepEqual(app.projects(), { After: "$30 estimate", Before: "$20 estimate" });
});

test("O5 without a payment it shows estimates and one question with a field for each tool", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { ...places, at: ago(3) }).write();
  const app = await open(t, pc);
  await app.read();
  assert.deepEqual(app.projects(), { Website: "$160 estimate", Quotes: "$80 estimate" });
  assert.equal(app.text().match(/What do you pay each month\?/g).length, 1);
  assert.ok(app.has("Claude, in dollars") && app.has("ChatGPT, in dollars"));
  assert.doesNotMatch(app.text(), /Together/);
  await app.press("Save");
  await app.says("Type what you pay for at least one of them.");
  // Each payment counts as it comes. An empty field says that nobody pays for the other tool.
  await app.pay(100);
  assert.deepEqual(app.projects(), { Website: "$75 and $10 estimate", Quotes: "$25 and $30 estimate" });
  await app.says("ChatGPT: You don't pay for it, so its usage stays an estimate.");
  assert.doesNotMatch(app.text(), /What do you pay each month\?/);
  await app.close();
  const again = await open(t, pc);
  await again.ready();
  assert.doesNotMatch(again.text(), /What do you pay each month\?/);
  await again.pay(undefined, 20);
  assert.deepEqual(again.projects(), { Website: "$80", Quotes: "$40" });
  assert.doesNotMatch(again.text(), /You don't pay for it|What do you pay each month\?/);
  // Nothing is the same as an empty field, and it never makes a project look free.
  await again.pay(100, 0);
  assert.deepEqual(again.projects(), { Website: "$75 and $10 estimate", Quotes: "$25 and $30 estimate" });
  await again.says("ChatGPT: You don't pay for it");
});

test("O5 something that is no amount is refused in words", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { ...places, at: ago(3) }).write();
  const app = await open(t, pc);
  await app.read();
  for (const wrong of ["twenty", "-5", "1.999", "12,34,5"]) {
    await app.type("Claude, in dollars", wrong);
    await app.press("Save");
    await app.says(`“${wrong}” is no amount.`);
  }
  assert.deepEqual(app.projects(), { Website: "$160 estimate", Quotes: "$80 estimate" });
});

test("O5 a tool without usage shows “Not used” and its payment", async (t) => {
  const pc = computer(t);
  new History(pc.home).claude({ folder: "/work/Website", at: ago(3), output: 1000 }).write();
  const app = await open(t, pc);
  await app.read();
  await app.pay(100, 20);
  assert.deepEqual(app.projects(), { Website: "$100" });
  await app.says("ChatGPT: Not used. You pay $20.");
  await app.says("Together $120");
});

test("O7 a model without a price is named, left out and never guessed", async (t) => {
  const pc = computer(t);
  new History(pc.home)
    .claude({ folder: "/work/Website", at: ago(3), session: "a", output: worth(30, "claude-opus-5-5") })
    .claude({ folder: "/work/Quotes", at: ago(3), session: "b", output: worth(10, "claude-opus-5-5") })
    .claude({ folder: "/work/Quotes", at: ago(1), session: "b", model: "claude-new-9", output: 500_000 })
    .claude({ folder: "/work/Trial", at: ago(1), session: "c", model: "claude-new-9", output: 500_000 })
    .write();
  const app = await open(t, pc);
  await app.read();
  assert.deepEqual(app.projects(), {
    Website: "$30 estimate",
    Quotes: "$10 estimate no price yet for part of this",
    Trial: "no price yet",
  });
  await app.says("No price yet: Claude New 9. That is 33% of the usage, counted in tokens. It is left out of every amount.");
  await app.pay(100, 0);
  assert.deepEqual(app.projects(), { Website: "$75", Quotes: "$25 no price yet for part of this", Trial: "no price yet" });
  assert.doesNotMatch(app.text(), /\$0/);
});

test("O7 a tool with only unknown models shows “not split yet”", async (t) => {
  const pc = computer(t);
  new History(pc.home)
    .claude({ folder: "/work/Website", at: ago(3), output: 1000 })
    .codex({ folder: "/work/Website", at: ago(3), model: "gpt-99", output: 1000 })
    .write();
  const app = await open(t, pc);
  await app.read();
  await app.pay(100, 20);
  await app.says("ChatGPT: $20, not split yet. None of its usage has a price yet.");
  await app.says("Together $120");
  assert.deepEqual(app.projects(), { Website: "$100 no price yet for part of this" });
});

test("O7 when nothing has a price, no estimate says $0", async (t) => {
  const pc = computer(t);
  new History(pc.home).claude({ folder: "/work/Trial", at: ago(1), session: "c", model: "claude-new-9", output: 500_000 }).write();
  const app = await open(t, pc);
  await app.read();
  await app.press("Show the estimate at list prices");
  await app.says("Nothing here has a price yet, so there is no estimate.");
  await app.says("That is 100% of the usage");
  assert.deepEqual(app.projects(), { Trial: "no price yet At list prices: Claude Code no price yet" });
  assert.doesNotMatch(app.text(), /\$0/);
});

test("O7 a faster speed without a price of its own has no price yet", async (t) => {
  const pc = computer(t);
  new History(pc.home)
    .claude({ folder: "/work/Fast", at: ago(3), session: "a", output: worth(10, "claude-opus-5-5"), usage: { speed: "fast" } })
    .claude({ folder: "/work/Odd", at: ago(3), session: "b", output: 1000, usage: { speed: "warp" } })
    .claude({ folder: "/work/Tier", at: ago(3), session: "c", output: 1000, usage: { service_tier: "priority" } })
    .write();
  const app = await open(t, pc);
  await app.read();
  assert.deepEqual(app.projects(), { Fast: "$20 estimate", Odd: "no price yet", Tier: "no price yet" });
});

test("O12 “Save as spreadsheet” puts a file in the Downloads folder, and never replaces one", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { ...places, at: ago(3) }).write();
  const app = await open(t, pc);
  await app.read();
  await app.press("Save as spreadsheet");
  await app.says("Saved in your Downloads folder as “Cherry Meter 2026-12-27.xlsx”.");
  await app.press("Show it");
  assert.deepEqual(await app.opened(), [pc.at("downloads/Cherry Meter 2026-12-27.xlsx")]);
  await app.press("Save as spreadsheet");
  await app.says("“Cherry Meter 2026-12-27 (2).xlsx”");
  assert.ok(existsSync(pc.at("downloads/Cherry Meter 2026-12-27.xlsx")));
});
