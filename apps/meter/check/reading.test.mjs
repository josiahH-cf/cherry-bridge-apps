// Finding, reading and keeping: from the first opening on.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ago, computer, open, pause, program } from "./app.mjs";
import { History, SECRET, longHistory, workedExample, worth } from "./made-up.mjs";

const SENTENCE = "Meter keeps only usage numbers, dates, models and project names. It never keeps your conversations.";

test("O1 the first opening ends with the last 30 days, and says “Still reading” until then", async (t) => {
  const pc = computer(t);
  const now = Date.parse(ago(0));
  longHistory(pc.home, { bytes: 120 << 20, folders: ["/work/Website", "/work/Quotes"], now, fileSize: 2 << 20 });
  // Older months must not hold up the first view.
  longHistory(path.join(pc.home, "older"), { bytes: 40 << 20, folders: ["/work/Website"], now: now - 60 * 86_400_000, fileSize: 2 << 20 });
  renameSync(path.join(pc.home, "older/.claude/projects/-work-Website"), path.join(pc.home, ".claude/projects/older"));
  const app = await open(t, pc);
  await app.press("Find my AI tools");
  await app.press("Read these");
  let reading = 0;
  let olderAfterwards = false;
  await app.until("the finished view", async () => {
    const screen = await app.ask({ ask: "screen" });
    if (screen.stage === "reading") {
      reading++;
      assert.ok(screen.view.tools.every((tool) => tool.state !== "split"), "It split the payment too early");
    }
    olderAfterwards ||= screen.stage === "ready" && Boolean(screen.older);
    return screen.stage === "ready" && !screen.older;
  }, 60_000);
  assert.ok(reading > 0, "It never said that it was reading");
  assert.ok(olderAfterwards, "The last 30 days waited for the older months");
  await app.ready();
  assert.deepEqual(Object.keys(app.projects()).sort(), ["Quotes", "Website"]);
});

test("O12 the spreadsheet waits until every month is read", async (t) => {
  const pc = computer(t);
  const now = Date.parse(ago(0));
  new History(pc.home).claude({ folder: "/work/Website", at: ago(2), output: worth(5, "claude-opus-5-5") }).write();
  longHistory(path.join(pc.home, "older"), { bytes: 160 << 20, folders: ["/work/Shop"], now: now - 60 * 86_400_000, fileSize: 2 << 20 });
  renameSync(path.join(pc.home, "older/.claude/projects/-work-Shop"), path.join(pc.home, ".claude/projects/older"));
  const app = await open(t, pc);
  await app.press("Find my AI tools");
  await app.press("Read these");
  assert.ok(!app.has("Save as spreadsheet"), "It offers a spreadsheet that isn't complete");
  await app.says("You can save a spreadsheet when everything is read.");
  let refused = 0;
  await app.until("the spreadsheet", async () => {
    const saved = await app.ask({ ask: "save-sheet" }).catch((problem) => assert.equal(problem, "still-reading"));
    if (!saved) return void refused++;
    assert.equal((await app.ask({ ask: "screen" })).older, null, "It saved a part as if it was everything");
    return true;
  }, 60_000);
  assert.ok(refused > 0, "Everything was read before the first try");
  await app.ready();
  assert.ok(app.has("Save as spreadsheet"));
});

test("O1 the words “Still reading” stand on the screen while it reads, and no payment is split", async (t) => {
  const pc = computer(t);
  longHistory(pc.home, { bytes: 160 << 20, folders: ["/work/Website"], now: Date.parse(ago(0)), fileSize: 4 << 20 });
  const app = await open(t, pc);
  await app.press("Find my AI tools");
  await app.press("Read these");
  assert.match(app.text(), /Still reading/);
  assert.doesNotMatch(app.text(), /What do you pay|Together/);
  await app.ready();
  assert.doesNotMatch(app.text(), /Still reading/);
});

