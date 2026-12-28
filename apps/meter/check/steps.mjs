// Cherry Meter, used like a person does, on a test machine. The history is made up.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { remove, until } from "../../../shared/check/steps.mjs";
import { History, longHistory, workedExample, worth } from "./made-up.mjs";
import { withUbuntu } from "./ubuntu.mjs";

const FIND = "Find my AI tools";
const READ = "Read these";
const SENTENCE = "Meter keeps only usage numbers, dates, models and project names. It never keeps your conversations.";
const DAY = 86_400_000;
const LONG = 1_000_000_000;
/** The first view of so much history has to be there in this time. */
const MOST_SECONDS = 120;

/** The person's folder. The tests of this check have another one. */
const home = () => process.env.CHECK_HOME ?? homedir();
const work = (...names) => path.join(home(), "meter-check", ...names);
const ago = (days) => new Date(Date.now() - days * DAY);
const opus = (dollars) => worth(dollars, "claude-opus-5-5");

const longDay = (date) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric" }).format(date);
/** A day in the month before this one, at noon. */
function lastMonth(day) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() - 1, day, 12);
}
const monthName = (date) => new Intl.DateTimeFormat("en-US", { month: "long" }).format(date);

async function forget() {
  const tools = [".claude/projects", ".codex/sessions", ".codex/archived_sessions"].map((name) => path.join(home(), name));
  for (const place of [...tools, work()]) await remove(place);
}

/** Two projects, as in the example that the founders worked out. */
export async function prepare() {
  await forget();
  workedExample(home(), { website: work("Website"), quotes: work("Quotes"), at: ago(3) }).write();
}

/**
 * What stands beside a project in the list. Windows gives the whole row as one text, such as
 * `Website$160 estimate`. On a Mac the name is a button, and the amount is the next text.
 */
export function beside(seen, project) {
  const texts = (seen ?? []).map(({ name }) => name.trim()).filter(Boolean);
  const list = texts.findLastIndex((text) => /^(Your projects|Found so far)$/.test(text));
  if (list < 0) return undefined;
  const rows = texts.slice(list + 1);
  const amount = (text) => text?.trim().match(/^\$[\d,]+(?: estimate)?/)?.[0];
  for (const [place, text] of rows.entries()) {
    if (!text.startsWith(project)) continue;
    const found = amount(text === project ? rows[place + 1] : text.slice(project.length));
    if (found) return found;
  }
}

async function start({ app }) {
  await app.press(FIND);
  await app.press(READ);
}
/** Everything is read, also the older months. The monthly question and the next step wait for those. */
const finished = ({ app }, seconds = 120) =>
  until("the finished view", async () => {
    const text = await app.text();
    return text.includes("What Meter read") && !/Still reading|older months are read/.test(text) && text;
  }, { seconds });

/** What a person leaves in this app: what it read, also when the tools' files are gone. */
export const kept = {
  step: "read the usage",
  what: "the usage that it read",
  file: "meter.db",
  async make(check) {
    await start(check);
    await finished(check);
    assert.ok(beside(await check.app.see(), "Website"), "The project Website isn't there");
  },
  there: async ({ app }) => beside(await app.see(), "Website") !== undefined,
  gone: async ({ app }) => (await app.text()).includes(FIND),
};

/** Can this copy read the tools' folders? A Store package might not. */
export async function readsHome({ app }) {
  try {
    await start({ app });
    await finished({ app });
    return beside(await app.see(), "Website") ? null : "it found no project in the home folder";
  } catch (problem) {
    return `it couldn't read the home folder: ${problem.message}`;
  }
}

