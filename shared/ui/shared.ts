// What every app's window has: its version, updates, and the settings with "Remove this app".

import { invoke } from "@tauri-apps/api/core";

/** How this copy came onto the computer. */
export type Copy = "windows" | "store" | "mac" | "mac-not-installed" | "loose";

export interface About {
  name: string;
  version: string;
  copy: Copy;
}

interface Offer {
  version: string;
  new: string;
}

type Problem = "no-answer" | "not-genuine" | "not-installed";

interface Options {
  /** Runs before this copy closes for an update or a removal, so nothing typed gets lost. */
  save?: () => Promise<void>;
  /** How a person can keep what matters to them, where Windows deletes the saved data without asking. */
  beforeRemoval?: string;
}

const NOT_GENUINE = "This update didn't check out, so nothing was changed.";

const FINDING: Record<Problem, string> = {
  "no-answer": "There was no answer. Check your internet connection and try again.",
  "not-genuine": NOT_GENUINE,
  "not-installed": "The update can't be read, so nothing was changed.",
};

const INSTALLING: Record<Problem, string> = {
  "no-answer": "The connection broke off, so nothing was changed. The app asks again when you open it next time.",
  "not-genuine": NOT_GENUINE,
  "not-installed": "This computer didn't let the update in, so nothing was changed.",
};

/** One element with its text and children. Text never becomes HTML. */
export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: { id?: string; className?: string; text?: string; click?: () => void } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (options.id) element.id = options.id;
  if (options.className) element.className = options.className;
  if (options.text) element.textContent = options.text;
  if (options.click) element.addEventListener("click", options.click);
  element.append(...children);
  return element;
}

/**
 * Fill the window around the app's own `<main>`. Resolves when the window can be used. The look for
 * a newer version goes on after that.
 */
export async function start({ save = async () => {}, beforeRemoval }: Options = {}): Promise<About> {
  const about = await invoke<About>("about");
  const main = document.querySelector("main")!;
  const settings = make("section", { id: "settings" });
  settings.hidden = true;

  const open = make("button", { className: "quiet", text: "Settings" });
  open.addEventListener("click", () => {
    settings.hidden = !settings.hidden;
    main.hidden = !settings.hidden;
    open.textContent = settings.hidden ? "Settings" : "Back";
  });
  const mark = make("img");
  mark.src = "mark.png";
  mark.alt = "";
  main.before(make("header", {}, mark, make("h1", { text: about.name }), open));
  main.after(settings);

  settings.append(make("h2", { text: "Settings" }), removal(about, save, beforeRemoval));
  settings.after(updates(about, save));

  if (about.copy === "mac-not-installed") {
    main.prepend(
      make("p", {
        className: "notice",
        text: `Drag ${about.name} to your Applications folder first, and open it there. It can't be updated here.`,
      }),
    );
  }
  return about;
}

function updates(about: About, save: () => Promise<void>): HTMLElement {
  const status = make("p", { id: "status" });
  status.setAttribute("role", "status");
  const say = (text: string) => (status.textContent = text);
  const footer = make("footer", {}, make("p", { text: `Version ${about.version}` }));
  if (about.copy === "store") {
    say("The Microsoft Store updates this copy.");
    footer.append(status);
    return footer;
  }
  if (about.copy === "mac-not-installed") return footer;

  const check = make("button", { className: "quiet", text: "Check for updates" });
  const look = async (asked: boolean) => {
    check.disabled = true;
    if (asked) say("Looking for a newer version…");
    try {
      const offer = await invoke<Offer | null>("find_update");
      say(offer ? `Version ${offer.version} is ready.` : asked ? "You have the newest version." : "");
      if (offer) offerUpdate(about, offer, say, save);
    } catch (problem) {
      // Without the internet the app opens as always. Only someone who asked wants to know.
      say(asked || problem === "not-genuine" ? words(FINDING, problem) : "");
    } finally {
      check.disabled = false;
    }
  };
  check.addEventListener("click", () => void look(true));
  footer.append(check, status);
  void look(false);
  return footer;
}

