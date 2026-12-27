// Runs a script once for every app, with the app's ID in place of {app}:
//   node shared/build/each.mjs <script> [words with {app}]
import { allApps, run } from "./lib.mjs";

const [script, ...words] = process.argv.slice(2);
for (const app of allApps()) run(process.execPath, [script, ...words.map((word) => word.replaceAll("{app}", app))]);
