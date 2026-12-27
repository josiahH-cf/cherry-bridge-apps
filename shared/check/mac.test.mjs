// The Mac's question about an app that nobody checked, and its question for the owner. The real `mac.mjs` runs here, and small
// stand-ins play the Mac: its commands and its windows. Nothing on this computer is changed.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { macMachine } from "./mac.mjs";
import { build, withWindow } from "./pretend.mjs";

/** What each window shows depends on one word in the file "now". */
const WINDOWS = `
now=$(cat "$HERE/now")
say() { echo "[{\\"role\\":\\"text\\",\\"name\\":\\"$1\\",\\"value\\":null,\\"enabled\\":true},{\\"role\\":\\"button\\",\\"name\\":\\"$2\\",\\"value\\":null,\\"enabled\\":true}]"; }
echo "ui $1 $2 $3 $4" >> "$HERE/log"
case "$1 $2 $now" in
  "see CoreServicesUIAgent question") say "“Cherry Test” Not Opened Apple could not verify it or compromise your privacy." Done;;
  "press CoreServicesUIAgent question") echo settings > "$HERE/now";;
  "see System Settings settings") say "“Cherry Test” was blocked to protect your Mac." "Open Anyway";;
  "see System Settings "*) say General Wi-Fi;;
  "press System Settings settings") echo sure > "$HERE/now";;
  "see CoreServicesUIAgent sure") say "Open “Cherry Test”?" "Open Anyway";;
  "press CoreServicesUIAgent sure") echo password > "$HERE/now";;
  "see coreautha password") say "Enter an administrator’s username and password to allow this." OK;;
  "sign-in coreautha password")
    [ -n "$UI_SECRET" ] || exit 1
    echo "coreautha[7]: an answer, $UI_SECRET. $REASON" >> "$HERE/written"
    [ -n "$TAKES" ] && echo open > "$HERE/now"
    echo "20 of 20 letters arrived";;
  "see Cherry Test open") say "Version 0.1.0" Settings;;
  see*) echo null;;
  list*) echo "[]";;
esac
exit 0`;

const COMMANDS = {
  open: `[ "$(cat "$HERE/now")" = closed ] && echo "\${SECOND:-open}" > "$HERE/now"; exit 0`,
  sudo: `[ "$2 $3" = "log show" ] && cat "$HERE/written"; exit 0`,
  pgrep: "exit 1",
  spctl: "echo assessments enabled",
  launchctl: `[ "$1" = print ] && echo "successive crashes = $CRASHES"; exit 0`,
  sw_vers: "echo 26.7",
  getconf: 'echo "$HERE/"',
  screencapture: 'cp "$HERE/window.png" "$2"',
  ...Object.fromEntries(["xattr", "osascript", "pkill", "dscl", "sips", "defaults", "sysadminctl"].map((name) => [name, "exit 0"])),
};

/**
 * `takes`: whether the Mac accepts the answer. `reason`: what it writes down about it. `second`: what
 * it shows when the app is opened again. `crashes`: how often its service for icons crashed.
 */
function pretendMac({ takes = false, reason = "", second = "open", crashes = 0 }) {
  const here = mkdtempSync(path.join(tmpdir(), "mac-test-"));
  const put = (file, script) => {
    writeFileSync(file, `#!/bin/bash\n${script}\n`);
    chmodSync(file, 0o755);
  };
  mkdirSync(path.join(here, "bin"));
  mkdirSync(path.join(here, "tools"));
  for (const [name, script] of Object.entries(COMMANDS)) put(path.join(here, "bin", name), `echo "${name} $*" >> "$HERE/log"\n${script}`);
  // Closing the window ends the app, and then it can be opened again.
  put(path.join(here, "tools/ui-driver"), `[ "$1" = close ] && { echo closed > "$HERE/now"; exit 0; }\n${WINDOWS}`);
  writeFileSync(path.join(here, "now"), "question");
  writeFileSync(path.join(here, "window.png"), withWindow);
  Object.assign(process.env, { HERE: here, TAKES: takes ? "yes" : "", REASON: reason, SECOND: second, CRASHES: String(crashes), CHECK_PATIENCE: "0.01", PATH: `${path.join(here, "bin")}:${process.env.PATH}` });
  const machine = macMachine({ ...build, program: "cherry-test" }, { from: here, pictures: here });
  const take = (file) => async () => void (await machine.picture(file));
  return {
    asks: () => machine.asksPermission(take("asks.png")),
    opens: () => machine.opensAfterPermission(take("opens.png")),
    has: (file) => existsSync(path.join(here, file)),
    read: (file) => readFileSync(path.join(here, file), "utf8"),
  };
}

