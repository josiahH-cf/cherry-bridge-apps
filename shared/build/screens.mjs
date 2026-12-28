// Makes the screens of one app: node shared/build/screens.mjs <app>
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readApp, root } from "./lib.mjs";

/** Puts them into the app's own `dist`, or into another folder. */
export async function screens(app, to = path.join(readApp(app).folder, "dist")) {
  const from = readApp(app).folder;
  await rm(to, { recursive: true, force: true });
  await build({
    entryPoints: [path.join(from, "ui/main.ts")],
    outdir: to,
    bundle: true,
    format: "esm",
    minify: true,
    target: ["chrome120", "safari16"],
    logLevel: "warning",
  });
  await cp(path.join(from, "ui/index.html"), path.join(to, "index.html"));
  await cp(path.join(root, "shared/ui/mark.png"), path.join(to, "mark.png"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await screens(process.argv[2]);
