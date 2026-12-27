// The update file of one app: what an older version reads to find a newer one.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { sign, whatsNew } from "./lib.mjs";

/**
 * `installers` holds the address and the signature for each system:
 * {windows: {url, signature}, mac: {url, signature}}. The Mac file is for both chips.
 */
export function updateFile(app, version, installers, date = new Date()) {
  const platforms = {};
  if (installers.windows) platforms["windows-x86_64"] = installers.windows;
  if (installers.mac) platforms["darwin-aarch64"] = platforms["darwin-x86_64"] = installers.mac;
  return {
    app: app.id,
    version,
    notes: whatsNew(app, version).join(" "),
    pub_date: date.toISOString(),
    platforms,
  };
}

export function writeSigned(folder, name, content, version) {
  const file = path.join(folder, name);
  writeFileSync(file, JSON.stringify(content, null, 2) + "\n");
  sign(file, version);
  return file;
}
