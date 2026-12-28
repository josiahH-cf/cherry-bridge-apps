// What the install check does with this app. See `shared/check/steps.mjs`.
import { homedir } from "node:os";
import path from "node:path";
import { writeFileSync } from "node:fs";
import { tidy, until } from "../../shared/check/steps.mjs";

const NOTE = "hello";
const noteIn = (seen) => seen?.find((s) => s.value !== null && s.value !== undefined)?.value;

/** What a person leaves in this app. An update keeps it, and only "delete" removes it. */
export const kept = {
  step: "type a note",
  what: `the note “${NOTE}”`,
  file: "note.json",
  async make({ app }) {
    await until("the empty note", async () => noteIn(await app.see()) !== undefined);
    // Another window can take the keyboard away for a moment. Each try replaces what is there.
    await until("the note to be typed", async () => (await app.type(NOTE), true), { seconds: 30 });
    await app.says("Saved on this computer.");
  },
  there: async ({ app }) => noteIn(await app.see()) === NOTE,
  gone: async ({ app }) => noteIn(await app.see()) === "",
};

/** Can this copy read a file in the person's own folder? A Store package might not. */
export async function readsHome({ app, textOf }) {
  const file = path.join(homedir(), "cherry-bridge-test.txt");
  writeFileSync(file, "Hello from the home folder.\n");
  try {
    await app.press("Read the test file");
    const read = await until("an answer about the file", async () => textOf(await app.see()).match(/The file (says: Hello from the home folder|couldn't be read: [^.]*)/)?.[1]);
    return read.startsWith("says") ? null : `the file in the home folder ${read}`;
  } finally {
    tidy(file);
  }
}
