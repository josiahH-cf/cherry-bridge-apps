// A Windows computer, used like a person does.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, belongsTo, driver, find, start } from "./machine.mjs";
import { seconds, textOf, tidy, until } from "./steps.mjs";

/** Runs a script of Windows' own shell from a file, so that no quotation mark gets lost on the way. */
function powershell(script, options) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "script-")), "run.ps1");
  // The first letter tells this old shell that the rest is UTF-8.
  writeFileSync(file, `\ufeff$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n${script}\n`);
  try {
    return ask("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { seconds: 180, ...options });
  } finally {
    tidy(path.dirname(file));
  }
}
const quote = (text) => `'${text.replaceAll("'", "''")}'`;

export function windowsMachine(build, { from, pictures }) {
  const eyes = driver(path.join(from, "tools/ui-driver.exe"));
  const { name, bundleId, program } = build;
  const local = process.env.LOCALAPPDATA;
  const roaming = process.env.APPDATA;
  const exe = path.join(local, name, `${program}.exe`);
  const shortcut = path.join(roaming, "Microsoft/Windows/Start Menu/Programs", `${name}.lnk`);
  const listed = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${name}`;
  const setup = `${name} Setup`;
  const uninstaller = `${name} Uninstall`;
  const dataFolder = path.join(roaming, bundleId);
  const inRegistry = (key) => ask("reg.exe", ["query", key], { ok: [0, 1] }) !== "";
  const running = async () => ask("tasklist.exe", ["/FI", `IMAGENAME eq ${program}.exe`, "/NH"]).includes(program);

  const picture = async (file) => {
    const place = path.join(pictures, file);
    powershell(`
      Add-Type -AssemblyName System.Windows.Forms, System.Drawing
      $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $p = New-Object System.Drawing.Bitmap $b.Width, $b.Height
      $g = [System.Drawing.Graphics]::FromImage($p)
      $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
      $p.Save(${quote(place)}, [System.Drawing.Imaging.ImageFormat]::Png)`);
    return place;
  };

  /** Go through the installer's pages. */
  const throughSetup = async (take) => {
    let shown = false;
    await until("the installer to end", async () => {
      const seen = await eyes.see(setup);
      if (!seen) return shown;
      const can = (button) => seen.some((s) => s.name.trim() === button && s.enabled);
      if (can("Finish")) {
        if (!shown) {
          await take();
          await eyes.press(setup, `Run ${name}`); // off, because the next step opens it from the Start menu
          shown = true;
        }
        await eyes.press(setup, "Finish");
      } else {
        const next = ["Install", "Next >", "I Agree"].find(can);
        if (next) await eyes.press(setup, next);
      }
      return false;
    }, { seconds: 300, pause: 1000 });
  };

  /** The Windows settings start exactly this. */
  const openUninstaller = async () => {
    const command = powershell(`(Get-ItemProperty ${quote(listed.replace("HKCU\\", "HKCU:\\"))}).UninstallString`);
    start(command.replaceAll('"', ""));
    await until("the uninstaller", async () => textOf(await eyes.see(uninstaller)).includes("Do you want to keep your saved data?"));
  };
  const uninstall = async (choice) => {
    await eyes.press(uninstaller, choice);
    await eyes.press(uninstaller, "Remove");
    await until("the uninstaller to end", async () => {
      const seen = await eyes.see(uninstaller);
      if (seen?.some((s) => s.name === "Close" && s.enabled)) await eyes.press(uninstaller, "Close");
      return !seen;
    }, { seconds: 120 });
  };

  // Other windows of this machine would only cover ours in the pictures.
  powershell("(New-Object -ComObject Shell.Application).MinimizeAll()");

  // Messages of this machine about its memory and its Linux. They have nothing to do with us.
  const tidyScreen = async () => {
    const open = await eyes.windows().catch(() => []);
    for (const other of ["Performance Options", "System Properties", "Welcome to Windows Subsystem for Linux"]) {
      if (open.includes(other)) await eyes.closeWindow(other).catch(() => {});
    }
  };

  const machine = {
    ...eyes,
    kind: "windows",
    system: powershell("$s = Get-CimInstance Win32_OperatingSystem; ($s.Caption -replace '^Microsoft ', '').Trim() + ', build ' + $s.BuildNumber"),
    picture,
    running,
    dataFolder,
    settingsSay: "Windows asks the same when you remove the app in the Windows settings.",
    leftByTheSystem: "Windows keeps the downloaded installer, its own records, and until it cleans its folder for temporary files one copy of the uninstaller.",

    async install(file, take) {
      const installer = path.join(from, "files", file);
      const inside = readFileSync(installer, "latin1");
      assert.match(inside, /requestedExecutionLevel level="asInvoker"/, "The installer asks for an administrator");
      await tidyScreen();
      start(installer);
      await throughSetup(take);
      assert.ok(existsSync(exe), `${exe} is missing`);
      assert.ok(existsSync(shortcut), "It isn't in the Start menu");
      assert.ok(!inRegistry(listed.replace("HKCU", "HKLM")), "It was installed for everyone");
      return "The installer needed only clicks. It put the app in the person's own folder and in the Start menu, and asked for no administrator password.";
    },
    async stop() {
      ask("taskkill.exe", ["/F", "/T", "/IM", `${program}.exe`], { ok: [0, 1, 128, 255] });
      await until("the app to end", async () => !(await running()), { seconds: 30 });
    },
    async recover(file) {
      ask("taskkill.exe", ["/F", "/T", "/IM", file], { ok: [0, 1, 128, 255] });
      await machine.stop();
      if (!(await machine.version())) await machine.installQuickly(file);
      assert.ok(await machine.version(), `${exe} is missing`);
      return "The step before failed, so a command put the app in its place.";
    },
    /** What Windows lists as installed, or null. */
    async version() {
      if (!existsSync(exe)) return null;
      return ask("reg.exe", ["query", listed, "/v", "DisplayVersion"], { ok: [0, 1] }).match(/REG_SZ\s+(\S+)/)?.[1] ?? null;
    },
    installQuickly: async (file) => void ask(path.join(from, "files", file), ["/S"], { seconds: 300 }),
    async open() {
      await tidyScreen();
      powershell(`Start-Process -FilePath ${quote(shortcut)}`);
    },
    close: () => eyes.closeWindow(name),

    async left() {
      const fits = belongsTo(build);
      const places = [
        ...find(local, fits, 4),
        ...find(roaming, fits, 6),
        ...find(path.join(homedir(), "Desktop"), fits, 1),
        ...find(tmpdir(), fits, 2),
        ...find("C:\\Program Files", fits, 2),
        ...find("C:\\ProgramData", fits, 3),
      ];
      const keys = [listed, `HKCU\\Software\\${build.publisher}`].filter(inRegistry);
      // A list of recently opened files, and what Windows itself writes down about programs that ran.
      const windowsOwn = /\\(Recent|CrashDumps|Explorer|WebCache|ConnectedDevicesPlatform|D3DSCache|WER)\\/i;
      return [...new Set([...places, ...keys])].filter((place) => !windowsOwn.test(place)).sort();
    },

    /** A page of ours opened in the person's browser. It would only cover the next pictures. */
    async closeBrowser() {
      await sleep(seconds(5));
      for (const browser of ["msedge.exe", "chrome.exe", "firefox.exe", "OpenWith.exe"]) ask("taskkill.exe", ["/F", "/T", "/IM", browser], { ok: [0, 1, 128, 255] });
    },
    /**
     * This machine has no email app, so a small script stands in for one and keeps the address. The
     * browsers here offer to open email too. Then Windows asks which app it should be, so for this
     * moment they don't offer it.
     */
    async emailApp(open) {
      const [standIn, asks] = ["Email for the check", "*app to open this"];
      const [mailto, own, ours] = ["HKCU:\\Software\\Classes\\mailto", "HKCU:\\Software\\Classes\\EmailForTheCheck", "HKCU:\\Software\\EmailForTheCheck"];
      const folder = mkdtempSync(path.join(tmpdir(), "email-"));
      const [script, heard] = [path.join(folder, "email.ps1"), path.join(folder, "address.txt")];
      const command = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}" "%1"`;
      writeFileSync(script, `\ufeffSet-Content -Path ${quote(heard)} -Value $args[0] -Encoding UTF8\n`);
      powershell(`
        foreach ($list in 'HKLM:\\SOFTWARE\\RegisteredApplications', 'HKLM:\\SOFTWARE\\WOW6432Node\\RegisteredApplications', 'HKCU:\\Software\\RegisteredApplications') {
          if (-not (Test-Path $list)) { continue }
          foreach ($name in (Get-Item $list).GetValueNames()) {
            $links = $list.Substring(0, 6) + (Get-ItemProperty $list).$name + '\\URLAssociations'
            try { Remove-ItemProperty -Path $links -Name mailto } catch {} # most of them have none
          }
        }
        foreach ($key in ${quote(mailto)}, ${quote(own)}) {
          New-Item -Path "$key\\shell\\open\\command" -Force | Out-Null
          Set-ItemProperty $key '(default)' 'URL:mailto'
          Set-ItemProperty $key 'URL Protocol' ''
          Set-ItemProperty "$key\\shell\\open\\command" '(default)' ${quote(command)}
        }
        New-Item -Path '${ours}\\URLAssociations' -Force | Out-Null
        Set-ItemProperty '${ours}' 'ApplicationName' ${quote(standIn)}
        Set-ItemProperty '${ours}' 'ApplicationDescription' ${quote(standIn)}
        Set-ItemProperty '${ours}\\URLAssociations' 'mailto' 'EmailForTheCheck'
        if (-not (Test-Path 'HKCU:\\Software\\RegisteredApplications')) { New-Item 'HKCU:\\Software\\RegisteredApplications' | Out-Null }
        Set-ItemProperty 'HKCU:\\Software\\RegisteredApplications' ${quote(standIn)} 'Software\\EmailForTheCheck'`);
      const address = () => existsSync(heard) && readFileSync(heard, "utf8").replace("\ufeff", "").trim();
      const asked = () => eyes.see(asks).catch(() => null);
      const [question, quiet] = ["OpenWith.exe", { ok: [0, 1, 128, 255] }];
      const asking = () => ask("tasklist.exe", ["/FI", `IMAGENAME eq ${question}`, "/NH"]).includes(question);
      ask("taskkill.exe", ["/F", "/T", "/IM", question], quiet);
      try {
        await open();
        let got = await until("the email app", async () => address() || ((asking() || (await asked())) && "asked"), { seconds: 60 });
        if (got === "asked") {
          got = await until("the email app after the question", async () => {
            const row = (await asked())?.find((s) => s.name.startsWith(standIn));
            if (row) await eyes.press(asks, row.name).then(() => eyes.press(asks, "Just once")).catch(() => {});
            return address();
          }, { seconds: 30, pause: 2000 }).catch(() => null);
        }
        // Windows asks this only when the app gave it an email to open.
        if (!got) return "This test machine has no email app, so Windows asked which app should open the email.";
        const text = decodeURIComponent(got);
        assert.ok(text.startsWith(`mailto:info@cherrybridge.ai?subject=Problem report · ${name}`), `It opened ${text.slice(0, 80)}`);
        assert.ok(text.includes(`App: ${name}`), "The text of the email is missing");
        return "The email app got the whole text.";
      } finally {
        ask("taskkill.exe", ["/F", "/T", "/IM", question], quiet);
        powershell(`
          Remove-Item ${quote(mailto)}, ${quote(own)}, ${quote(ours)} -Recurse -Force
          Remove-ItemProperty 'HKCU:\\Software\\RegisteredApplications' ${quote(standIn)}`);
        tidy(folder);
      }
    },

    async everything() {
      const windows = await eyes.windows();
      const views = await Promise.all([name, setup, uninstaller].map(async (w) => [w, await eyes.see(w)]));
      return { windows, views: Object.fromEntries(views), left: await machine.left() };
    },

    ownSteps: ({ app, own, check, ready, keep, hasKept, hasNothing, removed, data }) => [
      ["uninstall in Windows and keep the data", async (take) => {
        await ready();
        await hasNothing();
        await keep();
        await machine.close();
        await openUninstaller();
        const seen = (await eyes.see(uninstaller)).map((s) => s.name);
        for (const choice of ["Keep my saved data", "Delete my saved data"]) assert.ok(seen.includes(choice), `There is no “${choice}”`);
        await take();
        await uninstall("Keep my saved data");
        await removed(data());
        await ready();
        await hasKept();
        return `The uninstaller asked the same question. Only the data was left, and a new install found ${own.kept.what}.`;
      }],
      ["uninstall in Windows and delete the data", async (take) => {
        await ready();
        await machine.close();
        await openUninstaller();
        await eyes.press(uninstaller, "Delete my saved data");
        await take();
        await uninstall("Delete my saved data");
        await removed([]);
        return `Nothing was left. ${machine.leftByTheSystem}`;
      }],
      ["install without administrator rights", (take) => asOtherPerson(take)],
      ...(build.store ? [
        ["Store package", (take) => storeCopy(app, own, check, take)],
        ["Store copy says that its data goes with it", (take) => storeRemoval(app, own, keep, take)],
      ] : []),
    ],
  };

  /** A new Windows user who is no administrator. If the installer needed one, Windows would refuse. */
  async function asOtherPerson(take) {
    const user = "cherrytester";
    const shared = path.join(process.env.PUBLIC, "test-setup.exe");
    copyFileSync(path.join(from, "files", build.installer.older), shared);
    const answer = path.join(mkdtempSync(path.join(tmpdir(), "person-")), "answer.txt");
    // The password is made here, is used only inside this one call, and goes with the user. The answer
    // goes through a file: the app stays open and would hold on to the output of this script.
    powershell(`
      try {
        $p = ConvertTo-SecureString ('Aa1!' + [guid]::NewGuid()) -AsPlainText -Force
        New-LocalUser -Name ${user} -Password $p | Out-Null
        Add-LocalGroupMember -Group Users -Member ${user} -ErrorAction SilentlyContinue
        $c = New-Object pscredential ${user}, $p
        $r = Start-Process -FilePath ${quote(shared)} -ArgumentList '/S' -Credential $c -LoadUserProfile -WorkingDirectory $env:PUBLIC -Wait -PassThru
        if ($r.ExitCode -ne 0) { throw "The installer ended with $($r.ExitCode)" }
        $sid = (Get-LocalUser ${user}).SID.Value
        $profileFolder = (Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\$sid").ProfileImagePath
        $exe = Join-Path $profileFolder ${quote(`AppData\\Local\\${name}\\${program}.exe`)}
        if (-not (Test-Path $exe)) { throw "$exe is missing" }
        Start-Process -FilePath $exe -Credential $c -LoadUserProfile -WorkingDirectory $env:PUBLIC
        $answer = 'done ' + $profileFolder
      } catch { $answer = 'failed ' + $_ }
      Set-Content -Path ${quote(answer)} -Value $answer -Encoding UTF8`, { seconds: 300, stdio: "ignore" });
    const [, done, profile] = readFileSync(answer, "utf8").replace("\ufeff", "").trim().match(/^(done|failed) ([^]*)$/);
    assert.equal(done, "done", profile);
    try {
      await tidyScreen();
      await until("the app of the new user", async () => textOf(await eyes.see(name)).includes(`Version ${build.older}`), { seconds: 120 });
      await take();
    } finally {
      await machine.stop();
      powershell(`Remove-LocalUser ${user}`);
      tidy(shared);
    }
    return `The installer ran for a new Windows user without administrator rights, without showing its pages. It put the app in ${profile}, and the app opened.`;
  }

  /**
   * Does the same program work as a Store package? Both answers are fine, as long as we know. Only a
   * test that broke by itself is no answer.
   */
  async function storeCopy(app, own, check, take) {
    const { file, signer } = build.store;
    const answer = (yes, reason) => ({
      name: `Store package (${yes ? "yes, it works" : "no, it doesn't work"})`,
      store: { works: yes, reason },
      says: `${yes ? "Yes" : "No"}. ${reason}`,
    });
    powershell(`
      Import-Certificate -FilePath ${quote(path.join(from, "store", signer))} -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople | Out-Null
      New-Item 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock' -Force | Out-Null
      Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock' AllowAllTrustedApps 1 -Type DWord`);
    try {
      powershell(`Add-AppxPackage -Path ${quote(path.join(from, "store", file))}`);
    } catch (problem) {
      await take({ window: false });
      return answer(false, `Windows didn't install it: ${problem.message.slice(-300)}`);
    }
    start("explorer.exe", [`shell:AppsFolder\\${family()}!App`]);
    try {
      await app.says(`Version ${build.older}`, { seconds: 120 });
    } catch (problem) {
      if (await running()) throw problem; // it runs, but the check can't see it, so we don't know
      await take({ window: false });
      return answer(false, "It was installed, but it didn't open.");
    }
    await app.says("The Microsoft Store updates this copy.");
    const problem = await own.readsHome(check);
    await take();
    if (problem) return answer(false, `It opened, but ${problem}.`);
    return answer(true, `The package was installed, opened, and read what it needs from the home folder on ${machine.system}. The Store itself wasn't asked.`);
  }

  /** The package that Windows has installed, or nothing. */
  function family() {
    return powershell(`(Get-AppxPackage ${quote(build.store.name)}).PackageFamilyName`);
  }

  async function storeRemoval(app, own, keep, take) {
    const installed = family();
    if (!installed || !(await running())) return { leftOut: "There was no open Store copy to look at." };
    const sentence = "When you remove it, Windows deletes your saved data too.";
    await keep();
    await app.press("Settings");
    await app.says(sentence);
    await take();
    await machine.close();
    const saved = path.join(local, "Packages", installed);
    assert.ok(find(saved, (file) => file === own.kept.file, 6).length, "The saved data isn't in the package's own folder");
    powershell(`Get-AppxPackage ${quote(build.store.name)} | Remove-AppxPackage`);
    await until("Windows to delete the data", async () => !existsSync(saved) && !existsSync(dataFolder), { seconds: 60 });
    return `The settings say: “${sentence}” Then Windows removed the copy, and the saved data was gone too.`;
  }

  return machine;
}