/** The steps that only this app has, after it was installed and opened. */
export function steps(check) {
  const { app, machine } = check;
  let ubuntu = null; // from its own step on
  /** Like a new person on this computer, with another history. */
  const fresh = async (history) => {
    await check.stop();
    await remove(machine.dataFolder);
    await forget();
    ubuntu?.forget();
    await history?.();
    await check.open();
    await app.says(FIND);
  };
  const reopen = async () => {
    await check.close();
    await check.open();
    return finished(check);
  };
  const type = (name, text) => until(`“${text}” in the field “${name}”`, async () => (await app.type(text, name), true), { seconds: 30 });
  const sees = async (amounts) => {
    await until(JSON.stringify(amounts), async () => {
      const seen = await app.see();
      for (const [project, amount] of Object.entries(amounts)) assert.equal(beside(seen, project), amount, project);
      return true;
    }, { seconds: 30 });
  };
  const example = () => workedExample(home(), { website: work("Website"), quotes: work("Quotes"), at: ago(3) }).write();
  const git = (folder, ...words) => {
    mkdirSync(folder, { recursive: true });
    const done = spawnSync("git", ["-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...words], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr || String(done.error));
  };
  const span = (first, last) => `${longDay(first)} to ${longDay(last)}`;

  return [
    ["find the AI tools, and read nothing yet", async (picture) => {
      await fresh(example);
      await app.press(FIND);
      await app.says(SENTENCE);
      const text = await app.text();
      for (const words of ["Claude Code on", "Codex on", path.join(home(), ".claude", "projects"), path.join(home(), ".codex", "sessions")]) assert.ok(text.includes(words), `It doesn't show “${words}”`);
      assert.doesNotMatch(text, /Website|Quotes|Still reading/, "It read something before “Read these”");
      await picture();
      return `It showed both folders and said: “${SENTENCE}” Nothing was read before “${READ}”.`;
    }],

    ["ask what the person pays", async (picture) => {
      await fresh(example);
      await start(check);
      await finished(check);
      await app.says("What do you pay each month?");
      await sees({ Website: "$160 estimate", Quotes: "$80 estimate" });
      await picture();
      return "Before a payment it showed estimates, and one question with a field for each tool.";
    }],

    ["split the payment across the projects", async (picture) => {
      await fresh(example);
      await start(check);
      await finished(check);
      await type("Claude, in dollars", "100");
      await type("ChatGPT, in dollars", "20");
      await app.press("Save");
      await sees({ Website: "$80", Quotes: "$40" });
      await app.says("Together $120");
      const before = await app.text();
      assert.doesNotMatch(before, /\$240/, "The estimate shows without a click");
      await picture();
      await app.press("Show the estimate at list prices");
      await app.says("$240 estimate at list prices");
      await reopen();
      await sees({ Website: "$80", Quotes: "$40" });
      return "$100 for Claude and $20 for ChatGPT became Website $80 and Quotes $40, together $120. The estimate was one click away. A new opening showed the same.";
    }],

    ["count both tools and show their days", async (picture) => {
      await fresh(() => workedExample(home(), { website: work("Website"), quotes: work("Quotes"), at: ago(9) })
        .claude({ folder: work("Website"), at: ago(2), session: "c1", output: opus(10) })
        .codex({ folder: work("Quotes"), at: ago(4), session: "x2", output: worth(5, "gpt-6.2-sol") }).write());
      await start(check);
      await finished(check);
      await sees({ Website: "$170 estimate", Quotes: "$85 estimate" });
      await app.says(span(ago(9), ago(2)));
      await app.says(span(ago(9), ago(4)));
      await app.show("What Meter read");
      await picture();
      return `Claude Code: ${span(ago(9), ago(2))}. Codex: ${span(ago(9), ago(4))}. The totals were the known ones.`;
    }],

    ...(machine.kind === "windows" ? [true, false].map((helper) => [`count both tools in Ubuntu inside Windows${helper ? "" : ", the slow way"}`, async (picture) => {
      const made = await withUbuntu();
      if (made.leftOut) return made;
      ubuntu = made;
      ubuntu.helper(helper);
      await fresh(() => ubuntu.history((there) => workedExample(there, { website: "/home/ada/Website", quotes: "/home/ada/Quotes", at: ago(9) })
        .claude({ folder: "/home/ada/Website", at: ago(2), session: "c1", output: opus(10) }).write()));
      await start(check);
      await finished(check, 300);
      await sees({ Website: "$170 estimate", Quotes: "$80 estimate" });
      await app.says("Claude Code in Ubuntu");
      await app.says("Codex in Ubuntu");
      await app.says(span(ago(9), ago(2)));
      await app.show("Claude Code in Ubuntu");
      await picture();
      ubuntu.helper(true);
      return `${helper ? "The helper read inside of Ubuntu" : "Without the helper Windows read Ubuntu's files itself"}, and the totals were the same as everywhere else.`;
    }]) : []),

    ["show all copies of one project as one", async (picture) => {
      await fresh(() => {
        const main = work("site");
        git(main, "init", "-q");
        git(main, "commit", "-q", "--allow-empty", "-m", "Start");
        git(main, "remote", "add", "origin", "https://example.com/team/site.git");
        git(main, "worktree", "add", "-q", work("site-two"));
        git(main, "worktree", "add", "-q", path.join(main, ".claude", "worktrees", "three"));
        const clone = work("clone");
        git(clone, "init", "-q");
        git(clone, "remote", "add", "origin", "git@example.com:team/site.git");
        mkdirSync(work("others", "site"), { recursive: true });
        const history = new History(home());
        const copies = [main, work("site-two"), path.join(main, ".claude", "worktrees", "three"), clone, path.join(main, ".claude", "worktrees", "gone")];
        copies.forEach((folder, number) => history.claude({ folder, at: ago(3), session: `copy-${number}`, output: opus(10) }));
        history.claude({ folder: work("others", "site"), at: ago(3), session: "stranger", output: opus(7) }).write();
      });
      await start(check);
      await finished(check);
      const seen = await app.see();
      assert.equal(beside(seen, "site (in meter-check)"), "$50 estimate", "The five copies don't stand together");
      assert.equal(beside(seen, "site (in others)"), "$7 estimate", "A stranger with the same name was counted too");
      await app.press("site (in meter-check)");
      await type("Name", "Shop");
      await app.press("Rename");
      await until("the new name", async () => beside(await app.see(), "Shop") === "$50 estimate");
      await app.press("site");
      await app.press("Combine");
      await until("one project", async () => beside(await app.see(), "Shop") === "$57 estimate");
      await reopen();
      await sees({ Shop: "$57 estimate" });
      await app.press("Shop");
      await app.says("6 folders count as this project.");
      await picture();
      await app.press("Close");
      return "A main copy, two working copies, a clone and a deleted copy were one project. Another folder with the same name wasn't. The new name and the combining were still there after a new opening.";
    }],

    ["say “no price yet” for a new model", async (picture) => {
      await fresh(() => new History(home())
        .claude({ folder: work("Website"), at: ago(3), session: "a", output: opus(30) })
        .claude({ folder: work("Quotes"), at: ago(3), session: "b", output: opus(10) })
        .claude({ folder: work("Quotes"), at: ago(1), session: "b", model: "claude-new-9", output: 500_000 }).write());
      await start(check);
      await finished(check);
      await sees({ Website: "$30 estimate", Quotes: "$10 estimate" });
      await app.says("no price yet for part of this");
      await app.says("No price yet: Claude New 9. That is 20% of the usage, counted in tokens.");
      await app.show("No price yet:");
      await picture();
      return "The new model was named with its share of the usage, and every other amount stayed.";
    }],

    ["ask once a month if it was worth it", async (picture) => {
      const month = monthName(lastMonth(5));
      await fresh(() => {
        const history = new History(home());
        for (const [name, dollars] of [["Website", 90], ["Quotes", 40], ["Shop", 12], ["Notes", 7]]) {
          history.claude({ folder: work(name), at: lastMonth(5), session: name, output: opus(dollars) });
          history.claude({ folder: work(name), at: ago(0.01), session: `${name}-now`, output: opus(dollars / 10) });
        }
        history.write();
      });
      await start(check);
      await finished(check);
      await app.says(`Was it worth it in ${month}?`);
      const asked = (text) => ["Website", "Quotes", "Shop", "Notes"].filter((name) => text.includes(`${name}: Worth it`));
      assert.deepEqual(asked(await app.text()), ["Website", "Quotes", "Shop"], "It has to ask about the three costliest");
      await app.show("Skip this month");
      await picture();
      await app.press("Website: Worth it");
      await app.press("Quotes: Not worth it");
      await app.press("Shop: Too early");
      await app.press("Save my answers");
      await app.says("Saved. You can change an answer in its project."); // all three are saved now
      await app.says(`Not worth it (${month})`);
      const again = await reopen();
      assert.deepEqual(asked(again), [], "It asked a second time in the same month");
      for (const words of [`Worth it (${month})`, `Not worth it (${month})`, `Too early (${month})`]) assert.ok(again.includes(words), `“${words}” is gone`);
      return `It asked about the three costliest projects of ${month}. The answers then stood beside the costs, and it didn't ask again.`;
    }],

    ["suggest one next step", async (picture) => {
      // The answers of the step before are there.
      const month = monthName(lastMonth(5));
      const text = await until("the suggestion", async () => {
        if (!(await machine.running())) await check.open();
        const text = await app.text();
        return text.includes("Next step") && text.includes("Get help with this") && text;
      }, { seconds: 60 });
      assert.match(text, new RegExp(`Decide how “Quotes” goes on\\. In ${month} it cost \\$40 at list prices \\(estimate\\)\\. You said that it wasn't worth it\\.`));
      assert.equal(text.match(/Read the short guide/g).length, 1);
      await app.show("Get help with this");
      await picture();
      await app.press("Get help with this");
      assert.doesNotMatch(await app.text(), /No program on this computer opened it/);
      await machine.closeBrowser?.();
      await app.press("Not now");
      await app.says("Set aside until");
      return "It made one suggestion, with its numbers, a guide and the link to our help. “Not now” put it aside.";
    }],

    ["keep past months when the tools delete their files", async (picture) => {
      const month = monthName(lastMonth(5));
      await fresh(() => new History(home())
        .claude({ folder: work("Website"), at: lastMonth(5), session: "a", output: opus(90) })
        .codex({ folder: work("Quotes"), at: lastMonth(6), session: "b", output: worth(40, "gpt-6.2-sol") }).write());
      await start(check);
      await finished(check);
      const question = (text) => text.match(/Was it worth it in .*?Skip this month/)?.[0];
      const before = question(await app.text());
      assert.match(before ?? "", /Website.*\$90 estimate.*Quotes.*\$40 estimate/);
      await forget();
      const after = await reopen();
      assert.equal(question(after), before, `${month} changed`);
      await app.show("Skip this month");
      await picture();
      return `The files were deleted. ${month} still said the same: Website $90 and Quotes $40, as an estimate.`;
    }],

    ["save a spreadsheet", async (picture) => {
      await fresh(example);
      await start(check);
      await finished(check);
      const downloads = process.env.CHECK_DOWNLOADS ?? path.join(home(), "Downloads");
      mkdirSync(downloads, { recursive: true });
      const sheets = () => readdirSync(downloads).filter((name) => /^Cherry Meter .*\.xlsx$/.test(name));
      for (const name of sheets()) await remove(path.join(downloads, name));
      await app.press("Save as spreadsheet");
      await until("the spreadsheet", async () => {
        await machine.allowFolder?.(); // a Mac can ask the person first
        return (await app.text()).includes("Saved in your Downloads folder as");
      }, { seconds: 60 });
      const [name] = sheets();
      assert.ok(name, "There is no file");
      assert.equal(readFileSync(path.join(downloads, name)).subarray(0, 2).toString(), "PK", "It is no spreadsheet");
      await app.show("Save as spreadsheet");
      await picture();
      await remove(path.join(downloads, name));
      return `“${name}” was in the Downloads folder.`;
    }],

    ["prepare an email about a problem", async (picture) => {
      await fresh(example);
      await start(check);
      await finished(check);
      await app.press("Report a problem");
      const fields = await until("the email", async () => {
        const values = (await app.see()).map((s) => s.value).filter((value) => typeof value === "string" && value);
        return values.some((value) => value.includes("App: Cherry Meter")) && values;
      });
      const whole = fields.join("\n");
      assert.ok(fields.some((value) => value.startsWith("Problem report · Cherry Meter")), "The subject is wrong");
      assert.match(whole, /System: (Windows|macOS) \d+/);
      for (const word of ["Website", "Quotes", "meter-check", home(), "$", "giraffe"]) assert.ok(!whole.includes(word), `The email holds “${word}”`);
      await picture();
      const opened = await machine.emailApp?.(() => app.press("Open my email app"));
      await app.press("Close");
      return `The email had the version and the system, and no name, folder or amount.${opened ? ` ${opened}` : ""}`;
    }],

    ["show a large history in under two minutes", async (picture) => {
      let written = 0;
      await fresh(() => {
        ({ written } = longHistory(home(), { bytes: LONG * Number(process.env.CHECK_SIZE ?? 1), folders: [work("Website"), work("Quotes")], now: Date.now() }));
      });
      await app.press(FIND);
      const began = Date.now();
      await app.press(READ);
      let said = false;
      await until("the finished view", async () => {
        const text = await app.text();
        said ||= text.includes("Still reading");
        return text.includes("What Meter read") && !text.includes("Still reading");
      }, { seconds: MOST_SECONDS + 60, pause: 100 });
      const seconds = (Date.now() - began) / 1000;
      await picture();
      assert.ok(seconds < MOST_SECONDS, `It took ${Math.round(seconds)} seconds`);
      const seen = await app.see();
      assert.ok(beside(seen, "Website") && beside(seen, "Quotes"), "A project is missing");
      return `${(written / 1e9).toFixed(1)} GB of history were read ${seconds.toFixed(0)} seconds after “${READ}”.${said ? " Until then it said “Still reading”." : ""}`;
    }],

    ["go back to a small history", async () => {
      await fresh(prepare);
      return "The next steps start like a new person again.";
    }],
  ];
}
