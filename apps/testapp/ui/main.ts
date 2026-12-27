import { invoke } from "@tauri-apps/api/core";
import { start } from "../../../shared/ui/shared.ts";
import "../../../shared/ui/look.css";

const note = document.querySelector<HTMLTextAreaElement>("#note")!;
const saved = document.querySelector("#saved")!;
const file = document.querySelector("#file")!;

let waiting: number | undefined;

async function save() {
  clearTimeout(waiting);
  if (note.disabled) return; // it never opened, so there is nothing to save
  try {
    await invoke("save_note", { text: note.value });
    saved.textContent = "Saved on this computer.";
  } catch {
    saved.textContent = "This note couldn't be saved.";
  }
}

note.addEventListener("input", () => {
  saved.textContent = "";
  clearTimeout(waiting);
  waiting = window.setTimeout(save, 300);
});

document.querySelector("#read-file")!.addEventListener("click", async () => {
  try {
    file.textContent = `The file says: ${(await invoke<string>("home_file")).trim()}`;
  } catch (problem) {
    file.textContent = `The file couldn't be read: ${problem}`;
  }
});

try {
  note.value = await invoke<string>("note");
  note.disabled = false;
} catch {
  saved.textContent = "Your note can't be opened with this version, so it stays as it is.";
}
await start({ save });
