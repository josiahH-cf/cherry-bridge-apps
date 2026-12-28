// The steps for the test machines, tried here before a real machine does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OWN, pretend, run } from "./pretend.mjs";
import { beside } from "./steps.mjs";

test("it finds the amount beside a project, however the system reads the window", () => {
  const seen = (...names) => names.map((name) => ({ name, value: null }));
  const windows = seen("Your projects", "Website (in ada)$170 estimate", "Website (in ada)", "Website$80Worth it (November)", "Website", "Shopno price yet", "Shop", "Quotes$1,040", "Quotes");
  const mac = seen("Your projects", "Your projects", "Website (in ada)", "$170 estimate", "Website", "$80", "Worth it (November)", "Shop", "no price yet", "Quotes", "$1,040");
  for (const view of [windows, mac]) {
    const found = ["Website (in ada)", "Website", "Shop", "Quotes", "Notes"].map((project) => beside(view, project));
    assert.deepEqual(found, ["$170 estimate", "$80", undefined, "$1,040", undefined]);
  }
  assert.equal(beside(seen("Website", "$80"), "Website"), undefined);
  assert.equal(beside(null, "Website"), undefined);
});

for (const like of ["windows", "mac"]) test(`the app passes every step of its own, and then what every app has to do with its data, with a window read like on ${like}`, async (t) => {
  process.env.CHECK_PATIENCE = "0.5";
  const { failed, names } = await run(pretend(t, { like, slow: 3 }), ["install", "open", ...OWN, "read the usage"]);
  assert.deepEqual(failed, []);
  assert.deepEqual(names, ["install", "open", ...OWN, "read the usage"]);
});
