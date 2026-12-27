// Signs one throwaway file with the key for updates, and checks it with the same code as every app.
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { root, run, sign } from "../build/lib.mjs";

const key = path.join(root, "shared/update-key.pub");
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) throw new Error("UPDATE_KEY isn't set up yet.");
if (!existsSync(key)) throw new Error("shared/update-key.pub isn't in the project yet.");
const folder = mkdtempSync(path.join(tmpdir(), "signing-test-"));
const file = path.join(folder, "throwaway.txt");
writeFileSync(file, `Made only to try the key, ${new Date().toISOString()}\n`);
sign(file);
cpSync(key, path.join(folder, "key.pub"));
run("cargo", ["run", "-q", "-p", "cherry-core", "--example", "genuine", "--", file, `${file}.sig`, path.join(folder, "key.pub")]);
console.log("The key works, and every app that carries its public half accepts it.");