test("O2 shows the folders and what it keeps, and reads only after “Read these”", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { website: "/work/Website", quotes: "/work/Quotes", at: ago(3) }).write();
  const app = await open(t, pc);
  assert.ok(app.has("Find my AI tools"));
  assert.doesNotMatch(app.text(), /Website|found/);
  await app.press("Find my AI tools");
  await app.says(SENTENCE);
  await app.says(path.join(pc.home, ".claude/projects"));
  await app.says(path.join(pc.home, ".codex/sessions"));
  await pause(300);
  assert.deepEqual((await app.ask({ ask: "screen" })).view.projects, [], "It read something before “Read these”");
  await app.press("Read these");
  await app.ready();
  assert.equal(Object.keys(app.projects()).length, 2);
  await app.close();
  const saved = pc.saved();
  assert.ok(saved.includes("/work/Website"), "This test looks in the wrong place");
  for (const words of [SECRET, "purple giraffe", "I will remember"]) assert.ok(!saved.includes(words), `The app kept “${words}”`);
});

test("O2 finding nothing says so, and the next look finds it", async (t) => {
  const pc = computer(t);
  const app = await open(t, pc);
  await app.press("Find my AI tools");
  await app.says("Meter found no AI tools");
  workedExample(pc.home, { website: "/work/Website", quotes: "/work/Quotes", at: ago(3) }).write();
  await app.press("Look again");
  await app.says(SENTENCE);
});

/** A Linux system inside Windows, played by another folder on this computer. */
function withUbuntu(pc, { onlyInside = false } = {}) {
  const home = pc.at("ubuntu/home/ada");
  mkdirSync(home, { recursive: true });
  // From outside there is nothing at this place, so only the helper can count something.
  return { home, linux: [{ name: "Ubuntu", people: pc.at("ubuntu/home"), ...(onlyInside && { root: "/nowhere" }) }] };
}

for (const [way, helper] of [["with the helper inside of it", true], ["the slow way", false]]) {
  test(`O3 counts both tools on this computer and in Ubuntu, ${way}, with their first and last day`, async (t) => {
    const pc = computer(t);
    const { home, linux } = withUbuntu(pc, { onlyInside: helper });
    const add = (home, session) => new History(home)
      .claude({ folder: "/work/Website", at: ago(20), session: `a-${session}`, output: 1000 })
      .claude({ folder: "/work/Website", at: ago(4), session: `a-${session}`, output: 500 })
      .codex({ folder: "/work/Website", at: ago(12), session: `b-${session}`, input: 300, cached: 200, output: 70 })
      .codex({ folder: "/work/Quotes", at: ago(2), session: `c-${session}`, input: 10, output: 20, archived: true })
      .write();
    add(pc.home, "here");
    add(home, "there");
    const app = await open(t, pc, { linux, ...(helper && { helper: program().helper }) });
    await app.read();
    const screen = await app.ask({ ask: "screen" });
    assert.equal(screen.view.tokens, 2 * (1000 + 500 + 370 + 30));
    const days = Object.fromEntries(screen.sources.map((source) => [`${source.tool} ${source.system}`.trim(), [source.first, source.last]]));
    const claude = ["2026-12-07", "2026-12-23"];
    const codex = ["2026-12-15", "2026-12-25"];
    assert.deepEqual(days, { claude, codex, "claude Ubuntu": claude, "codex Ubuntu": codex });
    assert.match(app.text(), /Claude Code in Ubuntu December 7, 2026 to December 23, 2026/);
    assert.match(app.text(), /Codex on this computer December 15, 2026 to December 25, 2026/);

    // The next opening asks inside again, and finds only what is new.
    await app.close();
    new History(home).claude({ folder: "/work/Website", at: ago(1), session: "new", output: 7 }).write();
    const again = await open(t, pc, { linux, ...(helper && { helper: program().helper }) });
    await again.ready();
    assert.equal((await again.ask({ ask: "screen" })).view.tokens, 2 * 1900 + 7);
  });
}