const only = { skip: process.platform === "win32" && "it needs a shell like a Mac's" };
const byCommand = /xattr/;

test("the settings offer to open the app, and the Mac asks for its owner", only, async () => {
  const mac = pretendMac({});
  assert.match(await mac.asks(), /“Cherry Test” Not Opened.*offered “Open Anyway”, and after that it asked for the name and password of its owner/);
  assert.ok(mac.has("asks.png"));
  assert.doesNotMatch(mac.read("log"), byCommand);
});

test("the app opens when the Mac takes the owner's answer", only, async () => {
  const mac = pretendMac({ takes: true });
  await mac.asks();
  assert.match(await mac.opens(), /took the name and password of its owner, and then the app opened. The second time it opened without a question/);
  assert.ok(mac.has("opens.png"));
  assert.doesNotMatch(mac.read("log"), byCommand, "A command let the app in");
});

test("a service for icons that keeps crashing is switched off, and the page says so", only, async () => {
  const broken = pretendMac({ crashes: 17 });
  assert.match(await broken.asks(), /kept crashing on this test machine, so it was switched off/);
  assert.match(broken.read("log"), /launchctl bootout gui\/\d+\/com\.apple\.iconservices/);
  assert.doesNotMatch(broken.read("log"), byCommand);
  const well = pretendMac({});
  assert.doesNotMatch(await well.asks(), /switched off/);
  assert.doesNotMatch(well.read("log"), /bootout/);
});

test("a Mac that takes only its first owner counts as not tried, and the page can say why", only, async () => {
  const mac = pretendMac({ reason: 'OD password verification returned Error Domain=com.apple.OpenDirectory Code=5100 "x"' });
  await mac.asks();
  const said = await mac.opens();
  assert.match(said.leftOut, /takes the answer only from the owner it was set up with.*a person does this on a real Mac/);
  assert.doesNotMatch(mac.read("log"), byCommand);
});

const FAILURES = {
  "a wrong password": 'Error Domain=com.apple.OpenDirectory Code=5000 "Credentials could not be verified"',
  "no reason at all": "",
  // The Mac writes this down for every owner without that key, also when all goes well.
  "a line about something else": "\nopendirectoryd[9]: SEP credential (ODErrorCredentialsMethodNotSupported), Shadowhash (ODNoError)",
};
for (const [why, reason] of Object.entries(FAILURES)) {
  test(`an answer that the Mac didn't take is a failure: ${why}`, only, async () => {
    const mac = pretendMac({ reason });
    await mac.asks();
    await assert.rejects(mac.opens(), /didn't take the answer, and didn't write down why: 20 of 20/);
    assert.ok(mac.has("answer.png"));
    assert.doesNotMatch(mac.read("log"), byCommand, "A command let the app in");
  });
}

test("it fails when the Mac asks a second time", only, async () => {
  const mac = pretendMac({ takes: true, second: "question" });
  await mac.asks();
  await assert.rejects(mac.opens(), /asked a second time/);
});

test("it can't open after a permission that nobody asked for", only, async () => {
  await assert.rejects(pretendMac({}).opens(), /didn't get this far/);
});

test("no password shows up in what is kept", only, async () => {
  const mac = pretendMac({});
  await mac.asks();
  const problem = await mac.opens().catch(String);
  const secret = mac.read("log").match(/-password ([0-9a-f]{20})/)[1];
  assert.ok(mac.read("written").includes(secret), "This test shows nothing");
  assert.match(mac.read("owner.txt"), /an answer, \(the password\)/);
  assert.ok(!`${problem} ${mac.read("owner.txt")}`.includes(secret));
});
