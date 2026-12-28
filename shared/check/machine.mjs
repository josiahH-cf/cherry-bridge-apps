// What the check does the same way on Windows and on a Mac.
import { execFile, spawn, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const later = promisify(execFile);

/** Run a program and return what it says. */
export function ask(program, args, { seconds = 60, ok = [0], ...options } = {}) {
  const done = spawnSync(program, args, { encoding: "utf8", timeout: seconds * 1000, windowsHide: true, ...options });
  if (done.error) throw done.error;
  if (!ok.includes(done.status)) {
    throw new Error(`${path.basename(program)} ended with ${done.status}: ${(done.stderr || done.stdout || "").trim().slice(-400)}`);
  }
  return (done.stdout ?? "").trim(); // there is none when nobody wanted to hear it
}

/** Start a program that goes on by itself. */
export function start(program, args = [], options = {}) {
  const child = spawn(program, args, { detached: true, stdio: "ignore", ...options });
  child.on("error", (problem) => console.log(`${path.basename(program)} didn't start: ${problem.message}`));
  child.unref();
}

/**
 * The screen reader's view of any window. It never blocks this program, because the app may be
 * loading an update from it at the same time.
 */
export function driver(program) {
  const run = async (words, env = {}) => {
    try {
      return (await later(program, words, { timeout: 90_000, maxBuffer: 1 << 26, env: { ...process.env, ...env } })).stdout;
    } catch (problem) {
      throw new Error(problem.stderr?.trim() || problem.message);
    }
  };
  const use = (...words) => run(words);
  return {
    see: async (window) => JSON.parse(await use("see", window)),
    press: (window, name) => use("press", window, name),
    /** Into the first field, or into the one with this name. */
    type: (window, text, name) => use("type", window, text, ...(name ? [name] : [])),
    /** Scroll to a text, so that the picture has it. */
    show: (window, text) => use("show", window, text),
    signIn: (window, { name, secret }) => run(["sign-in", window, name], { UI_SECRET: secret }).then((said) => said.trim()),
    closeWindow: (window) => use("close", window),
    windows: async () => JSON.parse(await use("list")),
  };
}

/** Everything below a folder whose own name fits. It doesn't look inside what it found. */
export function find(folder, fits, depth) {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return []; // it isn't there, or belongs to someone else
  }
  return entries.flatMap((entry) => {
    const place = path.join(folder, entry.name);
    if (fits(entry.name)) return [place];
    return depth > 1 && entry.isDirectory() ? find(place, fits, depth - 1) : [];
  });
}

/** Does this name belong to the app? */
export const belongsTo = ({ name, program, bundleId }) => {
  const ours = [name, program, bundleId].map((n) => n.toLowerCase());
  return (file) => ours.some((n) => file.toLowerCase().includes(n));
};
