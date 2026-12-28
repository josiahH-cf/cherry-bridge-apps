// All copies of one code project are one project, and the person decides.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ago, computer, open } from "./app.mjs";
import { History, worth } from "./made-up.mjs";

const ten = worth(10, "claude-opus-5-5");
/** Some people have a password in the address of their repository. Meter must never keep it. */
const password = randomUUID();

/** A main copy, two working copies, a clone, a deleted copy, and another folder with the same name. */
function manyCopies(pc) {
  const main = pc.at("home/code/site");
  mkdirSync(main, { recursive: true });
  pc.git(main, "init", "-q");
  writeFileSync(path.join(main, "a.txt"), "a");
  mkdirSync(path.join(main, "docs"));
  writeFileSync(path.join(main, "docs/b.txt"), "b");
  pc.git(main, "add", ".");
  pc.git(main, "commit", "-qm", "Start");
  pc.git(main, "remote", "add", "origin", "git@example.com:Team/site.git");
  pc.git(main, "worktree", "add", "-q", pc.at("home/code/site-two"));
  pc.git(main, "worktree", "add", "-q", path.join(main, ".claude/worktrees/three"));
  const clone = pc.at("home/other/site-clone");
  mkdirSync(path.dirname(clone));
  pc.git(pc.home, "clone", "-q", main, clone);
  pc.git(clone, "remote", "set-url", "origin", `https://ada:${password}@example.com/team/site/`);
  const same = pc.at("home/clients/site");
  mkdirSync(same, { recursive: true });
  return {
    main, clone, same,
    copies: [main, path.join(main, "docs"), pc.at("home/code/site-two"), path.join(main, ".claude/worktrees/three"), clone, path.join(main, ".claude/worktrees/gone/docs")],
  };
}

function history(pc, { copies, same }) {
  const history = new History(pc.home);
  copies.forEach((folder, number) => history.claude({ folder, at: ago(3), session: `s${number}`, output: ten }));
  return history.claude({ folder: same, at: ago(3), session: "same", output: ten }).write();
}

test("O6 every copy of one project counts there, and a stranger with the same name doesn't", async (t) => {
  const pc = computer(t);
  const place = manyCopies(pc);
  history(pc, place);
  const app = await open(t, pc);
  await app.read();
  assert.deepEqual(app.projects(), { "site (in code)": "$60 estimate", "site (in clients)": "$10 estimate" });
  await app.close();
  assert.ok(!pc.saved().includes(password), "It kept a password from an address");
});

test("O6 renaming, combining, separating and hiding survive a restart", async (t) => {
  const pc = computer(t);
  const place = manyCopies(pc);
  history(pc, place);
  new History(pc.home).claude({ folder: "/work/Quotes", at: ago(2), session: "q", output: worth(20, "claude-opus-5-5") }).write();
  let app = await open(t, pc);
  await app.read();
  const restart = async () => {
    await app.close();
    app = await open(t, pc);
    await app.ready();
  };

  await app.press("site (in code)");
  await app.type("Name", "Shop");
  await app.press("Rename");
  await restart();
  assert.deepEqual(app.projects(), { Shop: "$60 estimate", Quotes: "$20 estimate", site: "$10 estimate" });

  await app.press("Quotes");
  await app.choose("Same project as", "Shop");
  await app.press("Combine");
  await restart();
  assert.deepEqual(app.projects(), { Shop: "$80 estimate", site: "$10 estimate" });

  await app.press("Shop");
  await app.says("6 folders count as this project.");
  await app.press(place.clone);
  await app.press("/work/Quotes");
  await app.press("Separate");
  await restart();
  assert.deepEqual(app.projects(), { Shop: "$50 estimate", Quotes: "$30 estimate", site: "$10 estimate" });

  // The person's own choice wins over the same origin, also when there is something new to read.
  await app.close();
  new History(pc.home)
    .claude({ folder: place.clone, at: ago(1), session: "later", output: ten })
    .claude({ folder: path.join(place.main, ".claude/worktrees/new"), at: ago(1), session: "later2", output: ten })
    .write();
  app = await open(t, pc);
  await app.ready();
  assert.deepEqual(app.projects(), { Shop: "$60 estimate", Quotes: "$40 estimate", site: "$10 estimate" });

  // And they can be combined again.
  await app.press("Quotes");
  await app.choose("Same project as", "Shop");
  await app.press("Combine");
  assert.deepEqual(app.projects(), { Shop: "$100 estimate", site: "$10 estimate" });

  await app.press("site");
  await app.press("Hide this project");
  await restart();
  assert.deepEqual(app.projects(), { Shop: "$100 estimate" });
  await app.says("1 hidden project: $10 estimate.");
  await app.press("Show them");
  assert.deepEqual(app.projects(), { Shop: "$100 estimate", site: "$10 estimate" });
  await app.press("site");
  await app.press("Show this project again");
  assert.doesNotMatch(app.text(), /hidden project/);
});

test("O6 a hidden project still counts in the total", async (t) => {
  const pc = computer(t);
  new History(pc.home)
    .claude({ folder: "/work/Website", at: ago(3), session: "a", output: ten * 3 })
    .claude({ folder: "/work/Secret", at: ago(3), session: "b", output: ten })
    .write();
  const app = await open(t, pc);
  await app.read();
  await app.pay(100, 0);
  await app.press("Secret");
  await app.press("Hide this project");
  assert.deepEqual(app.projects(), { Website: "$75" });
  await app.says("1 hidden project: $25.");
  await app.says("Together $100");
});

test("O6 a folder that is gone keeps the project it had", async (t) => {
  const pc = computer(t);
  const place = manyCopies(pc);
  history(pc, place);
  const first = await open(t, pc);
  await first.read();
  const before = first.projects();
  await first.close();
  for (const folder of [pc.at("home/code/site-two"), place.clone]) rmSync(folder, { recursive: true });
  new History(pc.home).claude({ folder: place.clone, at: ago(1), session: "last", output: ten }).write();
  const second = await open(t, pc);
  await second.ready();
  assert.deepEqual(before, { "site (in code)": "$60 estimate", "site (in clients)": "$10 estimate" });
  assert.deepEqual(second.projects(), { "site (in code)": "$70 estimate", "site (in clients)": "$10 estimate" });
});

test("O6 what Codex wrote down about the origin joins a folder that is gone", async (t) => {
  const pc = computer(t);
  const place = manyCopies(pc);
  new History(pc.home)
    .claude({ folder: place.main, at: ago(3), session: "a", output: ten })
    .codex({ folder: "/gone/worktrees/1234/site", at: ago(3), session: "b", output: worth(5, "gpt-6.2-sol"), origin: "https://example.com/team/site.git" })
    .write();
  const app = await open(t, pc);
  await app.read();
  assert.deepEqual(app.projects(), { site: "$15 estimate" });
});
