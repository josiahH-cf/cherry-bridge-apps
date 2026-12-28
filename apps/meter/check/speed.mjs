// How fast the helper reads: node apps/meter/check/speed.mjs [gigabytes] [seconds]
//
// It makes up a history of that size, lets the helper alone read it, and compares the totals. It ends
// with an error when that takes longer. Without words it is 5 GB in under 60 seconds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { root } from "../../../shared/build/lib.mjs";
import { longHistory } from "./made-up.mjs";

const [gigabytes = 5, most = 60] = process.argv.slice(2).map(Number);
const cargo = spawnSync("cargo", ["build", "--quiet", "--release", "--locked", "-p", "meter-reader", "--bins"], { cwd: root, stdio: "inherit" });
assert.equal(cargo.status, 0);
const helper = path.resolve(root, process.env.CARGO_TARGET_DIR ?? "target", "release/cherry-meter-helper");

const place = mkdtempSync(path.join(process.env.BIG_FILES ?? tmpdir(), "meter-speed-"));
try {
  const now = Date.now();
  const { written, answers, tokens } = longHistory(place, { bytes: gigabytes * 1e9, folders: ["/work/Website", "/work/Quotes"], now });
  const task = path.join(place, "task.json");
  writeFileSync(task, JSON.stringify({
    place: { name: "", root: null, homes: [place] },
    sources: [{ tool: "claude", folders: [path.join(place, ".claude/projects")] }],
    since: now - 30 * 86_400_000,
    known: {},
  }));
  const began = performance.now();
  const { status, stdout } = spawnSync(helper, ["read", "--task", task], { encoding: "utf8", maxBuffer: 1 << 30 });
  const seconds = (performance.now() - began) / 1000;
  assert.equal(status, 0);
  const events = stdout.trim().split("\n").map((line) => JSON.parse(line));
  const found = events.flatMap((event) => event.file?.answers ?? []);
  assert.equal(events.at(-1), "done");
  assert.equal(found.length, answers);
  assert.equal(found.reduce((sum, { tokens: { input, output } }) => sum + input + output, 0), tokens);
  console.log(`${(written / 1e9).toFixed(1)} GB with ${answers} answers in ${seconds.toFixed(1)} seconds`);
  assert.ok(seconds < most, `It took longer than ${most} seconds`);
} finally {
  rmSync(place, { recursive: true, force: true });
}
