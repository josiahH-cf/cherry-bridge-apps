// Puts together what every machine saw: result.json, one page with all pictures, and a summary.
//
//   node shared/check/result.mjs --seen <folder with one folder for each machine> --files <folder>
//        --out <folder> --kind check|release
//
// `page.mjs` then ends the run with an error unless every machine did every step that it can do.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, options, readJson } from "../build/lib.mjs";

/** Every machine that has to try the apps, by the name of its folder. */
export const MACHINES = {
  "windows-latest": "Windows",
  "macos-26": "A Mac with an Apple chip",
  "macos-26-intel": "A Mac with an Intel chip",
};
/** A release was tried on all of them before. These two look at the signed files. */
export const RELEASE_MACHINES = { "windows-latest": MACHINES["windows-latest"], "macos-26": MACHINES["macos-26"] };
/** GitHub has no such machine, so a person does these. */
export const PEOPLE = [
  "Windows 11, by a person with a new Windows user",
  "A Mac that someone really uses, by a person",
];

/** One entry of result.json, or the reason why this machine counts as not tried. */
export function readMachine(folder) {
  if (!existsSync(path.join(folder, "seen.json"))) return { missing: "It left no result." };
  const seen = readJson(path.join(folder, "seen.json"));
  const steps = seen.steps.map((step) => {
    const shown = Boolean(step.picture) && existsSync(path.join(folder, step.picture));
    // A step without its picture was not tried, whatever it says.
    return { ...step, passed: step.passed === true && !shown ? null : step.passed === true };
  });
  const did = new Set(steps.map((step) => step.name.replace(/ \((yes|no), .*\)$/, "")));
  const missing = seen.planned.filter((name) => !did.has(name));
  const passed = steps.length > 0 && steps.every((step) => step.passed === true) && missing.every((name) => seen.leftOut?.[name]);
  return { app: seen.app, title: seen.name, name: seen.system, passed, steps, missing, leftOut: seen.leftOut ?? {} };
}

/** Everything that the pages say, from the folders that the machines left. */
export function gather(seenFolder, machines = MACHINES) {
  const systems = [];
  const notTried = [];
  for (const [machine, words] of Object.entries(machines)) {
    // Each app has its own folder below the machine's.
    const folder = path.join(seenFolder, `seen-${machine}`);
    const apps = existsSync(folder) ? readdirSync(folder).sort() : [];
    if (!apps.length) notTried.push({ name: words, why: "This machine left no result." });
    for (const app of apps) {
      const found = readMachine(path.join(folder, app));
      if (found.missing && !found.steps) {
        notTried.push({ name: words, why: found.missing });
        continue;
      }
      systems.push({ ...found, folder: path.join(folder, app), key: `${machine}-${app}`, machine });
      for (const step of found.missing) notTried.push({ name: `“${step}” on ${found.name}`, why: found.leftOut[step] ?? "" });
      for (const step of found.steps) {
        if (step.passed === null) notTried.push({ name: `“${step.name}” on ${found.name}`, why: "Its picture is missing." });
      }
    }
  }
  const everything = Object.keys(machines).every((machine) => systems.some((s) => s.key.startsWith(`${machine}-`)));
  return { systems, notTried, passed: everything && systems.every((system) => system.passed) };
}

/** One entry for each machine. With several apps, each step says which one it is about. */
export function resultJson(commit, { systems, notTried }, files) {
  const machines = [...new Set(systems.map(({ machine }) => machine))].map((machine) => systems.filter((s) => s.machine === machine));
  const several = machines.some((apps) => apps.length > 1);
  return {
    commit,
    systems: machines.map((apps) => ({
      name: apps[0].name,
      passed: apps.every(({ passed }) => passed),
      steps: apps.flatMap(({ steps, key, title }) => steps.map((step) => ({
        name: several ? `${step.name} (${title})` : step.name,
        passed: step.passed,
        ...(step.picture && { picture: `${key}/${step.picture}` }),
        ...(step.says && { says: step.says }),
      }))),
    })),
    files,
    not_tried: [...notTried.map(({ name }) => name), ...PEOPLE],
  };
}

/** The first line of both pages. It never sounds as if a step was tried that wasn't. */
function headline({ passed, systems, notTried }) {
  if (!passed) return "not everything passed";
  const machines = `passed on ${systems.length} test machines`;
  if (!notTried.length) return `every step ${machines}`;
  return `what was tried ${machines}, but ${notTried.length === 1 ? "one step was" : `${notTried.length} steps were`} not tried`;
}
const HOW = "The step “install” goes through the screens like a person does. Later steps that only need the app again put it there with a command.";

const mark = (passed) => (passed === true ? "✅" : passed === false ? "❌ failed" : "not tried");
const cell = (text) => String(text ?? "").replaceAll("|", "\\|").replace(/\s+/g, " ");

export function storeAnswer(systems) {
  const tried = systems.flatMap(({ title, steps }) => steps.filter((step) => step.store).map(({ store }) => ({ title, ...store })));
  if (!tried.length) return "We don't know yet. It was not tried.";
  const name = (title) => (tried.length > 1 ? `${title}: ` : "");
  return tried.map(({ title, works, reason }) => `${name(title)}${works ? "Yes" : "No"}. ${reason}`).join(" ");
}

