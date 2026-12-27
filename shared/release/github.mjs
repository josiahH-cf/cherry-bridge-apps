// The few things that releases need from GitHub, through its own `gh` program.
import { spawnSync } from "node:child_process";
import path from "node:path";

export function github(repository = process.env.GITHUB_REPOSITORY) {
  const gh = (args, { missing = false } = {}) => {
    const done = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 28 });
    if (done.error) throw done.error;
    if (done.status === 0) return done.stdout;
    if (missing && /HTTP 404|release not found|no assets match/i.test(done.stderr)) return null;
    throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${done.stderr.trim().slice(-400)}`);
  };
  const api = (where, options) => {
    const said = gh(["api", `repos/${repository}/${where}`], options);
    return said === null ? null : JSON.parse(said);
  };
  return {
    page: (tag) => `https://github.com/${repository}/releases/tag/${tag}`,
    file: (tag, name) => `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(name)}`,
    /** The versions of an app that have a tag, published or not. */
    versions: (app) =>
      api(`git/matching-refs/tags/${app}-v`).map(({ ref }) => ref.slice(`refs/tags/${app}-v`.length)).filter((v) => /^\d+\.\d+\.\d+$/.test(v)),
    commitOf(tag) {
      const { object } = api(`git/ref/tags/${tag}`);
      return object.type === "tag" ? api(`git/tags/${object.sha}`).object.sha : object.sha;
    },
    /** `{draft, prerelease, published_at, assets: [{name, size, digest}]}`, or null. */
    release: (tag) => api(`releases/tags/${tag}`, { missing: true }),
    /** Always a pre-release, never the latest one. */
    create: ({ tag, commit, title, notes, files = [] }) =>
      void gh(["release", "create", tag, ...files, "--repo", repository, "--target", commit, "--title", title, "--notes", notes, "--prerelease", "--latest=false"]),
    download: (tag, name, folder) =>
      gh(["release", "download", tag, "--repo", repository, "--pattern", name, "--dir", folder, "--clobber"], { missing: true }) === null ? null : path.join(folder, name),
    replace: (tag, files) => void gh(["release", "upload", tag, ...files, "--repo", repository, "--clobber"]),
    remove: (tag, name) => void gh(["release", "delete-asset", tag, name, "--repo", repository, "--yes"], { missing: true }),
  };
}
