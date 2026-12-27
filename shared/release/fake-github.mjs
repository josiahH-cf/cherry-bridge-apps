// GitHub's part in the tests: releases that live in memory.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function fakeGithub() {
  const releases = new Map();
  const add = (release, file) => {
    const bytes = readFileSync(file);
    const name = path.basename(file);
    release.assets = release.assets.filter((asset) => asset.name !== name);
    release.assets.push({ name, size: bytes.length, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes });
  };
  return {
    releases,
    page: (tag) => `https://github.com/test/apps/releases/tag/${tag}`,
    file: (tag, name) => `https://github.com/test/apps/releases/download/${tag}/${name}`,
    versions: (app) => [...releases.keys()].filter((tag) => tag.startsWith(`${app}-v`)).map((tag) => tag.slice(app.length + 2)),
    commitOf: (tag) => releases.get(tag).commit,
    release: (tag) => releases.get(tag) ?? null,
    create({ tag, commit, title, notes, files = [] }) {
      if (releases.has(tag)) throw new Error(`${tag} exists`);
      const release = { commit, title, notes, draft: false, prerelease: true, published_at: "2027-01-15T12:00:00Z", assets: [] };
      releases.set(tag, release);
      for (const file of files) add(release, file);
    },
    download(tag, name, folder) {
      const asset = releases.get(tag)?.assets.find((a) => a.name === name);
      if (!asset) return null;
      writeFileSync(path.join(folder, name), asset.bytes);
      return path.join(folder, name);
    },
    replace: (tag, files) => files.forEach((file) => add(releases.get(tag), file)),
    remove(tag, name) {
      releases.get(tag).assets = releases.get(tag).assets.filter((a) => a.name !== name);
    },
  };
}
