// Builds one app on Windows or on a Mac.
//
//   node shared/build/build.mjs --app <app> --for check --out <folder>
//     The version of the project and the one after it, made for the install check. They look for
//     updates on the test machine itself. A key is made for this one build and then forgotten.
//
//   node shared/build/build.mjs --app <app> --for release --out <folder>
//     The version of the project as people get it. The real key comes from the environment.
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ADDRESS, TEST_ADDRESS, options, parts, readApp, root, run, tauri } from "./lib.mjs";
import { updateFile, writeSigned } from "./update-file.mjs";
import { screens } from "./screens.mjs";
import { packStoreCopy } from "../windows/store.mjs";

const KEY_FILE = path.join(root, "shared/update-key.pub");
const UNIVERSAL = "universal-apple-darwin";
const LINUX = "x86_64-unknown-linux-musl";
/** What a release needs before anything is built, so that it never ends up unsigned. */
const SIGNING = {
  windows: ["TAURI_SIGNING_PRIVATE_KEY", "WINDOWS_SIGN_COMMAND"],
  mac: [
    "TAURI_SIGNING_PRIVATE_KEY", "APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_SIGNING_IDENTITY",
    "APPLE_API_ISSUER", "APPLE_API_KEY", "APPLE_API_KEY_PATH",
  ],
};
const system = { win32: "windows", darwin: "mac" }[process.platform];

/** The version after this one, for the install check. */
export function after(version) {
  const [major, minor, fix] = parts(version);
  return `${major}.${minor}.${fix + 1}`;
}

/** Where Tauri puts what it built, and the names that people see. */
export function bundles(app, version, system) {
  const dashed = app.name.replaceAll(" ", "-");
  if (system === "windows") {
    const made = `nsis/${app.name}_${version}_x64-setup.exe`;
    return { installer: [made, `${dashed}_${version}_x64-setup.exe`], update: [made, `${dashed}_${version}_x64-setup.exe`] };
  }
  return {
    installer: [`dmg/${app.name}_${version}_universal.dmg`, `${dashed}_${version}_universal.dmg`],
    update: [`macos/${app.name}.app.tar.gz`, `${dashed}_${version}_universal.app.tar.gz`],
  };
}

/** Build one version. Returns its files in `to`, and the signature of the one for updates. */
function build(app, version, { address, key, to }) {
  const settings = path.join(mkdtempSync(path.join(tmpdir(), "settings-")), "tauri.json");
  const { WINDOWS_SIGN_COMMAND: signCommand, APPLE_SIGNING_IDENTITY: signingIdentity } = process.env;
  writeFileSync(settings, JSON.stringify({
    version,
    plugins: { updater: { pubkey: key }, cherry: { address } },
    bundle: { ...(signCommand && { windows: { signCommand } }), ...(signingIdentity && { macOS: { signingIdentity } }) },
  }));
  const target = system === "mac" ? [UNIVERSAL] : [];
  const kind = system === "mac" ? "app,dmg" : "nsis";
  tauri(["build", "--ci", "--config", settings, "--bundles", kind, ...target.flatMap((t) => ["--target", t])], { cwd: app.folder });

  const made = path.join(root, "target", ...target, "release/bundle");
  const { installer, update } = bundles(app, version, system);
  mkdirSync(to, { recursive: true });
  for (const [from, name] of [installer, update]) cpSync(path.join(made, from), path.join(to, name));
  return {
    installer: installer[1],
    update: update[1],
    signature: readFileSync(path.join(made, `${update[0]}.sig`), "utf8").trim(),
    program: path.join(root, "target", ...target, "release", app.program + (system === "windows" ? ".exe" : "")),
  };
}

/**
 * An app for Windows can bring a program that runs in the Linux systems inside of it. It is Rust
 * alone, so Rust's own linker makes it, and it needs nothing from the Linux system. The app's build
 * finds it through an environment variable.
 */
function buildLinuxHelper({ linuxHelper }) {
  if (!linuxHelper || system !== "windows") return;
  const { crate, program, variable } = linuxHelper;
  run("cargo", ["build", "--release", "--locked", "-p", crate, "--bins", "--target", LINUX], {
    env: { ...process.env, CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER: "rust-lld" },
  });
  process.env[variable] = path.join(root, "target", LINUX, "release", program);
}

