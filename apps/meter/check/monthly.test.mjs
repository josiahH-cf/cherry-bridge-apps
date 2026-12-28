// The monthly question, the next step, and the way to our help.
import assert from "node:assert/strict";
import { test } from "node:test";
import { computer, open } from "./app.mjs";
import { History, worth } from "./made-up.mjs";

const JANUARY = "2027-01-05T09:00:00-06:00[America/Chicago]";
const opus = (dollars) => worth(dollars, "claude-opus-5-5");

/** December with four projects from $90 down to $4, and one that is just large enough. */
function december(home) {
  const history = new History(home);
  for (const [name, dollars, day] of [["Website", 90, "08"], ["Quotes", 40, "10"], ["Shop", 12, "20"], ["Notes", 7, "21"], ["Tiny", 4, "22"]]) {
    history.claude({ folder: `/work/${name}`, at: `2026-12-${day}T15:00:00Z`, session: name, output: opus(dollars) });
  }
  return history;
}
const asked = (app) => [...app.document.querySelectorAll("#monthly legend")].map((legend) => legend.textContent);

test("O8 once a month it asks about the three costliest projects, and the answer stays beside the cost", async (t) => {
  const pc = computer(t);
  december(pc.home).write();
  let app = await open(t, pc, { now: JANUARY });
  await app.read();
  await app.says("Was it worth it in December?");
  assert.deepEqual(asked(app), ["Website: $90 estimate", "Quotes: $40 estimate", "Shop: $12 estimate"]);
  await app.press("Save my answers");
  await app.says("Choose an answer first, or skip this month.");
  await app.press("Website: Worth it");
  await app.type("Why? (Website)", "It brought two customers");
  await app.press("Quotes: Not worth it");
  await app.press("Save my answers");
  await app.says("Saved. 1 project without an answer.");
  assert.equal(asked(app).length, 3);
  await app.press("Shop: Too early");
  await app.press("Save my answers");
  assert.deepEqual(asked(app), []);
  assert.match(app.projects().Website, /^\$90 estimate Worth it \(December\) · “It brought two customers”$/);
  assert.match(app.projects().Quotes, /Not worth it \(December\)/);
  assert.match(app.projects().Shop, /Too early \(December\)/);

  // Not a second time in this month, and the answers stay.
  await app.close();
  new History(pc.home).claude({ folder: "/work/Shop", at: "2027-01-10T15:00:00Z", session: "january", output: opus(1) }).write();
  app = await open(t, pc, { now: "2027-01-28T09:00:00-06:00[America/Chicago]" });
  await app.ready();
  assert.deepEqual(asked(app), []);
  assert.match(app.projects().Shop, /Too early \(December\)/);
  // They also stand beside the cost of their own month, and can be changed there.
  await app.choose("Show", "December 2026");
  assert.match(app.projects().Quotes, /^\$40 estimate Not worth it \(December\)$/);
  await app.press("Quotes");
  await app.press("Quotes: Worth it");
  await app.press("Save the answer");
  assert.match(app.projects().Quotes, /^\$40 estimate Worth it \(December\)$/);

  // The next month brings the next question, only about projects with a real cost.
  await app.close();
  new History(pc.home).claude({ folder: "/work/Shop", at: "2027-01-20T15:00:00Z", session: "new", output: opus(6) })
    .claude({ folder: "/work/Tiny", at: "2027-01-20T15:00:00Z", session: "new2", output: opus(4.9) }).write();
  app = await open(t, pc, { now: "2027-02-01T00:30:00-06:00[America/Chicago]" });
  await app.ready();
  await app.says("Was it worth it in January?");
  assert.deepEqual(asked(app), ["Shop: $7 estimate"]);
});

test("O8 “Skip this month” ends it for that month", async (t) => {
  const pc = computer(t);
  december(pc.home).write();
  let app = await open(t, pc, { now: JANUARY });
  await app.read();
  await app.press("Skip this month");
  assert.deepEqual(asked(app), []);
  await app.close();
  app = await open(t, pc, { now: "2027-01-31T23:00:00-06:00[America/Chicago]" });
  await app.ready();
  assert.deepEqual(asked(app), []);
});

