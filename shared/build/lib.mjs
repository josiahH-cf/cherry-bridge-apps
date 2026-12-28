// What the build, release and check scripts share.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const root = fileURLToPath(new URL("../..", import.meta.url));

/** The real address of all apps. */
export const ADDRESS = "https://cherrybridge.ai/apps/";
/** The install check offers its updates here, on the test machine itself. */
export const TEST_ADDRESS = "http://127.0.0.1:41873/apps/";

export const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** The folder of each app, by the app's ID. The folder can have a shorter name. */
const folders = () =>
  new Map(
    readdirSync(path.join(root, "apps"))
      .map((name) => path.join(root, "apps", name))
      .filter((folder) => existsSync(path.join(folder, "app.json")))
      .map((folder) => [readJson(path.join(folder, "app.json")).id, folder]),
  );

/** Everything about one app: `app.json` and what matters from its `tauri.conf.json`. */
export function readApp(id) {
  const folder = folders().get(id);
  if (!folder) throw new Error(`There is no app “${id}”.`);
  const tauri = readJson(path.join(folder, "tauri.conf.json"));
  return {
    ...readJson(path.join(folder, "app.json")),
    folder,
    version: tauri.version,
    bundleId: tauri.identifier,
    program: tauri.mainBinaryName,
    publisher: tauri.bundle.publisher,
    windows: tauri.app.windows ?? [],
  };
}

export const allApps = () => [...folders().keys()];

/** What is new in a version, as one or two plain sentences. */
export function whatsNew(app, version) {
  const lines = app.new?.[version];
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 2) {
    throw new Error(`apps/${app.id}/app.json has to say what is new in ${version}, in one or two sentences.`);
  }
  return lines;
}

export const parts = (version) => {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`“${version}” is no version like 1.2.3.`);
  return version.split(".").map(Number);
};

export function compare(a, b) {
  const [x, y] = [parts(a), parts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** Run a program and show what it says. A failure ends the script. */
export function run(program, args, options = {}) {
  const done = spawnSync(program, args, { cwd: root, stdio: "inherit", ...options });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(`${path.basename(program)} ${args[0] ?? ""} ended with ${done.status}.`);
  return done.stdout?.toString().trim();
}

export const tauri = (args, options) =>
  run(process.execPath, [path.join(root, "node_modules/@tauri-apps/cli/tauri.js"), ...args], options);

/** Write the signature of a file beside it, with the key from the environment. */
export function sign(file, version) {
  // Its own words include the signature, which nobody needs in a log.
  tauri(["signer", "sign", ...(version ? ["--app-version", version] : []), path.resolve(file)], { stdio: ["ignore", "ignore", "inherit"] });
  return readFileSync(`${file}.sig`, "utf8").trim();
}

export function describe(file) {
  return {
    name: path.basename(file),
    size: statSync(file).size,
    sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
  };
}

/** `--name value` from the command line. */
export function options(names) {
  const given = {};
  const words = process.argv.slice(2);
  while (words.length) {
    const [word, value] = words.splice(0, 2);
    const name = word.replace(/^--/, "");
    if (!word.startsWith("--") || !names.includes(name) || value === undefined) {
      throw new Error(`Use ${names.map((n) => `--${n} …`).join(" ")}`);
    }
    given[name] = value;
  }
  return given;
}
