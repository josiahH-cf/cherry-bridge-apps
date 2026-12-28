// A Mac, used like a person does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { arch, homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, belongsTo, driver, find, start } from "./machine.mjs";
import { remove, seconds, textOf, until } from "./steps.mjs";

const ASKS = "CoreServicesUIAgent"; // the program that shows the Mac's own questions
const SETTINGS = "System Settings";
const PASSWORD = ["coreautha", "SecurityAgent"]; // the programs that ask for the Mac's owner
const ALLOW = "Open Anyway";
const PRIVACY = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security";
/** What the Mac writes down when an owner of this kind can't give the permission, whatever the password. */
const WRONG_KIND = /\bcoreautha\b.*Code=5100\b/;
const NEEDS_A_PERSON = "This Mac takes the answer only from the owner it was set up with. The check doesn't have that password on a test machine, and the Mac refused an owner that the check added. So a person does this on a real Mac.";

export function macMachine(build, { from, pictures }) {
  const eyes = driver(path.join(from, "tools/ui-driver"));
  const { name, bundleId, program } = build;
  const app = `/Applications/${name}.app`;
  const home = homedir();
  const dataFolder = path.join(home, "Library/Application Support", bundleId);
  const tellFinder = (script) => ask("osascript", ["-e", `with timeout of 120 seconds\ntell application "Finder" to ${script}\nend timeout`], { seconds: 150 });
  /** On a slow test machine Finder can hang. Then it is started again and gets a second try. */
  const finder = async (script) => {
    try {
      return tellFinder(script);
    } catch (problem) {
      if (!/timed out|ETIMEDOUT/.test(problem.message)) throw problem;
      ask("killall", ["Finder"], { ok: [0, 1] }); // the Mac opens it again by itself
      await sleep(seconds(10));
      return tellFinder(script);
    }
  };
  const running = async () => ask("pgrep", ["-x", program], { ok: [0, 1] }) !== "";
  const quarantined = () => ask("xattr", [app]).includes("com.apple.quarantine");
  const says = (words) => eyes.see(name).then((seen) => textOf(seen).includes(words));
  const picture = async (file) => {
    const place = path.join(pictures, file);
    ask("screencapture", ["-x", place]);
    ask("sips", ["-Z", "1440", place]);
    return place;
  };

  /** End everything that waits for an answer, and let the app open without a question. */
  const allowByCommand = async () => {
    const end = (...words) => ask("sudo", ["-n", "pkill", "-9", "-x", ...words], { ok: [0, 1] });
    await eyes.press(ASKS, "Done").catch(() => {}); // there may be none
    for (const waiting of [SETTINGS, ...PASSWORD, "open", program]) end(waiting);
    if (existsSync(app)) ask("xattr", ["-dr", "com.apple.quarantine", app]);
  };

  const closed = async () => {
    await machine.close();
    await until("the app to close", async () => !(await running()), { seconds: 30 });
  };

  /** The first opening can take minutes on a slow machine, and one that hangs never ends by itself. */
  const openPatiently = async () => {
    await until("the app to open", async () => {
      await machine.open();
      try {
        return await until("its window", () => says(`Version ${build.older}`), { seconds: 60, pause: 1000 });
      } catch (problem) {
        await allowByCommand();
        throw problem;
      }
    }, { seconds: 300 });
  };

  /**
   * On some test machines the service that draws icons crashes again and again, and every window
   * with an icon then waits for it. The Mac's question and its settings have icons. Without the
   * service they show a plain one and go on. This helps the machine, and doesn't let the app in.
   */
  const withoutBrokenIcons = () => {
    const service = `gui/${userInfo().uid}/com.apple.iconservices.iconservicesagent`;
    const state = ask("launchctl", ["print", service], { ok: [0, 3, 113] });
    if (!/successive crashes = [1-9]|last terminating signal = Abort/.test(state)) return "";
    for (const word of ["bootout", "disable"]) spawnSync("launchctl", [word, service], { stdio: "ignore", timeout: 60_000 });
    return " The service that draws icons kept crashing on this test machine, so it was switched off, and some icons look plain.";
  };

  /** When the Mac's own settings crash on a test machine, its message about that takes the keyboard. */
  const endCrashMessages = () => {
    ask("defaults", ["write", "com.apple.CrashReporter", "DialogType", "none"]);
    ask("pkill", ["-x", "UserNotificationCenter"], { ok: [0, 1] });
  };

  const endSettings = async () => {
    ask("pkill", ["-x", SETTINGS], { ok: [0, 1] });
    await sleep(seconds(3));
    ask("pkill", ["-9", "-x", SETTINGS], { ok: [0, 1] });
  };
  /**
   * On a slow machine the settings can need minutes for their first start. They get it before the
   * Mac looks through the app, because both together can take far longer.
   */
  const warmSettings = async () => {
    start("open", ["-g", "-a", SETTINGS]);
    await until("the settings to start", () => eyes.see(SETTINGS), { seconds: 600, pause: 3000 }).catch(endSettings);
  };
  /** Open the place in the settings that offers to open the app. Settings that hang are started again. */
  const openPrivacy = async () => {
    let started = 0;
    await until(`“${ALLOW}” in the settings`, async () => {
      if (Date.now() - started > seconds(240)) {
        if (started) await endSettings();
        start("open", [PRIVACY]);
        started = Date.now();
      }
      return (await eyes.see(SETTINGS))?.some((s) => s.name === ALLOW);
    }, { seconds: 700, pause: 2000 });
  };

  /** An owner of this Mac whose password we know, because it was made right here. */
  const makeOwner = () => {
    const owner = { name: "cherryowner", secret: randomBytes(10).toString("hex") };
    ask("sudo", ["-n", "sysadminctl", "-addUser", owner.name, "-password", owner.secret, "-admin"]);
    try {
      knows(owner); // it says nothing itself when it couldn't make one
    } catch {
      ask("sudo", ["-n", "dscl", ".", "-passwd", `/Users/${owner.name}`, owner.secret]);
      knows(owner);
    }
    return owner;
  };
  const knows = ({ name, secret }) => {
    const { status } = spawnSync("dscl", [".", "-authonly", name, secret], { stdio: "ignore" });
    if (status !== 0) throw new Error(`the Mac doesn't accept the password of ${name}`);
  };

  /** The program that shows the question for the Mac's owner, or nothing. */
  const ownerQuestion = async () => {
    for (const one of PASSWORD) if (await eyes.see(one)) return one;
  };
  /** The settings aren't the last word: the Mac asks once more whether to open the app. */
  const agreeAgain = async () => {
    if ((await eyes.see(ASKS))?.some((s) => s.name === ALLOW)) await eyes.press(ASKS, ALLOW);
  };
  /** What the Mac wrote down about the answer. It is kept beside the pictures, without the password. */
  const ownerLog = (since, { secret }) => {
    const minutes = Math.ceil((Date.now() - since) / 60_000) + 1;
    const about = 'process IN {"coreautha", "SecurityAgent"} OR (process == "opendirectoryd" AND category == "auth")';
    const all = ask("sudo", ["-n", "log", "show", "--last", `${minutes}m`, "--info", "--debug", "--style", "compact", "--predicate", about], { ok: [0, 1, 64], seconds: 300, maxBuffer: 1 << 29 });
    const noise = /\(TCC\)|com\.apple\.TCC|xpc:connection/;
    const kept = all.split("\n").filter((line) => !noise.test(line)).join("\n").replaceAll(secret, "(the password)");
    writeFileSync(path.join(pictures, "owner.txt"), kept.slice(-2_000_000));
    return kept;
  };
  let waiting = null; // what the settings led to: the question for the "owner", or the "app" itself

  const machine = {
    ...eyes,
    kind: "mac",
    system: `macOS ${ask("sw_vers", ["-productVersion"])}, ${arch() === "arm64" ? "Apple chip" : "Intel chip"}`,
    picture,
    running,
    dataFolder,
    settingsSay: "If you throw the app in the Trash instead, it doesn't ask. Your saved data stays on this Mac.",
    leftByTheSystem: "The Mac keeps the downloaded installer and its own records.",

    async install(file, take) {
      // A browser marks what it downloads, and then the Mac checks it at the first opening.
      const download = path.join(home, "Downloads", file);
      mkdirSync(path.dirname(download), { recursive: true });
      copyFileSync(path.join(from, "files", file), download);
      const time = Math.floor(Date.now() / 1000).toString(16);
      ask("xattr", ["-w", "com.apple.quarantine", `0081;${time};Safari;${randomUUID().toUpperCase()}`, download]);
      ask("open", [download]);
      const volume = `/Volumes/${name}`;
      await until("the disk image to open", async () => existsSync(`${volume}/${name}.app`), { seconds: 240 });
      assert.ok(existsSync(`${volume}/Applications`), "The disk image doesn't show the Applications folder");
      await sleep(seconds(3)); // Finder draws its window and then the icons
      await take();
      await finder(`duplicate (POSIX file "${volume}/${name}.app" as alias) to (POSIX file "/Applications" as alias) with replacing`);
      await until("the app in the Applications folder", async () => existsSync(`${app}/Contents/MacOS/${program}`));
      const chips = ask("lipo", ["-archs", `${app}/Contents/MacOS/${program}`]).split(" ").sort().join(" ");
      assert.equal(chips, "arm64 x86_64", "The app isn't for both chips");
      assert.ok(quarantined(), "The app lost the mark of a download");
      try {
        tellFinder(`eject (disk "${name}")`);
      } catch {
        ask("hdiutil", ["detach", "-force", volume], { ok: [0, 1, 16] }); // the app is copied, so this only tidies up
      }
      return "Finder copied the app from the disk image to the Applications folder. No password was asked. The same file is for Apple and Intel chips.";
    },

    /** Up to the question for the owner. That is what everybody sees until the app is signed. */
    async asksPermission(take) {
      if (ask("spctl", ["--status"], { ok: [0, 1] }).includes("disabled")) ask("sudo", ["-n", "spctl", "--global-enable"], { ok: [0, 1] });
      endCrashMessages();
      const icons = withoutBrokenIcons();
      await warmSettings();
      start("open", [app]); // it waits until the question is answered
      const question = await until("the Mac's question about the app", async () => {
        if (await says(`Version ${build.older}`)) throw new Error("The app opened without a question.");
        // A slow machine first looks through the whole app. Its progress names the app too.
        const seen = await eyes.see(ASKS);
        const text = textOf(seen);
        if (!text.includes(name) || !seen.some((s) => s.name.trim() === "Done" && s.enabled)) return false;
        await eyes.press(ASKS, "Done");
        return text.match(/“[^]*privacy\./)?.[0] ?? text;
      }, { seconds: 300, pause: 2000 });
      await openPrivacy();
      await eyes.press(SETTINGS, ALLOW);
      waiting = await until("the Mac to go on", async () => {
        await agreeAgain();
        return (await ownerQuestion()) ? "owner" : (await says(`Version ${build.older}`)) && "app";
      }, { seconds: 300, pause: 2000 });
      await take();
      return `At the first opening the Mac said: ${question} Its settings then offered “${ALLOW}”${waiting === "owner" ? ", and after that it asked for the name and password of its owner" : ""}.${icons}`;
    },

    /**
     * Only a person's keys and clicks count here. A command that lets the app in would show nothing
     * about what a person sees, so `recover` helps only the steps after this one.
     */
    async opensAfterPermission(take) {
      assert.ok(waiting, "The step before didn't get this far");
      if (waiting === "owner") {
        const since = Date.now();
        const owner = makeOwner();
        // Nothing is sent before the whole name is there, so this can be tried again.
        const arrived = await until("the name to arrive", async () => {
          endCrashMessages();
          return eyes.signIn(await ownerQuestion(), owner);
        }, { seconds: 90, pause: 3000 });
        await picture("answer.png").catch(() => {});
        const answer = await until("the Mac to take the answer", async () => {
          if (!(await ownerQuestion())) return "taken";
          return WRONG_KIND.test(ownerLog(since, owner)) && "wrong kind";
        }, { seconds: 180, pause: 10_000 }).catch((problem) => assert.fail(`The Mac didn't take the answer, and didn't write down why: ${arrived}. ${problem.message}`));
        if (answer === "wrong kind") return { leftOut: NEEDS_A_PERSON };
      }
      let last = Date.now();
      await until("the app to open", async () => {
        if (await says(`Version ${build.older}`)) return true;
        await agreeAgain();
        // It was allowed, but some Macs then wait to be told again.
        if (Date.now() - last > seconds(60)) start("open", [app]), (last = Date.now());
        return false;
      }, { seconds: 300, pause: 2000 });
      await take();
      await closed();
      ask("osascript", ["-e", `tell application "${SETTINGS}" to quit`], { ok: [0, 1] });
      // Once is enough: the second time it opens like every other app.
      let again = false;
      await machine.open();
      await until("the app to open again", async () => {
        if (textOf(await eyes.see(ASKS)).includes(name)) await eyes.press(ASKS, "Done"), (again = true);
        return again || says(`Version ${build.older}`);
      }, { seconds: 120 });
      assert.equal(again, false, "The Mac asked a second time");
      await closed();
      return `${waiting === "owner" ? "The Mac took the name and password of its owner, and then the app opened." : "Then the app opened."} The second time it opened without a question.`;
    },

    async stop() {
      ask("pkill", ["-9", "-x", program], { ok: [0, 1] });
      await until("the app to end", async () => !(await running()), { seconds: 30 });
    },
    async recover(file) {
      await allowByCommand();
      if (!(await machine.version())) await machine.installQuickly(file);
      await openPatiently();
      await closed();
      return "The step before didn't get the app open, so a command let it in.";
    },
    /** What the app says about itself, or null when it isn't installed. */
    version: async () => (existsSync(app) ? ask("defaults", ["read", `${app}/Contents/Info`, "CFBundleShortVersionString"]) : null),
    async installQuickly(file) {
      const place = mkdtempSync(path.join(tmpdir(), "disk-"));
      ask("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", place, path.join(from, "files", file)], { seconds: 120 });
      try {
        await remove(app); // another version may be there
        ask("ditto", [`${place}/${name}.app`, app], { seconds: 120 });
      } finally {
        ask("hdiutil", ["detach", "-force", place], { ok: [0, 1, 16] });
      }
    },
    async open() {
      start("open", [app]);
      if (!build.signed) return;
      // A signed app gets only the usual question for a download, and "Open" answers it.
      await until("the app or the usual question", async () => {
        if (await says(`Version ${build.older}`)) return true;
        await eyes.press(ASKS, "Open").catch(() => {});
        return false;
      });
    },
    close: () => eyes.closeWindow(name),

    async left() {
      const fits = belongsTo(build);
      const temporary = ["DARWIN_USER_TEMP_DIR", "DARWIN_USER_CACHE_DIR"].map((folder) => ask("getconf", [folder]));
      const places = [
        ...find("/Applications", fits, 1),
        ...find(path.join(home, "Applications"), fits, 1),
        ...find(path.join(home, "Library"), fits, 3),
        ...temporary.flatMap((folder) => find(folder, fits, 1)),
      ];
      // What the Mac itself writes down about apps that ran.
      const macOwn = /\/(com\.apple\.sharedfilelist|Biome|Metadata|DiagnosticReports|DuetExpertCenter|Daemon Containers)\//;
      return places.filter((place) => !macOwn.test(place)).sort();
    },

    /** A page of ours opened in the person's browser. It would only cover the next pictures. */
    async closeBrowser() {
      await sleep(seconds(5));
      for (const browser of ["Safari", "Google Chrome", "firefox", "Microsoft Edge"]) ask("pkill", ["-9", "-x", browser], { ok: [0, 1] });
    },
    /** The Mac asks before an app uses the Downloads folder for the first time. */
    async allowFolder() {
      await eyes.press("UserNotificationCenter", "Allow").catch(() => {}); // there may be no question
    },
    async emailApp(open) {
      const runs = () => ask("pgrep", ["-x", "Mail"], { ok: [0, 1] }) !== "";
      await open();
      await until("the Mac's email app", async () => runs(), { seconds: 60 });
      ask("pkill", ["-9", "-x", "Mail"], { ok: [0, 1] });
      return "The Mac's email app opened.";
    },

    async everything() {
      const windows = await eyes.windows();
      const views = [];
      for (const window of [name, ASKS, SETTINGS, ...PASSWORD]) views.push([window, await eyes.see(window).catch((p) => p.message)]);
      const shown = Object.fromEntries(views);
      // When a window of the Mac itself doesn't come, this says what its program waits for.
      for (const one of ["syspolicyd", ASKS, SETTINGS]) {
        if (shown[one] || !ask("pgrep", ["-x", one], { ok: [0, 1] })) continue;
        const { stdout } = spawnSync("sudo", ["-n", "sample", one, "3", "-file", "/dev/stdout"], { encoding: "utf8", timeout: 60_000, maxBuffer: 1 << 27 });
        writeFileSync(path.join(pictures, `${one}.txt`), (stdout ?? "").slice(0, 1_000_000));
      }
      return { windows, views: shown, left: await machine.left() };
    },

    ownSteps: ({ own, ready, close, keep, hasKept }) => [
      ["throw it in the Trash", async (take) => {
        await ready();
        await keep();
        await close();
        await finder(`delete (POSIX file "${app}" as alias)`).catch((problem) => {
          if (existsSync(app)) throw problem; // it is gone, and only the answer came too late
        });
        await until("the app to go", async () => !(await machine.version()));
        assert.ok(existsSync(dataFolder), "The saved data is gone");
        await ready();
        await hasKept();
        await take();
        return `It didn't ask. The saved data stayed, and a new install found ${own.kept.what}.`;
      }],
    ],
  };
  return machine;
}