test("O8 it uses the split payment when there is one, and leaves hidden projects alone", async (t) => {
  const pc = computer(t);
  december(pc.home).write();
  const app = await open(t, pc, { now: JANUARY });
  await app.read();
  await app.choose("Show", "December 2026");
  await app.press("Website");
  await app.press("Hide this project");
  await app.type("Claude, in dollars", "15.30");
  await app.press("Save");
  // The projects were chosen when the question first came. The amounts follow the payment.
  assert.deepEqual(asked(app), ["Quotes: $4", "Shop: $1"]);
});

test("O8 a month that was only seen from late on brings the question too, and says since when", async (t) => {
  const pc = computer(t);
  const history = new History(pc.home);
  for (const [name, dollars] of [["Website", 90], ["Quotes", 50], ["Shop", 12], ["Notes", 7]]) {
    history.claude({ folder: `/work/${name}`, at: "2026-11-19T15:00:00Z", session: name, output: opus(dollars) });
  }
  history.write();
  const app = await open(t, pc, { now: "2026-12-10T09:00:00-06:00[America/Chicago]" });
  await app.read();
  const three = ["Website: $90 estimate", "Quotes: $50 estimate", "Shop: $12 estimate"];
  assert.deepEqual(asked(app), three);
  await app.says("Meter has seen November only from November 19 on.");
  await app.choose("Show", "November 2026");
  assert.deepEqual(asked(app), three);
});

const NOTHING = "Next step Nothing to change this month.";
const DAY = 86_400_000;
const NOW = "2026-12-27T12:00:00-06:00[America/Chicago]";
const before = (days) => new Date(Date.parse("2026-12-27T18:00:00Z") - days * DAY).toISOString();
const guide = (name) => `https://cherrybridge.ai/resources/${name}`;

test("O9 and O13 a costly project that wasn't worth it: the numbers, the guide, our help, and “Not now”", async (t) => {
  const pc = computer(t);
  december(pc.home).write();
  let app = await open(t, pc, { now: JANUARY });
  await app.read();
  await app.says(NOTHING);
  assert.ok(!app.has("Get help with this"), "The link stands there without a suggestion");
  await app.press("Quotes: Not worth it");
  await app.press("Save my answers");
  await app.says("Decide how “Quotes” goes on. In December it cost $40 at list prices (estimate). You said that it wasn't worth it.");
  assert.equal(app.document.querySelectorAll("#advice .step").length, 1);
  await app.press("Read the short guide");
  await app.press("Get help with this");
  assert.deepEqual(await app.opened(), [guide("when-an-ai-project-costs-too-much"), "https://cherrybridge.ai/services/ai-integration"]);
  await app.press("Not now");
  await app.says("Set aside until February 4.");
  for (const [now, words] of [["2027-01-31", NOTHING], ["2027-01-06", NOTHING]]) {
    await app.close();
    app = await open(t, pc, { now: `${now}T09:00:00-06:00[America/Chicago]` });
    await app.ready();
    await app.says(words);
  }
});

test("O9 a suggestion that was set aside comes back after 30 days, and the next rule comes before", async (t) => {
  const pc = computer(t);
  // Both rules fit: hardly used, and small jobs with an expensive model.
  const history = new History(pc.home).claude({ folder: "/work/Website", at: "2026-10-20T12:00:00Z", session: "old", output: 10 });
  for (let day = 0; day < 60; day++) history.claude({ folder: "/work/Website", at: new Date(Date.parse("2026-12-01T12:00:00Z") + day * DAY).toISOString(), session: `s${day}`, output: 1000 });
  history.write();
  let app = await open(t, pc, { now: NOW });
  await app.read();
  await app.pay(100, 0);
  await app.says("See if a smaller plan for Claude is enough.");
  await app.press("Not now");
  await app.says("Set aside until January 26.");
  const at = async (day, words) => {
    await app.close();
    app = await open(t, pc, { now: `${day}T12:00:00-06:00[America/Chicago]` });
    await app.ready();
    await app.says(words);
  };
  await at("2026-12-28", "Try Claude Sonnet 5.6 for small jobs.");
  await at("2027-01-25", "Try Claude Sonnet 5.6 for small jobs.");
  await at("2027-01-26", "See if a smaller plan for Claude is enough.");
});

