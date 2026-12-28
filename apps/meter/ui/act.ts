// What a button does: ask the app's own part, and then show how everything stands.

import { make } from "../../../shared/ui/shared.ts";
import { type Problem, ask } from "./meter.ts";

const PROBLEMS: Record<Problem, string> = {
  "newer-data": "A newer version of Cherry Meter saved your data, so this one leaves it alone. Update the app to see it.",
  "no-data": "Your saved data can't be opened right now. Nothing was changed. Close the app and open it again.",
  "not-understood": "That didn't work, so nothing was changed.",
  "not-opened": "No program on this computer opened it.",
  "not-saved": "The spreadsheet couldn't be saved in your Downloads folder.",
  "still-reading": "Meter is still reading. Save the spreadsheet when it is done.",
};
export const problemWords = (problem: unknown) => PROBLEMS[problem as Problem] ?? PROBLEMS["not-understood"];

/** What this window shows. Nothing of it is saved. */
export const look = {
  /** The month on the screen, or `null` for the last 30 days. */
  month: null as string | null,
  estimates: false,
  hidden: false,
  /** The fields for the payment are open, also when everything is entered. */
  paying: false,
};

export const status = make("p", { id: "said", className: "small" });
status.setAttribute("role", "status");
export const say = (text: string) => void (status.textContent = text);

let draw = async () => {};
/** The main screen says how it draws itself. */
export const drawWith = (how: () => Promise<void>) => void (draw = how);
export const refresh = () => draw();

export async function act<T = null>(what: string, more: Record<string, unknown> = {}): Promise<T | undefined> {
  say("");
  let answer: T | undefined;
  try {
    answer = await ask<T>(what, more);
  } catch (problem) {
    say(problemWords(problem));
  }
  await refresh();
  return answer;
}
