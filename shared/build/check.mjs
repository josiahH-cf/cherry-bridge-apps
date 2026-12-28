// `npm run check`: everything that needs neither Windows nor a Mac. The parts run side by side.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { allApps, readApp, root, whatsNew } from "./lib.mjs";

const node = process.execPath;
/** Everything that builds without a window. */
const crates = ["cherry-core", "meter-core", "meter-reader"].flatMap((name) => ["-p", name]);
const parts = {
  "The screens have no type errors": [node, "node_modules/typescript/bin/tsc"],
  "The scripts and screens do what they say": [node, "--test", "{apps,shared}/**/*.test.{ts,mjs}"],
  "The Rust code is formatted": ["cargo", "fmt", "--all", "--check"],
  // One after the other, because both use the same build folder.
  "The logic is right": ["cargo", "test", "--quiet", "--locked", ...crates],
  "The logic has no warnings": ["cargo", "clippy", "--quiet", "--locked", ...crates, "--all-targets", "--", "-D", "warnings"],
};

const run = (command) =>
  new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { cwd: root, env: { ...process.env, FORCE_COLOR: "0" } });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (piece) => (said += piece));
    child.on("error", (problem) => resolve({ ok: false, said: `${command[0]}: ${problem.message}` }));
    child.on("close", (code) => resolve({ ok: code === 0, said }));
  });

/** What the rules of this project ask of its files. */
function rules() {
  const wrong = [];
  const listed = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  for (const file of listed.stdout.split("\n").filter((name) => name && existsSync(path.join(root, name)))) {
    if (/\.(jpe?g|gif|webp|bmp|tiff?|ico|icns|svg|avif|heic)$/i.test(file)) wrong.push(`${file}: pictures are PNG only`);
    if (/\.(key|p12|pfx|p8|pem)$/i.test(file)) wrong.push(`${file}: no keys in this project`);
    if (file.startsWith(".github/workflows/")) {
      const text = readFileSync(path.join(root, file), "utf8");
      if (/\b(windows|macos|ubuntu)-[\w.-]*large\b/.test(text)) wrong.push(`${file}: this machine costs money`);
      if ((text.match(/runs-on:/g) ?? []).length !== (text.match(/timeout-minutes:/g) ?? []).length) wrong.push(`${file}: every job needs an end`);
    }
  }
  for (const id of allApps()) {
    const app = readApp(id);
    const place = path.relative(root, app.folder);
    if (!/^[a-z][a-z0-9-]*$/.test(id)) wrong.push(`${place}/app.json: “${id}” is no ID`);
    for (const { label, center, preventOverflow } of app.windows) {
      if (!center || !preventOverflow) wrong.push(`${place}/tauri.conf.json: the window “${label}” needs "center" and "preventOverflow", or the taskbar can cover its lower edge`);
    }
    try {
      whatsNew(app, app.version);
    } catch (problem) {
      wrong.push(problem.message);
    }
  }
  return { ok: !wrong.length, said: wrong.join("\n") };
}

let failed = 0;
const tell = (name, { ok, said }) => {
  console.log(`${ok ? "ok    " : "FAILED"} ${name}`);
  if (!ok) {
    failed++;
    console.log(said.trimEnd().split("\n").slice(-60).join("\n"));
  }
};
tell("The files follow the rules of this project", rules());
const [types, tests, format, logic, warnings] = Object.entries(parts);
await Promise.all([
  ...[types, tests, format].map(async ([name, command]) => tell(name, await run(command))),
  (async () => {
    for (const [name, command] of [logic, warnings]) tell(name, await run(command));
  })(),
]);
console.log(failed ? `${failed} of ${Object.keys(parts).length + 1} checks failed.` : "Everything passed.");
process.exit(failed ? 1 : 0);
