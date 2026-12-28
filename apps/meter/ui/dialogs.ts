// The questions that open over the main screen: one project, and a problem.

import { ask as open, make } from "../../../shared/ui/shared.ts";
import { act, say } from "./act.ts";
import { type Letter, type Project, type Screen, ask } from "./meter.ts";
import { amount, judgeFields } from "./parts.ts";
import { month } from "./words.ts";

/** Rename, combine, separate and hide one project, and change the answer about it. */
export function projectDialog(screen: Screen, project: Project) {
  const { id, name, copies, hidden } = project;
  const others = screen.view.projects.filter((other) => other.id !== id);
  const parts: HTMLElement[] = [make("p", { text: amount(project) })];
  const done = (what: string, more: Record<string, unknown>, words: string) => async () => {
    dialog.close();
    await act(what, { project: id, ...more });
    say(words);
  };

  const field = make("input", { id: "name" });
  field.value = name;
  field.maxLength = 80;
  const label = make("label", { text: "Name" });
  label.htmlFor = field.id;
  field.setAttribute("aria-label", "Name");
  const rename = make("form", { className: "fields" }, make("div", { className: "field" }, label, field), make("button", { id: "rename", text: "Rename" }));
  rename.addEventListener("submit", (event) => {
    event.preventDefault();
    void done("rename", { name: field.value }, "Renamed.")();
  });
  parts.push(rename);

  // An answer is about a month that is over: the one on the screen, or the one of the last answer.
  const about = screen.month && !screen.so_far ? screen.month : project.verdict?.month;
  if (about) {
    const before = project.verdict?.month === about ? project.verdict : null;
    const fields = judgeFields(project, before, "change");
    parts.push(make("fieldset", {}, make("legend", { text: `Was it worth it in ${month(about)}?` }), ...fields.parts,
      make("button", { id: "change-answer", className: "quiet", text: "Save the answer", click: () => void done("judge", { month: about, ...fields.read() }, "Saved.")() })));
  }

  const boxes = copies.map(({ id, path, system }) => {
    const box = make("input", { id: `copy-${id}` });
    Object.assign(box, { type: "checkbox", value: String(id) });
    const words = `${path || "Without a folder"}${system ? ` (${system})` : ""}`;
    return { box, row: make("label", { className: "choice path" }, box, make("span", { text: words })) };
  });
  if (copies.length > 1) {
    const separate = make("button", { id: "separate", className: "quiet", text: "Separate" });
    const chosen = () => boxes.filter(({ box }) => box.checked).map(({ box }) => Number(box.value));
    const look = () => (separate.disabled = !chosen().length || chosen().length === copies.length);
    for (const { box } of boxes) box.addEventListener("change", look);
    look();
    separate.addEventListener("click", () => void done("separate", { copies: chosen() }, "These folders are a project of their own now.")());
    parts.push(make("fieldset", {}, make("legend", { text: `${copies.length} folders count as this project. Choose the ones that should stand alone.` }), ...boxes.map(({ row }) => row), separate));
  } else {
    parts.push(make("p", { className: "path", text: copies[0]?.path || "Without a folder" }));
  }

  if (others.length) {
    const select = make("select", { id: "into" });
    for (const other of others) {
      const option = make("option", { text: other.name });
      option.value = String(other.id);
      select.append(option);
    }
    const label = make("label", { text: "Same project as" });
    label.htmlFor = select.id;
    parts.push(make("div", { className: "fields" }, make("div", { className: "field" }, label, select),
      make("button", { id: "combine", className: "quiet", text: "Combine", click: () => void done("combine", { into: Number(select.value) }, "Combined. “Separate” takes them apart again.")() })));
  }

  const dialog = open(name, parts, [
    make("button", { id: "hide", className: "quiet", text: hidden ? "Show this project again" : "Hide this project", click: () => void done("hide", { hidden: !hidden }, hidden ? "It is in the list again." : "Hidden. Its cost still counts.")() }),
    make("button", { id: "close", text: "Close", click: () => dialog.close() }),
  ]);
}

/** The person sees every word of the email, and can change it before anything opens. */
export async function reportDialog() {
  const letter = await ask<Letter>("report");
  const subject = make("input", { id: "subject" });
  subject.value = letter.subject;
  const text = make("textarea", { id: "letter" });
  text.value = letter.text;
  text.rows = letter.text.split("\n").length + 1; // every word is there without scrolling
  const label = (words: string, of: HTMLElement) => {
    const label = make("label", { text: words });
    label.htmlFor = of.id;
    return label;
  };
  const said = make("p", { className: "small" });
  said.setAttribute("role", "status");
  const dialog = open("Report a problem", [
    make("p", { text: `This is the whole email to ${letter.to}. Change it as you like. Your email app opens next, and nothing is sent before you send it there.` }),
    make("div", { className: "field" }, label("Subject", subject), subject),
    make("div", { className: "field" }, label("Text", text), text),
    said,
  ], [
    make("button", { id: "email", text: "Open my email app", click: async () => {
      try {
        await ask("email", { subject: subject.value, text: text.value });
        said.textContent = `Your email app should be open now. If it isn't, copy the text and send it to ${letter.to}.`;
      } catch {
        said.textContent = `No email app opened. Copy the text and send it to ${letter.to}.`;
      }
    } }),
    make("button", { id: "copy", className: "quiet", text: "Copy the text", click: () => {
      text.select();
      said.textContent = document.execCommand("copy") ? "Copied." : "Press Ctrl and C to copy it, or Command and C on a Mac.";
    } }),
    make("button", { id: "close", className: "quiet", text: "Close", click: () => dialog.close() }),
  ]);
}