/** The small program that reads and presses the screens in the install check. */
function buildDriver(to) {
  mkdirSync(to, { recursive: true });
  const cargo = (...more) => run("cargo", ["build", "--release", "-p", "ui-driver", ...more]);
  if (system === "windows") {
    cargo();
    cpSync(path.join(root, "target/release/ui-driver.exe"), path.join(to, "ui-driver.exe"));
  } else {
    const chips = ["aarch64-apple-darwin", "x86_64-apple-darwin"];
    for (const chip of chips) cargo("--target", chip);
    run("lipo", ["-create", "-output", path.join(to, "ui-driver"), ...chips.map((c) => path.join(root, "target", c, "release/ui-driver"))]);
  }
}

function forCheck(app, out) {
  // The private half stays in a folder for temporary files on this machine, and only for this build.
  const secret = mkdtempSync(path.join(tmpdir(), "key-"));
  try {
    const password = randomBytes(16).toString("hex"); // Windows forgets an empty one
    tauri(["signer", "generate", "--ci", "-p", password, "-w", path.join(secret, "test")], { stdio: "ignore" });
    process.env.TAURI_SIGNING_PRIVATE_KEY = readFileSync(path.join(secret, "test"), "utf8").trim();
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = password;
    const key = readFileSync(path.join(secret, "test.pub"), "utf8").trim();

    const [older, newer] = [app.version, after(app.version)];
    app.new[newer] ??= ["This version is only for testing."];
    const files = path.join(out, "files");
    const first = build(app, older, { address: TEST_ADDRESS, key, to: files });
    // Here, because the next version replaces the program.
    const store = system === "windows" ? packStoreCopy(app, older, first.program, path.join(out, "store")) : null;
    const second = build(app, newer, { address: TEST_ADDRESS, key, to: files });

    const served = path.join(out, "served");
    mkdirSync(served, { recursive: true });
    cpSync(path.join(files, second.update), path.join(served, second.update));
    const offer = (signature) =>
      updateFile(app, newer, { [system]: { url: `${TEST_ADDRESS}${app.id}/${second.update}`, signature } });
    writeSigned(served, "update.json", offer(second.signature), newer);
    // Our key signed this one, but the installer's own signature in it is wrong. Only Tauri sees that.
    writeSigned(served, "wrong-inside.json", offer(changeSignature(second.signature)), newer);

    buildDriver(path.join(out, "tools"));
    writeFileSync(path.join(out, "build.json"), JSON.stringify({
      app: app.id, name: app.name, bundleId: app.bundleId, program: app.program, publisher: app.publisher,
      older, newer, new: app.new[newer].join(" "),
      installer: { older: first.installer, newer: second.installer }, update: second.update, store,
    }, null, 2));
  } finally {
    rmSync(secret, { recursive: true, force: true });
  }
}

/** The same signature with one letter changed, still readable as a signature. */
export function changeSignature(signature) {
  const lines = Buffer.from(signature, "base64").toString("utf8").split("\n");
  const place = Math.floor(lines[1].length / 2);
  const letter = lines[1][place] === "A" ? "B" : "A";
  lines[1] = lines[1].slice(0, place) + letter + lines[1].slice(place + 1);
  return Buffer.from(lines.join("\n")).toString("base64");
}

function forRelease(app, out) {
  if (!app.published) throw new Error(`${app.name} is never published.`);
  if (!existsSync(KEY_FILE)) throw new Error("shared/update-key.pub is missing, so no app could check an update.");
  const missing = SIGNING[system].filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Nothing unsigned is published, and these aren't set up yet: ${missing.join(", ")}`);
  const made = build(app, app.version, { address: ADDRESS, key: readFileSync(KEY_FILE, "utf8").trim(), to: path.join(out, "files") });
  buildDriver(path.join(out, "tools"));
  writeFileSync(path.join(out, "build.json"), JSON.stringify({
    app: app.id, name: app.name, bundleId: app.bundleId, program: app.program, publisher: app.publisher,
    signed: true, older: app.version, installer: { older: made.installer }, update: made.update, signature: made.signature,
  }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = options(["app", "for", "out"]);
  if (!system) throw new Error("Apps are built on Windows or on a Mac.");
  const app = readApp(given.app);
  const out = path.resolve(given.out);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // The project has only PNG pictures. This makes the formats that Windows and a Mac want.
  tauri(["icon", "icon.png", "-o", "icons"], { cwd: app.folder });
  await screens(app.id);
  buildLinuxHelper(app);
  ({ check: forCheck, release: forRelease })[given.for](app, out);
  for (const folder of readdirSync(out)) console.log(folder);
}
