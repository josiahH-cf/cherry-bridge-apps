// Stands in for our update address, on the test machine itself.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TEST_ADDRESS } from "../build/lib.mjs";

const flip = (bytes, place) => {
  const changed = Buffer.from(bytes);
  changed[place] ^= 1;
  return changed;
};

/** A base64 text with one letter changed. */
const changeLetter = (text) => {
  const bytes = Buffer.from(text);
  const place = Math.floor(bytes.length / 2);
  bytes[place] = bytes[place] === 65 ? 66 : 65;
  return bytes;
};

/**
 * Serve the update of one build. Nothing is offered until `offer` says what:
 * "good", or the good one with exactly one thing changed on the way.
 */
export async function serveUpdates(app, folder, updateName) {
  const read = (name) => readFileSync(path.join(folder, name));
  const good = { "update.json": read("update.json"), "update.json.sig": read("update.json.sig"), [updateName]: read(updateName) };
  const offers = {
    none: {},
    good,
    "changed installer": { ...good, [updateName]: flip(good[updateName], Math.floor(good[updateName].length / 2)) },
    "changed update.json": { ...good, "update.json": flip(good["update.json"], good["update.json"].indexOf('"notes": "') + 12) },
    "changed update.json.sig": { ...good, "update.json.sig": changeLetter(good["update.json.sig"]) },
    "changed installer signature": { ...good, "update.json": read("wrong-inside.json"), "update.json.sig": read("wrong-inside.json.sig") },
  };
  let now = offers.none;
  let breaksOff = false;
  const asked = [];
  const base = new URL(TEST_ADDRESS);
  const server = createServer((request, answer) => {
    const name = decodeURIComponent(request.url).replace(`${base.pathname}${app}/`, "");
    asked.push(name);
    const body = Object.hasOwn(now, name) ? now[name] : null;
    if (!body) return answer.writeHead(404).end();
    answer.writeHead(200, { "content-length": body.length });
    if (breaksOff && name === updateName) {
      return answer.write(body.subarray(0, body.length / 2), () => setTimeout(() => answer.destroy(), 200));
    }
    answer.end(body);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(base.port, base.hostname, resolve));
  return {
    asked,
    offer(what) {
      if (!Object.hasOwn(offers, what)) throw new Error(`There is no offer “${what}”.`);
      now = offers[what];
    },
    breakOff(yes) {
      breaksOff = yes;
    },
    close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))),
  };
}
