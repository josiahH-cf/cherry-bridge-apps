// Writes the build page, once the pictures and the files have their addresses, and ends the run.
//
//   node shared/check/page.mjs <folder that result.mjs made>
//
// PICTURES_URL, WINDOWS_URL and MAC_URL hold the addresses. It ends with an error unless every
// planned machine did every step that it can do.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { readJson } from "../build/lib.mjs";
import { problems, summary } from "./result.mjs";

const { title, kind, gathered } = readJson(path.join(process.argv[2], "gathered.json"));
const { PICTURES_URL: pictures, WINDOWS_URL: windows, MAC_URL: mac, GITHUB_STEP_SUMMARY: page } = process.env;
const text = summary({ title, kind, gathered, links: { pictures, windows, mac } });
if (page) appendFileSync(page, text);
else console.log(text);

if (!gathered.passed) {
  console.log("Not everything passed:");
  for (const line of problems(gathered)) console.log(line);
  process.exit(1);
}
const { notTried } = gathered;
console.log(notTried.length ? `What was tried passed. Not tried: ${notTried.map(({ name }) => name).join("; ")}` : "Every step passed.");
