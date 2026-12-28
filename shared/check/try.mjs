// Tries one app on this Windows computer or Mac and leaves pictures and `seen.json`.
//
//   node shared/check/try.mjs --from <what build.mjs made> --out <folder> [--only install,open]
//
// It ends well also when a step failed. `result.mjs` reads what was seen and decides.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { options, readApp, readJson } from "../build/lib.mjs";
import { macMachine } from "./mac.mjs";
import { serveUpdates } from "./server.mjs";
import { trySteps } from "./steps.mjs";
import { windowsMachine } from "./windows.mjs";

const { from: given, out, only } = options(["from", "out", "only"]);
const from = path.resolve(given);
const pictures = path.resolve(out);
mkdirSync(pictures, { recursive: true });
const build = readJson(path.join(from, "build.json"));
const machine = (process.platform === "win32" ? windowsMachine : macMachine)(build, { from, pictures });
console.log(`${build.name} on ${machine.system}`);

const server = build.newer ? await serveUpdates(build.app, path.join(from, "served"), build.update) : { offer() {}, close() {} };
const own = await import(pathToFileURL(path.join(readApp(build.app).folder, "check.mjs")));
const seen = await trySteps(machine, build, server, own, { only: only?.split(",") });
await server.close();
writeFileSync(path.join(pictures, "seen.json"), JSON.stringify({ app: build.app, name: build.name, kind: machine.kind, system: machine.system, ...seen }, null, 2));
process.exit(0); // also when something it started is still open
