// Collects the installers that the build page links.
//
//   node shared/check/installers.mjs --built <folder with built-windows and built-mac> --out <folder>
//
// It tells the workflow what to upload for each system. One file alone is uploaded as it is, so
// that nobody has to unpack it.
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { options, readJson } from "../build/lib.mjs";

const { built, out } = options(["built", "out"]);
const all = path.join(out, "all");
mkdirSync(all, { recursive: true });
const found = {};
for (const system of ["windows", "mac"]) {
  const folder = path.join(built, `built-${system}`);
  const files = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((app) => existsSync(path.join(folder, app, "build.json")))
    .map((app) => path.join(folder, app, "files", readJson(path.join(folder, app, "build.json")).installer.older));
  for (const file of files) {
    for (const place of [all, path.join(out, system)]) cpSync(file, path.join(place, path.basename(file)));
  }
  found[system] = files.map((file) => path.join(out, system, path.basename(file)));
}
const several = Object.values(found).some((files) => files.length > 1);
const outputs = [`several=${several}`];
for (const [system, files] of Object.entries(found)) {
  if (files.length) outputs.push(`${system}=${several ? path.join(out, system) : files[0]}`);
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs.join("\n") + "\n");
console.log(outputs.join("\n"));
