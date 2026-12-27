// The install check: what a person does with an app, step by step, on the machine it runs on.
//
// `machine` is Windows or a Mac (`windows.mjs`, `mac.mjs`). It has the same words for both.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { mustShow } from "./picture.mjs";

export const NOTE = "hello";
const REFUSED = "This update didn't check out, so nothing was changed";
const LATEST = "You have the newest version.";
const CHECK = "Check for updates";
export const KEEP = "Remove and keep my data";
export const DELETE = "Remove and delete my data";
/** Without these nothing else works, so the machine helps out when one of them didn't happen. */
const FIRST = ["install", "ask for permission in its settings", "open after the permission", "open"];
const CHANGES = ["changed installer", "changed installer signature", "changed update.json", "changed update.json.sig"];

/** Everything that a window says, in one line. */
export const textOf = (seen) => (seen ?? []).flatMap((s) => [s.name, s.value ?? ""]).join(" ").replace(/\s+/g, " ");
export const noteIn = (seen) => seen?.find((s) => s.value !== null && s.value !== undefined)?.value;

/** The tests of this check are in a hurry. Everywhere else a second is a second. */
export const seconds = (count) => count * 1000 * Number(process.env.CHECK_PATIENCE ?? 1);

/** Ask again and again until `question` answers with something true. */
export async function until(what, question, { seconds: most = 60, pause = 500 } = {}) {
  const end = Date.now() + seconds(most);
  let last;
  do {
    try {
      const answer = await question();
      if (answer) return answer;
    } catch (problem) {
      last = problem;
    }
    await sleep(seconds(pause / 1000));
  } while (Date.now() < end);
  throw new Error(`Waited ${most} seconds for ${what}.${last ? ` ${last.message}` : ""}`);
}

/** The app's window, used like a person does. */
export function window(machine, build) {
  const see = () => machine.see(build.name);
  return {
    see,
    text: async () => textOf(await see()),
    /** Wait until the window says this. */
    says: (words, more) => until(`“${words}” in the window`, async () => textOf(await see()).includes(words), more),
    /** A button can still be on its way, so this waits for it. */
    press: (name, more) => until(`the button “${name}”`, async () => (await machine.press(build.name, name), true), { seconds: 20, ...more }),
    note: async () => noteIn(await see()),
  };
}

/**
 * The names of all steps, and what happens in each. A step returns what a person should know about it,
 * or `{leftOut: "why"}` when it can't be tried on this machine. The pages then say so.
 * `picture()` takes the picture at the right moment. Without it there is one at the end of the step.
 * It has to show a window, except when the app is gone: `picture({ window: false })`.
 */
