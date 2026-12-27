// Launches an app, or takes it back. Only that app's entry in apps.json and its update file change.
//
//   node shared/release/lists.mjs --app <app> --action launch|take-back
//
// The files stay in one fixed release named "lists". The real key comes from the environment.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { compare, options, readApp, readJson, sign, whatsNew } from "../build/lib.mjs";
import { github } from "./github.mjs";

export const LISTS = "lists";
const today = () => new Date().toISOString().slice(0, 10);

/**
 * An entry also remembers which versions were public before it, oldest first, in `earlier`. That is
 * how "take back" finds its way, also after other apps have changed.
 */
function entryFor(app, version, earlier, hub) {
  const tag = `${app.id}-v${version}`;
  const release = hub.release(tag);
  if (!release || release.draft) throw new Error(`${tag} isn't published.`);
  const file = (ending) => {
    const found = release.assets.filter(({ name }) => name.endsWith(ending));
    if (found.length !== 1) throw new Error(`${tag} needs exactly one ${ending} file.`);
    const [{ name, size, digest }] = found;
    if (!/^sha256:[0-9a-f]{64}$/.test(digest ?? "")) throw new Error(`GitHub doesn't say the checksum of ${name}.`);
    return { url: hub.file(tag, name), size, sha256: digest.slice("sha256:".length) };
  };
  return {
    id: app.id,
    name: app.name,
    line: app.line,
    version,
    released: release.published_at.slice(0, 10),
    new: whatsNew(app, version),
    ...(app.page && { page: app.page }),
    ...(app.store && { store: app.store }),
    files: { "windows-x64": file(".exe"), macos: file(".dmg") },
    ...(earlier.length && { previous: hub.page(`${app.id}-v${earlier.at(-1)}`) }),
    earlier,
  };
}

/** The new list. Every other app's entry stays exactly as it is. */
export function change(list, app, action, hub) {
  const now = list.apps.find(({ id }) => id === app.id);
  let entry;
  if (action === "launch") {
    const version = hub.versions(app.id).filter((v) => hub.release(`${app.id}-v${v}`)?.draft === false).sort(compare).at(-1);
    if (!version) throw new Error(`${app.name} has no published version.`);
    const earlier = now?.earlier ?? [];
    entry = entryFor(app, version, now && now.version !== version ? [...earlier, now.version] : earlier, hub);
  } else if (action === "take-back") {
    if (!now) throw new Error(`${app.name} isn't launched, so there is nothing to take back.`);
    const earlier = [...(now.earlier ?? [])];
    const version = earlier.pop();
    entry = version ? entryFor(app, version, earlier, hub) : null;
  } else {
    throw new Error("Use launch or take-back.");
  }
  const place = now ? list.apps.indexOf(now) : list.apps.length;
  const apps = [...list.apps];
  apps.splice(place, now ? 1 : 0, ...(entry ? [entry] : []));
  return { list: { ...list, format: 1, updated: today(), apps }, entry };
}

export function apply(app, action, hub, folder = mkdtempSync(path.join(tmpdir(), "lists-"))) {
  if (!app.published) throw new Error(`${app.name} is never published.`);
  if (!hub.release(LISTS)) {
    hub.create({ tag: LISTS, commit: "main", title: "Lists", notes: "The app list and the newest version of each app. Our apps and our website read these files." });
  }
  const old = hub.download(LISTS, "apps.json", folder);
  const { list, entry } = change(old ? readJson(old) : { format: 1, updated: today(), apps: [], guides: [] }, app, action, hub);

  const files = [path.join(folder, "apps.json")];
  writeFileSync(files[0], JSON.stringify(list, null, 2) + "\n");
  sign(files[0]);
  files.push(`${files[0]}.sig`);
  const update = `${app.id}-update.json`;
  if (entry) {
    // The release made and signed this file together with its installers.
    for (const name of [update, `${update}.sig`]) {
      const file = hub.download(`${app.id}-v${entry.version}`, name, folder);
      if (!file) throw new Error(`${app.id}-v${entry.version} has no ${name}.`);
      files.push(file);
    }
  }
  hub.replace(LISTS, files);
  if (!entry) for (const name of [update, `${update}.sig`]) hub.remove(LISTS, name);
  return entry;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = options(["app", "action"]);
  const app = readApp(given.app);
  const entry = apply(app, given.action, github());
  console.log(entry ? `${app.name} ${entry.version} is in the list.` : `${app.name} isn't in the list any more.`);
}