test("O3 a helper that doesn't start leads to the slow way, with the same totals", async (t) => {
  const pc = computer(t);
  const { home, linux } = withUbuntu(pc);
  new History(home).claude({ folder: "/work/Website", at: ago(4), output: 1000 }).write();
  const broken = pc.at("broken-helper");
  writeFileSync(broken, "this is no program");
  chmodSync(broken, 0o755);
  const app = await open(t, pc, { linux, helper: broken });
  await app.read();
  assert.equal((await app.ask({ ask: "screen" })).view.tokens, 1000);
});

test("O3 the helper takes the folder away that it ran in", async (t) => {
  const pc = computer(t);
  const { home, linux } = withUbuntu(pc, { onlyInside: true });
  new History(home).claude({ folder: "/work/Website", at: ago(4), output: 1000 }).write();
  const temporary = pc.at("temporary");
  mkdirSync(temporary);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  t.after(() => (before === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = before)));
  const app = await open(t, pc, { linux, helper: program().helper });
  await app.read();
  await app.close();
  assert.deepEqual(readdirSync(temporary), []);
});

test("O10 past months stay after the tools deleted their files", async (t) => {
  const pc = computer(t);
  const repository = pc.at("home/work/Website");
  mkdirSync(repository, { recursive: true });
  pc.git(repository, "init", "-q");
  new History(pc.home)
    .claude({ folder: repository, at: "2026-10-10T12:00:00Z", session: "a", output: worth(30, "claude-opus-5-5") })
    .claude({ folder: "/work/Quotes", at: "2026-10-12T12:00:00Z", session: "b", output: worth(10, "claude-opus-5-5") })
    .codex({ folder: repository, at: "2026-11-12T12:00:00Z", session: "c", output: worth(12, "gpt-6.2-sol") })
    .claude({ folder: repository, at: ago(2), session: "d", output: worth(5, "claude-opus-5-5") })
    .write();
  const months = async (app) => {
    const all = {};
    for (const name of ["October 2026", "November 2026"]) {
      await app.choose("Show", name);
      all[name] = app.projects();
    }
    return all;
  };
  const first = await open(t, pc);
  await first.read();
  await first.choose("Show", "October 2026");
  await first.press("Save"); // nothing was typed, so nothing changes
  await first.type("Claude, in dollars", "100");
  await first.press("Save");
  const before = await months(first);
  assert.deepEqual(before["October 2026"], { Website: "$75", Quotes: "$25" });
  await first.close();

  rmSync(path.join(pc.home, ".claude"), { recursive: true });
  rmSync(path.join(pc.home, ".codex"), { recursive: true });
  rmSync(repository, { recursive: true });
  const second = await open(t, pc);
  await second.ready();
  assert.deepEqual(await months(second), before);
});

test("a file that can't be read is named with its tool and version, and never looks like $0", async (t) => {
  const pc = computer(t);
  const history = new History(pc.home).claude({ folder: "/work/Website", at: ago(3), session: "good", output: worth(20, "claude-opus-5-5") });
  for (const session of ["x", "y", "z"]) history.strange({ folder: "/work/Quotes", at: ago(3), session });
  history.write();
  const app = await open(t, pc);
  await app.read();
  await app.says("Meter couldn't read 3 files from Claude Code 2.4. The numbers here are incomplete.");
  assert.deepEqual(app.projects(), { Website: "$20 estimate" });
  assert.doesNotMatch(app.text(), /\$0/);
});

test("the tools' own files stay exactly as they are", async (t) => {
  const pc = computer(t);
  workedExample(pc.home, { website: "/work/Website", quotes: "/work/Quotes", at: ago(3) }).write();
  const all = () => [".claude", ".codex"].flatMap((name) => {
    const folder = path.join(pc.home, name);
    return readdirSync(folder, { recursive: true }).map((file) => {
      const about = statSync(path.join(folder, file));
      return [file, about.mtimeMs, about.isFile() ? readFileSync(path.join(folder, file), "utf8") : ""];
    });
  });
  const before = all();
  const app = await open(t, pc);
  await app.read();
  await app.pay(100, 20);
  await app.close();
  assert.ok(before.length > 6);
  assert.deepEqual(all(), before);
});