test("O9 a project outside of the costliest three brings no suggestion", async (t) => {
  const pc = computer(t);
  december(pc.home).write();
  const app = await open(t, pc, { now: JANUARY });
  await app.read();
  const notes = (await app.ask({ ask: "screen", month: "2026-12" })).view.projects.find((project) => project.name === "Notes");
  await app.ask({ ask: "judge", project: notes.id, month: "2026-12", answer: "not-worth-it", reason: "" });
  await app.press("Skip this month");
  await app.says(NOTHING);
});

/** So much of a $100 plan, with the first usage so many days ago. */
async function barelyUsed(t, { dollars, first, model }) {
  const pc = computer(t);
  const history = new History(pc.home)
    .claude({ folder: "/work/Website", at: before(first), session: "a", output: 1 })
    .claude({ folder: "/work/Website", at: before(2), session: "b", output: opus(dollars) });
  if (model) history.claude({ folder: "/work/Website", at: before(2), session: "c", model, output: 10 });
  history.write();
  const app = await open(t, pc, { now: NOW });
  await app.read();
  await app.pay(100, 0);
  return app;
}

test("O9 a subscription that is barely used", async (t) => {
  const app = await barelyUsed(t, { dollars: 24.9, first: 30 });
  await app.says("See if a smaller plan for Claude is enough. You pay $100 a month. At list prices, your last 30 days in Claude Code come to $25 (estimate). That is under a quarter of it.");
  await app.press("Read the short guide");
  assert.deepEqual(await app.opened(), [guide("is-your-ai-subscription-worth-it")]);
});

for (const [why, given] of [
  ["a quarter is enough", { dollars: 25, first: 30 }],
  ["29 days aren't 30", { dollars: 10, first: 29 }],
  ["usage without a price could be the rest", { dollars: 10, first: 30, model: "claude-new-9" }],
]) {
  test(`O9 no suggestion about a subscription when ${why}`, async (t) => {
    await (await barelyUsed(t, given)).says(NOTHING);
  });
}

/** Short conversations: so many with an expensive model, and so many with a cheap one. */
async function smallJobs(t, { expensive, cheap, output = 1999, model = "claude-opus-5-5" }) {
  const pc = computer(t);
  const history = new History(pc.home);
  for (let number = 0; number < expensive + cheap; number++) {
    history.claude({ folder: "/work/Website", at: before(number % 25), session: `s${number}`, output, model: number < expensive ? model : "claude-haiku-5-5" });
  }
  history.claude({ folder: "/work/Website", at: before(3), session: "long", output: 50_000 });
  history.write();
  const app = await open(t, pc, { now: NOW });
  await app.read();
  return app;
}

test("O9 an expensive model on small jobs", async (t) => {
  const app = await smallJobs(t, { expensive: 13, cheap: 7 });
  await app.says("Try Claude Sonnet 5.6 for small jobs. You had 20 short conversations in Claude Code in the last 30 days. 13 of them used an expensive model, mostly Claude Opus 5.5. At list prices, Claude Sonnet 5.6 costs half as much or less.");
  await app.press("Read the short guide");
  assert.deepEqual(await app.opened(), [guide("smaller-model-for-small-jobs")]);
});

for (const [why, given] of [
  ["19 are too few", { expensive: 19, cheap: 0 }],
  ["60% isn't more than 60%", { expensive: 12, cheap: 8 }],
  ["2,000 tokens aren't short", { expensive: 20, cheap: 0, output: 2000 }],
  ["no model of the same maker costs half as much", { expensive: 20, cheap: 0, model: "claude-haiku-5-5" }],
]) {
  test(`O9 no suggestion about small jobs when ${why}`, async (t) => {
    await (await smallJobs(t, given)).says(NOTHING);
  });
}