/** The build page on GitHub. The pictures are one click away, because GitHub shows none of ours here. */
export function summary({ title, gathered, links, kind }) {
  const { systems, notTried } = gathered;
  const lines = [`# ${title}: ${headline(gathered)}`, ""];
  if (links.pictures) lines.push(`**[See a picture of every step](${links.pictures})**`, "");
  if (links.windows || links.mac) {
    lines.push(kind === "check"
      ? "Test files. They aren't signed by our company, and they disappear after 30 days. Sign in to GitHub first:"
      : "The files:");
    lines.push("");
    if (links.windows) lines.push(`- [Installer for Windows](${links.windows})`);
    if (links.mac) lines.push(`- [Installer for a Mac](${links.mac})`);
    lines.push("");
  }
  if (kind === "check") lines.push("## Does our Windows version work as a Store package?", "", storeAnswer(systems), "");
  lines.push("## What was tried", "");
  if (kind === "check") lines.push(HOW, "");
  for (const system of systems) {
    lines.push(`### ${system.title} on ${system.name}`, "", "| Step | | What happened |", "|---|---|---|");
    for (const step of system.steps) lines.push(`| ${cell(step.name)} | ${mark(step.passed)} | ${cell(step.says)} |`);
    for (const name of system.missing) lines.push(`| ${cell(name)} | ${mark(null)} | ${cell(system.leftOut[name])} |`);
    lines.push("");
  }
  lines.push("## Not tried", "");
  for (const { name, why } of notTried) lines.push(`- **${name}**${why ? `: ${why}` : ""}`);
  for (const name of PEOPLE) lines.push(`- **${name}**`);
  return lines.join("\n") + "\n";
}

const html = (text) => String(text ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** One page that holds its pictures itself, so it opens anywhere. */
export function picturePage({ title, gathered, kind }) {
  const { systems, notTried } = gathered;
  const shot = (system, step) => {
    const file = step.picture && path.join(system.folder, step.picture);
    return file && existsSync(file)
      ? `<img loading="lazy" alt="${html(step.name)} on ${html(system.name)}" src="data:image/png;base64,${readFileSync(file).toString("base64")}">`
      : "<p>There is no picture.</p>";
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${html(title)}</title>
<style>
body{margin:0 auto;max-width:72rem;padding:1.5rem;background:#f2f5f9;color:#1b2636;font:16px/1.5 system-ui,sans-serif}
h1,h2,h3{color:#19456e}section{margin:1.5rem 0;padding:1rem 1.25rem;border:1px solid #c9d3e0;border-radius:.5rem;background:#fff}
img{display:block;max-width:100%;border:1px solid #c9d3e0}article{margin:1.5rem 0}.bad{color:#a7211c}
</style></head><body>
<h1>${html(title)}: ${html(headline(gathered))}</h1>
${kind === "check" ? `<p>${html(HOW)}</p>` : ""}
${kind === "check" ? `<section><h2>Does our Windows version work as a Store package?</h2><p>${html(storeAnswer(systems))}</p></section>` : ""}
<section><h2>Not tried</h2><ul>${[...notTried, ...PEOPLE.map((name) => ({ name }))].map(({ name, why }) => `<li><strong>${html(name)}</strong>${why ? `: ${html(why)}` : ""}</li>`).join("")}</ul></section>
${systems.map((system) => `<section><h2>${html(system.title)} on ${html(system.name)}</h2>
${system.steps.map((step) => `<article><h3${step.passed ? "" : ' class="bad"'}>${html(step.name)}: ${step.passed ? "passed" : step.passed === false ? "failed" : "not tried"}</h3><p>${html(step.says)}</p>${shot(system, step)}</article>`).join("\n")}</section>`).join("\n")}
</body></html>
`;
}

/** What went wrong, short enough to read at the end of a log. The failures come last, because a log is read from its end. */
export function problems({ systems, notTried }) {
  const short = (line, length) => line.replace(/\s+/g, " ").slice(0, length);
  return [
    ...(notTried.length ? [short(`Not tried: ${notTried.map(({ name }) => name).join("; ")}`, 500)] : []),
    ...systems.flatMap((s) => s.steps.filter((step) => step.passed === false).map((step) => short(`${s.name}: ${step.name}: ${step.says}`, 300))),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = options(["seen", "files", "out", "kind", "title"]);
  const out = path.resolve(given.out);
  const gathered = gather(path.resolve(given.seen), given.kind === "release" ? RELEASE_MACHINES : MACHINES);
  for (const { folder, key } of gathered.systems) cpSync(folder, path.join(out, key), { recursive: true });
  mkdirSync(out, { recursive: true });
  const files = existsSync(given.files) ? readdirSync(given.files).sort().map((name) => describe(path.join(given.files, name))) : [];
  writeFileSync(path.join(out, "result.json"), JSON.stringify(resultJson(process.env.GITHUB_SHA, gathered, files), null, 2) + "\n");
  const title = given.title ?? "The install check";
  writeFileSync(path.join(out, "pictures.html"), picturePage({ title, gathered, kind: given.kind }));
  writeFileSync(path.join(out, "gathered.json"), JSON.stringify({ title, kind: given.kind, gathered }));
}
