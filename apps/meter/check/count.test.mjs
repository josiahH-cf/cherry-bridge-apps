// One made-up history, counted a second time by a program that shares nothing with the app.
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ago, computer, open } from "./app.mjs";
import { History } from "./made-up.mjs";

/** Always the same numbers, so that a failure can be looked at again. */
function dice(seed) {
  let state = seed;
  return (most) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * most);
  };
}

/** The other way to count: every row of every file in memory, and nothing clever. */
function recount(home) {
  const rows = (folder) => readdirSync(folder, { recursive: true })
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => readFileSync(path.join(folder, name), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)));
  const sums = {};
  const add = (model, count) => (sums[model] = (sums[model] ?? 0) + count);

  const answers = {};
  for (const row of rows(path.join(home, ".claude/projects")).flat().filter((row) => row.message?.usage)) {
    const key = `${row.message.id} ${row.requestId}`;
    if (!answers[key] || answers[key].timestamp < row.timestamp) answers[key] = row;
  }
  for (const { message: { model, usage: u } } of Object.values(answers)) {
    add(model, u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens);
  }

  const seen = new Set();
  for (const file of [".codex/sessions", ".codex/archived_sessions"].flatMap((folder) => rows(path.join(home, folder)))) {
    let model;
    for (const { type, timestamp, payload } of file) {
      if (type === "turn_context") model = payload.model;
      if (payload.type !== "token_count") continue;
      const key = `${file[0].payload.id} ${timestamp}`;
      if (!seen.has(key)) add(model, payload.info.last_token_usage.total_tokens);
      seen.add(key);
    }
  }
  return sums;
}

test("a second, independent count gives the same tokens for every model", async (t) => {
  const pc = computer(t);
  const roll = dice(20261227);
  const history = new History(pc.home);
  const claude = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
  const codex = ["gpt-6.2-sol", "gpt-6.1-terra"];
  const at = (step) => new Date(Date.parse(ago(28)) + step * 3_600_000 + roll(3_000_000)).toISOString();
  for (let step = 0; step < 600; step++) {
    const folder = `/work/${["Website", "Quotes", "Shop"][roll(3)]}`;
    // One answer in several rows, also in a second conversation, with the last row holding the most.
    const id = `answer-${step}`;
    const time = Date.parse(at(step));
    const written = roll(4000);
    const model = claude[roll(3)];
    const usage = { cache_creation_input_tokens: written, cache_creation: { ephemeral_1h_input_tokens: roll(written + 1), ephemeral_5m_input_tokens: 0 } };
    const parts = 1 + roll(3);
    for (let part = 0; part < parts; part++) {
      const session = part === 1 && roll(3) === 0 ? `continued-${roll(20)}` : `chat-${step % 40}`;
      history.claude({ folder, at: time + part * 1000, session, id, model, input: roll(50), read: roll(90_000), output: 10 + part * 200, usage });
    }
    if (roll(2)) history.codex({ folder, at: at(step), session: `thread-${step % 30}`, model: codex[roll(2)], input: 500 + roll(5000), cached: roll(500), output: roll(900) });
  }
  history.write();
  // Codex moves a conversation when it is archived. Sometimes both copies are there.
  const sessions = path.join(pc.home, ".codex/sessions");
  const archived = path.join(pc.home, ".codex/archived_sessions");
  mkdirSync(archived);
  readdirSync(sessions, { recursive: true }).filter((name) => name.endsWith(".jsonl")).slice(0, 9)
    .forEach((name) => copyFileSync(path.join(sessions, name), path.join(archived, path.basename(name))));

  const app = await open(t, pc);
  await app.read();
  const { view, not_read } = await app.ask({ ask: "screen" });
  assert.deepEqual(not_read, []);
  const expected = recount(pc.home);
  const all = (names) => names.reduce((sum, name) => sum + expected[name], 0);
  assert.ok(all(claude) > 10_000_000 && all(codex) > 500_000);
  assert.deepEqual(view.tools.map(({ tool, tokens }) => [tool, tokens]), [["claude", all(claude)], ["codex", all(codex)]]);
  assert.equal(view.tokens, all([...claude, ...codex]));

  // A row that is still being written doesn't count, and doesn't make anything incomplete.
  await app.close();
  appendFileSync(path.join(sessions, readdirSync(sessions, { recursive: true }).find((name) => name.endsWith(".jsonl"))), '{"timestamp":"2026-12-27T');
  const again = await open(t, pc);
  await again.ready();
  const after = await again.ask({ ask: "screen" });
  assert.deepEqual([after.view.tokens, after.not_read], [view.tokens, []]);
});
