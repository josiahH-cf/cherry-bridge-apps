// Makes the screens of one app: node shared/build/screens.mjs <app>
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));

export async function screens(app) {
  const from = path.join(root, "apps", app);
  const to = path.join(from, "dist");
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
