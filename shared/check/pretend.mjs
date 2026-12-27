// A machine that exists only in the tests. It has a screen, an app and files, like a real one, and it
// can be told to do one thing wrong. The check has to notice.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";

/** A small PNG picture. `color(x, y)` answers with [red, green, blue]. */
export function png(width, height, color) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(color(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const part = (kind, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(kind), data, Buffer.alloc(4)]); // nobody here reads the checksum
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), part("IHDR", head), part("IDAT", deflateSync(raw)), part("IEND", Buffer.alloc(0))]);
}

export const desktop = png(90, 60, (x, y) => [x, y, 90]);
export const withWindow = png(90, 60, (x, y) => (x > 20 && x < 70 ? [250, 250, 250] : [x, y, 90]));
export const empty = png(90, 60, () => [0, 0, 0]);

export const build = {
  app: "testapp", name: "Cherry Test", bundleId: "ai.cherrybridge.testapp", older: "0.1.0", newer: "0.1.1",
  new: "This version is only for testing.", installer: { older: "0.1.0", newer: "0.1.1" },
};

export function pretend(pictures, wrong = {}) {
  let offered = "none";
  let breaks = false;
  let version = null; // the installed one
  let data = null;
  let rest = false; // a folder that nobody removed
  let screen = null;
  let slow = wrong.slowWindow ? 2 : 0; // the first pictures come too early
  const REFUSED = "This update didn't check out, so nothing was changed.";
  const folder = "/data/ai.cherrybridge.testapp";
  const show = (more) => (screen = { page: "main", status: "", ...screen, ...more });
  const newer = () => offered !== "none" && version === "0.1.0";

  const look = (asked) => {
    if (offered.startsWith("changed update.json") && !wrong.acceptsChanged) show({ status: REFUSED });
    else if (newer()) show({ page: "update" });
    else if (asked) show({ status: "You have the newest version." });
  };
  const remove = (keep) => {
    version = screen = null;
    if (!keep || wrong.losesDataWhenKept) data = null;
    if (wrong.leavesFolder) rest = true;
  };
  const press = {
    "Check for updates": () => look(true),
    "Not now": () => show({ page: "main" }),
    Update() {
      if (breaks) return show({ page: "main", status: wrong.silentWhenBroken ? "" : "The connection broke off, so nothing was changed." });
      if (offered.startsWith("changed") && !wrong.acceptsChanged) return show({ page: "main", status: REFUSED });
      version = "0.1.1";
      if (wrong.updateLosesNote) data = "";
      screen = null;
      show({});
    },
    Settings: () => show({ page: "settings" }),
    "Remove Cherry Test": () => show({ page: "remove" }),
    Cancel: () => show({ page: "settings" }),
    "Remove and keep my data": () => remove(true),
    "Remove and delete my data": () => remove(false),
  };
  const pages = {
    main: () => [{ name: "Check for updates" }, { name: "Settings" }, { name: "", value: data ?? "" }],
    update: () => [{ name: `Cherry Test 0.1.1 is ready What is new: ${build.new} Do you want to update now?` }, { name: "Update" }, { name: "Not now" }],
    settings: () => [{ name: "It asks if you want to keep or delete your saved data. The settings of this machine." }, { name: "Remove Cherry Test" }],
    remove: () => [{ name: "Do you want to keep your saved data?" }, { name: "Remove and keep my data" }, { name: "Remove and delete my data" }, { name: "Cancel" }],
  };
  const machine = {
    kind: "pretend", system: "Pretend", dataFolder: folder, leftByTheSystem: "",
    settingsSay: "The settings of this machine.",
    async see() {
      if (!screen) return null;
      const footer = screen.page === "update" || screen.page === "remove" ? "" : `Version ${version} ${screen.status} ${screen.saved ?? ""}`;
      return [...pages[screen.page](), { name: footer }];
    },
    async press(_, name) {
      const there = screen && pages[screen.page]().some((s) => s.name === name);
      if (!there) throw new Error(`nothing named “${name}” can be pressed`);
      press[name]();
    },
    async type(_, text) {
      data = text;
      show({ saved: "Saved on this computer." });
    },
    async install(file) {
      if (wrong.cantInstall || wrong.neverInstalls) throw new Error("It asked for an administrator");
      version = file;
      return "Installed.";
    },
    async recover(file) {
      if (wrong.neverInstalls) throw new Error("It can't be installed");
      version ??= file;
      return "The step before didn't put the app in its place, so a command did.";
    },
    ...(wrong.unknownOwner && {
      asksPermission: async () => (show({}), "Its settings offered to open it."),
      opensAfterPermission: async () => ({ leftOut: "Nobody knows its owner." }),
    }),
    version: async () => version,
    stop: async () => void (screen = null),
    installQuickly: async (file) => void (version = file),
    running: async () => screen !== null,
    async open() {
      show({});
      look(false);
    },
    close: async () => void (screen = null),
    left: async () => [...(data !== null ? [folder] : []), ...(rest ? ["/apps/Cherry Test"] : [])],
    async picture(file) {
      if (slow-- > 0) return writeFileSync(path.join(pictures, file), empty), path.join(pictures, file);
      const place = path.join(pictures, file);
      writeFileSync(place, wrong.hidesScreen ? empty : screen || file.startsWith("01-") ? withWindow : desktop);
      return place;
    },
    everything: async () => ({ screen }),
    ownSteps: () => [],
  };
  const server = { offer: (what) => void (offered = what), breakOff: (yes) => void (breaks = yes) };
  return { machine, server };
}
