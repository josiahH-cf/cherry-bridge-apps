// Publishes one version of one app as a pre-release on GitHub. It never touches the app list.
//
//   node shared/release/release.mjs --do ready   --app <app> --version <version>
//   node shared/release/release.mjs --do files   --app <app> --version <version> --from <builds> --out <folder>
//   node shared/release/release.mjs --do publish --app <app> --version <version> --from <folder> --seen <folder>
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { compare, describe, options, parts, readApp, readJson, root, whatsNew } from "../build/lib.mjs";
import { RELEASE_MACHINES, gather } from "../check/result.mjs";
import { updateFile, writeSigned } from "../build/update-file.mjs";
import { github } from "./github.mjs";

/** Throws when this version can't be published. Nothing was built or changed then. */
export function ready(app, version, hub, { ref, keyFile }) {
  if (ref !== "refs/heads/main") throw new Error("Only main can be released.");
  if (!app.published) throw new Error(`${app.name} is never published.`);
  parts(version);
  if (app.version !== version) throw new Error(`The project has ${app.name} ${app.version}, not ${version}.`);
  whatsNew(app, version);
  const newer = hub.versions(app.id).filter((v) => compare(v, version) >= 0).sort(compare).at(-1);
  if (newer) throw new Error(`${app.name} ${newer} is published already, and a published file is never replaced. Use a higher number.`);
  if (!existsSync(keyFile)) throw new Error("shared/update-key.pub is missing, so no app could check an update.");
}

/** All files of the release in one folder, with the signed update file that a launch uses later. */
export function files(app, version, from, out, hub) {
  mkdirSync(out, { recursive: true });
  const tag = `${app.id}-v${version}`;
  const installers = {};
  for (const system of ["windows", "mac"]) {
    const folder = path.join(from, `built-${system}`);
    const { update, signature } = readJson(path.join(folder, "build.json"));
    for (const name of readdirSync(path.join(folder, "files"))) cpSync(path.join(folder, "files", name), path.join(out, name));
    installers[system] = { url: hub.file(tag, update), signature };
  }
  writeSigned(out, `${app.id}-update.json`, updateFile(app, version, installers), version);
}

/** Publish the folder, load everything again from GitHub, and compare. */
export function publish(app, version, from, hub, commit) {
  const tag = `${app.id}-v${version}`;
  const names = readdirSync(from).sort();
  if (hub.release(tag)) throw new Error(`${tag} is published already, and a published file is never replaced.`);
  hub.create({ tag, commit, title: `${app.name} ${version}`, notes: whatsNew(app, version).join(" "), files: names.map((name) => path.join(from, name)) });

  const release = hub.release(tag);
  if (!release || release.draft || !release.prerelease) throw new Error(`${tag} isn't a pre-release.`);
  if (hub.commitOf(tag) !== commit) throw new Error(`${tag} is on another commit.`);
  const there = release.assets.map(({ name }) => name).sort();
  if (there.join() !== names.join()) throw new Error(`${tag} holds ${there.join(", ")}`);
  const again = mkdtempSync(path.join(tmpdir(), "again-"));
  for (const name of names) {
    const loaded = hub.download(tag, name, again);
    if (describe(loaded).sha256 !== describe(path.join(from, name)).sha256) throw new Error(`${name} differs after the upload.`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = options(["do", "app", "version", "from", "out", "seen"]);
  const app = readApp(given.app);
  const hub = github();
  if (given.do === "ready") ready(app, given.version, hub, { ref: process.env.GITHUB_REF, keyFile: path.join(root, "shared/update-key.pub") });
  else if (given.do === "files") files(app, given.version, given.from, given.out, hub);
  else if (given.do === "publish") {
    if (!gather(path.resolve(given.seen), RELEASE_MACHINES).passed) throw new Error("It didn't install everywhere, so nothing is published.");
    publish(app, given.version, given.from, hub, process.env.GITHUB_SHA);
  } else throw new Error("Use ready, files or publish.");
  console.log(`${given.do}: ${app.name} ${given.version}`);
}