export function planned(machine, build, server) {
  const app = window(machine, build);
  const { name, older, newer } = build;

  const open = async (version) => {
    await machine.open();
    await app.says(`Version ${version}`, { seconds: 120 });
  };
  const close = async () => {
    await machine.close();
    await until("the app to close", async () => !(await machine.running()), { seconds: 30 });
  };
  /**
   * For the steps that start with an installed app and aren't about installing. An earlier step may
   * have failed halfway, so this puts everything back: the server, the app and its version.
   */
  const ready = async (version = older) => {
    server.offer("none");
    server.breakOff(false);
    if (await machine.running()) await close().catch(() => machine.stop());
    if ((await machine.version()) !== version) {
      await machine.installQuickly(version === newer ? build.installer.newer : build.installer.older);
    }
    await open(version);
  };
  const hasNote = async (wanted) => {
    await until(`the note “${wanted}”`, async () => (await app.note()) === wanted, { seconds: 20 });
  };
  const typeNote = async () => {
    await until("the empty note", async () => (await app.note()) !== undefined);
    // Another window can take the keyboard away for a moment. Each try replaces what is there.
    await until("the note to be typed", async () => (await machine.type(name, NOTE), true), { seconds: 30 });
    await app.says("Saved on this computer.");
  };
  const readyWithNote = async (version) => {
    await ready(version);
    await until("the note", async () => (await app.note()) !== undefined);
    if ((await app.note()) !== NOTE) await typeNote();
  };
  const removed = async (left) => {
    await until("the app to go", async () => {
      const now = await machine.left();
      assert.deepEqual(now, left, `Still there: ${now.join(", ") || "nothing"}`);
      return true;
    }, { seconds: 90, pause: 2000 });
    assert.equal(await machine.running(), false, "The app still runs");
  };
  const data = () => [machine.dataFolder];

  const steps = [
    ["install", async (picture) => machine.install(build.installer.older, picture)],

    ...(machine.asksPermission ? [
      ["ask for permission in its settings", async (picture) => machine.asksPermission(picture)],
      ["open after the permission", async (picture) => machine.opensAfterPermission(picture)],
    ] : []),

    ["open", async () => {
      await open(older);
      return `It shows “Version ${older}”.`;
    }],

    ["type a note", async (picture) => {
      await typeNote();
      await picture();
      await close();
      await open(older);
      await hasNote(NOTE);
      return `The note “${NOTE}” is still there after closing and opening.`;
    }],

    ["find the update", async (picture) => {
      await readyWithNote();
      await app.press(CHECK);
      await app.says(LATEST);
      server.offer("good");
      await app.press(CHECK);
      await app.says(`${name} ${newer} is ready`);
      await app.says(build.new);
      await app.says("Do you want to update now?");
      await picture();
      await app.press("Not now");
      await app.says(`Version ${older}`);
      return `It says what is new in ${newer} and asks.`;
    }],

    ["lose the connection halfway", async (picture) => {
      await readyWithNote();
      server.offer("good");
      server.breakOff(true);
      await app.press(CHECK);
      await app.press("Update");
      await app.says("The connection broke off, so nothing was changed.");
      await picture();
      server.breakOff(false);
      await close();
      // The question comes by itself, and nothing behind it can be read until it is answered.
      await machine.open();
      await app.says(`${name} ${newer} is ready`, { seconds: 120 });
      await app.press("Not now");
      await app.says(`Version ${older}`);
      await hasNote(NOTE);
      return `Version ${older} opened as before with the note, and offered the update again.`;
    }],

    ...CHANGES.map((change) => [`refuse an update (${change})`, async (picture) => {
      await readyWithNote();
      server.offer(change);
      await app.press(CHECK);
      if (change.startsWith("changed installer")) await app.press("Update");
      await app.says(REFUSED, { seconds: 120 });
      await picture();
      await hasNote(NOTE);
      server.offer("none");
      await close();
      await open(older);
      await hasNote(NOTE);
      return `It said “${REFUSED}”. Version ${older} still opens with the note.`;
    }]),

    ["update", async () => {
      await readyWithNote();
      server.offer("good");
      await app.press(CHECK);
      await app.press("Update");
      await app.says(`Version ${newer}`, { seconds: 240 });
      await hasNote(NOTE);
      server.offer("none");
      return `It opened again as version ${newer}, and the note “${NOTE}” is still there.`;
    }],

    ["settings say what happens to the data", async () => {
      await ready(newer);
      await app.press("Settings");
      await app.says("It asks if you want to keep or delete your saved data.");
      await app.says(machine.settingsSay);
      return `They say: “${machine.settingsSay}”`;
    }],

    ["ask to keep or delete the data", async (picture) => {
      await ready(newer);
      await app.press("Settings");
      await app.press(`Remove ${name}`);
      await app.says("Do you want to keep your saved data?");
      const buttons = (await app.see()).map((s) => s.name);
      for (const button of [KEEP, DELETE, "Cancel"]) assert.ok(buttons.includes(button), `There is no “${button}”`);
      await picture();
      await app.press("Cancel");
      assert.equal(await machine.version(), newer, "Cancel removed the app");
      return "“Cancel” leaves everything as it is.";
    }],

    ["remove and keep the data", async (picture) => {
      await readyWithNote(newer);
      await app.press("Settings");
      await app.press(`Remove ${name}`);
      await app.press(KEEP);
      await removed(data());
      await ready();
      await hasNote(NOTE);
      await picture();
      return `Only the data was left. A new install found the note “${NOTE}”.`;
    }],

    ["remove and delete the data", async (picture) => {
      await readyWithNote();
      await app.press("Settings");
      await app.press(`Remove ${name}`);
      await app.press(DELETE);
      await removed([]);
      await picture({ window: false });
      await ready();
      await hasNote("");
      return `Nothing was left. ${machine.leftByTheSystem} A new install starts without a note.`;
    }],

    ...machine.ownSteps({ app, ready, close, typeNote, hasNote, removed, data }),
  ];
  return steps;
}

/**
 * Do every step. One that fails doesn't stop the others, because each brings the app back first.
 * When the app can't be installed in any way there is nothing to try, and the rest stays "not tried".
 */
export async function trySteps(machine, build, server, { only, log = console.log } = {}) {
  const done = [];
  const leftOut = {};
  let help = ""; // what the machine did for the next step, because the one before didn't happen
  const steps = planned(machine, build, server).filter(([name]) => !only || only.includes(name));
  for (const [name, act] of steps) {
    const file = `${String(done.length + 1).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").replace(/-$/, "").toLowerCase()}.png`;
    let picture = null;
    const take = async ({ window = true } = {}) => {
      picture = file;
      // A window can need a moment until all of it is there.
      await sleep(seconds(0.7));
      await until("a picture that shows something", async () => (mustShow(await machine.picture(file), { window }), true), { seconds: 20 });
    };
    const step = { name, passed: false };
    log(`${name} …`);
    try {
      const said = await act(take);
      if (said?.leftOut) {
        leftOut[name] = said.leftOut;
      } else {
        if (!picture) await take();
        Object.assign(step, { passed: true, ...(typeof said === "object" ? said : { says: said }) });
        step.says = `${help}${step.says ?? ""}`;
        help = "";
      }
    } catch (problem) {
      step.says = String(problem.message ?? problem).slice(0, 600);
      step.seen = await machine.everything().catch((p) => String(p));
      // What was on the screen when it went wrong says more than an earlier picture.
      await take().catch(() => {});
    }
    if (leftOut[name]) {
      log(`${name}: not tried. ${leftOut[name]}`);
    } else {
      if (picture) step.picture = picture;
      done.push(step);
      log(`${name}: ${step.passed ? "passed" : "FAILED"}. ${step.says ?? ""}`);
    }
    if (!step.passed && FIRST.includes(name)) {
      try {
        // The later steps can still show whether they work. This one stays what it is.
        help = `${await machine.recover(build.installer.older)} `;
        log("The app is there now, so the next steps go on.");
      } catch (problem) {
        log(`The rest can't be tried: ${problem.message}`);
        break;
      }
    }
  }
  return { steps: done, planned: steps.map(([name]) => name), leftOut };
}
