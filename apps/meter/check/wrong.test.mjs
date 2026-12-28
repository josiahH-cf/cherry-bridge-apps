// The check has to notice an app that does one thing wrong.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { OWN, pretend, run } from "./pretend.mjs";

const replace = (from, to) => ({ says: (text) => text.replace(from, to) });
const lose = { closing: (pc) => rmSync(pc.data, { recursive: true, force: true }) };
for (const [what, wrong, step, why] of [
  ["reads before the person agrees", replace(/^Read these$/, "Read these 1 project: Website"), 0, /before “Read these”/],
  ["calls an estimate a payment", replace(" estimate", ""), 1, /160 estimate/],
  ["splits wrongly", replace("$80", "$81"), 2, /Website/],
  ["forgets the payment", lose, 2, /finished view/],
  ["counts an answer twice", replace("$170", "$340"), 3, /170 estimate/],
  ["shows another first day", replace(/ to /, " until "), 3, /to .* in the window/],
  ["shows a copy as a project of its own", replace("$50 estimate", "$40 estimate"), 4, /don't stand together/],
  ["guesses a price", replace("$10 estimate", "$22 estimate"), 5, /10 estimate/],
  ["asks about the wrong month", replace(/^Was it worth it in .*/, "Was it worth it in May?"), 6, /Was it worth it in .* in the window/],
  ["loses past months", lose, 8, /finished view/],
  ["puts a project into the email", { says: (text) => text }, 10, /The email holds “Website”/],
  ["never finishes", replace("What Meter read", "Still reading"), 11, /finished view/],
]) {
  test(`the check notices an app that ${what}`, async (t) => {
    process.env.CHECK_PATIENCE = step === 11 ? "0.03" : "0.05";
    const machine = pretend(t, wrong);
    if (step === 10) {
      const { see } = machine;
      machine.see = async () => (await see())?.map((s) => (s.value?.includes("App: ") ? { ...s, value: `${s.value} Website` } : s));
    }
    await machine.open();
    const { failed } = await run(machine, [OWN[step]]);
    assert.equal(failed.length, 1);
    assert.match(failed[0], why);
    await machine.stop();
  });
}
