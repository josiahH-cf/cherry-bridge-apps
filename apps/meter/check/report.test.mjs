// What leaves the computer: an email that the person sends, and questions about updates and prices.
import assert from "node:assert/strict";
import { rmSync, readFileSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { root, tauri } from "../../../shared/build/lib.mjs";
import { ago, computer, open } from "./app.mjs";
import { History, SECRET, worth } from "./made-up.mjs";

test("O11 “Report a problem” prepares an email without anything private, and the person can change it", async (t) => {
  const pc = computer(t);
  const place = pc.at("home/work/BlueHeron");
  mkdirSync(place, { recursive: true });
  pc.git(place, "init", "-q");
  pc.git(place, "remote", "add", "origin", "https://example.com/marigold/heron.git");
  new History(pc.home)
    .claude({ folder: place, at: ago(3), session: "session-tamarind", output: worth(77, "claude-opus-5-5"), branch: "feature-quince" })
    .strange({ folder: place, at: ago(3), session: "x" })
    .write();
  const app = await open(t, pc);
  await app.read();
  await app.pay("1234.56", 0);
  await app.press("BlueHeron");
  await app.type("Name", "Project Nightingale");
  await app.press("Rename");
  const { id } = (await app.ask({ ask: "screen" })).view.projects[0];
  await app.ask({ ask: "judge", project: id, month: "2026-11", answer: "worth-it", reason: "because of Persimmon Ltd" });
  // Something goes wrong, so there is an error to report.
  rmSync(pc.at("downloads"), { recursive: true });
  await app.press("Save as spreadsheet");
  await app.says("The spreadsheet couldn't be saved in your Downloads folder.");

  await app.press("Report a problem");
  const subject = app.document.querySelector("#subject").value;
  const text = app.document.querySelector("#letter").value;
  assert.ok(subject.startsWith("Problem report · Cherry Meter"), subject);
  assert.match(text, /App: Cherry Meter 1\.0\.0/);
  assert.match(text, /System: Test system 1/);
  assert.match(text, /Error: The spreadsheet couldn't be saved\./);
  assert.match(text, /Couldn't read 1 file from Claude Code 2\.4\./);
  assert.deepEqual(await app.opened(), [], "It opened before the person could read it");

  await app.type("Text", `${text}\nIt happened twice.`);
  await app.press("Open my email app");
  const [address] = await app.opened();
  const url = new URL(address);
  assert.equal(url.protocol + url.pathname, "mailto:info@cherrybridge.ai");
  assert.ok(url.searchParams.get("subject").startsWith("Problem report · Cherry Meter"));
  assert.match(url.searchParams.get("body"), /It happened twice\./);
  const whole = decodeURIComponent(address).toLowerCase();
  for (const word of ["BlueHeron", "Nightingale", "heron", "marigold", "tamarind", "quince", "Persimmon", "1234", "77", pc.home, "giraffe", SECRET]) {
    assert.ok(!whole.includes(word.toLowerCase()), `The email holds “${word}”`);
  }
});

test("the network hears only about updates and prices, and a list that we signed is used", async (t) => {
  const pc = computer(t);
  const place = pc.at("served");
  mkdirSync(place);
  const secret = pc.at("key");
  const password = "only for this test";
  tauri(["signer", "generate", "--ci", "-p", password, "-w", secret], { stdio: "ignore" });
  const list = JSON.parse(readFileSync(path.join(root, "apps/meter/prices.json"), "utf8"));
  list.checked = "2026-12-28";
  list.models["claude-new-9"] = { maker: "anthropic", prices: [{ from: "2026-12-01", input: 1, output: 40 }] };
  const file = path.join(place, "prices.json");
  const sign = () => tauri(["signer", "sign", "-f", secret, "-p", password, file], { stdio: "ignore" });
  writeFileSync(file, JSON.stringify(list));
  sign();

  const asked = [];
  const server = createServer((request, answer) => {
    asked.push(request.url);
    const name = path.basename(request.url);
    if (!readdirSync(place).includes(name) || !request.url.startsWith("/apps/prices.json")) return answer.writeHead(404).end();
    answer.end(readFileSync(path.join(place, name)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const net = { address: `http://127.0.0.1:${server.address().port}/apps/`, key: readFileSync(`${secret}.pub`, "utf8").trim() };

  new History(pc.home).claude({ folder: "/work/Website", at: ago(3), model: "claude-new-9", output: 1_000_000 }).write();
  let app = await open(t, pc, net);
  await app.read();
  assert.deepEqual(app.projects(), { Website: "$40 estimate" });
  await app.pay(100, 20);
  await app.press("Save as spreadsheet");
  await app.press("Report a problem");
  await app.press("Open my email app");
  await app.close();
  const expected = ["/apps/cherry-meter/update.json", "/apps/prices.json", "/apps/prices.json.sig"];
  assert.deepEqual(asked, expected);

  // One changed letter, and the last good list stays.
  writeFileSync(file, JSON.stringify(list).replace('"output":40', '"output":90'));
  app = await open(t, pc, net);
  await app.ready();
  await app.press("Show the estimate at list prices");
  await app.says("At list prices: Claude Code $40 estimate");
  await app.close();

  // A list in a format of the future asks for an update of the app.
  writeFileSync(file, JSON.stringify({ format: 2, new: "world" }));
  sign();
  app = await open(t, pc, net);
  await app.ready();
  await app.says("There is a newer price list. Update Cherry Meter to use it.");
  assert.deepEqual([...new Set(asked)], expected);
});

test("nothing in the app but the shared update code can reach the network", () => {
  const settings = JSON.parse(readFileSync(path.join(root, "apps/meter/tauri.conf.json"), "utf8"));
  assert.match(settings.app.security.csp, /default-src 'self'; connect-src ipc: http:\/\/ipc\.localhost;/);
  const files = ["apps/meter/src", "apps/meter/core/src", "apps/meter/reader/src", "apps/meter/ui", "shared/ui", "shared/core/src", "shared/desktop/src"]
    .flatMap((folder) => readdirSync(path.join(root, folder)).map((name) => path.join(folder, name)));
  const reach = /\breqwest\b|TcpStream|UdpSocket|\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/;
  const found = files.filter((file) => /\.(rs|ts)$/.test(file) && !file.endsWith(".test.ts") && reach.test(readFileSync(path.join(root, file), "utf8")));
  assert.deepEqual(found, ["shared/core/src/update.rs"]);
});