function offerUpdate(about: About, offer: Offer, say: (text: string) => void, save: () => Promise<void>) {
  const progress = make("p", { className: "small" });
  const later = make("button", { className: "quiet", text: "Not now", click: () => dialog.remove() });
  const update = make("button", {
    text: "Update",
    click: async () => {
      update.disabled = later.disabled = true;
      progress.textContent = `Loading version ${offer.version}. The app closes and opens again by itself.`;
      try {
        await save();
        await invoke("install_update");
      } catch (problem) {
        dialog.remove();
        say(words(INSTALLING, problem));
      }
    },
  });
  const dialog = ask(
    `${about.name} ${offer.version} is ready`,
    [
      make("p", {}, make("strong", { text: "What is new: " }), make("span", { text: offer.new })),
      make("p", { text: `You have version ${about.version}. Do you want to update now?` }),
      progress,
    ],
    [update, later],
  );
  dialog.addEventListener("cancel", (event) => {
    if (update.disabled) event.preventDefault();
  });
}

function words(from: Record<Problem, string>, problem: unknown): string {
  return from[problem as Problem] ?? from["not-installed"];
}

function removal({ name, copy }: About, save: () => Promise<void>, before?: string): HTMLElement {
  const part = make("div", { className: "card" }, make("h3", { text: "Remove this app" }));
  const say = (text: string, className?: string) => part.append(make("p", { text, className }));
  if (copy === "store") {
    say(`This copy came from the Microsoft Store. Windows removes it, and it doesn't ask first.`);
    say(`When you remove it, Windows deletes your saved data too.${before ? ` ${before}` : ""}`, "notice");
    return part;
  }
  if (copy === "mac-not-installed" || copy === "loose") {
    say("This copy isn't installed, so there is nothing to remove.");
    return part;
  }
  say("It asks if you want to keep or delete your saved data.");
  part.append(make("button", { className: "danger", text: `Remove ${name}`, click: () => askRemoval(name, save) }));
  if (copy === "mac") {
    say("If you throw the app in the Trash instead, it doesn't ask. Your saved data stays on this Mac.", "notice");
  } else {
    say("Windows asks the same when you remove the app in the Windows settings.", "notice");
  }
  return part;
}

function askRemoval(name: string, save: () => Promise<void>) {
  const problem = make("p", { className: "small" });
  problem.setAttribute("role", "status");
  const remove = (keepData: boolean) => async () => {
    for (const button of buttons) button.disabled = true;
    try {
      if (keepData) await save();
      await invoke("remove_app", { keepData });
    } catch {
      problem.textContent = `${name} couldn't be removed, so nothing was changed.`;
      if (navigator.userAgent.includes("Mac")) problem.textContent += " Throw it in the Trash instead.";
      for (const button of buttons) button.disabled = false;
    }
  };
  const buttons = [
    make("button", { text: "Remove and keep my data", click: remove(true) }),
    make("button", { className: "danger", text: "Remove and delete my data", click: remove(false) }),
    make("button", { className: "quiet", text: "Cancel", click: () => dialog.remove() }),
  ];
  const dialog = ask(
    `Remove ${name}?`,
    [
      make("p", { text: "Do you want to keep your saved data? If you keep it, a new install finds it again. If you delete it, nothing of the app is left." }),
      problem,
    ],
    buttons,
  );
  buttons[2].focus(); // the Enter key alone must not remove anything
}

/** A question over the whole window. */
export function ask(title: string, text: Node[], buttons: HTMLButtonElement[]): HTMLDialogElement {
  document.querySelector("dialog")?.remove();
  const heading = make("h2", { id: "question", text: title });
  const dialog = make("dialog", {}, heading, ...text, make("div", { className: "buttons" }, ...buttons));
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
