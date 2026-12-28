// A real Ubuntu inside the Windows of a test machine, with one made-up person in it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { tidy, until } from "../../../shared/check/steps.mjs";

const RELEASES = "https://cdimages.ubuntu.com/ubuntu-base/releases/24.04/release/";
const NAME = "Ubuntu";
const PERSON = "ada";

const wsl = (words, { input, seconds = 180 } = {}) => {
  const done = spawnSync("wsl.exe", words, { encoding: "utf8", input, timeout: seconds * 1000, windowsHide: true, env: { ...process.env, WSL_UTF8: "1" } });
  const said = `${done.stdout ?? ""}${done.stderr ?? ""}`.replaceAll("\0", "").trim();
  if (done.error || done.status !== 0) throw new Error(`wsl ${words.slice(0, 3).join(" ")}: ${done.error?.message ?? ""} ${said.slice(-300)}`);
  return said;
};
const inside = (script, user = "root") => wsl(["-d", NAME, "-u", user, "--exec", "/bin/sh"], { input: script });

/** Ubuntu's own small system. Its list of checksums says whether it arrived whole. */
async function load(folder) {
  const get = async (name) => {
    const answer = await fetch(RELEASES + name);
    if (!answer.ok) throw new Error(`${name}: ${answer.status}`);
    return Buffer.from(await answer.arrayBuffer());
  };
  const sums = (await get("SHA256SUMS")).toString().split("\n").map((line) => line.trim().split(/\s+\*?/));
  const [sum, name] = sums.filter(([, name]) => /-base-amd64\.tar\.gz$/.test(name ?? "")).sort((a, b) => a[1].localeCompare(b[1], "en", { numeric: true })).at(-1);
  const bytes = await get(name);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), sum, `${name} didn't arrive whole`);
  const file = path.join(folder, name);
  writeFileSync(file, bytes);
  return file;
}

let ready;
/** Set it up once. When this machine can't run one, the reason comes back as `leftOut`. */
export function withUbuntu() {
  ready ??= setUp().catch((problem) => ({ leftOut: `This test machine couldn't run Ubuntu: ${problem.message}` }));
  return ready;
}

async function setUp() {
  // Not in the folder for temporary files, because its name could be as short as `RUNNER~1`.
  const folder = mkdtempSync(path.join(homedir(), "linux-"));
  const file = await load(folder);
  const problems = [];
  let works = false;
  for (const version of ["2", "1"]) {
    try {
      wsl(["--import", NAME, path.join(folder, `system-${version}`), file, "--version", version], { seconds: 300 });
      inside("exit 0");
      works = true;
      break;
    } catch (problem) {
      problems.push(`version ${version}: ${problem.message}`);
      spawnSync("wsl.exe", ["--unregister", NAME], { windowsHide: true, timeout: 60_000 });
    }
  }
  tidy(file);
  if (!works) throw new Error(problems.join("; "));
  inside(`useradd -m ${PERSON} && printf '[user]\\ndefault=${PERSON}\\n' > /etc/wsl.conf`);
  wsl(["--terminate", NAME]);
  const root = `\\\\wsl.localhost\\${NAME}`;
  const home = `${root}\\home\\${PERSON}`;
  await until("Ubuntu's files", async () => (inside("exit 0"), existsSync(home)), { seconds: 60 });
  return {
    /** The other steps are about this computer alone. */
    forget: () => void inside(`rm -rf /home/${PERSON}/.claude /home/${PERSON}/.codex`),
    /** Write a made-up history there. Everything belongs to the person afterwards. */
    async history(write) {
      write(home);
      inside(`chown -R ${PERSON}:${PERSON} /home/${PERSON}`);
    },
    /** Without this program inside of Ubuntu our helper can't start there. */
    helper: (yes) => void inside(`chmod ${yes ? 755 : 0} /usr/bin/mktemp`),
  };
}
